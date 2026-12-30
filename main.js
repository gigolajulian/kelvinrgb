// KelvinRGB: one window for lighting (OpenRGB SDK), sensors and fans (LibreHardwareMonitor sidecar).
const { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Notification, session, shell, Tray, Menu, nativeImage, powerMonitor } = require('electron');
const { spawn, execFile, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { Client } = require('openrgb-sdk');
const M = require('./lib/math');
const Smart = require('./lib/smart');
const C = require('./lib/conflicts');
const H = require('./lib/hue');
const V = require('./lib/validate');
const Lay = require('./lib/layout');
const G = require('./lib/guard');
const U = require('./lib/update');
const D = require('./lib/drivers');
const S = require('./lib/store');

const FLOOR = 25;
const GUARD_PROCS = ['r5apex.exe', 'r5apex_dx12.exe', 'easyanticheat.exe', 'easyanticheat_eos.exe'];
// Only the admin-owned install: an elevated app must never launch an exe from a user-writable folder.
const OPENRGB_EXE = [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'OpenRGB', 'OpenRGB.exe')];
// System tools by absolute path, so a planted tasklist.exe can't run elevated.
const SYS = (exe) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', exe);
const DEV = !app.isPackaged; // dev switches (RGB_*) only work from source

// LibreHardwareMonitor and OpenRGB need admin to reach SMBus / Super I/O. Relaunch elevated once.
function isAdmin() {
  try { execFileSync(SYS('net.exe'), ['session'], { stdio: 'ignore' }); return true; } catch { return false; }
}
// --quit is for the running copy (the installer sends it): asking for the lock passes it on, then this copy exits.
if (process.argv.includes('--quit')) { app.requestSingleInstanceLock(); app.exit(0); }
else if (!isAdmin() && !(DEV && process.env.RGB_NO_ELEVATE)) {
  const q = (s) => s.replace(/'/g, "''"); // PowerShell single-quote escape
  const ps = `Start-Process -FilePath '${q(process.execPath)}' -ArgumentList '"${q(app.getAppPath())}"' -WorkingDirectory '${q(app.getAppPath())}' -Verb RunAs`;
  spawn(SYS('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-Command', ps], { detached: true, stdio: 'ignore' }).unref();
  app.exit(0);
} else if (!app.requestSingleInstanceLock()) {
  // One copy only: two elevated instances would fight over the fan headers. Taken after the relaunch,
  // so the short-lived non-admin parent never holds it.
  app.exit(0);
}

// ---------- settings ----------
const settingsFile = path.join(app.getPath('userData'), 'settings.json');
const DEFAULTS = {
  lighting: { effect: 'static', color: '#c8323c', speed: 40, brightness: 80, on: true, palette: ['#c8323c', '#3b4fd8'], across: true, dir: 'x', desk: true }, // palette: effect colours, [] = rainbow; across/dir/desk: case layout (#27)
  themes: [ // saved looks (#27): name, lighting, per-device zone colours
    { name: 'Blood and cobalt', lighting: { effect: 'wave', color: '#c8323c', palette: ['#c8323c', '#3b4fd8'] }, zones: {} },
    { name: 'Teal night', lighting: { effect: 'breathing', color: '#4fc1c6', palette: ['#4fc1c6', '#3b4fd8'] }, zones: {} },
    { name: 'Ember', lighting: { effect: 'spectrum', color: '#c8323c', palette: ['#c8323c', '#f0a35e'] }, zones: {} },
    { name: 'Violet spot', lighting: { effect: 'static', color: '#8a4fd8', palette: ['#8a4fd8', '#e6e7e8'] }, zones: {} },
  ],
  devices: {}, // key -> { off, brightness, gain: [r,g,b], gamma, fanWhite, zones }
  layout: {},  // key -> [x, y] in the case view, where Arrange put it (lib/layout.js)
  fans: {},    // control id -> { mode: bios|curve|fixed, sensor, points, shape, fixed }
  closeConflicts: true, // show the conflict list when RGB apps that fight us run (lib/conflicts.js)
  keepApps: [], // lowercased names left running with "Continue anyway": never asked about again
  glass: true, // Windows 11 acrylic behind the window
  splash: true, // start-up splash (renderer/splash.html)
  setupSeen: false, // the first-run Setup sheet was shown once
  version: V.VERSION, // settings.json format (lib/validate.js)
};
let settings = structuredClone(DEFAULTS);
try { settings = V.settings(JSON.parse(fs.readFileSync(settingsFile, 'utf8').replace(/^﻿/, '')), DEFAULTS, FLOOR); } catch (e) { console.log(`settings: ${e.message}`); }
const writeSettings = () => { try { S.writeAtomic(settingsFile, JSON.stringify(settings, null, 2)); } catch (e) { log(`settings: not saved: ${e.message}`); } };
const saver = S.saver(writeSettings, 300);
const save = saver.save;

// ---------- shared state pushed to the window ----------
const state = {
  openrgb: { ok: false, msg: 'connecting' },
  sensors: { ok: false, msg: 'starting', admin: isAdmin(), unclean: false },
  guard: false,
  fanApps: [], // [{ label, scope }] other apps driving fans (#26)
  conflicts: null, // [{ name, label, note, closable, service, running }] while the in-app prompt is open
  devices: [], // { key, id, name, type, leds, zones: [{name, leds}] }
  layout: [],  // lib/layout.js place(): every device's box and LED points in the case view
  hw: [],
  controls: [],
  log: [],
};
let win;
// A hidden window gets nothing: it would only redraw for nobody. showWindow() sends the latest state.
function push() { if (win && !win.isDestroyed() && win.isVisible()) win.webContents.send('state', state); updateTray(); }
// The installed app has no console, so the log also goes to %APPDATA%\KelvinRGB\log.txt (reset each launch, capped at 1 MB).
const logFile = path.join(app.getPath('userData'), 'log.txt');
try { fs.writeFileSync(logFile, ''); } catch {}
function log(msg) {
  const line = `${new Date().toLocaleTimeString()} ${msg}`;
  state.log = S.ring(state.log, line, 50);
  console.log(msg);
  try { S.appendCapped(logFile, line + '\n', 1024 * 1024); } catch {}
}
// A closed console (the terminal that ran npm start went away) makes console.log throw EPIPE; uncaught, that error
// would be logged through console.log again, in a loop that pegs a core and rewrites log.txt.
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
S.catchCrashes(process, log);

// ---------- lighting ----------
let client = null;
let renderTimer = null;
const identify = new Map(); // device key -> until (ms)

function findOpenRgb() { return OPENRGB_EXE.find((p) => fs.existsSync(p)); }

let launchedOpenRgb = false;
let openRgbPid = 0; // the OpenRGB server KelvinRGB started, stopped again on quit (EXIT-1)
let started = false; // set once the startup conflict prompt is answered
async function connectOpenRgb() {
  if (client || state.guard || !started || driversBusy === 'openrgb') return; // not while its installer runs
  const c = new Client('KelvinRGB', 6742, '127.0.0.1');
  try {
    await c.connect(1500);
  } catch {
    const exe = findOpenRgb();
    state.openrgb = { ok: false, msg: exe ? 'starting openrgb' : 'openrgb not installed' };
    if (exe && !launchedOpenRgb) {
      launchedOpenRgb = true;
      const p = spawn(exe, D.OPENRGB.args, { detached: true, stdio: 'ignore' });
      openRgbPid = p.pid || 0;
      send({ cmd: 'openrgb', pid: openRgbPid }); // the sidecar stops it if KelvinRGB crashes (EXIT-6)
      p.unref();
      log('launched OpenRGB SDK server');
    }
    push();
    return;
  }
  client = c;
  c.on('disconnect', () => { client = null; state.openrgb = { ok: false, msg: 'disconnected' }; push(); });
  // A rescan (ours or OpenRGB's) renumbers devices; stale ids would paint the wrong device.
  c.on('deviceListUpdated', () => loadDevices().catch((e) => log(`reload devices: ${e.message}`)));
  await loadDevices();
  if (rescanWanted) { rescanWanted = false; log('rescan: an app let go of its devices'); c.requestRescan(); }
}

async function loadDevices() {
  const devs = await client.getAllControllerData();
  const before = new Set(state.devices.map((d) => d.key));
  seen = devs.length;
  state.devices = devs.filter((d) => !C.handsOff(d.name)).map((d) => ({
    key: `${d.name}|${d.location}`, id: d.deviceId, name: d.name, type: d.type, firmware: String(d.version || '').trim(),
    leds: d.colors.length, zones: d.zones.map((z) => ({ name: z.name, leds: z.ledsCount })),
  }));
  applyHue();
  for (const d of state.devices) if (d.leds && !d.hue) client.setCustomMode(d.id);
  // The mode OpenRGB picked (Direct, Custom or Static), so checkModes can tell when another app takes a device back.
  const modes = await client.getAllControllerData();
  for (const d of state.devices) d.mode = modes[d.id]?.activeMode;
  sent.clear();
  state.layout = Lay.place(state.devices, settings.layout);
  state.openrgb = { ok: true, msg: `${state.devices.length} devices` };
  stepSplash(2);
  log(`OpenRGB: ${state.devices.map((d) => d.name).join(', ')}`);
  // Devices that appeared since the last list (an app let go, detection finished) flash white so you can see which (#23).
  const fresh = before.size ? state.devices.filter((d) => d.leds && !before.has(d.key)) : [];
  for (const d of fresh) identify.set(d.key, Date.now() + 2000);
  if (fresh.length) log(`new devices: ${fresh.map((d) => d.name).join(', ')}`);
  push();
  startRender();
  stepSplash(3); // lighting painted
}

const ANIMATED = ['breathing', 'spectrum', 'wave', 'cycle', 'sweep', 'temp']; // temp follows the CPU, so it repaints too
function startRender() {
  clearInterval(renderTimer);
  const animated = ANIMATED.includes(settings.lighting.effect) || identify.size || ledsWanted;
  renderTimer = setInterval(render, animated ? 33 : 1000); // static repaints once a second in case a device drifts
  render();
}

// effect: override for one frame ('static' paints the resting state on quit or before Apex, #25).
// Last frame sent per device: unchanged frames are skipped (less bus traffic), but resent each second in case a device drifts.
const sent = new Map();
// Lian Li Strimer controllers can't take 30 fps and drop frames unevenly, which reads as jitter (#24).
// They get every second frame: a steady 15 fps, still on the shared clock.
const SLOW = /strimer|lian li/i;
let frameNo = 0;
let ledsWanted = false; // the Lighting page's strip preview is open
const POS = 10000;
function render(effect) {
  if (!client || (state.guard && !effect)) return; // the guard paints one resting frame before letting go
  frameNo++;
  const L = settings.lighting;
  const fx = effect || L.effect;
  const base = M.hexToRgb(L.color);
  const pal = (L.palette || []).map(M.hexToRgb);
  const cpu = fx === 'temp' ? temp(/Tctl|Package|Tdie/, /^Cpu$/) : null;
  const t = Date.now() / 1000;
  // Across the case (#27): Wave and Sweep take each LED's place in the case view instead of its index in the device.
  const across = L.across && (fx === 'wave' || fx === 'sweep') ? new Map(state.layout.filter((p) => !p.desk || L.desk).map((p) => [p.key, p])) : null;
  const mid = across && Lay.centre(state.layout);
  const preview = ledsWanted && win && win.isVisible() && frameNo % 3 === 0 ? {} : null; // ~10 fps to the Lighting page
  const now = Date.now();
  for (const d of state.devices) {
    if (!d.leds || (!effect && frameNo % 2 && SLOW.test(d.name))) continue;
    const dev = settings.devices[d.key] || {};
    const bright = (L.on && !dev.off ? L.brightness / 100 : 0) * ((dev.brightness ?? 100) / 100);
    const flashing = (identify.get(d.key) || 0) > now;
    const colors = [];
    for (let i = 0; i < d.leds; i++) {
      const at = across && across.get(d.key)?.pts[i];
      // shortcut: a position 0..1 goes in as LED i of POS, since frame() reads i / n; fine while frame stays index-based
      const c = flashing ? (Math.floor(now / 250) % 2 ? { red: 255, green: 255, blue: 255 } : { red: 0, green: 0, blue: 0 })
        : at ? M.frame(fx, base, t, L.speed, Math.round(Lay.along(at, L.dir, mid) * (POS - 1)), POS, pal, cpu)
          : M.frame(fx, base, t, L.speed, i, d.leds, pal, cpu);
      colors.push(M.tune(c, dev, flashing ? 1 : bright));
    }
    // Per-zone colour overrides paint that zone's LEDs a fixed colour instead of the effect.
    if (dev.zones && !flashing) {
      let start = 0;
      d.zones.forEach((z, zi) => {
        const hex = dev.zones[zi];
        if (hex) { const rgb = M.hexToRgb(hex); for (let i = start; i < start + z.leds && i < colors.length; i++) colors[i] = M.tune(rgb, dev, bright); }
        start += z.leds;
      });
    }
    // Wraith Prism fan blade: only its blue input works (red + green stay on as warm yellow), so blue sets yellow..white.
    // Measured 2026-11-20: visible from ~192, midpoint ~224, white from ~240. See HANDOFF.
    if (d.name === 'AMD Wraith Prism' && !flashing && colors[1]) colors[1] = { red: 255, green: 255, blue: L.on && !dev.off ? (dev.fanWhite ?? 240) : 0 };
    const packed = colors.map((c) => (c.red << 16) | (c.green << 8) | c.blue), sig = packed.join(), last = sent.get(d.key);
    if (preview) preview[d.key] = packed;
    if (!effect && last && last.sig === sig && now - last.at < 1000) continue;
    sent.set(d.key, { sig, at: now });
    if (d.hue) { if (!C.fanAppFor(state.fanApps, 'hub')) H.split(colors, d.zones.map((z) => z.leds)).forEach((rgb, ch) => rgb.length && send({ cmd: 'hue', ch, rgb })); continue; }
    try { client.updateLeds(d.id, colors); } catch (e) { log(`updateLeds ${d.name}: ${e.message}`); }
  }
  if (preview) win.webContents.send('leds', preview);
  for (const [k, until] of identify) if (until <= now) { identify.delete(k); startRender(); }
}

// A device another app (or its own firmware) pulled out of KelvinRGB's mode runs its own effect at its own speed and
// phase (#24). Every 5 s, put it back and log who has it.
let checkingModes = false;
let seen = 0; // every OpenRGB device, the hands-off ones included
async function checkModes() {
  if (!client || state.guard || checkingModes) return;
  checkingModes = true;
  try {
    const now = await client.getAllControllerData();
    // OpenRGB found more (or fewer) devices since the last list, e.g. it was still detecting when we first asked (#23).
    if (now.length !== seen) return await loadDevices();
    state.devices.forEach((d) => {
      const x = now[d.id];
      if (!x || !d.leds || d.hue || d.mode == null || x.activeMode === d.mode) return;
      d.taken = (d.taken || 0) + 1; // the log stays quiet when an app keeps fighting
      if (d.taken === 1 || d.taken % 60 === 0) log(`${d.name} switched to its own ${x.modes[x.activeMode]?.name || 'mode'} (${d.taken}x), another app may be driving it; taking it back`);
      client.setCustomMode(d.id);
      sent.delete(d.key);
    });
  } catch (e) { log(`mode check: ${e.message}`); } finally { checkingModes = false; }
}
setInterval(checkModes, 5000);

// ---------- sensors + fans ----------
let sidecar = null;
let sidecarStopping = false;
// Packaged builds ship the sidecar under resources/ (an exe can't run from inside app.asar).
const SIDECAR = path.join(app.isPackaged ? process.resourcesPath : __dirname, 'sidecar', 'sidecar.exe');

function startSidecar() {
  if (sidecar && sidecarStopping) { sidecar.once('exit', () => setImmediate(startSidecar)); return; } // still on its way out
  if (sidecar || state.guard || !started) return;
  if (!fs.existsSync(SIDECAR)) { state.sensors = { ...state.sensors, ok: false, msg: 'run npm run build:sidecar' }; push(); return; }
  if (!fs.existsSync(path.join(path.dirname(SIDECAR), 'lib', 'LibreHardwareMonitorLib.dll'))) { state.sensors = { ...state.sensors, ok: false, msg: 'sensor files missing, reinstall KelvinRGB' }; push(); return; }
  sidecarStopping = false;
  const p = spawn(SIDECAR, ['--floor', String(FLOOR)], { cwd: path.dirname(SIDECAR), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: true }); // detached: Windows kills any other child together with a crashed app, before it can hand the fans back
  sidecar = p;
  sidecarBeat.off(); // a last line from the old one must not start the clock on this one's scan
  state.sensors = { ...state.sensors, ok: false, msg: 'reading sensors' }; push(); // the window is up by now (PERF-2), so say what it waits for
  readline.createInterface({ input: p.stdout }).on('line', onSidecarLine);
  p.stderr.on('data', (b) => log(`sidecar: ${b}`));
  p.stdin.on('error', () => {});
  p.on('exit', (code) => {
    if (sidecar !== p) return; // killed for hanging, dropSidecar took over
    sidecar = null;
    sidecarBeat.off();
    const back = code === 0 ? null : rescueFans();
    state.sensors = { ...state.sensors, ok: false, msg: sidecarStopping ? 'stopped' : `exited (${code}), restarting` };
    push();
    if (!sidecarStopping) { log(`sidecar exited unexpectedly (${code}), restarting`); Promise.resolve(back).then(() => setTimeout(startSidecar, 1500)); }
  });
}

// For a sidecar that died without handing the fans back: a fresh process puts each fan it held at full speed, then exits.
// It exits at once when none was left behind. Detached, so it finishes even when KelvinRGB quits.
let rescuing = Promise.resolve();
function rescueFans() {
  return (rescuing = new Promise((resolve) => {
    const p = spawn(SIDECAR, ['--rescue'], { cwd: path.dirname(SIDECAR), stdio: 'ignore', windowsHide: true, detached: true });
    setTimeout(resolve, 10000);
    p.on('error', (e) => { log(`fans: rescue did not start: ${e.message}`); resolve(); });
    p.on('exit', (code) => { if (code !== 0) log(`fans: rescue could not confirm full speed (${code})`); resolve(); });
  }));
}
// A hung sidecar can only be killed, and then its fans stay at their last speed until rescueFans.
function dropSidecar(p) {
  p.kill();
  if (sidecar === p) sidecar = null;
  sidecarBeat.off();
  return rescueFans();
}
// Its own check stops it after 10 s on a stuck read; this one is for when that fails, or its readings stop getting through.
const sidecarBeat = G.heartbeat(15, () => {
  if (!sidecar || sidecarStopping) return;
  log('sidecar: no readings for 15 s, killing it and starting another');
  state.sensors = { ...state.sensors, ok: false, msg: 'no readings, restarting' }; push();
  dropSidecar(sidecar).then(() => setTimeout(startSidecar, 1500));
});

function send(msg) { if (sidecar) sidecar.stdin.write(JSON.stringify(msg) + '\n'); }

function stopSidecar() {
  return new Promise((resolve) => {
    if (!sidecar) return resolve(rescuing);
    sidecarStopping = true;
    const p = sidecar;
    const exited = () => { clearTimeout(t); resolve(rescuing); };
    const t = setTimeout(() => { p.off('exit', exited); log('sidecar: did not stop in 4 s, killing it'); resolve(dropSidecar(p)); }, 4000);
    p.once('exit', exited);
    send({ cmd: 'openrgb', pid: 0 }); // a planned stop: quit and the Apex guard stop OpenRGB in their own order
    p.stdin.end(); // sidecar hands every fan back to BIOS on EOF
  });
}

function onSidecarLine(line) {
  let m;
  try { m = JSON.parse(line); } catch { return log(`sidecar: ${line}`); }
  if (m.type === 'log') return log(`sidecar: ${m.msg}`);
  if (m.type === 'ready') {
    state.sensors = { ok: true, msg: m.admin ? 'ok' : 'no admin', admin: m.admin, unclean: m.unclean };
    log(`sidecar ready:${m.controls} fan controls, admin ${m.admin}`);
    send({ cmd: 'openrgb', pid: openRgbPid });
  }
  if (m.type === 'tick') {
    const rgb = m.hw.find((h) => h.id === '/nzxt')?.rgb;
    if (rgb && String(rgb) !== String(hueLeds)) { hueLeds = rgb; applyHue(); }
    for (const h of m.hw) h.sensors = h.sensors.filter((s) => s.value != null); // null = the sensor gave no usable reading: lost
    state.hw = m.hw;
    state.controls = m.controls;
    state.sensors.unclean = m.unclean;
    driveFans();
    sidecarBeat.feed();
  }
  push();
}

// The sidecar counts the NZXT hub's lights from its accessory list and paints them; OpenRGB 1.1 miscounts them (lib/hue.js).
let hueLeds = null;
function applyHue() {
  if (!hueLeds || !hueLeds.some(Boolean)) return;
  for (const d of state.devices) {
    if (!H.isHub(d.name)) continue;
    d.zones = hueLeds.map((n, i) => ({ name: d.zones[i]?.name || `Channel ${i + 1}`, leds: n }));
    d.leds = hueLeds.reduce((a, n) => a + n, 0);
    d.hue = true;
  }
}

function sensorValue(id) {
  for (const h of state.hw) for (const s of h.sensors) if (s.id === id) return s.value;
  return null;
}

const smartState = new Map(); // control id -> smoothing state (lib/smart.js)
const heat = {}; // the overheat ceiling's state (lib/smart.js)
let smartAt = 0;
let asleep = false; // the PC is going to sleep: the fans are back with the BIOS until it wakes
function driveFans() {
  if (asleep) return;
  const now = Date.now(), dt = Math.min(5, smartAt ? (now - smartAt) / 1000 : 1), temps = Smart.pickTemps(state.hw);
  smartAt = now;
  const was = heat.hot, hot = Smart.ceiling(heat, temps, dt);
  if (hot !== was && (hot || was)) log(hot ? `fans: too hot (CPU ${temps.cpu} °C, GPU ${temps.gpu} °C), full speed` : 'fans: cooled down, back to their settings');
  for (const c of state.controls) {
    const f = settings.fans[c.id];
    if (!f || f.mode !== 'smart') smartState.delete(c.id);
    // Another fan app drives this header: two writers make the fan hunt, so KelvinRGB lets go until it closes (#26).
    const other = C.fanAppFor(state.fanApps, c.kind);
    if (!f || f.mode === 'bios' || other) { if (c.ours) send({ cmd: 'auto', id: c.id }); continue; }
    const st = smartState.get(c.id) || {};
    if (f.mode === 'smart') smartState.set(c.id, st);
    const duty = Smart.duty(f, st, { temps, temp: sensorValue(f.sensor), hot, dt }, FLOOR);
    send(duty == null ? { cmd: 'auto', id: c.id } : { cmd: 'set', id: c.id, duty });
  }
}
setInterval(() => { send({ cmd: 'ping' }); sidecarBeat.check(); }, 1000); // the ping keeps the sidecar watchdog fed

// ---------- Apex / Easy Anti-Cheat guard ----------
// Process lists come from procwatch.exe (one resident helper, a list every 2 s). If it is missing or exits, the
// 4 s timer below falls back to tasklist.exe, which costs ~300 ms of CPU per start, and tries the helper again.
const PROCWATCH = path.join(path.dirname(SIDECAR), 'procwatch.exe');
let procWatch = null;
let procWatchAt = 0; // last list, or the start
let procWatchBroken = false; // it exited before its first list: tasklist for the rest of this run
function startProcWatch() {
  if (!fs.existsSync(PROCWATCH)) return false;
  const p = spawn(PROCWATCH, ['2000'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  procWatch = p;
  procWatchAt = Date.now();
  let buf = '', lists = 0;
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n\n')) >= 0; buf = buf.slice(i + 2)) { lists++; procWatchAt = Date.now(); onProcs(buf.slice(0, i)); }
  });
  p.stdin.on('error', () => {});
  const gone = (why) => {
    if (procWatch !== p) return;
    procWatch = null;
    if (!lists) procWatchBroken = true;
    log(`process watch ${why}, ${lists ? 'restarting it' : 'using tasklist instead'}`);
  };
  p.on('error', (e) => gone(`failed: ${e.message}`));
  p.on('exit', (code) => gone(`exited (${code})`));
  return true;
}
function checkGuard() {
  // a helper that hangs would leave the guard blind: no list for 10 s, stop it (its exit restarts or falls back)
  if (procWatch && Date.now() - procWatchAt > 10000) { log('process watch: silent for 10 s, starting another'); procWatch.kill(); procWatch = null; }
  if (procWatch || (!procWatchBroken && startProcWatch())) return;
  execFile(SYS('tasklist.exe'), ['/FO', 'CSV', '/NH'], { windowsHide: true }, (err, out) => { if (!err) onProcs(out); });
}
async function onProcs(out) {
  const names = out.toLowerCase();
  const active = GUARD_PROCS.some((p) => names.includes(`"${p}"`));
  if (active) firstCheckDone(); else handleConflicts(out); // never prompt or kill while the game runs
  if (active === state.guard) return;
  state.guard = active;
  if (active) {
    log('apex guard: game running, releasing fans and lighting, stopping OpenRGB');
    endSplash(); // sensors and lighting wait for the game, so don't hold the splash for them
    state.openrgb = { ok: false, msg: 'paused for apex' };
    state.sensors = { ...state.sensors, ok: false, msg: 'paused for apex' };
    push();
    await G.enter({
      stopRender: () => { clearInterval(renderTimer); identify.clear(); render('static'); }, // hold a calm colour, not a frozen frame
      stopSidecar,
      disconnect: () => { if (client) { client.removeAllListeners('disconnect'); client.disconnect(); client = null; } },
      wait: (ms) => new Promise((r) => setTimeout(r, ms)),
      killOpenRgb: () => new Promise((r) => {
        if (!names.includes('"openrgb.exe"')) return r();
        if (!launchedOpenRgb) log('apex guard: OpenRGB was already running before KelvinRGB, stopping it anyway');
        execFile(SYS('taskkill.exe'), ['/F', '/T', '/IM', 'OpenRGB.exe'], { windowsHide: true }, (e) => {
          log(e ? `apex guard: could not stop OpenRGB: ${e.message.trim()}` : 'apex guard: OpenRGB server stopped');
          r();
        });
      }),
    });
  } else {
    log('apex guard: game closed, restarting OpenRGB and resuming');
    G.leave({ startSidecar, allowRelaunch: () => { launchedOpenRgb = false; }, connect: connectOpenRgb });
  }
  push();
}

// ---------- conflicting RGB apps (like SignalRGB's ConflictMitigator) ----------
const declined = new Set(); // names left running after "Continue" this session
let lastProcs = [];
let firstCheckDone;
const firstCheck = new Promise((r) => { firstCheckDone = r; });
function notify(body) {
  log(`conflicts: ${body}`);
  if (!Notification.isSupported()) return log('conflicts: notifications not supported');
  const n = new Notification({ title: 'KelvinRGB', body, silent: true }); // no Windows chime: the row turning green is the feedback
  n.on('failed', (_e, err) => log(`conflicts: toast failed: ${err}`));
  n.show();
}
// Shows conflicting apps in the window (red = running, green = closed). Hardware waits for "Continue" at startup.
function handleConflicts(tasklistCsv) {
  lastProcs = C.parse(tasklistCsv);
  const fa = C.fanApps(lastProcs);
  if (JSON.stringify(fa) !== JSON.stringify(state.fanApps)) { state.fanApps = fa; log(`fans: ${fa.length ? fa.map((a) => a.label).join(', ') + ' running' : 'no other fan app'}`); push(); }
  if (state.conflicts) {
    const running = new Set(lastProcs.map((p) => p.name.toLowerCase()));
    let changed = false;
    for (const c of state.conflicts) {
      const r = running.has(c.name.toLowerCase());
      if (r !== c.running) { c.running = r; changed = true; }
    }
    if (changed) push();
    return;
  }
  if (settings.closeConflicts === false) return firstCheckDone();
  const names = [...new Set([...C.toClose(lastProcs).map((p) => p.name), ...C.toWarn(lastProcs)])].filter((n) => !declined.has(n.toLowerCase()) && !settings.keepApps.includes(n.toLowerCase()));
  if (!names.length) return firstCheckDone();
  const devs = state.devices.map((d) => d.name);
  state.conflicts = names.map((n) => ({ name: n, label: C.label(n), note: C.WARN[n] || n, holds: C.holdsText(n, devs), closable: C.closable(n), service: !!C.service(n), running: true }));
  if (!win || !win.isVisible()) showWindow(); // the prompt needs a visible window (hidden ones get no state)
  push();
}
function stopConflictService(name) {
  const svc = C.service(name);
  execFile(SYS('sc.exe'), ['stop', svc], { windowsHide: true }, (err, stdout) => {
    if (err && !/1062/.test(stdout)) { // 1062 = already stopped
      log(`conflicts: sc stop ${svc} failed: ${stdout.trim() || err.message}`);
      const c = state.conflicts?.find((x) => x.name === name);
      if (c) { c.note = 'Could not stop the service. KelvinRGB needs to run as admin.'; c.service = false; push(); }
    } else { notify(`KelvinRGB stopped ${svc} until the next restart.`); rescanSoon(); }
    setTimeout(checkGuard, 1500); // the service process takes a moment to exit
  });
}
function closeConflict(name) {
  if (state.guard) return;
  if (C.service(name)) return stopConflictService(name);
  if (!C.closable(name)) return; // only the known list, never SignalRGB / OpenRGB / services
  const pids = lastProcs.filter((p) => p.name.toLowerCase() === name.toLowerCase()).map((p) => String(p.pid));
  if (!pids.length) return checkGuard();
  execFile(SYS('taskkill.exe'), ['/F', '/T', ...pids.flatMap((p) => ['/PID', p])], { windowsHide: true }, (err, stdout, stderr) => {
    if (err && !/SUCCESS/i.test(stdout)) log(`conflicts: taskkill ${name} failed: ${(stderr || err.message).trim()}`);
    else { notify(C.message([name])); rescanSoon(); }
    checkGuard(); // re-read the process list now so the row turns green without waiting for the poll
  });
}
// An app just let go of its devices: ask OpenRGB to detect again so they show up (#23). Before the first connect,
// connectOpenRgb does it once connected.
let rescanWanted = false;
function rescanSoon() {
  rescanWanted = true;
  setTimeout(() => { if (client && rescanWanted) { rescanWanted = false; log('rescan: an app let go of its devices'); client.requestRescan(); } }, 2000);
}
function finishConflicts() {
  if (!state.conflicts) return;
  const left = state.conflicts.filter((c) => c.running).map((c) => c.name);
  left.forEach((n) => declined.add(n.toLowerCase()));
  // Remember the choice, or the prompt blocks the lights again on every boot while these apps run.
  const keep = [...new Set([...settings.keepApps, ...left.map((n) => n.toLowerCase())])];
  if (keep.length !== settings.keepApps.length) { settings.keepApps = keep; save(); }
  if (left.length) log(`conflicts: left running ${left.join(', ')}`);
  state.conflicts = null;
  push();
  firstCheckDone();
}

// ---------- IPC ----------
// Main runs elevated, so every message is checked: it must come from our own page, and its data goes through lib/validate.
const PAGE = S.pageUrl(path.join(__dirname, 'renderer', 'index.html'));
const ours = (e) => !!win && e.sender === win.webContents && (e.senderFrame?.url || '').split('#')[0].toLowerCase() === PAGE;
const on = (ch, fn) => ipcMain.on(ch, (e, ...a) => { if (ours(e)) fn(...a); else log(`ipc: dropped ${ch}`); });
const hasDevice = (k) => state.devices.some((d) => d.key === k);
const hasFan = (id) => state.controls.some((c) => c.id === id);
ipcMain.handle('get', (e) => (ours(e) ? { settings, state, floor: FLOOR, smart: Smart.CURVES } : null));
// Copy screenshot (#27): the window runs as admin, so screenshot tools that don't get no hotkeys while it has focus.
// This copies the page to the clipboard instead, on the solid background (the glass would paste as see-through).
ipcMain.handle('shot', async (e) => {
  if (!ours(e) || !win) return false;
  const img = await win.webContents.capturePage();
  const { width, height } = img.getSize(), px = img.toBitmap(); // BGRA, premultiplied alpha
  for (let i = 0; i < px.length; i += 4) { const k = 1 - px[i + 3] / 255; px[i] += 0x0c * k; px[i + 1] += 0x0b * k; px[i + 2] += 0x0a * k; px[i + 3] = 255; }
  const png = nativeImage.createFromBitmap(px, { width, height }).toPNG();
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
  log(`screenshot copied (${width}x${height})`);
  return true;
});
on('lighting', (patch) => { const p = V.lighting(patch); if (!p) return; Object.assign(settings.lighting, p); save(); startRender(); updateTray(); });
on('device', (key, patch) => {
  const p = V.device(patch); if (!p || !hasDevice(key)) return;
  const cur = settings.devices[key] || {};
  if (p.zones) { p.zones = { ...cur.zones, ...p.zones }; for (const z in p.zones) if (!p.zones[z]) delete p.zones[z]; }
  settings.devices[key] = { ...cur, ...p }; save(); render();
});
// Arrange (#27): move one device in the case view, or null to put it back where KelvinRGB guessed; '*' resets all.
on('layout', (key, spot) => {
  if (key === '*') settings.layout = {};
  else if (!hasDevice(key)) return;
  else if (spot === null) delete settings.layout[key];
  else { const p = V.spot(spot); if (!p) return; settings.layout[key] = p; }
  state.layout = Lay.place(state.devices, settings.layout);
  save(); push();
});
on('leds', (v) => { ledsWanted = v === true; startRender(); });
function applyTheme(t) {
  Object.assign(settings.lighting, t.lighting);
  for (const d of state.devices) { // zones: the theme's, or none, so an old override doesn't linger
    const cur = settings.devices[d.key];
    if (t.zones[d.key]) settings.devices[d.key] = { ...cur, zones: { ...t.zones[d.key] } };
    else if (cur?.zones) { const { zones: _, ...rest } = cur; settings.devices[d.key] = rest; }
  }
}
// Themes (#27): save the current look under a name, apply one, or delete one.
on('theme', (op, arg) => {
  const list = settings.themes;
  if (op !== 'save' && !(Number.isInteger(arg) && arg >= 0 && arg < list.length)) return;
  if (op === 'save') {
    const zones = {};
    for (const d of state.devices) { const z = settings.devices[d.key]?.zones; if (z && Object.keys(z).length) zones[d.key] = z; }
    const { effect, color, speed, palette } = settings.lighting;
    const t = V.theme({ name: arg, lighting: { effect, color, speed, palette }, zones });
    if (!t) return;
    const i = list.findIndex((x) => x.name.toLowerCase() === t.name.toLowerCase());
    if (i >= 0) list[i] = t; else if (list.length < 24) list.push(t); else return;
  } else if (op === 'apply') {
    applyTheme(list[arg]); startRender(); updateTray();
  } else if (op === 'delete') list.splice(arg, 1);
  else return;
  save(); win.webContents.send('settings', settings);
});
on('identify', (key) => { if (hasDevice(key)) { identify.set(key, Date.now() + 2000); startRender(); } });
on('fan', (id, cfg) => { const f = V.fan(cfg, FLOOR); if (f && hasFan(id)) { settings.fans[id] = f; save(); driveFans(); } });
on('closeConflicts', (v) => { settings.closeConflicts = v === true; settings.keepApps = []; save(); declined.clear(); log(`conflicts: check ${settings.closeConflicts ? 'on' : 'off'}`); });
on('conflictClose', (name) => { if (state.conflicts?.some((c) => c.name === name)) closeConflict(name); });
on('conflictDone', finishConflicts);
on('rescan', () => { if (client) { client.requestRescan(); setTimeout(() => loadDevices().catch((e) => log(e.message)), 3000); } });
on('glass', (v) => { settings.glass = v === true; save(); applyGlass(); });
on('splash', (v) => { settings.splash = v === true; save(); });
on('openLog', () => shell.openPath(logFile)); // fixed path, nothing taken from the renderer
// Settings backup: the user picks the file in a system dialog; an import goes through the same gates as settings.json.
on('backup', async (a) => {
  const filters = [{ name: 'KelvinRGB settings', extensions: ['json'] }];
  try {
    if (a === 'export') {
      const r = await dialog.showSaveDialog(win, { defaultPath: 'KelvinRGB settings.json', filters });
      if (!r.canceled && r.filePath) { S.writeAtomic(r.filePath, JSON.stringify(settings, null, 2)); log(`backup: saved ${r.filePath}`); }
    } else if (a === 'import') {
      const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters });
      if (r.canceled || !r.filePaths[0]) return;
      settings = S.parseBackup(fs.readFileSync(r.filePaths[0], 'utf8'), (raw) => V.settings(raw, DEFAULTS, FLOOR));
      save(); startRender(); driveFans(); applyGlass();
      if (win && !win.isDestroyed()) win.webContents.send('settings', settings);
      updateTray(true);
      log(`backup: loaded ${r.filePaths[0]}`);
    }
  } catch (e) { log(`backup: ${e.message}`); dialog.showErrorBox('KelvinRGB', `Could not load the backup: ${e.message}`); }
});
on('quit', () => app.quit());
on('autostart', (v) => setAutostart(v === true));
on('update', (a) => { if (a === 'check') updater.check(true); else if (a === 'install') updater.install(); else if (a === 'releases') shell.openExternal(U.RELEASES); else if (a === 'openrgb') shell.openExternal('https://openrgb.org'); });
on('setupSeen', () => { settings.setupSeen = true; save(); });
on('drivers', (a) => {
  if (a === 'check') return checkDrivers();
  if (a === 'openrgb-page') return shell.openExternal(D.OPENRGB.page);
  if (a === 'pawnio-page') return shell.openExternal('https://github.com/namazso/PawnIO.Setup/releases');
  if (state.guard || driversBusy) return; // nothing installs while Apex or EAC runs
  if (a === 'openrgb') return installOpenRgb();
  if (a === 'pawnio') return installPawnio();
  const row = state.drivers.windows.find((w) => w.id === a);
  if (row) shell.openExternal(row.url); // catalog URLs only, never one from the renderer
});
on('setup', (a) => {
  if (state.guard || setupBusy) return; // nothing installs while Apex or EAC runs
  if (a === 'recheck') return checkSetup();
  if (a === 'openrgb') return installOpenRgb();
  if (a === 'pawnio') installPawnio();
});
function installPawnio() {
  if (state.guard || setupBusy || driversBusy) return;
  if (!fs.existsSync(PAWNIO_SETUP)) return shell.openExternal('https://pawnio.eu');
  setupBusy = 'pawnio'; checkSetup();
  execFile(PAWNIO_SETUP, ['-install'], (e) => {
    log(e ? `setup: PawnIO installer: ${e.message.trim()}` : 'setup: PawnIO installer finished');
    setupBusy = '';
    checkSetup(() => { if (pawnio) stopSidecar().then(startSidecar); }); // the sidecar only finds fan headers once the driver runs
    if (state.drivers.at) checkDrivers();
  });
}
state.version = app.getVersion();

// ---------- setup ----------
// The bundled PawnIO installer sits under resources/, admin-owned, like the sidecar. Without it, Install opens the download page.
const PAWNIO_SETUP = path.join(app.isPackaged ? process.resourcesPath : __dirname, 'setup', 'PawnIO_setup.exe');
let pawnio = false, setupBusy = '';
function checkSetup(then) {
  execFile(SYS('sc.exe'), ['query', 'PawnIO'], { windowsHide: true }, (e, out) => {
    pawnio = !e && /RUNNING/.test(out);
    state.setup = { openrgb: !!findOpenRgb(), pawnio, busy: setupBusy, bundled: fs.existsSync(PAWNIO_SETUP) };
    push();
    if (then) then();
  });
}
checkSetup();

// ---------- drivers page ----------
// One PowerShell call: every signed driver, devices with no driver (code 28) and the Uninstall entries. Takes a few
// seconds, so it runs when the Drivers page opens and on Check now, never on the tick. LHM's path comes in by env.
const DRIVER_QUERY = [
  "$ErrorActionPreference='SilentlyContinue'",
  "$d=@(Get-CimInstance Win32_PnPSignedDriver | ?{$_.DeviceID} | %{@{id=$_.DeviceID;name=$_.DeviceName;cls=[string]$_.DeviceClass;prov=[string]$_.DriverProviderName;ver=[string]$_.DriverVersion;err=0}})",
  "$d+=@(Get-CimInstance Win32_PnPEntity -Filter 'ConfigManagerErrorCode=28' | %{@{id=$_.DeviceID;name=$_.Name;cls=[string]$_.PNPClass;prov='';ver='';err=28}})",
  "$p=@(Get-ItemProperty 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | ?{$_.DisplayName} | %{@{name=[string]$_.DisplayName;ver=[string]$_.DisplayVersion}})",
  "@{devices=$d;packages=$p;lhm=[string](Get-Item -LiteralPath $env:KRGB_LHM).VersionInfo.FileVersion} | ConvertTo-Json -Depth 3 -Compress",
].join(';');
const PAWNIO_V = '2.2.0'; // the bundled installer, pinned in scripts/fetch-pawnio.js
let driversBusy = '';
state.drivers = { checking: false, at: 0, windows: [], openrgb: {}, pawnio: {}, lhm: '', busy: '', msg: '' };
async function latestTag(url) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'KelvinRGB', Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    return r.ok ? String((await r.json()).tag_name || '') : '';
  } catch { return ''; }
}
// installed, latest, and what KelvinRGB can do about it: install (missing), update (older), page (newer than our pin).
function drv(installed, latest, pinned) {
  const older = !!installed && !!latest && D.cmp(latest, installed) > 0;
  const beyond = !!latest && (!pinned || D.cmp(latest, pinned) > 0);
  return { installed, latest, pinned, tone: D.tone({ installed, latest }), act: !installed ? (pinned && !beyond ? 'install' : 'page') : older ? (beyond ? 'page' : 'update') : '' };
}
// Driver updates Windows Update offers for this PC: the one official "latest" for makers' drivers. About 15 s.
// Resolves null when the search fails, so rows say "not checked" instead of a false green.
const WU_QUERY = "$r=(New-Object -ComObject Microsoft.Update.Session).CreateUpdateSearcher().Search(\"IsInstalled=0 and Type='Driver'\"); ConvertTo-Json -Compress -InputObject @($r.Updates | %{@{provider=[string]$_.DriverProvider;model=[string]$_.DriverModel;title=[string]$_.Title}})";
function wuDrivers() {
  return new Promise((res) => execFile(SYS('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', WU_QUERY], { windowsHide: true, timeout: 90000 }, (e, out) => {
    if (e) { log(`drivers: Windows Update search failed: ${e.message.trim()}`); return res(null); }
    try { const j = JSON.parse(out || '[]'); res(Array.isArray(j) ? j : [j]); } catch { res(null); }
  }));
}
function checkDrivers() {
  if (state.drivers.checking) return;
  state.drivers = { ...state.drivers, checking: true, msg: driversBusy ? state.drivers.msg : '' }; push();
  updater.check(true);
  const env = { ...process.env, KRGB_LHM: path.join(path.dirname(SIDECAR), 'lib', 'LibreHardwareMonitorLib.dll') };
  execFile(SYS('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', DRIVER_QUERY], { windowsHide: true, env, maxBuffer: 32 * 1024 * 1024, timeout: 60000 }, async (e, out) => {
    let raw = { devices: [], packages: [] };
    if (e) log(`drivers: query failed: ${e.message.trim()}`);
    else try { raw = JSON.parse(out); } catch (x) { log(`drivers: ${x.message}`); }
    const [orgb, pawn, wu] = await Promise.all([latestTag(D.OPENRGB.api), latestTag('https://api.github.com/repos/namazso/PawnIO.Setup/releases/latest'), wuDrivers()]);
    state.drivers = {
      ...state.drivers, checking: false, at: Date.now(), windows: D.windowsRows(raw, wu), lhm: raw.lhm || '',
      openrgb: drv(D.pkgVer(raw, /^OpenRGB$/i), orgb, D.OPENRGB.v),
      pawnio: drv(D.pkgVer(raw, /^PawnIO$/i), pawn, fs.existsSync(PAWNIO_SETUP) ? PAWNIO_V : ''),
    };
    push();
  });
}
// OpenRGB from its pinned MSI. The server holds OpenRGB.exe, so it stops first; the connect loop starts the new one.
async function installOpenRgb() {
  if (state.guard || driversBusy || setupBusy) return;
  const o = state.drivers.openrgb;
  if (o.latest && D.cmp(o.latest, D.OPENRGB.v) > 0) return shell.openExternal(D.OPENRGB.page); // newer than we can verify
  if (o.installed && D.cmp(o.installed, D.OPENRGB.v) >= 0) return; // never downgrade
  driversBusy = 'openrgb'; state.drivers = { ...state.drivers, busy: 'openrgb', msg: '' }; push();
  try {
    await D.installPinned(D.OPENRGB, (file) => new Promise((res, rej) => {
      execFile(SYS('msiexec.exe'), ['/i', file, '/qn', '/norestart'], { windowsHide: true }, (e) => (!e || e.code === 3010 || e.code === 1641 ? res() : rej(new Error(`installer exit ${e.code}`))));
    }), {
      fetch, guard: () => !!state.guard, log,
      tempDir: path.join(process.env.SystemRoot || 'C:\\Windows', 'Temp'), // admin-owned
      write: (f, b) => fs.writeFileSync(f, b, { flag: 'wx' }),
      remove: (f) => fs.unlinkSync(f),
      before: () => new Promise((r) => {
        clearInterval(renderTimer);
        state.openrgb = { ok: false, msg: 'updating openrgb' }; push();
        if (client) { client.removeAllListeners('disconnect'); client.disconnect(); client = null; }
        execFile(SYS('taskkill.exe'), ['/F', '/T', '/IM', 'OpenRGB.exe'], { windowsHide: true }, () => r());
      }),
      after: async () => { launchedOpenRgb = false; },
    });
    log(`drivers: OpenRGB ${D.OPENRGB.v} installed, installer deleted`);
  } catch (e) {
    log(`drivers: OpenRGB install: ${e.message}`);
    state.drivers = { ...state.drivers, msg: `OpenRGB: ${e.message}` };
  }
  driversBusy = ''; state.drivers = { ...state.drivers, busy: '' };
  checkSetup(); checkDrivers();
}

// ---------- updates ----------
const updater = U.create({
  version: app.getVersion(), log, packaged: app.isPackaged,
  onChange: () => { state.update = { ...updater.view(), kind: updater.state.kind, v: updater.state.v }; push(); updateTray(true); },
  beforeInstall: async () => { quitting = true; await restLights(); await stopSidecar(); },
  spawn: (file, args) => spawn(file, args, { detached: true, stdio: 'ignore' }).unref(),
  quit: () => app.quit(),
});
state.update = { ...updater.view(), kind: 'idle' };
if (app.isPackaged) U.sweep(path.join(process.env.SystemRoot || 'C:\\Windows', 'Temp')); // installers left from the last update
function updateItem() { const v = updater.view(); return { label: v.text, enabled: !!v.action, click: () => (v.action === 'install' ? updater.install() : updater.check(true)) }; }

// ---------- start with Windows ----------
// A scheduled task at logon with highest privileges, so there is no admin prompt every login.
// Installed build only: an elevated task must never point at an exe in a user-writable folder (dev runs from Documents).
const TASK = 'KelvinRGB';
const autostartSupported = () => app.isPackaged && process.execPath.toLowerCase().startsWith((process.env.ProgramFiles || 'C:\\Program Files').toLowerCase() + '\\');
function readAutostart() {
  state.autostart = { supported: autostartSupported(), on: false };
  if (!state.autostart.supported) return;
  execFile(SYS('schtasks.exe'), ['/Query', '/TN', TASK], { windowsHide: true }, (err) => { state.autostart.on = !err; push(); updateTray(true); });
}
function setAutostart(on) {
  if (!autostartSupported()) return;
  const args = on ? ['/Create', '/TN', TASK, '/TR', `"${process.execPath}" --hidden`, '/SC', 'ONLOGON', '/RL', 'HIGHEST', '/F'] : ['/Delete', '/TN', TASK, '/F'];
  execFile(SYS('schtasks.exe'), args, { windowsHide: true }, (err, _out, se) => {
    if (err) log(`autostart: ${(se || err.message).trim()}`); else log(`autostart: ${on ? 'on' : 'off'}`);
    readAutostart();
  });
}
function applyGlass() { if (win && process.platform === 'win32') win.setBackgroundMaterial(settings.glass ? 'acrylic' : 'none'); }

// ---------- tray helper: status at a glance, click opens the app, right click for quick settings ----------
const ICON = path.join(__dirname, 'renderer', 'icon.png');
const ICO = path.join(__dirname, 'renderer', 'icon.ico');
let tray = null;
let trayKey = '', trayStatus = '', trayAt = 0;
const EFFECT_NAMES = { static: 'Static', breathing: 'Breathing', spectrum: 'Spectrum', wave: 'Wave', cycle: 'Colour cycle', sweep: 'Sweep', temp: 'Temperature', off: 'Off' };
function showWindow() {
  clearTimeout(sleepTimer);
  if (!win) { createWindow(); win.once('ready-to-show', showWindow); return; } // the page was let go in the tray
  if (splash) return endSplash();
  win.setSkipTaskbar(false); if (win.isMinimized()) win.restore(); win.show(); win.focus(); push();
}
function hideWindow() { if (win) { win.hide(); win.setSkipTaskbar(true); sleepSoon(); } }
// In the tray the window is closed after a minute, so its page stops using memory (#27). Lights, fans and the
// tray keep running in this process; opening KelvinRGB builds the page again.
let sleepTimer;
function sleepSoon() {
  clearTimeout(sleepTimer);
  sleepTimer = setTimeout(() => {
    if (!win || win.isVisible() || quitting || splash || state.conflicts) return;
    log('tray: window closed to save memory');
    const w = win; win = null; ledsWanted = false;
    w.destroy();
  }, 60000);
}
function temp(re, hwRe) {
  for (const h of state.hw) if (hwRe.test(h.type)) { const s = h.sensors.find((x) => x.type === 'Temperature' && re.test(x.name)) || h.sensors.find((x) => x.type === 'Temperature'); if (s) return Math.round(s.value); }
  return null;
}
// Changes the app makes from the tray are sent to the window so its copy of settings stays in step.
function trayChange(fn) { fn(); save(); if (win && !win.isDestroyed()) win.webContents.send('settings', settings); updateTray(true); }
const lightsOn = (v) => { if (!state.guard) trayChange(() => { settings.lighting.on = v; startRender(); }); };
// A middle click on the tray icon turns the lights on or off. It is also how JG Shell's card reaches this app, because a tray click
// crosses from a normal program to this elevated one with no UAC prompt. The card first writes what it wants ("on", "off" or a
// theme's name) to ~/.desk/kelvin-look; a note older than 3 s is ignored. Only read, and only matched against known names.
const LOOK = path.join(app.getPath('home'), '.desk', 'kelvin-look');
function middleClick() {
  let want = null;
  try { const s = fs.statSync(LOOK); if (s.isFile() && s.size < 200 && Math.abs(Date.now() - s.mtimeMs) < 3000) want = V.look(fs.readFileSync(LOOK, 'utf8'), settings.themes); } catch {} // no note: a plain click
  if (!want) return lightsOn(!settings.lighting.on);
  // While Apex runs the ask is only saved: nothing paints until the reconnect after the game, which uses these settings (Zleep's wake).
  trayChange(() => {
    const L = settings.lighting; L.on = want.on;
    if (want.theme) applyTheme(want.theme); else if (want.on && L.effect === 'off') L.effect = 'static'; // "on" must light something
    if (!state.guard) startRender();
  });
}
function updateTray(force) {
  if (!tray) return;
  const L = settings.lighting, cpu = temp(/Tctl|Package|Tdie/, /^Cpu$/), gpu = temp(/GPU Core|Edge/, /^Gpu/);
  const lights = state.guard ? 'paused for Apex' : L.on ? EFFECT_NAMES[L.effect] : 'off';
  const temps = [cpu != null && `CPU ${cpu} °C`, gpu != null && `GPU ${gpu} °C`].filter(Boolean).join(' · ') || 'sensors starting';
  const status = JSON.stringify([lights, state.openrgb.msg, state.sensors.msg, state.guard, settings.glass, settings.closeConflicts, L.effect, L.on]);
  tray.setToolTip(`KelvinRGB\nLights ${lights}\n${temps}`.slice(0, 127)); // cheap, every tick
  // Rebuilding the menu is not: only when status or settings change, temps at most every 10 s.
  if (!force && status === trayStatus && (temps === trayKey || Date.now() - trayAt < 10000)) return;
  trayKey = temps; trayStatus = status; trayAt = Date.now();
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Lights ${lights}`, enabled: false },
    { label: temps, enabled: false },
    { label: `OpenRGB ${state.openrgb.ok ? 'connected' : state.openrgb.msg} · Sensors ${state.sensors.ok ? 'live' : state.sensors.msg}`, enabled: false },
    { type: 'separator' },
    { label: 'Open KelvinRGB', click: showWindow },
    { type: 'separator' },
    { label: 'Lights on', type: 'checkbox', checked: L.on, enabled: !state.guard, click: (m) => lightsOn(m.checked) },
    { label: 'Effect', enabled: !state.guard, submenu: Object.entries(EFFECT_NAMES).map(([k, n]) => ({ label: n, type: 'radio', checked: L.effect === k, click: () => trayChange(() => { L.effect = k; startRender(); }) })) },
    { label: state.autostart?.supported ? 'Start with Windows' : 'Start with Windows (installed app only)', type: 'checkbox', checked: !!state.autostart?.on, enabled: !!state.autostart?.supported, click: (m) => setAutostart(m.checked) },
    { label: 'Glass background', type: 'checkbox', checked: settings.glass !== false, click: (m) => trayChange(() => { settings.glass = m.checked; applyGlass(); }) },
    { label: 'Conflict check', type: 'checkbox', checked: settings.closeConflicts !== false, click: (m) => trayChange(() => { settings.closeConflicts = m.checked; settings.keepApps = []; declined.clear(); }) },
    { type: 'separator' },
    updateItem(),
    { label: 'Releases on GitHub', click: () => shell.openExternal(U.RELEASES) },
    { type: 'separator' },
    { label: 'Quit KelvinRGB', click: () => app.quit() },
  ]));
}

// ---------- splash (D: logo ring + steps) ----------
// A small glass tile centred where the window will open. The logo's own ring fills as start-up steps finish
// (Game check: Apex or EAC, OpenRGB, lighting), each row ticks off with its time, then the tile fades and the window shows.
// The ~10 s sensors scan is not on the splash: it fills in inside the window (PERF-2, under 3 s to the window).
const SPLASH_W = 340, SPLASH_H = 440;
let splash = null, splashStep = 0, splashAt = 0, splashEnding = false, splashTicking = false;
const splashDone = new Map(); // point (1..4) -> when it finished
const SPLASH_POINTS = ['game check', 'openrgb', 'lighting'];
function openSplash() {
  const b = win.getBounds();
  splash = new BrowserWindow({
    x: Math.round(b.x + (b.width - SPLASH_W) / 2), y: Math.round(b.y + (b.height - SPLASH_H) / 2), width: SPLASH_W, height: SPLASH_H, transparent: true, frame: false, resizable: false, movable: false, skipTaskbar: true, alwaysOnTop: true,
    focusable: false, hasShadow: false, show: false, backgroundColor: '#00000000',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  splash.setIgnoreMouseEvents(true);
  splash.webContents.on('will-navigate', (e) => e.preventDefault());
  splash.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  splash.loadFile(path.join(__dirname, 'renderer', 'splash.html'));
  splash.once('ready-to-show', () => splash && splash.showInactive());
  splashAt = Date.now();
  // The window comes up invisible and click-through behind the splash, so its acrylic backdrop has settled by the time it
  // fades in: shown cold, its first frames are a grey plate (screen recording 2026-11-25).
  win.once('ready-to-show', () => { if (!splash || win.isVisible()) return; win.setOpacity(0); win.setIgnoreMouseEvents(true); win.setSkipTaskbar(true); win.showInactive(); });
  setTimeout(endSplash, 15000); // a point that never finishes (no OpenRGB, no admin) shows as skipped
}
// Fades the primed window in (0.3 s) while the splash fades out above it.
function revealWindow() {
  if (!win || win.isDestroyed()) return;
  win.setIgnoreMouseEvents(false);
  if (win.getOpacity() >= 1) return;
  let o = 0;
  const t = setInterval(() => { o = Math.min(1, o + 0.1); if (!win || win.isDestroyed()) return clearInterval(t); win.setOpacity(o); if (o >= 1) clearInterval(t); }, 30);
}
function stepSplash(i) {
  if (!splash || splashEnding || splashDone.has(i)) return;
  splashDone.set(i, Date.now());
  log(`splash: ${SPLASH_POINTS[i - 1]} done at ${((Date.now() - splashAt) / 1000).toFixed(1)}s`);
  advanceSplash();
}
// Points tick strictly in order, one at a time so each is seen. One that finished early waits for the ones before it
// (rare). The window opens after the last one, lighting.
function advanceSplash() {
  if (splashTicking || !splash || splashEnding || !splashDone.has(splashStep + 1)) return;
  splashTicking = true;
  const i = ++splashStep, secs = (Math.max(0, splashDone.get(i) - (splashDone.get(i - 1) ?? splashAt)) / 1000).toFixed(1);
  splash.webContents.executeJavaScript(`step(${i}, ${JSON.stringify(secs)})`).catch(() => {});
  setTimeout(() => { splashTicking = false; if (splashStep >= SPLASH_POINTS.length) endSplash(); else advanceSplash(); }, 300);
}
function endSplash() {
  if (!splash || splashEnding) return;
  splashEnding = true;
  log(`splash: closing at ${((Date.now() - splashAt) / 1000).toFixed(1)}s, ${splashStep} of ${SPLASH_POINTS.length} points ticked`);
  const wait = Math.max(0, 1600 - (Date.now() - splashAt)); // long enough to read the steps, not a flicker
  setTimeout(() => {
    // points after splashStep show as skipped, except ones that finished behind one that never did (sensors behind a dead OpenRGB)
    const late = [...splashDone.keys()].filter((i) => i > splashStep).map((i) => [i, ((splashDone.get(i) - splashAt) / 1000).toFixed(1)]);
    splash.webContents.executeJavaScript(`done(${splashStep}, ${JSON.stringify(late)})`).catch(() => {});
    // The window opens as the tile starts to fade (splash.js done(): at once, or after 1.2 s with skipped points), under the
    // splash, which stays on top (alwaysOnTop, never focused) until its 0.38 s fade is over (PERF-2).
    setTimeout(() => { const s = splash; splash = null; revealWindow(); showWindow(); log(`start: window shown ${process.uptime().toFixed(1)}s after launch`); setTimeout(() => s.destroy(), 450); }, splashStep >= SPLASH_POINTS.length ? 0 : 1200);
  }, wait);
}

// ---------- app ----------
// One app id in dev and installed, so Windows shows KelvinRGB's icon in the taskbar, never Electron's.
app.setAppUserModelId('com.juliangigola.kelvinrgb');
// The main window. Built at start, and again when the tray opens it after sleepSoon() let it go.
function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 880, minWidth: 900, minHeight: 600, autoHideMenuBar: true, title: 'KelvinRGB',
    icon: ICO, show: false,
    // Dark title bar (#27, option A): the page draws the bar, Windows keeps the buttons and snap layouts.
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: '#9aa0a6', height: 34 },
    backgroundColor: '#00000000', backgroundMaterial: settings.glass ? 'acrylic' : 'none', // transparent so acrylic shows through
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false, spellcheck: false,
      // Screenshot mode runs behind other windows, where Chromium would otherwise stop painting.
      backgroundThrottling: !(DEV && process.env.RGB_SHOT),
    },
  });
  // The window only ever shows our own file: no navigation, no popups.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('will-redirect', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Taskbar icon and id for this window (dev runs as electron.exe, which would otherwise lend its own icon).
  if (process.platform === 'win32') win.setAppDetails({ appId: 'com.juliangigola.kelvinrgb', appIconPath: ICO, appIconIndex: 0 });
  // Close and minimize hide to the tray. Quit from the tray menu or Settings.
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); hideWindow(); } });
  win.on('minimize', (e) => { e.preventDefault(); hideWindow(); });
}
app.whenReady().then(() => {
  // Deny anything a page could ask for (camera, mic, clipboard reads, ...).
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  createWindow();
  // Hidden start (logon task) shows nothing; otherwise the splash, or the window straight away.
  if (!process.argv.includes('--hidden')) { if (settings.splash !== false) openSplash(); else win.once('ready-to-show', showWindow); } else sleepSoon();
  firstCheck.then(() => stepSplash(1));
  tray = new Tray(ICO);
  tray.on('click', showWindow);
  tray.on('middle-click', middleClick);
  readAutostart();
  updateTray(true);
  // A second launch shows the window; the installer's `KelvinRGB.exe --quit` closes this copy cleanly before an update.
  app.on('second-instance', (_e, argv) => (argv.includes('--quit') ? app.quit() : showWindow()));
  // Dev aid: RGB_SHOT=<folder> writes fans.txt and a screenshot of each page, starting at 10 s.
  if (DEV && process.env.RGB_SHOT) setTimeout(async () => {
    for (const p of ['home', 'lighting', 'drivers', 'fans', 'system', 'settings']) {
      await win.webContents.executeJavaScript(`go(${JSON.stringify(p)})`);
      await new Promise((r) => setTimeout(r, 1500));
      fs.writeFileSync(path.join(process.env.RGB_SHOT, `${p}.png`), (await win.webContents.capturePage()).toPNG());
    }
    // after the screenshots, so the sidecar has ticked at least once
    const rpm = (c) => (state.hw.find((h) => h.name === c.hw)?.sensors.find((s) => s.type === 'Fan' && s.index === c.index) || {}).value;
    fs.writeFileSync(path.join(process.env.RGB_SHOT, 'fans.txt'), state.controls.map((c) => `${c.name}: ${Math.round(rpm(c) ?? -1)} rpm, ${c.value}%, ours ${c.ours}, cfg ${JSON.stringify(settings.fans[c.id] || null)}`).join('\n'));
  }, 10000);
  // Sleep: fans to the BIOS first. Wake: a fresh sidecar, since the fan chip, the GPU and the USB hub were reset under the old one.
  powerMonitor.on('suspend', () => { log('sleep: fans back to the BIOS'); asleep = true; send({ cmd: 'autoAll' }); });
  powerMonitor.on('resume', () => { log('wake: restarting the sensor service'); asleep = false; smartState.clear(); stopSidecar().then(startSidecar); });
  checkGuard();
  setInterval(checkGuard, 4000);
  // Give the guard its first look before touching any device.
  setTimeout(() => firstCheck.then(() => { started = true; startSidecar(); connectOpenRgb(); setInterval(connectOpenRgb, 3000); }), 1500);
  // Quiet update check a little after start, then every 6 hours. Nothing shows unless one is available.
  setTimeout(() => updater.check(false), 20000);
  setInterval(() => updater.check(false), 6 * 3600e3);
});

// Stop the effect on a resting frame (the chosen colour, static; black if lights are off), then let go of OpenRGB (#25).
async function restLights() {
  clearInterval(renderTimer);
  identify.clear();
  if (!client) return;
  try { render('static'); } catch (e) { log(`rest: ${e.message}`); }
  await new Promise((r) => setTimeout(r, 150)); // let the server apply it before the socket closes
  try { client.removeAllListeners('disconnect'); client.disconnect(); } catch {}
  client = null;
}

let quitting = false;
app.on('before-quit', async (e) => {
  if (quitting) return;
  e.preventDefault();
  quitting = true;
  setTimeout(() => app.exit(0), 16000); // a stuck step must never leave a windowless copy running (#23); a hung sidecar takes 4 s plus up to 10 s of rescue
  await G.quit({
    flush: saver.flush,
    restLights, stopSidecar, log,
    ourOpenRgb: () => openRgbPid,
    // by PID and image name together, so a reused PID can never kill something else
    killOpenRgb: (pid) => new Promise((r) => execFile(SYS('taskkill.exe'), ['/F', '/T', '/FI', `PID eq ${pid}`, '/FI', 'IMAGENAME eq OpenRGB.exe'], { windowsHide: true }, () => r())),
  });
  app.exit(0);
});
app.on('window-all-closed', () => {}); // the tray keeps KelvinRGB running

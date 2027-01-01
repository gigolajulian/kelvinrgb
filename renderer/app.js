// Renderer: six screens built from strings, live values patched on every state push.
// Every hardware-derived string goes through esc(); main validates everything sent back.
let S;            // settings (local copy, sent back to main on change)
let ST;           // latest state from main
let FLOOR = 25;
let SMART = null; // Smart mode curves from lib/smart.js, sent by main
let page = 'home';
const history = new Map(); // sensor id -> last 60 values (1 min)
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const main = $('#page');

const EFFECTS = [['static', 'Static'], ['breathing', 'Breathing'], ['spectrum', 'Spectrum'], ['wave', 'Wave'], ['cycle', 'Colour cycle'], ['sweep', 'Sweep'], ['temp', 'Temperature'], ['off', 'Off']];
const TEMP_RANGE = [35, 85]; // lib/math.js maps these to the cool and warm colours
const SWATCHES = [['White', '#ffffff'], ['Red', '#c8323c'], ['Orange', '#ff6a1a'], ['Cobalt', '#2f5bff'], ['Teal', '#13a3a3'], ['Violet', '#8a5cff']];
const PRESETS = {
  Quiet: [[30, 25], [55, 30], [70, 50], [85, 80], [95, 100]],
  Balanced: [[30, 25], [50, 35], [65, 55], [80, 85], [90, 100]],
  Performance: [[30, 35], [45, 50], [60, 70], [75, 90], [85, 100]],
};
const TYPES = ['Board', 'RAM', 'Graphics', 'Cooler', 'Strip', 'Keyboard', 'Mouse', 'Mousemat', 'Headset', 'Stand', 'Pad', 'Light', 'Speaker', 'Virtual', 'Storage', 'Case', 'Mic', 'Accessory', 'Keypad', 'Laptop', 'Monitor'];
const typeLabel = (t) => TYPES[t] || 'Device';
const isWraith = (d) => d.name === 'AMD Wraith Prism';
const isWraithFan = (d, z) => isWraith(d) && /fan/i.test(z.name);

// ---------- sensor lookups ----------
function sensors() { return ST ? ST.hw.flatMap((h) => h.sensors.map((s) => ({ ...s, hwName: h.name, hwType: h.type }))) : []; }
function pick(hwType, type, nameRe) {
  // A 0 °C reading means the sensor isn't readable (no admin), not a cold CPU.
  const all = sensors().filter((s) => hwType.test(s.hwType) && s.type === type && !/virtual/i.test(s.hwName) && !(type === 'Temperature' && s.value <= 0));
  return all.find((s) => nameRe.test(s.name)) || all[0] || null;
}
const cpuTemp = () => pick(/^Cpu$/, 'Temperature', /Tctl|Package|Tdie/);
const gpuTemp = () => pick(/^Gpu/, 'Temperature', /GPU Core|Edge/);
const chipsetTemp = () => sensors().find((s) => /^(SuperIO|EmbeddedController)$/.test(s.hwType) && s.type === 'Temperature' && s.name === 'Chipset' && s.value > 0) || null;
const memLoad = () => pick(/^Memory$/, 'Load', /^Memory$/);
const memUsed = () => pick(/^Memory$/, 'Data', /Memory Used|Used Memory/);
const cpuLoad = () => pick(/^Cpu$/, 'Load', /CPU Total/);
const gpuLoad = () => pick(/^Gpu/, 'Load', /GPU Core/);
const gpuClock = () => pick(/^Gpu/, 'Clock', /GPU Core/);
const memAvail = () => pick(/^Memory$/, 'Data', /Memory Available|Available Memory/);
const cpuPower = () => pick(/^Cpu$/, 'Power', /Package/);
function cpuClock() { // average of the per-core clocks, MHz
  const c = sensors().filter((s) => /^Cpu$/.test(s.hwType) && s.type === 'Clock' && /^Core #\d+$/.test(s.name) && s.value > 0);
  return c.length ? c.reduce((a, s) => a + s.value, 0) / c.length : null;
}
// What the Drivers page flags, shared so Home and Drivers never disagree.
function driverSummary() {
  const V = ST.drivers, u = ST.update || {};
  const missing = (V.windows || []).filter((w) => w.tone === 'bad').length + (V.pawnio?.tone === 'bad' ? 1 : 0);
  const ups = [u.kind === 'available', V.openrgb?.tone === 'warn', V.pawnio?.tone === 'warn', ...(V.windows || []).map((w) => w.tone === 'warn')].filter(Boolean).length;
  const text = [missing && `${missing} driver${missing > 1 ? 's' : ''} missing`, ups && `${ups} update${ups > 1 ? 's' : ''}`].filter(Boolean).join(' · ');
  return { missing, ups, n: missing + ups, text, checking: !!V.checking || !V.at };
}
// No fans and nothing failed: what the Fans page waits for. Failures come from fanErr (errors.js).
function fanWait() {
  if (ST && ST.guard) return 'Fans are back on BIOS while Apex runs. They return when the game closes.';
  if (ST && ST.setup && ST.setup.busy === 'pawnio') return 'Installing the PawnIO driver.';
  if (reading() || (ST && ST.sensors.ok && !ST.hw.length)) return 'Reading sensors… Fans show up here when the hardware scan finishes, about 10 s after start.';
  return ST && ST.controls.length ? 'No fan header reports a spinning fan.' : 'Starting the sensor service.';
}
// main.js opens the window before the ~10 s sensors scan finishes (PERF-2): pages show a waiting state meanwhile.
const reading = () => !!ST && !ST.sensors.ok && ST.sensors.msg === 'reading sensors';
// An error from errors.js as a block: headline, meaning, one button, raw text behind Details. Short: only the two sentences, in a line.
const detHtml = (t) => (t ? `<details class="det"><summary>Details</summary><pre>${esc(t)}</pre></details>` : '');
const errHtml = (e) => `<p class="et">${esc(e.t)}</p><p class="ep">${esc(e.p)}</p>${e.btn ? `<button class="btn go" data-fix="${e.btn[1]}" ${ST.guard && /^(openrgb|pawnio)$/.test(e.btn[1]) ? 'disabled' : ''}>${esc(e.btn[0])}</button>` : ''}${detHtml(e.det)}`;
const lightWait = () => (ST.guard ? 'Lights are handed back while Apex runs. They return when the game closes.' : ST.openrgb.ok ? 'OpenRGB found no lights.' : ST.drivers.busy === 'openrgb' ? 'Installing OpenRGB.' : 'Waiting for OpenRGB.');
const errLine = (e) => `<span class="et">${esc(e.t)}</span> ${esc(e.p)}`;
// Redraw only when the content changes, so focus, clicks and an open Details survive state ticks.
const put = (sel, html) => { const el = $(sel); if (el.dataset.html !== html) { el.dataset.html = html; el.innerHTML = html; } };
const sensorById = (id) => sensors().find((s) => s.id === id) || null;
// Who drives this fan now (#26): another fan app, KelvinRGB, the hub's own default, or the BIOS.
const fanApp = (c) => (ST.fanApps || []).find((a) => a.scope === 'all' || a.scope === (c.kind === 'hub' ? 'hub' : 'board'));
// Same rule as roleOf in lib/smart.js: the chipset fan follows the chipset, CPU headers follow the CPU, the rest are case fans.
const smartRole = (c) => (/chipset/i.test(c.name) ? 'chipset' : /cpu/i.test(c.name) ? 'cpu' : 'case');
const modeName = (f) => (f.mode === 'fixed' ? `Fixed ${f.fixed}%` : f.mode === 'smart' ? 'Smart' : 'Curve');
function fanOwner(c) {
  const f = S.fans[c.id], app = fanApp(c), mine = f && f.mode !== 'bios';
  if (app) return mine ? `${app.label} (your ${f.mode === 'fixed' ? 'setting' : f.mode === 'smart' ? 'Smart mode' : 'curve'} waits)` : app.label;
  if (mine) return `KelvinRGB · ${modeName(f)}`;
  return c.kind === 'hub' ? 'Hub default' : c.ours ? 'BIOS · held 100% until reboot' : 'BIOS';
}
// A header asked for 30% or more that reads 0 rpm has nothing plugged in.
const fanEmpty = (c) => fanRpm(c) === 0 && c.value >= 30;
// Empty headers stay hidden until they spin, so one that drops below 30% doesn't pop back in as "0 rpm".
const emptySeen = new Set();
const fanShown = (c) => {
  if (fanEmpty(c)) emptySeen.add(c.id); else if (fanRpm(c) > 0) emptySeen.delete(c.id);
  return !emptySeen.has(c.id);
};
const shownFans = () => ST.controls.filter(fanShown);
function fanRpm(c) {
  const h = ST.hw.find((x) => x.name === c.hw);
  const s = h && h.sensors.find((x) => x.type === 'Fan' && x.index === c.index);
  return s ? Math.round(s.value) : null;
}
const fanName = (c) => (S.fans[c.id] && S.fans[c.id].label) || c.name.replace('Fan Control', 'Fan');
const lightsOn = () => S.lighting.on && S.lighting.effect !== 'off';

// ---------- shared bits ----------
const slider = (id, label, min, max, value, shown) =>
  `<label class="slider"><span><span class="lbl">${label}</span><span class="num sub" id="${id}-v">${shown ?? value}</span></span><input type="range" id="${id}" min="${min}" max="${max}" value="${value}"></label>`;
const seg = (name, opts, cur) => `<div class="seg" role="group" data-seg="${name}">${opts.map(([v, l]) => `<button data-v="${v}" aria-pressed="${v === cur}">${l}</button>`).join('')}</div>`;
const val = (s, d = 0) => (s ? s.value.toFixed(d) : '-');
const pct = (s, max = 100) => (s ? Math.min(100, Math.max(0, (s.value / max) * 100)) : 0);
function sparkPts(id, top) {
  const h = history.get(id) || [];
  const max = top || Math.max(1, ...h) * 1.1;
  return h.map((v, i) => `${(i + 60 - h.length) * 10},${38 - (v / max) * 34}`).join(' ');
}
const spark = (id, top) => `<svg class="spark" viewBox="0 0 600 40" preserveAspectRatio="none" aria-hidden="true"><polyline fill="none" stroke="#8fd3e0" stroke-width="1.5" vector-effect="non-scaling-stroke" points="${id ? sparkPts(id, top) : ''}"/></svg>`;

function tune(hex, dev = {}) {
  const n = parseInt(hex.slice(1), 16);
  const g = dev.gain || [1, 1, 1];
  const gm = dev.gamma || 2.2;
  return '#' + [n >> 16 & 255, n >> 8 & 255, n & 255]
    .map((v, i) => Math.round(255 * Math.min(1, Math.pow(v / 255, gm / 2.2) * g[i])).toString(16).padStart(2, '0')).join('');
}
// HSV for the colour pad: hue 0..360, saturation and value 0..1.
function hsv(hex) {
  const n = parseInt(hex.slice(1), 16), [r, g, b] = [n >> 16 & 255, n >> 8 & 255, n & 255].map((v) => v / 255);
  const mx = Math.max(r, g, b), c = mx - Math.min(r, g, b);
  const h = !c ? 0 : mx === r ? ((g - b) / c) % 6 : mx === g ? (b - r) / c + 2 : (r - g) / c + 4;
  return [(h * 60 + 360) % 360, mx ? c / mx : 0, mx];
}
function fromHsv(h, s, v) {
  const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return '#' + [f(5), f(3), f(1)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
}
const hueHex = (h) => fromHsv(h, 1, 1);
// Lighting zone ids are 'deviceKey:zone'; keys can hold colons ("I2C: 0x70"), so split on the last one.
const zsplit = (z) => { const i = z.lastIndexOf(':'); return [z.slice(0, i), z.slice(i + 1)]; };
function fanHex(v) { // yellow to white, measured on the Wraith blade
  const t = Math.max(0, Math.min(1, ((v ?? 240) - 184) / 56));
  return '#' + [[255, 255], [199, 255], [90, 255]].map(([a, b]) => Math.round(a + (b - a) * t).toString(16).padStart(2, '0')).join('');
}
function zoneColor(d, zi) {
  const z = d.zones[zi], dev = S.devices[d.key] || {};
  if (isWraithFan(d, z)) return fanHex(S.lighting.on && !dev.off ? dev.fanWhite : 0); // red + green never turn off
  if (dev.off) return '#1b1c1e';
  if (!lightsOn()) return '#1b1c1e';
  return (dev.zones && dev.zones[zi]) || tune(S.lighting.color, dev);
}

// Writes a device patch to the local copy and to main (main validates it again).
function patchDev(k, p) {
  const cur = S.devices[k] || (S.devices[k] = {});
  const { zones, ...rest } = p;
  Object.assign(cur, rest);
  if (zones) { cur.zones = { ...cur.zones }; for (const [z, v] of Object.entries(zones)) { if (v) cur.zones[z] = v; else delete cur.zones[z]; } }
  rgb.device(k, p);
}

// ---------- pages ----------
const pages = {
  // One page: readouts with the last minute, quick lighting, fan presets with each fan, system and drivers.
  home: {
    build() {
      const ICON = {
        cpu: '<path d="M10 3 17 7 10 11 3 7Z"/><path d="M3 7v2l7 4 7-4V7"/><path d="M10 5.5 13 7 10 8.5 7 7Z"/>',
        gpu: '<path d="M2 8 12 3 18 6 8 11Z"/><path d="M2 8v2l6 3 10-5V6"/><circle cx="10" cy="7" r="1.6"/>',
        mem: '<path d="M2 10 14 4 18 6 6 12Z"/><path d="M2 10v2l4 2 12-6V6"/><path d="M6 9.5l1-.5M9 8l1-.5M12 6.5l1-.5"/>',
        fans: '<ellipse cx="10" cy="9" rx="7" ry="4"/><path d="M10 9c1.5-2.5 4-2.5 4-1M10 9c-1.5 2.5-4 2.5-4 1M10 9c-3-1-3-3-1.5-3M10 9c3 1 3 3 1.5 3"/>',
      };
      const tile = (k, l, u, sp) => `<div class="g ht-t"><div class="row"><svg class="h-ic" viewBox="0 0 20 16" aria-hidden="true">${ICON[k]}</svg><span class="lbl grow">${l}</span><span class="sub num" id="h-${k}-r"></span></div>
        <div class="big"><span id="h-${k}">-</span><small id="h-${k}-u">${u}</small></div><div class="sub num" id="h-${k}-s"></div>
        ${sp ? `<div id="h-${k}-sp">${spark()}</div>` : `<div class="meter"><i id="h-${k}-m" style="background:var(--ok)"></i></div>`}</div>`;
      main.innerHTML = `<div class="home">
      <div class="hd"><h1 id="h-title">KelvinRGB</h1><span class="sub" id="h-sub"></span></div>
      <div class="grid ht">${tile('cpu', 'cpu', '°C', 1)}${tile('gpu', 'gpu', '°C', 1)}${tile('mem', 'memory', '%', 1)}${tile('fans', 'fans', '')}</div>
      <div class="grid hc">
        <div class="g hq" id="h-light">
          <div class="row"><span class="lbl grow">lighting</span><button class="btn" data-go="lighting">Devices</button></div>
          <div class="row"><span class="sw" id="h-sw"></span><div class="grow"><div class="hq-n" id="h-fx"></div><div class="sub" id="h-fx-s"></div></div><button class="tg" id="h-on" aria-label="Lights on"></button></div>
          <div class="fx">${EFFECTS.map(([k, l]) => `<button data-fx="${k}">${l}</button>`).join('')}</div>
          <label class="ctl"><span class="lbl">brightness</span><input type="range" class="br" id="h-bright" min="0" max="100"><span class="v num" id="h-bright-v"></span></label>
          <div class="chips hd-dev" id="h-dev"></div>
        </div>
        <div class="g hq" id="h-fan">
          <div class="row"><span class="lbl grow">fans</span><button class="btn" data-go="fans">Curves</button></div>
          ${seg('preset', [['Smart', 'Smart'], ...Object.keys(PRESETS).map((p) => [p, p])], '')}
          <div class="sub" id="h-fan-s"></div>
          <div class="hl" id="h-fan-l"></div>
        </div>
      </div>
      <div class="grid hc2">
        <div class="g hq"><div class="row"><span class="lbl grow">drivers</span><span class="sub" id="h-drv-at"></span><button class="btn" data-go="drivers">Drivers</button></div><div class="hl" id="h-drv"></div></div>
        <div class="g hq"><div class="row"><span class="lbl grow">system</span><button class="btn" data-go="system">Sensors</button></div><div class="hl" id="h-sys"></div></div>
      </div></div>`;
      $('#h-light').onclick = (e) => {
        if (e.target.id === 'h-on') return setLighting({ on: !S.lighting.on });
        const b = e.target.closest('[data-fx]'); if (b) setLighting({ effect: b.dataset.fx, on: true });
      };
      $('#h-bright').oninput = (e) => setLighting({ brightness: +e.target.value }, false);
      $('#h-fan').onclick = (e) => { const b = e.target.closest('[data-v]'); if (b && !b.disabled) this.preset(b.dataset.v); };
      $('#h-drv').onclick = (e) => { if (e.target.closest('[data-upd]')) rgb.update('install'); };
      if (ST && !ST.drivers.at && !ST.drivers.checking) rgb.drivers('check'); // once per run, same as the Drivers page
    },
    // Every fan gets the preset curve; label, sensor and shape stay. Main clamps to the floor again.
    preset(name) {
      for (const c of ST.controls) {
        const cur = S.fans[c.id] || {};
        if (name === 'Smart') {
          const role = smartRole(c);
          if (role) { S.fans[c.id] = { fixed: 50, shape: 'smooth', points: PRESETS.Balanced, ...cur, mode: 'smart', role }; rgb.fan(c.id, S.fans[c.id]); }
          continue;
        }
        S.fans[c.id] = { fixed: 50, ...cur, mode: 'curve', shape: cur.shape || 'smooth', points: structuredClone(PRESETS[name]), sensor: cur.sensor || (cpuTemp() && cpuTemp().id) };
        rgb.fan(c.id, S.fans[c.id]);
      }
      pages.fans.edit = null; // the Fans page reloads from settings
      this.live();
    },
    live() {
      if (!$('#h-light')) return;
      const ct = cpuTemp(), gt = gpuTemp(), ml = memLoad(), mu = memUsed(), ma = memAvail(), cl = cpuLoad(), gl = gpuLoad(), gc = gpuClock(), cp = cpuPower(), cc = cpuClock();
      const hot = (ct && ct.value >= 85) || (gt && gt.value >= 85);
      const fans = shownFans(), rpms = fans.map(fanRpm), spinning = rpms.filter((r) => r > 0).length;
      const ram = mu && ma ? `${Math.round(mu.value + ma.value)} GB` : '';
      const join = (...a) => a.filter(Boolean).join(' · ');
      const line = (k, v, dot, act = '') => `<div><span class="k">${dot ? `<span class="dot ${dot}"></span>` : ''}${esc(k)}</span><span class="v">${esc(v)}</span>${act}</div>`;
      $('.ht').classList.toggle('wait', reading());
      const serr = sensorErr(ST) || (!hot && fanErr(ST));
      $('#h-title').textContent = reading() ? 'Reading sensors…' : serr ? (!ST.sensors.ok ? 'No sensors' : serr.s === 'no admin' ? 'No admin rights' : 'No fan control') : !ST.sensors.ok ? 'Starting up' : hot ? 'Running hot' : 'All good';
      $('#h-title').classList.toggle('et', !!serr);
      $('#h-sub').textContent = ST.guard ? 'Apex is running, so lights and fans are handed back.'
        : reading() ? 'Lighting is on. Temperatures and fans fill in when the hardware scan finishes.'
        : serr ? `${serr.t} ${serr.p}`
        : !ST.sensors.ok ? `Waiting for sensors (${sensorWord(ST.sensors)}) and OpenRGB (${ST.openrgb.ok ? 'connected' : openrgbWord(ST.openrgb)}).`
        : hot ? 'A temperature is over 85 °C.' : 'Nothing over limit. The lines show the last minute.';

      $('#h-cpu').textContent = val(ct); $('#h-cpu-r').textContent = cp ? `${val(cp)} W` : '';
      $('#h-cpu-s').textContent = join(cl && `${val(cl)}% load`, cc && `${(cc / 1000).toFixed(2)} GHz`);
      $('#h-cpu-sp').innerHTML = spark(ct && ct.id, 100);
      $('#h-gpu').textContent = val(gt); $('#h-gpu-r').textContent = gc ? `${val(gc)} MHz` : '';
      $('#h-gpu-s').textContent = gl ? `${val(gl)}% load` : '';
      $('#h-gpu-sp').innerHTML = spark(gt && gt.id, 100);
      $('#h-mem').textContent = val(ml); $('#h-mem-r').textContent = ram;
      $('#h-mem-s').textContent = mu ? `${val(mu, 1)} GB used` : '';
      $('#h-mem-sp').innerHTML = spark(ml && ml.id, 100);
      $('#h-fans').textContent = fans.length ? spinning : '-'; $('#h-fans-u').textContent = fans.length ? `of ${fans.length}` : '';
      const on = rpms.filter((r) => r > 0);
      $('#h-fans-r').textContent = on.length ? `${Math.round(on.reduce((a, r) => a + r, 0) / on.length)} rpm avg` : '';
      $('#h-fans-s').textContent = `spinning · ${FLOOR}% floor`;
      $('#h-fans-m').style.width = fans.length ? (spinning / fans.length) * 100 + '%' : '0';

      const L = S.lighting;
      $('#h-sw').style.background = lightsOn() ? L.color : '#1b1c1e';
      $('#h-fx').textContent = L.on ? EFFECTS.find((e) => e[0] === L.effect)[1] : 'Lights off';
      const own = ST.devices.reduce((a, d) => a + Object.keys((S.devices[d.key] || {}).zones || {}).length, 0);
      $('#h-fx-s').textContent = `${L.color} · ${ST.devices.length} devices${own ? ` · ${own} zones with their own colour` : ''}`;
      $('#h-on').setAttribute('aria-pressed', L.on);
      $$('#h-light [data-fx]').forEach((b) => b.setAttribute('aria-pressed', L.on && b.dataset.fx === L.effect));
      const br = $('#h-bright');
      if (document.activeElement !== br) br.value = L.brightness;
      br.style.setProperty('--p', br.value + '%'); $('#h-bright-v').textContent = br.value + '%';
      put('#h-dev', (ST.devices.length ? pages.lighting.groups() : []).map((g) => {
        const d = g.devs[0], z = pages.lighting.colourZones(d)[0] ?? 0;
        return `<button class="chip" data-go="lighting"><span class="sw" style="background:${zoneColor(d, z)}"></span>${esc(g.name)}${g.devs.length > 1 ? ` × ${g.devs.length}` : ''}</button>`;
      }).join(''));

      const smartAll = fans.length && fans.every((c) => !smartRole(c) || S.fans[c.id]?.mode === 'smart');
      const cur = smartAll ? 'Smart' : fans.length ? Object.keys(PRESETS).find((p) => fans.every((c) => S.fans[c.id]?.mode === 'curve' && JSON.stringify(S.fans[c.id].points) === JSON.stringify(PRESETS[p]))) : null;
      $$('#h-fan [data-v]').forEach((b) => { b.setAttribute('aria-pressed', b.dataset.v === cur); b.disabled = !fans.length || !!ST.guard; });
      const set = fans.filter((c) => S.fans[c.id] && S.fans[c.id].mode !== 'bios' && !fanApp(c)).length;
      const apps = [...new Set((ST.fanApps || []).map((a) => a.label))].join(', ');
      const ferr = fanErr(ST);
      $('#h-fan-s').innerHTML = ferr ? errLine(ferr) : esc(!fans.length || ST.guard ? fanWait()
        : !set ? `No curves set: ${apps || 'BIOS'} in control`
        : `${cur === 'Smart' && !apps ? `Smart on ${fans.filter(smartRole).length} fans, follows CPU, GPU and chipset` : cur && !apps ? `${cur} on all ${fans.length} fans` : `KelvinRGB drives ${set} of ${fans.length} fans`}${apps ? ` · ${apps} running` : ''} · never below ${FLOOR}%`);
      $('#h-fan-l').innerHTML = fans.map((c, i) => {
        const duty = c.value >= 0 ? Math.round(c.value) : null;
        return `<div class="${fanEmpty(c) ? 'empty' : ''}" title="${esc(fanOwner(c))}"><span class="k">${esc(fanName(c))}</span><span class="v">${fanEmpty(c) ? 'empty' : rpms[i] != null ? `${rpms[i]} rpm` : ''}</span><span class="meter"><i style="width:${duty ?? 0}%"></i></span><span class="v p">${duty != null ? duty + '%' : '-'}</span></div>`;
      }).join('');

      const hw = (re) => (ST.hw.find((h) => re.test(h.type)) || {}).name;
      $('#h-sys').innerHTML = [['Board', hw(/^Motherboard$/)], ['CPU', hw(/^Cpu$/)], ['Graphics', hw(/^Gpu/)], ['Memory', ram]]
        .filter((r) => r[1]).map(([k, v]) => line(k, v)).join('');

      const V = ST.drivers, u = ST.update || {}, d = driverSummary();
      const tag = (v) => String(v || '').replace(/^(release_|v)/i, '').replace(/^(\d+\.\d+\.\d+)\.0$/, '$1');
      const part = (x) => (!x?.installed ? ['not installed', 'bad'] : x.tone === 'warn' || x.tone === 'bad' ? [`${tag(x.installed)} · ${tag(x.latest)} out`, x.tone] : [`${tag(x.installed)} · ${x.tone === 'ok' ? 'up to date' : 'installed'}`, x.tone || 'dim']);
      const win = V.windows || [], wbad = win.filter((w) => w.tone === 'bad').length, wup = win.filter((w) => w.tone === 'warn').length, up = u.kind === 'available';
      $('#h-drv-at').textContent = d.checking ? 'checking' : `checked ${new Date(V.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
      const head = (t) => `<div class="hh"><span class="lbl">${t}</span></div>`;
      put('#h-drv', !V.at ? line('Reading drivers from Windows', '', 'acc') : [
        head('windows'),
        line('Drivers', [wbad && `${wbad} missing`, wup && `${wup} update${wup > 1 ? 's' : ''} out`].filter(Boolean).join(' · ') || `${win.length} of ${win.length} in place`, wbad ? 'bad' : wup ? 'warn' : 'ok'),
        line('PawnIO', ...part(V.pawnio)),
        head('kelvinrgb'),
        line('KelvinRGB', `${ST.version} · ${up ? `${u.v} ready` : updateErr(u)?.s || 'up to date'}`, up ? 'warn' : updateErr(u) ? 'bad' : 'ok', up && !ST.guard ? '<button class="btn p" data-upd="1">Update</button>' : ''),
        line('OpenRGB', ...part(V.openrgb)),
      ].join(''));
    },
  },

  // Focus grid: one tile per device (same-name sticks such as the four DRAM modules share one tile), brightness
  // on each tile, click a tile to open its colour in place. Colour is per zone in settings; "whole device" sets every zone.
  lighting: {
    open: null, // group key of the open tile
    hue: null, // the pad's hue, kept so greys (saturation or value 0) don't reset it to red
    zone: null, // in the open tile: null = whole device, else 'deviceKey:zoneIndex' or 'deviceKey:*' for one stick
    dragging: false,
    sig: '',
    groups() {
      const out = [], byName = new Map();
      for (const d of ST.devices) {
        const twins = ST.devices.filter((x) => x.name === d.name && x.type === d.type);
        if (twins.length > 1) { if (byName.has(d.name)) continue; byName.set(d.name, 1); }
        out.push({ key: d.key, name: d.name, type: typeLabel(d.type), devs: twins.length > 1 ? twins : [d] });
      }
      return out;
    },
    build() {
      this.dragging = false; // a tray change can rebuild mid-drag
      main.innerHTML = `<div class="g lg-all" id="l-all"></div><div class="g lg-pal" id="l-pal"></div><div class="g" id="l-strips"></div><div class="g" id="l-err" aria-live="polite" hidden></div><div class="lgrid" id="l-grid"></div>`;
      this.strips();
      $('#l-pal').onclick = (e) => this.palClick(e);
      $('#l-pal').onkeydown = (e) => { if (e.key === 'Enter' && e.target.id === 'l-tname') this.saveTheme(); };
      const all = $('#l-all'), grid = $('#l-grid');
      all.onclick = (e) => {
        const b = e.target.closest('[data-fx],[data-c]'); if (!b) return;
        setLighting(b.dataset.fx ? { effect: b.dataset.fx } : { color: b.dataset.c });
      };
      all.oninput = (e) => {
        const t = e.target;
        if (t.id === 'l-color') setLighting({ color: t.value }, false);
        if (t.id === 'l-speed') { $('#l-speed-v').textContent = t.value; setLighting({ speed: +t.value }, false); }
        if (t.id === 'l-bright') { $('#l-bright-v').textContent = t.value + '%'; t.style.setProperty('--p', t.value + '%'); setLighting({ brightness: +t.value }, false); }
      };
      all.onchange = (e) => {
        if (e.target.id !== 'l-hex') return;
        const v = e.target.value.trim();
        if (/^#[0-9a-f]{6}$/i.test(v)) setLighting({ color: v.toLowerCase() }); else e.target.value = S.lighting.color;
      };
      grid.onclick = (e) => this.click(e);
      grid.oninput = (e) => this.input(e);
      grid.onchange = () => this.draw();
      grid.onkeydown = (e) => this.key(e);
      grid.onpointerdown = (e) => this.drag(e);
      this.paint();
      this.draw();
    },
    tempText() {
      const t = ST && cpuTemp();
      return `${t ? `CPU <span class="num">${Math.round(t.value)} °C</span>` : 'CPU temperature unavailable: sensors need admin'} · bluest colour at ${TEMP_RANGE[0]} °C, reddest at ${TEMP_RANGE[1]} °C`;
    },
    // ---- effect colours and themes (#27) ----
    palette() {
      const L = S.lighting, pal = L.palette || [];
      const cands = [...new Set([L.color, ...quick, ...pal].map((c) => c.toLowerCase()))];
      const bar = pal.length >= 2 ? `linear-gradient(90deg,${[...pal, pal[0]].join(',')})` : 'linear-gradient(90deg,#c8323c,#ff6a1a,#13a3a3,#2f5bff,#8a5cff,#c8323c)';
      const same = (t) => JSON.stringify(t.lighting.palette || []) === JSON.stringify(pal) && t.lighting.effect === L.effect && t.lighting.color === L.color;
      const a = document.activeElement, keep = a && a.id;
      $('#l-pal').innerHTML = `<div class="row"><span class="lbl">effect colours</span>
          <span class="row pal" role="group" aria-label="Effect colours, pick 2 or 3">${cands.map((c) => `<button class="sw" data-pc="${c}" style="background:${c}" aria-pressed="${pal.includes(c)}" aria-label="${c}"></button>`).join('')}</span>
          <button class="btn" data-rainbow="1" aria-pressed="${pal.length < 2}">Rainbow</button><span class="palbar" style="background:${bar}"></span></div>
        <div class="row"><span class="lbl">themes</span><span class="themes">${S.themes.map((t, i) => {
          const p = t.lighting.palette && t.lighting.palette.length >= 2 ? t.lighting.palette : [t.lighting.color || '#888888'];
          return `<span class="theme" data-on="${same(t)}"><button data-tapply="${i}">${esc(t.name)}<i style="background:linear-gradient(90deg,${p.join(',')}${p.length < 2 ? ',' + p[0] : ''})"></i></button><button class="x" data-tdel="${i}" aria-label="Delete ${esc(t.name)}">&times;</button></span>`;
        }).join('')}</span>
          <input type="text" id="l-tname" maxlength="40" placeholder="Name this look" aria-label="Theme name"><button class="btn" data-tsave="1">Save</button></div>`;
      if (keep && $('#' + keep)) $('#' + keep).focus();
    },
    palClick(e) {
      const b = e.target.closest('button'); if (!b) return;
      const L = S.lighting, pal = (L.palette || []).slice();
      if (b.dataset.pc) {
        const c = b.dataset.pc;
        const next = pal.length < 2 ? [L.color.toLowerCase(), c].filter((x, i, arr) => arr.indexOf(x) === i) : pal.includes(c) ? pal.filter((x) => x !== c) : pal.length < 3 ? [...pal, c] : [...pal.slice(1), c];
        if (next.length < 2) return; // 2 or 3 colours, or Rainbow
        setLighting({ palette: next });
      } else if (b.dataset.rainbow) setLighting({ palette: [] });
      else if (b.dataset.tapply) rgb.theme('apply', +b.dataset.tapply);
      else if (b.dataset.tdel) rgb.theme('delete', +b.dataset.tdel);
      else if (b.dataset.tsave) this.saveTheme();
    },
    saveTheme() {
      const n = $('#l-tname').value.trim();
      if (n) rgb.theme('save', n); else $('#l-tname').focus();
    },
    // ---- case view (#27): every LED at its place in a side view of the case; Wave and Sweep can run across it ----
    arranging: false,
    sel: null, // key of the selected device
    caseSig: () => (ST ? ST.layout.map((p) => `${p.key}${p.x},${p.y},${p.pts.length}`).join() + ST.devices.map((d) => d.zones.filter((z) => !z.leds).length).join() : ''),
    strips() {
      const el = $('#l-strips'); if (!el) return;
      const had = document.activeElement && document.activeElement.closest && document.activeElement.closest('#l-case .dev');
      queueMicrotask(() => { if (had) $(`#l-case .dev[data-k="${CSS.escape(had.dataset.k)}"]`)?.focus(); });
      this.stripSig = this.caseSig();
      if (!ST || !ST.layout.length) { el.innerHTML = '<span class="lbl">case</span><span class="sub" style="margin-left:12px">No lights yet.</span>'; return; }
      const DRAW = {
        ram: (p) => `<rect x="0" y="0" width="${p.w}" height="${p.h}" rx="2" class="bd"/>`,
        cooler: () => '<circle cx="60" cy="60" r="56" class="bd"/><circle cx="60" cy="60" r="34" class="hub"/>',
        gpu: (p) => `<rect x="0" y="0" width="${p.w}" height="${p.h}" rx="6" class="bd"/>`,
        board: (p) => `<rect x="0" y="0" width="${p.w}" height="${p.h}" rx="4" class="bd"/>`,
        strip: (p) => `<rect x="0" y="0" width="${p.w}" height="${p.h}" rx="6" class="bd"/>`,
        desk: (p) => `<rect x="4" y="0" width="${p.w - 8}" height="${p.h}" rx="26" class="bd"/>`,
      };
      const devs = ST.layout.map((p) => {
        const leds = p.pts.map(([x, y], i) => {
          const lx = x - p.x, ly = y - p.y;
          if (p.kind === 'gpu' && p.pts.length === 1) return `<rect class="led" data-i="${i}" x="20" y="${p.h / 2 - 5}" width="${p.w - 40}" height="10" rx="5"/>`;
          // the cooler's middle holds the logo (a dot) and, on the Prism, the fan (a soft wash behind it)
          const wash = p.kind === 'cooler' && lx === p.w / 2 && ly === p.h / 2 && i > 0;
          return `<circle class="led${wash ? ' wash' : ''}" data-i="${i}" cx="${lx}" cy="${ly}" r="${wash ? 26 : 5}"/>`;
        }).sort((a, b) => b.includes(' wash') - a.includes(' wash'));
        return `<g class="dev${this.sel === p.key ? ' sel' : ''}" data-k="${esc(p.key)}" transform="translate(${p.x} ${p.y})" tabindex="0" role="button" aria-label="${esc(p.name)}"><rect class="box" x="-6" y="-6" width="${p.w + 12}" height="${p.h + 12}" rx="8"/>${(DRAW[p.kind] || DRAW.strip)(p)}${leds.join('')}</g>`;
      });
      const empty = ST.devices.flatMap((d) => d.zones.filter((z) => !z.leds).map((z) => z.name));
      const L = S.lighting;
      el.innerHTML = `<div class="case-head"><span class="lbl">case</span>
          <div class="seg" role="group" aria-label="Where Wave and Sweep run"><button data-across="1">Across the case</button><button data-across="0">Each device</button></div>
          <div class="seg" role="group" aria-label="Direction" id="l-dir"><button data-dir="x">Left to right</button><button data-dir="y">Bottom to top</button><button data-dir="r">From the CPU out</button></div>
          <span class="grow"></span><button class="btn${this.arranging ? ' acc' : ''}" id="l-arrange">${this.arranging ? 'Done' : 'Arrange'}</button></div>
        <div class="case-wrap">
          <svg class="case${this.arranging ? ' arrange' : ''}" id="l-case" viewBox="0 0 760 520" preserveAspectRatio="xMinYMid meet" role="group" aria-label="Side view of the case with every device and its LEDs">
            <rect x="20" y="20" width="580" height="480" rx="14" class="shell"/><rect x="130" y="40" width="360" height="380" rx="6" class="plate"/>
            <text x="36" y="490">CASE · SIDE VIEW</text><text x="626" y="390">DESK</text><line x1="616" y1="20" x2="616" y2="500" class="split"/>
            ${devs.join('')}
          </svg>
          <div class="side">
            <div class="item" id="l-sel"></div>
            <div class="item"><div class="opt"><span class="grow"><span class="t">Mouse and other desk devices</span><span class="sub">Join the effect from beside the case</span></span><button class="tg" id="l-desk" aria-pressed="${L.desk !== false}" aria-label="Desk devices join the effect"></button></div></div>
            ${empty.length ? `<div class="item warn"><span class="t">Not placed: ${empty.length} zone${empty.length > 1 ? 's' : ''}</span><span class="sub">${esc(empty.length > 1 ? `${empty.slice(0, -1).join(', ')} and ${empty[empty.length - 1]}` : empty[0])} report${empty.length > 1 ? '' : 's'} 0 LEDs. Set ${empty.length > 1 ? 'their' : 'its'} size in OpenRGB and ${empty.length > 1 ? 'they appear' : 'it appears'} here.</span></div>` : ''}
            <span class="note">Across the case changes Wave and Sweep. The other effects give every LED one colour, so they look the same either way.</span>
          </div>
        </div>`;
      this.caseControls(); this.selInfo();
      const svg = $('#l-case');
      el.onclick = (e) => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.across) setLighting({ across: b.dataset.across === '1' }, false);
        else if (b.dataset.dir && !b.disabled) setLighting({ dir: b.dataset.dir }, false);
        else if (b.id === 'l-desk') setLighting({ desk: S.lighting.desk === false }, false);
        else if (b.id === 'l-arrange') { this.arranging = !this.arranging; this.strips(); $('#l-arrange').focus(); return; }
        else if (b.id === 'l-putback') { S.layout = { ...S.layout }; delete S.layout[this.sel]; rgb.layout(this.sel, null); return; }
        else return;
        this.caseControls();
      };
      const pick = (k) => { this.sel = k; svg.querySelectorAll('.dev').forEach((g) => g.classList.toggle('sel', g.dataset.k === k)); this.selInfo(); };
      // Keyboard: Enter or Space selects; in Arrange, arrows move the device (Shift for bigger steps).
      const ARROW = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      let nudge = null;
      svg.onkeydown = (e) => {
        const g = e.target.closest('.dev'); if (!g) return;
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(g.dataset.k); return; }
        if (!this.arranging || !ARROW[e.key]) return;
        e.preventDefault(); pick(g.dataset.k);
        const p = ST.layout.find((x) => x.key === g.dataset.k), step = e.shiftKey ? 20 : 4;
        nudge = nudge && nudge.p === p ? nudge : { p, x: p.x, y: p.y };
        nudge.x = Math.round(Math.min(760 - p.w, Math.max(0, nudge.x + ARROW[e.key][0] * step)));
        nudge.y = Math.round(Math.min(520 - p.h, Math.max(0, nudge.y + ARROW[e.key][1] * step)));
        g.setAttribute('transform', `translate(${nudge.x} ${nudge.y})`); this.dragging = true;
      };
      svg.onkeyup = () => {
        if (!nudge) return;
        const { p, x, y } = nudge; nudge = null; this.dragging = false;
        if (x !== p.x || y !== p.y) { S.layout = { ...S.layout, [p.key]: [x, y] }; this.sel = p.key; rgb.layout(p.key, [x, y]); }
      };
      let drag = null;
      const at = (e) => { const q = svg.createSVGPoint(); q.x = e.clientX; q.y = e.clientY; return q.matrixTransform(svg.getScreenCTM().inverse()); };
      svg.onpointerdown = (e) => {
        const g = e.target.closest('.dev'); if (!g || e.button !== 0) return;
        pick(g.dataset.k);
        if (!this.arranging) return;
        const p = ST.layout.find((x) => x.key === g.dataset.k), q = at(e);
        drag = { g, p, dx: q.x - p.x, dy: q.y - p.y, x: p.x, y: p.y };
        svg.setPointerCapture(e.pointerId); this.dragging = true;
      };
      svg.onpointermove = (e) => {
        if (!drag) return;
        const q = at(e);
        drag.x = Math.round(Math.min(760 - drag.p.w, Math.max(0, q.x - drag.dx)));
        drag.y = Math.round(Math.min(520 - drag.p.h, Math.max(0, q.y - drag.dy)));
        drag.g.setAttribute('transform', `translate(${drag.x} ${drag.y})`);
      };
      svg.onpointerup = svg.onpointercancel = () => {
        if (!drag) return;
        const { p, x, y } = drag; drag = null; this.dragging = false;
        if (x !== p.x || y !== p.y) { S.layout = { ...S.layout, [p.key]: [x, y] }; rgb.layout(p.key, [x, y]); this.selInfo(); }
      };
    },
    caseControls() {
      const L = S.lighting, el = $('#l-strips'); if (!el || !$('#l-dir')) return;
      el.querySelectorAll('[data-across]').forEach((b) => b.setAttribute('aria-pressed', (b.dataset.across === '1') === (L.across !== false)));
      const dirOn = L.across !== false && ['wave', 'sweep'].includes(L.effect);
      el.querySelectorAll('[data-dir]').forEach((b) => { b.setAttribute('aria-pressed', b.dataset.dir === (L.dir || 'x')); b.disabled = !dirOn; });
      $('#l-desk').setAttribute('aria-pressed', L.desk !== false);
      $('#l-desk').disabled = !dirOn; // only Wave and Sweep across the case use it
    },
    selInfo() {
      const el = $('#l-sel'); if (!el) return;
      const p = ST && ST.layout.find((x) => x.key === this.sel);
      el.innerHTML = p
        ? `<span class="t">${esc(p.name)}</span><span class="sub">${p.pts.length} LED${p.pts.length > 1 ? 's' : ''}${this.arranging ? '. Drag it to where it sits in your case.' : ''}</span>${this.arranging && S.layout && S.layout[p.key] ? '<button class="btn" id="l-putback">Put back</button>' : ''}`
        : '<span class="t">Nothing selected</span><span class="sub">Click a device to see it here. Arrange lets you drag it to where it sits in your case.</span>';
    },
    paintStrips(m) {
      if (this.dragging) return;
      for (const [k, cs] of Object.entries(m)) {
        const g = $(`#l-case .dev[data-k="${CSS.escape(k)}"]`); if (!g) continue;
        for (const el of g.querySelectorAll('.led')) { const c = cs[+el.dataset.i]; if (c != null) el.style.fill = '#' + c.toString(16).padStart(6, '0'); }
      }
    },
    // The global bar. Rebuilt on effect or colour changes from here, the footer or the tray.
    paint() {
      const L = S.lighting, c = L.color, anim = ['breathing', 'spectrum', 'wave', 'cycle', 'sweep'].includes(L.effect);
      // Previews follow the effect colours when they are set, like the lights do.
      const own = (L.palette || []).length >= 2, p = own ? L.palette : null;
      const warmth = (h) => parseInt(h.slice(1, 3), 16) - parseInt(h.slice(5, 7), 16); // same rule as lib/math.js temp
      const ends = own ? [...p].sort((a, b) => warmth(a) - warmth(b)).filter((_, i, a) => i === 0 || i === a.length - 1) : ['#3b4fd8', '#c8323c'];
      const FX = {
        static: c, breathing: `linear-gradient(90deg,#111,${c},#111)`,
        spectrum: own ? `linear-gradient(90deg,${p.join(',')})` : 'linear-gradient(90deg,#c8323c,#ff6a1a,#13a3a3,#2f5bff,#8a5cff)',
        wave: own ? `repeating-linear-gradient(90deg,${p.map((x, i) => `${x} ${i * 5}px ${(i + 1) * 5}px`).join(',')})` : `repeating-linear-gradient(90deg,${c} 0 5px,#111 5px 10px)`,
        cycle: `linear-gradient(90deg,${own ? p[0] : c} 0 40%,${own ? p[1] : '#3b4fd8'} 60% 100%)`,
        sweep: `linear-gradient(90deg,#111 0 20%,${own ? p[0] : c} 50%,#111 80%)`,
        temp: `linear-gradient(90deg,${ends[0]},${ends[1]})`, off: '#111',
      };
      const a = document.activeElement, keep = a && (a.id ? '#' + a.id : a.dataset.fx ? `[data-fx="${a.dataset.fx}"]` : null);
      this.palette();
      $('#l-all').innerHTML = `<span class="lbl">every device</span>
        <div class="fx">${EFFECTS.map(([k, l]) => `<button data-fx="${k}" aria-pressed="${k === L.effect}"><span class="pv" style="background:${FX[k]}"></span>${l}</button>`).join('')}</div>
        <div class="lg-col"><input type="color" id="l-color" class="cdot" value="${c}" aria-label="Colour"><input type="text" id="l-hex" class="num" value="${c}" aria-label="Hex colour"></div>
        <div class="lg-sl">${anim ? `<label class="ctl"><span class="lbl">speed</span><input type="range" id="l-speed" min="0" max="100" value="${L.speed}"><span class="v num" id="l-speed-v">${L.speed}</span></label>` : ''}
          ${L.effect === 'temp' ? `<div class="ctl"><span class="lbl">follows</span><span class="sub" id="l-temp">${this.tempText()}</span><span></span></div>` : ''}
          <label class="ctl"><span class="lbl">brightness</span><input type="range" class="br" id="l-bright" min="0" max="100" value="${L.brightness}" style="--p:${L.brightness}%"><span class="v num" id="l-bright-v">${L.brightness}%</span></label></div>`;
      if (keep && $(keep)) $(keep).focus();
    },
    // ---- per group helpers ----
    group(k) { return this.groups().find((g) => g.key === k); },
    dev(d) { return S.devices[d.key] || {}; },
    colourZones(d) { return d.zones.map((z, i) => i).filter((i) => !isWraithFan(d, d.zones[i])); },
    // the colour a group or zone shows in the picker, and whether it is its own
    current(g, zone) {
      if (zone) {
        const [k, zi] = zsplit(zone), d = g.devs.find((x) => x.key === k), zs = this.dev(d).zones || {};
        const own = zi === '*' ? this.colourZones(d).map((i) => zs[i]).find(Boolean) : zs[zi];
        return { hex: own || S.lighting.color, own: !!own };
      }
      const owns = g.devs.flatMap((d) => this.colourZones(d).map((i) => (this.dev(d).zones || {})[i]));
      const first = owns.find(Boolean);
      return { hex: first || S.lighting.color, own: !!first, mixed: owns.some((o) => o !== first) };
    },
    setColour(g, hex) {
      const sel = this.zone ? zsplit(this.zone) : null;
      for (const d of g.devs) {
        if (sel && sel[0] !== d.key) continue;
        const zones = {};
        for (const i of this.colourZones(d)) if (!sel || sel[1] === '*' || +sel[1] === i) zones[i] = hex;
        patchDev(d.key, { zones });
      }
      if (page === 'lighting' && ST) this.refresh();
    },
    setBright(g, v) {
      v = Math.max(0, Math.min(100, Math.round(v)));
      for (const d of g.devs) patchDev(d.key, { brightness: v });
      for (const el of main.querySelectorAll(`[data-bright="${CSS.escape(g.key)}"]`)) {
        el.style.setProperty('--p', v + '%'); el.setAttribute('aria-valuenow', v);
        if (el.value != null) el.value = v;
        const out = el.parentElement.querySelector('.bv'); if (out) out.textContent = v + '%';
      }
      this.refresh();
    },
    changed(g) {
      return g.devs.some((d) => { const x = this.dev(d); return x.off || (x.brightness ?? 100) !== 100 || Object.keys(x.zones || {}).length || (isWraith(d) && (x.fanWhite ?? 240) !== 240) || (x.gain || []).some((v) => v !== 1) || (x.gamma ?? 2.2) !== 2.2; });
    },
    // ---- drawing ----
    leds(g) {
      const L = S.lighting, b = g.devs[0] ? (this.dev(g.devs[0]).brightness ?? 100) : 100;
      const cells = g.devs.flatMap((d) => (d.zones.length ? d.zones.map((_z, zi) => zoneColor(d, zi)) : ['#1b1c1e'])).slice(0, 16);
      return `<span class="leds" style="opacity:${(0.15 + 0.85 * (L.brightness / 100) * (b / 100)).toFixed(2)}">${cells.map((c) => `<i style="background:${c}"></i>`).join('')}</span>`;
    },
    icon(g, size, hi) {
      if (g.devs.length < 2) return deviceIcon(g.type, size, hi);
      const s = Math.round(size * 0.62);
      return `<span class="stack" style="--s:${s}px">${g.devs.map(() => deviceIcon(g.type, s, hi)).join('')}</span>`;
    },
    sub(g) { return g.devs.length > 1 ? `${g.type} · ${g.devs.length} sticks` : g.type === 'Board' ? 'Motherboard' : g.type; },
    on(g) { return g.devs.some((d) => !this.dev(d).off); },
    tile(g) {
      const b = this.dev(g.devs[0]).brightness ?? 100;
      return `<div class="g ltile" data-open="${esc(g.key)}" role="group" aria-label="${esc(g.name)}">
        ${this.changed(g) ? '<span class="chg" title="Changed from the global look"></span>' : ''}
        <button class="tg" data-on="${esc(g.key)}" aria-pressed="${this.on(g)}" aria-label="${esc(g.name)} on"></button>
        <button class="art" data-open="${esc(g.key)}" aria-label="Open ${esc(g.name)} colour">${this.icon(g, 92, false)}</button><div class="ty">${esc(this.sub(g))}</div>
        <div class="nm${this.on(g) ? '' : ' dim'}" title="${esc(g.name)}">${esc(g.name)}</div><span data-leds="${esc(g.key)}">${this.leds(g)}</span>
        <div class="scrub" data-bright="${esc(g.key)}" role="slider" tabindex="0" aria-label="${esc(g.name)} brightness" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${b}" style="--p:${b}%"><i></i><span class="bv">${b}%</span></div></div>`;
    },
    big(g) {
      const b = this.dev(g.devs[0]).brightness ?? 100, z = this.zone;
      const fanDev = z && g.devs.find((d) => d.key === zsplit(z)[0]);
      const fan = fanDev && zsplit(z)[1] !== '*' && isWraithFan(fanDev, fanDev.zones[+zsplit(z)[1]]);
      const canColour = g.devs.some((d) => this.colourZones(d).length);
      const cur = this.current(g, z), [h0, s, v] = hsv(cur.hex), h = this.hue ??= h0;
      const chips = g.devs.length > 1
        ? g.devs.map((d, i) => [`${d.key}:*`, `Stick ${i + 1}`, zoneColor(d, 0)])
        : g.devs[0].zones.map((zz, i) => [`${g.devs[0].key}:${i}`, zz.name, zoneColor(g.devs[0], i)]);
      const status = !canColour ? 'brightness only, no zones reported' : cur.mixed ? 'mixed colours' : cur.own ? `own colour ${cur.hex}` : 'global colour';
      const picker = fan
        ? `<div class="col"><span class="sw" style="width:56px;height:56px;background:${zoneColor(fanDev, +zsplit(z)[1])}"></span><p class="helptext">This LED only has a working blue input, so it goes from yellow to white. White from about 240.</p></div>
           <div class="col"><label class="ctl"><span class="lbl">fan white</span><input type="range" class="warm" id="l-fanw" min="160" max="255" value="${this.dev(fanDev).fanWhite ?? 240}"><span class="v num" id="l-fanw-v">${this.dev(fanDev).fanWhite ?? 240}</span></label>${this.brightRow(g, b)}${this.resetRow(g)}</div>`
        : `<div class="sv" id="l-sv" data-h="${h.toFixed(1)}" role="slider" tabindex="0" aria-label="Saturation and brightness of the colour" aria-valuenow="${Math.round(s * 100)}" aria-valuetext="${cur.hex}" style="--base:${hueHex(h)}"><b style="left:${s * 100}%;top:${(1 - v) * 100}%;background:${cur.hex}"></b></div>
           <div class="col"><label class="ctl"><span class="lbl">hue</span><input type="range" class="hu" id="l-hue" min="0" max="359" value="${Math.round(h)}"><span class="v num" id="l-hue-v">${cur.hex}</span></label>
             <div class="pre ind">${SWATCHES.map(([n, hx]) => `<button data-c="${hx}" aria-label="${n}" title="${n}" aria-pressed="${cur.own && hx === cur.hex}" style="background:${hx}"></button>`).join('')}</div>
             ${this.brightRow(g, b)}${this.resetRow(g)}</div>`;
      return `<div class="g ltile open" data-g="${esc(g.key)}">
        <button class="btn done" data-close="1">Done</button>
        <div class="oh">${this.icon(g, 110, true)}<div class="grow"><div class="ty">${esc(this.sub(g))}</div><div class="nm">${esc(g.name)}</div>
          <div class="row" style="margin-top:6px;gap:10px"><span data-leds="${esc(g.key)}">${this.leds(g)}</span><span class="sub" id="l-status">${status}</span>
          <button class="tg" data-on="${esc(g.key)}" aria-pressed="${this.on(g)}" aria-label="${esc(g.name)} on"></button></div></div></div>
        ${chips.length > 1 || fan ? `<div class="chips"><button class="chip" data-zone="" aria-pressed="${!z}">Whole device</button>${chips.map(([k, n, c]) => `<button class="chip" data-zone="${esc(k)}" aria-pressed="${z === k}"><span class="sw" style="background:${c}"></span>${esc(n)}</button>`).join('')}</div>` : ''}
        <div class="body2${canColour ? '' : ' nocol'}">${canColour || fan ? picker : `<div class="col">${this.brightRow(g, b)}${this.resetRow(g)}</div>`}</div>
        ${canColour ? this.tuning(g) : ''}</div>`;
    },
    // Colour tuning (moved from the old Devices page): scales red, green and blue so whites match across devices.
    // Applies to the chosen stick or zone's device, else to every device in the tile.
    tuneDevs(g) { const k = this.zone && zsplit(this.zone)[0]; return g.devs.filter((d) => !k || d.key === k); },
    tuning(g) {
      const x = this.dev(this.tuneDevs(g)[0]), gn = x.gain || [1, 1, 1], gm = x.gamma || 2.2;
      return `<div class="tune"><div class="col"><span class="lbl">colour tuning</span>
          <div class="row"><div class="tw"><div style="background:#fff"></div><span class="lbl">sent</span></div><div class="tw"><div id="l-after" style="background:${tune('#ffffff', x)}"></div><span class="lbl">shown</span></div></div>
          <p class="helptext">Scales red, green and blue so whites match across devices.</p>
          <div class="row" style="flex-wrap:wrap"><button class="btn" data-tune-reset="1">Reset tuning</button><button class="btn" data-copy="1">Copy to every device</button><button class="btn" data-identify="1">Identify</button></div></div>
        <div class="col">${['red', 'green', 'blue'].map((n, i) => slider(`l-${n[0]}`, n, 0, 100, Math.round(gn[i] * 100), gn[i].toFixed(2))).join('')}
          ${slider('l-gamma', 'gamma', 10, 30, Math.round(gm * 10), gm.toFixed(1))}</div></div>`;
    },
    brightRow(g, b) { return `<label class="ctl"><span class="lbl">brightness</span><input type="range" class="br" data-bright="${esc(g.key)}" min="0" max="100" value="${b}" style="--p:${b}%"><span class="v num bv">${b}%</span></label>`; },
    resetRow(g) { return `<div class="row" style="margin-top:auto"><button class="btn" data-reset="${esc(g.key)}" ${this.changed(g) ? '' : 'disabled'}>Back to the global look</button></div>`; },
    draw() {
      const grid = $('#l-grid'); if (!grid || page !== 'lighting') return;
      if (!ST.devices.length) { grid.innerHTML = ''; this.sig = ''; return; }
      const gs = this.groups();
      if (this.open && !gs.find((g) => g.key === this.open)) this.open = this.zone = null;
      const a = document.activeElement, fk = a && a.dataset && ['open', 'on', 'bright', 'zone', 'reset', 'c'].find((x) => x in a.dataset), fv = fk && a.dataset[fk], fid = a && a.id;
      grid.innerHTML = gs.map((g) => (g.key === this.open ? this.big(g) : this.tile(g))).join('');
      this.sig = ST.devices.map((d) => d.key).join();
      const back = (fid && $('#' + fid)) || (fk && [...grid.querySelectorAll(`[data-${fk}]`)].find((x) => x.dataset[fk] === fv));
      if (back) back.focus();
    },
    // Colours and labels only, so a drag or a focused control survives.
    refresh() {
      const grid = $('#l-grid'); if (!grid) return;
      const lb = $('#l-bright');
      if (lb && document.activeElement !== lb) { lb.value = S.lighting.brightness; lb.style.setProperty('--p', S.lighting.brightness + '%'); $('#l-bright-v').textContent = S.lighting.brightness + '%'; }
      for (const g of this.groups()) {
        const l = grid.querySelector(`[data-leds="${CSS.escape(g.key)}"]`); if (l) l.innerHTML = this.leds(g);
        if (g.key !== this.open) continue;
        const cur = this.current(g, this.zone);
        if ($('#l-status')) $('#l-status').textContent = cur.mixed ? 'mixed colours' : cur.own ? `own colour ${cur.hex}` : 'global colour';
        if ($('#l-hue-v')) $('#l-hue-v').textContent = cur.hex;
        const knob = $('#l-sv b'); if (knob) knob.style.background = cur.hex;
        for (const c of grid.querySelectorAll('.chip[data-zone]')) {
          const [k, zi] = zsplit(c.dataset.zone), d = g.devs.find((x) => x.key === k), sw = c.querySelector('.sw');
          if (d && sw) sw.style.background = zoneColor(d, zi === '*' ? 0 : +zi);
        }
      }
    },
    click(e) {
      const t = e.target.closest('button,[data-open]'); if (!t) return;
      const ds = t.dataset, g = this.group(ds.on || ds.reset || ds.open || this.open);
      if (ds.on) {
        const off = this.on(g);
        for (const d of g.devs) patchDev(d.key, { off });
      } else if (ds.reset) {
        for (const d of g.devs) patchDev(d.key, { off: false, brightness: 100, fanWhite: 240, gain: [1, 1, 1], gamma: 2.2, zones: Object.fromEntries(Object.keys(this.dev(d).zones || {}).map((i) => [i, null])) });
      } else if (ds.identify) { for (const d of this.tuneDevs(g)) rgb.identify(d.key); return; }
      else if (ds.tuneReset) { for (const d of this.tuneDevs(g)) patchDev(d.key, { gain: [1, 1, 1], gamma: 2.2 }); }
      else if (ds.copy) { const x = this.dev(this.tuneDevs(g)[0]); for (const d of ST.devices) patchDev(d.key, { gain: [...(x.gain || [1, 1, 1])], gamma: x.gamma || 2.2 }); }
      else if (ds.c) { this.setColour(g, ds.c); }
      else if ('zone' in ds) this.zone = ds.zone || null;
      else if (ds.close) { const k = this.open; this.open = this.zone = null; this.draw(); const el = $(`button[data-open="${CSS.escape(k)}"]`); if (el) el.focus(); return; }
      else if (ds.open) { if (e.target.closest('.scrub')) return; this.open = ds.open; this.zone = null; this.hue = null; this.draw(); $('[data-close]').focus(); return; }
      else return;
      if ('zone' in ds || ds.c || ds.reset) this.hue = null;
      this.draw();
    },
    input(e) {
      const t = e.target, g = this.group(t.dataset.bright || this.open); if (!g) return;
      if (t.dataset.bright) this.setBright(g, +t.value);
      else if (t.id === 'l-hue') {
        const [, s, v] = hsv(this.current(g, this.zone).hex);
        this.setColour(g, fromHsv(+t.value, s < 0.05 ? 1 : s, v < 0.05 ? 1 : v));
        this.hue = +t.value;
        const sv = $('#l-sv'); if (sv) { sv.dataset.h = t.value; sv.style.setProperty('--base', hueHex(+t.value)); }
      } else if (/^l-([rgb]|gamma)$/.test(t.id)) {
        for (const d of this.tuneDevs(g)) {
          if (t.id === 'l-gamma') { patchDev(d.key, { gamma: t.value / 10 }); continue; }
          const gain = [...(this.dev(d).gain || [1, 1, 1])]; gain['rgb'.indexOf(t.id[2])] = t.value / 100;
          patchDev(d.key, { gain });
        }
        $(`#${t.id}-v`).textContent = t.id === 'l-gamma' ? (t.value / 10).toFixed(1) : (t.value / 100).toFixed(2);
        $('#l-after').style.background = tune('#ffffff', this.dev(this.tuneDevs(g)[0]));
        this.refresh();
      } else if (t.id === 'l-fanw') {
        const d = g.devs.find((x) => x.key === zsplit(this.zone)[0]);
        $('#l-fanw-v').textContent = t.value; patchDev(d.key, { fanWhite: +t.value }); this.refresh();
      }
    },
    key(e) {
      const t = e.target;
      if (e.key === 'Escape' && this.open) { e.preventDefault(); this.click({ target: $('[data-close]') }); return; }
      const dir = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key]; if (!dir) return;
      const step = e.shiftKey ? 1 : 5;
      if (t.matches('.scrub')) { e.preventDefault(); this.setBright(this.group(t.dataset.bright), +t.getAttribute('aria-valuenow') + dir * step); }
      else if (t.id === 'l-sv') {
        e.preventDefault();
        const g = this.group(this.open), [, s, v] = hsv(this.current(g, this.zone).hex), d = step / 100;
        const horiz = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
        this.svTo(g, Math.max(0, Math.min(1, s + (horiz ? dir * d : 0))), Math.max(0, Math.min(1, v + (horiz ? 0 : dir * d))));
      }
    },
    svTo(g, s, v) {
      const sv = $('#l-sv'), hex = fromHsv(+sv.dataset.h, s, v);
      this.setColour(g, hex);
      const b = $('#l-sv b'); b.style.left = s * 100 + '%'; b.style.top = (1 - v) * 100 + '%';
      sv.setAttribute('aria-valuetext', hex);
    },
    // Scrub bars and the colour pad: drag, then one redraw on release.
    drag(e) {
      const el = e.target.closest('.scrub,#l-sv'); if (!el) return;
      e.preventDefault(); el.setPointerCapture(e.pointerId); el.focus(); this.dragging = true;
      const g = this.group(el.dataset.bright || this.open), r = el.getBoundingClientRect();
      const at = (ev) => {
        const x = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)), y = Math.max(0, Math.min(1, (ev.clientY - r.top) / r.height));
        if (el.id === 'l-sv') this.svTo(g, x, 1 - y); else this.setBright(g, x * 100);
      };
      at(e);
      el.onpointermove = at;
      el.onpointerup = el.onpointercancel = () => { el.onpointermove = el.onpointerup = el.onpointercancel = null; this.dragging = false; this.draw(); };
    },
    live() {
      if ($('#l-temp')) $('#l-temp').innerHTML = this.tempText(); // fixed text plus a number, nothing from outside
      const e = $('#l-err') && lightErr(ST);
      if ($('#l-err')) { $('#l-err').hidden = !e && ST.devices.length > 0; put('#l-err', e ? errHtml(e) : `<p class="helptext">${lightWait()}</p>`); }
      if (this.dragging || !$('#l-grid')) return;
      if (ST.devices.map((d) => d.key).join() !== this.sig) this.draw(); else this.refresh();
    },
  },

  // Drivers: what this PC runs on, hardware first. Windows drivers come from a vendor catalog in main, so the list
  // also works after a Windows reset. Only KelvinRGB, OpenRGB and PawnIO install in place; the rest open the maker's page.
  drivers: {
    sig: '',
    build() {
      this.sig = '';
      main.innerHTML = `<div id="v" style="display:contents"><div class="hd"><h1>Drivers</h1><span class="sub" id="v-sub"></span><span class="grow"></span><button class="btn" id="v-check">Check now</button></div>
        <div class="g guard" id="v-guard" hidden><span class="dot warn"></span>Apex is running. Installs wait until the game closes.</div>
        <div class="g" id="v-hw"></div><div class="g" id="v-win"></div><div class="g" id="v-app"></div></div>`;
      $('#v-check').onclick = () => rgb.drivers('check');
      $('#v').onclick = (e) => {
        const b = e.target.closest('button'); if (!b || b.disabled) return;
        if (b.dataset.drv) rgb.drivers(b.dataset.drv);
        else if (b.dataset.upd) rgb.update('install');
        else if (b.dataset.rescan) rgb.rescan();
      };
      if (!ST.drivers.at && !ST.drivers.checking) rgb.drivers('check');
      this.live();
    },
    live() {
      if (page !== 'drivers' || !$('#v-hw')) return;
      const V = ST.drivers, u = ST.update || {}, g = !!ST.guard;
      const sig = JSON.stringify([V, u, g, ST.version, ST.setup, ST.sensors, ST.openrgb, ST.devices.map((d) => [d.key, d.firmware])]);
      if (sig === this.sig) return;
      this.sig = sig;
      const open = $$('#v .det[open] pre').map((p) => p.textContent); // Details stay open across the rebuild
      const a = document.activeElement, fk = a && a.dataset && ['drv', 'upd', 'rescan', 'fix'].find((x) => x in a.dataset), fv = fk && a.dataset[fk];
      const tag = (v) => String(v || '').replace(/^(release_|v)/i, '').replace(/^(\d+\.\d+\.\d+)\.0$/, '$1');
      const btn = (attr, label, primary) => `<button class="btn${primary ? ' p' : ''}" ${attr} ${g ? 'disabled' : ''}>${label}</button>`;
      const row = (n, what, inst, latest, dot, status, act, busy) => `<div class="r"><div><span class="nm">${esc(n)}</span><span class="what">${esc(what)}</span></div>
        <div class="v${inst ? '' : ' dim'}">${esc(inst || 'none')}</div><div class="v${!latest || latest === inst ? ' dim' : ''}">${esc(latest || 'not checked')}</div>
        <div><div class="st t-${busy ? 'acc' : dot}"><span class="dot ${busy ? 'acc' : dot}"></span>${esc(busy ? 'Installing' : status)}</div></div>
        <div class="act">${busy ? '' : act}</div></div>`;
      const head = (a1, b1, c1) => `<div class="hrow"><span class="lbl">${a1}</span><span class="lbl">${b1}</span><span class="lbl">${c1}</span><span class="lbl">status</span><span class="lbl act"></span></div>`;
      const sec = (lbl, right, body, note, errs = []) => `<div class="row"><span class="lbl grow">${lbl}</span>${right}</div><div class="drv">${body}</div>${errs.filter(Boolean).map((e) => `<div class="inl">${errHtml(e)}</div>`).join('')}${note ? `<p class="helptext">${note}</p>` : ''}`;

      // hardware: OpenRGB's devices, same-name sticks on one row
      const gs = ST.devices.length ? pages.lighting.groups() : [];
      const hw = gs.map((x) => {
        const fw = [...new Set(x.devs.map((d) => d.firmware).filter(Boolean))].join(', ');
        return `<div class="r"><div><span class="nm">${esc(x.name)}${x.devs.length > 1 ? ` × ${x.devs.length}` : ''}</span><span class="what">${esc(pages.lighting.sub(x))}</span></div>
          <div class="v span2${fw ? '' : ' dim'}">${esc(fw || 'not reported')}</div><div><div class="st">${ST.openrgb.ok ? '<span class="dot ok"></span>Seen by OpenRGB' : '<span class="dot"></span>Not connected'}</div></div><div class="act"></div></div>`;
      }).join('');
      const lerr = lightErr(ST), uerr = updateErr(u), ierr = installErr(ST);
      $('#v-hw').innerHTML = sec('hardware', `<button class="btn" data-rescan="1">Rescan</button>`,
        `<div class="hrow"><span class="lbl">device</span><span class="lbl span2">firmware</span><span class="lbl">status</span><span class="lbl act"></span></div>${hw}`,
        lerr ? errLine(lerr) : gs.length ? "Firmware is what each device reports to OpenRGB. No maker publishes firmware versions KelvinRGB can check, so firmware gets no update colour. Updates come from the maker's own tool." : lightWait());

      // windows drivers, PawnIO first since KelvinRGB can install it
      const P = V.pawnio || {}, pBusy = ST.setup && ST.setup.busy === 'pawnio';
      const pAct = { install: btn('data-drv="pawnio"', 'Install', 1), update: btn('data-drv="pawnio"', 'Update', 1), page: btn('data-drv="pawnio-page"', 'Get', !P.installed) }[P.act] || '';
      const pawn = row('PawnIO', 'Kernel driver the sensor service uses for fan headers.', tag(P.installed), tag(P.latest), P.tone || 'dim',
        !P.installed ? 'Not installed' : P.tone === 'ok' ? (ST.setup && ST.setup.pawnio ? 'Running' : 'Installed, not running') : P.tone === 'dim' ? 'Installed' : 'Update available', pAct, pBusy);
      const win = (V.windows || []).map((w) => {
        const status = w.state === 'none' ? 'No driver' : w.state === 'inbox' && !w.inboxOk ? "On Windows' basic driver" : w.wu ? 'Update on Windows Update' : w.state === 'inbox' ? 'Windows driver, works' : 'Installed';
        const inst = w.installed || (w.state === 'inbox' ? 'Windows' : '');
        const latest = w.wu == null || w.state === 'none' ? '' : w.wu ? 'newer out' : 'nothing newer';
        return row(w.name, `${w.what} ${w.device}`, inst, latest, w.tone || 'dim', status, btn(`data-drv="${esc(w.id)}"`, w.state === 'ok' || w.inboxOk ? 'Open site' : 'Get driver', w.state !== 'ok' && !w.inboxOk));
      }).join('');
      $('#v-win').innerHTML = sec('windows drivers', '', head('driver', 'installed', 'latest') + pawn + win,
        V.at ? "Everything this PC's hardware needs after a Windows reset. Latest is what Windows Update offers; the maker's site can be newer. Green: up to date. Orange: an update is out. Red: missing, or on Windows' basic driver." : 'Reading drivers from Windows.');

      // KelvinRGB and what it runs
      const up = u.kind === 'available', uBusy = u.kind === 'downloading' || u.kind === 'installing';
      const kLatest = up ? u.v : u.kind === 'current' ? ST.version : '';
      const major = (v) => parseInt(String(v || '0'), 10) || 0;
      const kelvin = row('KelvinRGB', 'This app. Updates from GitHub releases.', ST.version, kLatest, up ? (major(u.v) > major(ST.version) ? 'bad' : 'warn') : u.kind === 'failed' ? 'bad' : kLatest ? 'ok' : 'dim',
        up ? 'Update available' : uBusy ? u.text : uerr ? uerr.s[0].toUpperCase() + uerr.s.slice(1) : u.kind === 'checking' ? 'Checking' : 'Up to date', up ? btn('data-upd="1"', 'Update', 1) : '', false);
      const O = V.openrgb || {}, oBusy = V.busy === 'openrgb';
      const oAct = { install: btn('data-drv="openrgb"', 'Install', 1), update: btn('data-drv="openrgb"', 'Update', 1), page: btn('data-drv="openrgb-page"', 'Get', !O.installed) }[O.act] || '';
      const orgb = row('OpenRGB', 'Talks to the lights. Server on 127.0.0.1:6742.', tag(O.installed), tag(O.latest), O.tone || 'dim',
        !O.installed ? 'Not installed' : O.tone === 'warn' || O.tone === 'bad' ? 'Update available' : ST.openrgb.ok ? 'Running' : openrgbWord(ST.openrgb), ierr?.btn ? '' : oAct, oBusy);
      const lhm = V.lhm ? V.lhm.replace(/\.0$/, '') : '';
      const sens = row('Sensor service', 'KelvinRGB sidecar on LibreHardwareMonitorLib. Updates with KelvinRGB.', lhm, lhm, ST.sensors.ok ? 'ok' : sensorErr(ST) ? 'bad' : 'warn', ST.sensors.ok ? 'Live' : sensorWord(ST.sensors), '', false);
      $('#v-app').innerHTML = sec('kelvinrgb', '', head('part', 'installed', 'latest') + kelvin + orgb + sens,
        'Each download is checked against its pinned hash, runs once, then gets deleted.', [uerr, ierr]);

      for (const d of $$('#v .det')) d.open = open.includes($('pre', d).textContent);

      const { missing, ups } = driverSummary();
      $('#v-sub').textContent = `${gs.length} devices · ${(V.windows || []).length + 1} drivers · ${[missing && `${missing} missing`, ups && `${ups} update${ups > 1 ? 's' : ''}`].filter(Boolean).join(' · ') || 'all set'}`
        + (V.checking ? ' · checking' : V.at ? ` · checked ${new Date(V.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : '');
      $('#v-check').disabled = !!V.checking;
      $('#v-guard').hidden = !g;
      if (fk) { const el = [...main.querySelectorAll(`[data-${fk}]`)].find((x) => x.dataset[fk] === fv); if (el) el.focus(); }
    },
  },

  fans: {
    sel: null,
    edit: null, // working copy of the selected fan's config
    build() {
      const list = shownFans(), c = list.find((x) => x.id === this.sel) || list[0];
      this.sel = c && c.id;
      const temps = sensors().filter((s) => s.type === 'Temperature');
      if (c && (!this.edit || this.edit.id !== c.id)) {
        this.edit = { id: c.id, ...structuredClone(S.fans[c.id] || { mode: 'bios', shape: 'smooth', points: PRESETS.Balanced, fixed: 50, sensor: cpuTemp() && cpuTemp().id }) };
      }
      const f = this.edit;
      main.innerHTML = `<div class="hd"><h1>Fans</h1><span class="sub">Never below ${FLOOR}%. If KelvinRGB stops, board fans go back to the BIOS and hub fans to 100%.</span></div>
      <p class="helptext" id="c-busy" hidden></p>
      <p class="helptext" id="c-unclean" hidden>The sensor service was force-killed earlier this boot, so fans left on BIOS are held at 100% until you reboot.</p>
      <div class="g" id="c-err" aria-live="polite" hidden></div>
      ${c ? `<div class="grid" style="grid-template-columns:270px minmax(0,1fr);align-items:start">
        <div class="g" style="padding:8px" id="c-list"></div>
        <div class="g" style="display:flex;flex-direction:column;gap:14px">
          <div class="row" style="flex-wrap:wrap"><div style="flex:1"><div style="font-size:16px;font-weight:500">${esc(fanName(c))}</div><div class="sub" id="c-sub"></div></div>${seg('mode', [['smart', 'Smart'], ['curve', 'Curve'], ['fixed', 'Fixed'], ['bios', c.kind === 'hub' ? 'Hub 100%' : 'BIOS']], f.mode)}</div>
          <div class="row" id="c-smart" style="flex-wrap:wrap;gap:14px" ${f.mode === 'smart' ? '' : 'hidden'}>${smartRole(c) === 'chipset' ? '' : seg('role', [['cpu', 'CPU fan'], ['case', 'Case fan']], f.role || smartRole(c) || 'case')}<span class="sub" id="c-smart-s"></span></div>
          <svg class="curve" id="c-svg" viewBox="-36 -10 476 236" role="img" aria-label="Fan curve: temperature to fan speed"></svg>
          <span class="lbl" id="c-hint">drag points · double click to add · right click to remove</span>
          <div id="c-fixed" ${f.mode === 'fixed' ? '' : 'hidden'}>${slider('c-fixed-r', 'fixed speed', FLOOR, 100, f.fixed ?? 50, `${f.fixed ?? 50}%`)}</div>
          <div class="row" style="flex-wrap:wrap;gap:14px">
            <label class="row c-man"><span class="lbl">follows</span><select class="btn" id="c-sensor">${temps.map((s) => `<option value="${esc(s.id)}" ${s.id === f.sensor ? 'selected' : ''}>${esc(s.hwName)} · ${esc(s.name)}</option>`).join('')}</select></label>
            <span class="c-man">${seg('shape', [['smooth', 'Smooth'], ['linear', 'Linear'], ['stepped', 'Steps']], f.shape)}</span>
            <label class="row c-man"><span class="lbl">preset</span><select class="btn" id="c-preset"><option value="">Choose</option>${Object.keys(PRESETS).map((p) => `<option>${p}</option>`).join('')}</select></label>
            <span class="grow"></span><span class="lbl" id="c-dirty"></span><button class="btn" id="c-apply-all">Apply to all fans</button><button class="btn p" id="c-apply">Apply</button>
          </div>
        </div></div>` : ''}`;
      if (!c) { if (ST && !ST.guard) rgb.setup('recheck'); return; } // PawnIO may have been installed by hand since start
      $$('[data-seg]').forEach((g) => (g.onclick = (e) => {
        const b = e.target.closest('button'); if (!b) return;
        f[g.dataset.seg] = b.dataset.v;
        $$('button', g).forEach((x) => x.setAttribute('aria-pressed', x === b));
        if (f.mode === 'smart' && !f.role) f.role = smartRole(c) || 'case';
        this.modeVis();
        this.drawCurve(); this.dirty();
      }));
      this.modeVis();
      $('#c-fixed-r').oninput = (e) => { f.fixed = +e.target.value; $('#c-fixed-r-v').textContent = `${f.fixed}%`; this.dirty(); };
      $('#c-sensor').onchange = (e) => { f.sensor = e.target.value; this.drawCurve(); this.dirty(); };
      $('#c-preset').onchange = (e) => { if (e.target.value) { f.points = structuredClone(PRESETS[e.target.value]); this.drawCurve(); this.dirty(); } };
      $('#c-apply').onclick = () => { const { id, ...cfg } = f; S.fans[id] = structuredClone(cfg); rgb.fan(id, cfg); this.dirty(); };
      $('#c-apply-all').onclick = () => {
        const { id: _, ...cfg } = f;
        for (const x of ST.controls) {
          const keep = S.fans[x.id]?.label, role = cfg.mode === 'smart' && smartRole(x);
          S.fans[x.id] = { ...structuredClone(cfg), ...(role ? { role } : {}), ...(keep ? { label: keep } : {}) };
          rgb.fan(x.id, S.fans[x.id]);
        }
        this.dirty(); this.live();
      };
      $('#c-list').onclick = (e) => { const b = e.target.closest('[data-id]'); if (b && b.dataset.id !== this.sel) { this.sel = b.dataset.id; this.edit = null; this.build(); this.live(); } };
      this.bindCurve(); this.drawCurve(); this.dirty();
    },
    modeVis() {
      const f = this.edit, smart = f.mode === 'smart';
      $('#c-fixed').hidden = f.mode !== 'fixed';
      $('#c-smart').hidden = !smart;
      $('#c-hint').hidden = smart || f.mode !== 'curve';
      $$('.c-man').forEach((el) => (el.hidden = smart));
      $('#c-smart-s').textContent = f.role === 'chipset' ? 'follows chipset temperature, BIOS if the board has no chipset sensor' : f.role === 'cpu' ? 'follows CPU temperature' : 'follows the hotter of CPU and GPU hotspot';
    },
    dirty() {
      const { id, ...cfg } = this.edit;
      $('#c-dirty').textContent = JSON.stringify(cfg) === JSON.stringify(S.fans[id] || null) ? 'applied' : 'not applied yet';
    },
    drawCurve() {
      const ed = this.edit, smart = ed.mode === 'smart' && SMART;
      // Smart draws its fixed curve (case fans: the CPU half; the GPU hotspot half is in the sub line) and can't be dragged.
      const f = smart ? { ...ed, shape: 'linear', points: SMART[ed.role === 'chipset' ? 'chipset' : ed.role === 'cpu' ? 'cpu' : 'caseCpu'], sensor: (ed.role === 'chipset' ? chipsetTemp() : cpuTemp())?.id } : ed;
      const X = (t) => ((t - 20) / 80) * 400, Y = (d) => 200 - d * 2;
      const pts = [...f.points].sort((a, b) => a[0] - b[0]);
      const line = [];
      for (let t = 20; t <= 100; t += 0.5) line.push([X(t), Y(curve(pts, t, f.shape))]);
      const path = line.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`);
      const temp = sensorById(f.sensor);
      const now = temp ? Math.max(FLOOR, curve(pts, temp.value, f.shape)) : null;
      // Labels keep a fixed size in CSS px (10 px, the now label 11 px) however narrow the chart gets (PLAT-2): k is
      // viewBox units per CSS px. The left margin grows with the font so "100%" fits; k solves for that margin.
      const svg = $('#c-svg'), cw = svg.clientWidth || 440;
      const k = Math.max(476 / cw, 448 / Math.max(1, cw - 25)), fs = 10 * k, padL = Math.max(36, 2.5 * fs + 8);
      svg.setAttribute('viewBox', `${-padL} -10 ${padL + 440} ${217 + 1.3 * fs}`);
      // The now label goes in the first spot around its dot that clears the curve, the control points, the FLOOR
      // label and the plot edge, so it never sits on the line (PLAT-2).
      let nowLabel = '';
      if (temp) {
        const text = `now ${Math.round(temp.value)}° · ${Math.round(now)}%`, nf = 11 * k, tw = text.length * 0.6 * nf, th = nf, g = 5 + 2 * k;
        const nx = X(temp.value), ny = Y(now), L = -g - tw, R = g, U = -g - th, D = g;
        const fl = [400 - 5.5 * 0.6 * fs - 4, Y(FLOOR) + 4, 400, Y(FLOOR) + 4 + fs]; // FLOOR label box
        const clear = ([x, y]) => x >= 0 && x + tw <= 400 && y >= 0 && y + th <= 200
          && !line.some(([px, py]) => px > x - 3 && px < x + tw + 3 && py > y - 3 && py < y + th + 3)
          && !pts.some(([t, d]) => X(t) > x - 9 && X(t) < x + tw + 9 && Y(d) > y - 9 && Y(d) < y + th + 9)
          && !(x < fl[2] && x + tw > fl[0] && y < fl[3] && y + th > fl[1]);
        const spots = [[R, U], [L, U], [R, D], [L, D], [R, U - th - g], [L, U - th - g], [R, D + th + g], [L, D + th + g], [R, U - 2 * (th + g)], [L, U - 2 * (th + g)]].map(([dx, dy]) => [nx + dx, ny + dy]);
        const [lx, ly] = spots.find(clear) || [Math.min(Math.max(0, nx - tw / 2), 400 - tw), 4]; // nothing clear: top of the plot
        nowLabel = `<text x="${lx.toFixed(1)}" y="${(ly + 0.8 * th).toFixed(1)}" style="font-family:var(--mono)" font-size="${nf.toFixed(1)}" fill="#e6e7e8">${text}</text>`;
      }
      const grid = [0, 50, 100, 150, 200].map((y) => `<line x1="0" y1="${y}" x2="400" y2="${y}"/>`).join('') + [0, 100, 200, 300, 400].map((x) => `<line x1="${x}" y1="0" x2="${x}" y2="200"/>`).join('');
      const live = f.mode === 'curve' || !!smart;
      $('#c-svg').innerHTML = `<g stroke="rgba(255,255,255,.06)">${grid}</g>
        <rect x="0" y="${Y(FLOOR)}" width="400" height="${FLOOR * 2}" fill="rgba(240,163,94,.08)"/>
        <text x="400" y="${(Y(FLOOR) + 4 + 0.8 * fs).toFixed(1)}" text-anchor="end" style="font-family:var(--mono)" font-size="${fs.toFixed(1)}" fill="#f0a35e">FLOOR ${FLOOR}%</text>
        <polyline points="${path.join(' ')}" fill="none" stroke="${live ? '#8fd3e0' : '#6c7177'}" stroke-width="2"/>
        ${pts.map((p) => `<circle class="pt" data-i="${f.points.indexOf(p)}" cx="${X(p[0])}" cy="${Y(p[1])}" r="6" fill="#0b0c0d" stroke="${live ? '#8fd3e0' : '#6c7177'}" stroke-width="2"/>`).join('')}
        ${temp ? `<line x1="${X(temp.value)}" y1="0" x2="${X(temp.value)}" y2="200" stroke="#e6e7e8" stroke-dasharray="3 4" opacity=".5"/>
        <circle cx="${X(temp.value)}" cy="${Y(now)}" r="4" fill="#e6e7e8"/>
        ${nowLabel}` : ''}
        <g style="font-family:var(--mono)" font-size="${fs.toFixed(1)}" fill="#6c7177">${[20, 40, 60, 80, 100].map((t) => `<text x="${X(t)}" y="${(207 + fs).toFixed(1)}" text-anchor="middle">${t}°</text>`).join('')}
        ${[[100, 0], [50, 100], [0, 200]].map(([p, y]) => `<text x="-8" y="${(y + 0.35 * fs).toFixed(1)}" text-anchor="end">${p}%</text>`).join('')}</g>`;
      const c = ST.controls.find((x) => x.id === this.sel);
      if (c) $('#c-sub').textContent = temp ? `follows ${temp.name} · now ${Math.round(temp.value)}°C` : 'pick a sensor to follow';
    },
    bindCurve() {
      const svg = $('#c-svg'), f = this.edit;
      const toData = (e) => {
        const p = svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY;
        const q = p.matrixTransform(svg.getScreenCTM().inverse());
        return [Math.round(Math.min(100, Math.max(20, 20 + (q.x / 400) * 80))), Math.round(Math.min(100, Math.max(FLOOR, (200 - q.y) / 2)))];
      };
      let drag = null;
      svg.onpointerdown = (e) => { if (f.mode === 'smart') return; if (e.target.classList.contains('pt') && e.button === 0) { drag = +e.target.dataset.i; svg.setPointerCapture(e.pointerId); } };
      svg.onpointermove = (e) => { if (drag == null) return; f.points[drag] = toData(e); this.drawCurve(); };
      svg.onpointerup = () => { if (drag != null) { drag = null; f.points.sort((a, b) => a[0] - b[0]); this.drawCurve(); this.dirty(); } };
      svg.ondblclick = (e) => { if (f.mode !== 'smart' && f.points.length < 16) { f.points.push(toData(e)); f.points.sort((a, b) => a[0] - b[0]); this.drawCurve(); this.dirty(); } };
      svg.oncontextmenu = (e) => { e.preventDefault(); if (f.mode !== 'smart' && e.target.classList.contains('pt') && f.points.length > 2) { f.points.splice(+e.target.dataset.i, 1); this.drawCurve(); this.dirty(); } };
    },
    live() {
      if (!$('#c-err')) return;
      const e = fanErr(ST);
      $('#c-err').hidden = !e && !!this.sel;
      put('#c-err', e ? errHtml(e) : `<p class="helptext">${esc(fanWait())}</p>`);
      const box = $('#c-list'); if (!box) return;
      $('#c-unclean').hidden = !ST.sensors.unclean;
      box.innerHTML = shownFans().map((c) => {
        const empty = fanEmpty(c);
        return `<button class="fan${empty ? ' empty' : ''}" data-id="${esc(c.id)}" aria-pressed="${c.id === this.sel}"><span>${esc(fanName(c))}</span><span class="mono">${empty ? 'empty' : `${fanRpm(c) ?? '-'} rpm`}</span><span class="m">${esc(fanOwner(c))} · ${Math.round(c.value)}%</span><span class="m">${esc(c.hw)}</span></button>`;
      }).join('');
      // Two apps on one header make the fan hunt, so Apply waits until the other app closes (main enforces it too).
      const sel = ST.controls.find((x) => x.id === this.sel), app = sel && fanApp(sel), any = ST.controls.some(fanApp);
      if ($('#c-apply')) { $('#c-apply').disabled = !!app; $('#c-apply-all').disabled = any; }
      if ($('#c-busy')) { $('#c-busy').hidden = !app; $('#c-busy').textContent = app ? `${app.label} is driving this fan. Close it to let KelvinRGB take over.` : ''; }
      if ($('#c-svg') && !document.querySelector('#c-svg:active')) this.drawCurve();
    },
  },

  system: {
    build() {
      main.innerHTML = `<div class="hd"><h1>System</h1><span class="sub">Live readings from LibreHardwareMonitor. The line is the last minute.</span></div>
      <div class="grid c4" id="y-tiles"></div>
      <div class="g"><details id="y-all" open><summary class="lbl">all sensors</summary><table class="sensors" id="y-tbl"></table></details></div>`;
      $('#y-all').ontoggle = () => this.live();
    },
    live() {
      const T = [['CPU temperature', cpuTemp(), '°C', 100], ['CPU load', cpuLoad(), '%', 100], ['GPU temperature', gpuTemp(), '°C', 100], ['GPU load', gpuLoad(), '%', 100], ['GPU clock', gpuClock(), 'MHz', 0], ['Memory', memLoad(), '%', 100]];
      $('#y-tiles').innerHTML = T.map(([l, s, u, top]) => `<div class="g" style="padding:14px"><span class="lbl">${l}</span><div class="mono" style="font-size:26px;margin:8px 0 6px">${val(s)}<small style="font-size:12px;color:var(--soft);margin-left:3px">${u}</small></div><div class="sub" style="font-size:11.5px;margin-bottom:4px">${s ? esc(s.hwName) : reading() ? 'reading sensors…' : 'no reading'}</div>${spark(s && s.id, top)}</div>`).join('');
      if ($('#y-all').open) $('#y-tbl').innerHTML = sensors().map((s) => `<tr><td class="lbl">${esc(s.hwName)}</td><td>${esc(s.name)}</td><td class="lbl">${esc(s.type)}</td><td>${Number(s.value).toFixed(1)}</td></tr>`).join('');
    },
  },

  settings: {
    build() {
      main.innerHTML = `<div class="hd"><h1>Settings</h1></div>
      <div class="sec"><span class="lbl">Features</span><span class="sub" id="s-count"></span></div>
      <div id="s-feats">${feats('s')}</div>
      <div class="sec"><span class="lbl">System</span></div>
      <div class="grid c2" style="align-items:start">
        <div class="g" style="padding:6px 16px"><div class="set">
          <div><span class="t"><span>OpenRGB server</span><span>127.0.0.1 : 6742</span></span><span class="mono sub" id="s-orgb"></span></div>
          <div><span class="t"><span>Sensors</span><span>LibreHardwareMonitor sidecar</span></span><span class="mono sub" id="s-sens"></span></div>
          <div><span class="t"><span>Setup</span><span>OpenRGB, the PawnIO driver and fan control: what each is and whether it runs</span></span><button class="btn" id="s-setup">Open</button></div>
          <div><span class="t"><span>Log file</span><span>%APPDATA%\\KelvinRGB\\log.txt, reset each launch</span></span><button class="btn" id="s-log">Open</button></div>
        </div></div>
        <div class="g" style="padding:6px 16px"><div class="set">
          <div><span class="t"><span>Settings backup</span><span>Colours, devices and fan curves in one file</span></span><span class="row" style="gap:8px"><button class="btn" id="s-exp">Export</button><button class="btn" id="s-imp">Import</button></span></div>
          <div class="inl" id="s-bak" role="alert" hidden></div>
          <div><span class="t"><span>Updates</span><span id="s-upd-t">Checks GitHub quietly at start and every 6 hours</span></span><span class="row" style="gap:8px"><button class="btn" id="s-upd">Check</button><button class="btn" id="s-rel">Releases</button></span></div>
          <div class="inl" id="s-upd-e" aria-live="polite" hidden></div>
          <div><span class="t"><span>About</span><span class="mono">Made by Julian · Powered by <a href="#" id="s-orgb-link" style="color:var(--acc)">OpenRGB</a></span></span><span class="mono sub" id="s-ver"></span></div>
          <div><span class="t"><span>Quit KelvinRGB</span><span>Closing or minimizing the window keeps KelvinRGB in the tray. Quit stops it fully and hands the fans back to the BIOS.</span></span><button class="btn" id="s-quit">Quit</button></div>
        </div></div>
      </div>`;
      $('#s-quit').onclick = () => rgb.quit();
      $('#s-setup').onclick = openSetup;
      wireFeats('s');
      $('#s-log').onclick = () => rgb.openLog();
      $('#s-exp').onclick = () => backup('export');
      $('#s-imp').onclick = () => backup('import');
      $('#s-upd').onclick = () => rgb.update(ST?.update?.action || 'check');
      $('#s-rel').onclick = () => rgb.update('releases');
      $('#s-orgb-link').onclick = (e) => { e.preventDefault(); rgb.update('openrgb'); };
      paintFeats();
    },
    live() {
      $('#s-orgb').textContent = openrgbWord(ST.openrgb); $('#s-sens').textContent = sensorWord(ST.sensors);
      $('#s-orgb').classList.toggle('et', !!lightErr(ST)); $('#s-sens').classList.toggle('et', !!sensorErr(ST));
      liveFeats('s');
      $('#s-ver').textContent = ST.version ? `v${ST.version}` : '';
      const u = ST.update || {};
      const e = updateErr(u);
      $('#s-upd-t').textContent = u.kind && u.kind !== 'idle' && !e ? u.text : 'Checks GitHub quietly at start and every 6 hours';
      $('#s-upd-e').hidden = !e; put('#s-upd-e', e ? errHtml(e) : '');
      $('#s-upd').hidden = !!e; // the error's own button checks again
      $('#s-upd').textContent = u.action === 'install' ? 'Update' : 'Check';
      $('#s-upd').disabled = !u.action;
    },
  },
};

function curve(points, temp, shape) {
  const p = [...points].sort((a, b) => a[0] - b[0]);
  if (temp <= p[0][0]) return p[0][1];
  if (temp >= p[p.length - 1][0]) return p[p.length - 1][1];
  for (let i = 1; i < p.length; i++) {
    if (temp > p[i][0]) continue;
    const [t0, d0] = p[i - 1]; const [t1, d1] = p[i];
    if (shape === 'stepped') return d0;
    let k = (temp - t0) / (t1 - t0);
    if (shape === 'smooth') k = k * k * (3 - 2 * k);
    return d0 + (d1 - d0) * k;
  }
}

// ---------- chrome ----------
function applyGlass() { document.documentElement.classList.toggle('flat', S.glass === false); }
function setLighting(patch, rebuild = true) {
  Object.assign(S.lighting, patch);
  rgb.lighting(patch);
  footer();
  if (page === 'lighting') { if (rebuild) pages.lighting.paint(); pages.lighting.caseControls(); if (ST) pages.lighting.live(); }
  if (page === 'home' && ST) pages.home.live();
}
function footer() {
  const L = S.lighting;
  const c = lightsOn() ? L.color : '#1b1c1e';
  document.documentElement.style.setProperty('--glow', L.effect === 'spectrum' && L.on ? '#8a5cff' : c);
  document.documentElement.classList.toggle('dark-lights', !lightsOn());
  $$('#ft-dots button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.c === L.color));
  $('#ft-power').setAttribute('aria-pressed', L.on);
  $('#ft-bright').value = L.brightness;
  $('#ft-bright-v').textContent = L.brightness;
}
$('#ft-ver').onclick = () => rgb.update('install');
// Footer quick colours: six slots from my gel set. Right-click a slot to pick its colour; kept in this PC's localStorage.
const QUICK = ['#ffe2bf', '#b3121f', '#e0561b', '#2448ff', '#0b7f7a', '#7a4dff'];
let quick = QUICK;
try { const q = JSON.parse(localStorage.getItem('quickColours')); if (Array.isArray(q) && q.length === 6 && q.every((h) => /^#[0-9a-f]{6}$/i.test(h))) quick = q; } catch { /* first run */ }
function drawQuick() {
  $('#ft-dots').innerHTML = quick.map((h, i) => `<button data-c="${h}" data-i="${i}" aria-label="Colour ${h}" title="${h} · right-click to change" style="background:${h}"></button>`).join('') + '<input type="color" id="ft-pick" tabindex="-1" aria-hidden="true">';
  if (S) footer();
}
drawQuick();
$('#ft-dots').onclick = (e) => { const b = e.target.closest('[data-c]'); if (b) setLighting({ color: b.dataset.c, on: true }); };
$('#ft-dots').oncontextmenu = (e) => {
  const b = e.target.closest('[data-c]'); if (!b) return;
  e.preventDefault();
  const pk = $('#ft-pick'), i = +b.dataset.i;
  pk.value = quick[i];
  pk.oninput = () => { b.style.background = pk.value; setLighting({ color: pk.value, on: true }, false); };
  pk.onchange = () => { quick = quick.map((h, j) => (j === i ? pk.value : h)); try { localStorage.setItem('quickColours', JSON.stringify(quick)); } catch { /* not saved */ } drawQuick(); };
  pk.click();
};
$('#ft-power').onclick = () => setLighting({ on: !S.lighting.on });
// Copy screenshot (#27): the button, or Ctrl+Shift+S while KelvinRGB has focus. The label says when it landed.
async function copyShot() {
  const b = $('#ft-shot'); if (b.disabled) return;
  b.disabled = true;
  const ok = await rgb.shot().catch(() => false);
  b.classList.add(ok ? 'done' : 'fail'); b.title = ok ? 'Copied to the clipboard' : 'Could not copy the screenshot. The reason is in the log file, under Settings.';
  setTimeout(() => { b.classList.remove('done', 'fail'); b.title = 'Copy screenshot (Ctrl+Shift+S)'; b.disabled = false; }, 1600);
}
$('#ft-shot').onclick = copyShot;
addEventListener('keydown', (e) => { if (e.ctrlKey && e.shiftKey && e.code === 'KeyS') { e.preventDefault(); copyShot(); } });
$('#ft-bright').oninput = (e) => setLighting({ brightness: +e.target.value }, false);
$$('nav [data-page]').forEach((b) => (b.onclick = () => go(b.dataset.page)));
// The one button on an error (errors.js).
const FIX = { releases: () => rgb.update('releases'), check: () => rgb.update('check'), openrgb: () => rgb.setup('openrgb'), 'openrgb-page': () => rgb.drivers('openrgb-page'), pawnio: () => rgb.setup('pawnio'), quit: () => rgb.quit(), export: () => backup('export'), import: () => backup('import') };
document.addEventListener('click', (e) => { const b = e.target.closest('[data-fix]'); if (b && !b.disabled) FIX[b.dataset.fix](); });
async function backup(op) {
  const e = backupErr(await rgb.backup(op)), el = $('#s-bak');
  if (!el) return;
  el.hidden = !e; el.innerHTML = e ? errHtml(e) : '';
}
document.addEventListener('click', (e) => { const b = e.target.closest('[data-go]'); if (b) go(b.dataset.go); });

function go(p) {
  if (!pages[p]) return;
  page = p;
  rgb.leds(p === 'lighting'); // the live strips only cost frames while they are on screen
  $$('nav [data-page]').forEach((b) => (b.dataset.page === p ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
  pages[p].build();
  if (ST) pages[p].live();
}

// ---------- conflict prompt: main sends state.conflicts and flips each row's running flag as apps close ----------
let cfLast = '';
let audio;
function tick() { // soft two-note chime when a row turns green
  audio ||= new AudioContext();
  const t0 = audio.currentTime;
  [[1318.5, 0], [1975.5, 0.11]].forEach(([f, d]) => {
    const t = t0 + d, o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.14, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
    o.connect(g).connect(audio.destination);
    o.start(t); o.stop(t + 0.5);
  });
}
const cfPending = new Map(); // name -> time Close all was pressed
let cfData = null;
const canClose = (x) => x.running && (x.closable || x.service);
// ---------- feature cards: Settings and setup step 2 build the same five switches and the fan floor ----------
// px keeps the IDs apart (s-conf in Settings, su-conf in setup), since Settings can sit under the open setup.
const FI = {
  conf: '<path d="M2 5h9l-2.5-2.5M14 11H5l2.5 2.5"/>',
  auto: '<path d="M8 1.5v6"/><path d="M4.6 3.8a5.5 5.5 0 1 0 6.8 0"/>',
  glass: '<rect x="2" y="2" width="9" height="9" rx="1.5"/><rect x="5" y="5" width="9" height="9" rx="1.5"/>',
  splash: '<circle cx="8" cy="8" r="5.5" stroke-dasharray="22 13"/><circle cx="8" cy="8" r="1"/>',
  apex: '<path d="M8 1.5 13.5 3.5v4c0 3.2-2.3 5.6-5.5 7-3.2-1.4-5.5-3.8-5.5-7v-4z"/><path d="m5.8 8 1.6 1.6L10.4 6.4"/>',
  floor: '<path d="M2 13.5h12M4 11V8M8 11V4M12 11V6"/>',
};
function feats(px) {
  const tg = (k, on, label) => `<button class="tg" id="${px}-${k}" aria-pressed="${on}" aria-label="${label}"></button>`;
  const card = (k, name, ctl, text) => `<div class="card"><div class="chd"><span class="fi"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true">${FI[k]}</svg></span><span class="nm">${name}</span>${ctl}</div><p${k === 'auto' ? ` id="${px}-auto-t"` : ''}>${text}</p></div>`;
  return `<div class="cards">${[
    card('conf', 'Conflict check', tg('conf', S.closeConflicts !== false, 'Conflict check'), 'Asks to close NZXT CAM, G HUB, iCUE and L-Connect when they hold the same devices.'),
    card('auto', 'Start with Windows', tg('auto', false, 'Start with Windows'), 'Opens in the tray when you sign in, without an admin prompt.'),
    card('glass', 'Glass background', tg('glass', S.glass !== false, 'Glass background'), 'Windows 11 acrylic behind the window.'),
    card('splash', 'Startup splash', tg('splash', S.splash !== false, 'Startup splash'), 'Logo and start-up steps while KelvinRGB loads.'),
    card('apex', 'Apex guard', '<button class="tg" aria-pressed="true" disabled aria-label="Apex guard, always on"></button>', 'Always on. Hands lights and fans back while Apex or Easy Anti-Cheat runs.'),
    card('floor', 'Fan floor', `<span class="mono sub">${FLOOR}%</span>`, 'No fan goes below this. Fans follow the BIOS when KelvinRGB closes.'),
  ].join('')}</div>`;
}
function wireFeats(px) {
  const flip = (b) => { const v = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', v); paintFeats(); return v; };
  $(`#${px}-auto`).onclick = (e) => { if (ST?.autostart?.supported) rgb.autostart(e.currentTarget.getAttribute('aria-pressed') !== 'true'); };
  $(`#${px}-conf`).onclick = (e) => { S.closeConflicts = flip(e.currentTarget); rgb.closeConflicts(S.closeConflicts); };
  $(`#${px}-glass`).onclick = (e) => { S.glass = flip(e.currentTarget); rgb.glass(S.glass); applyGlass(); };
  $(`#${px}-splash`).onclick = (e) => { S.splash = flip(e.currentTarget); rgb.splash(S.splash); };
}
function liveFeats(px) {
  const a = ST.autostart || {}, b = $(`#${px}-auto`);
  if (!b) return;
  b.setAttribute('aria-pressed', !!a.on); // the switch shows what Windows has, set by main after each change
  b.disabled = !a.supported;
  if (!a.supported) $(`#${px}-auto-t`).textContent = 'Works in the installed app. Running from the code folder it stays off, for safety.';
  paintFeats();
}
function paintFeats() { // a card's icon turns cyan while its switch is on; Settings counts the five switches
  $$('.card:has(.tg)').forEach((c) => c.classList.toggle('on', c.querySelector('.tg').getAttribute('aria-pressed') === 'true'));
  const n = $('#s-count'); if (n) n.textContent = $$('#s-feats .tg[aria-pressed=true]').length + ' of 5 on';
}

// ---------- setup ----------
// Shown once on first run, and at start whenever a piece is missing. Settings opens it any time.
// Step 1: the three pieces. Step 2: the feature cards. It fills the window under the title bar.
let suOpen = false, suAuto = false, suStep = 1;
const setupNeeds = (s) => !s.setup.openrgb || !s.setup.pawnio || s.sensors.admin === false;
function openSetup() {
  suOpen = true; $('#setup').hidden = false;
  rgb.setup('recheck');
  suGo(1); $('#su-next').focus({ preventScroll: true });
}
function closeSetup() {
  suOpen = false; $('#setup').hidden = true;
  if (!S.setupSeen) { S.setupSeen = true; rgb.setupSeen(); }
  if (page === 'settings') go(page); // switches flipped in step 2 show in Settings
}
function suGo(n) {
  suStep = n;
  if (n === 2) { $('#su-feats').innerHTML = feats('su'); wireFeats('su'); }
  $('#su-step1').hidden = n !== 1; $('#su-step2').hidden = n !== 2;
  $$('#su-dots button').forEach((b, i) => (i === n - 1 ? b.setAttribute('aria-current', 'step') : b.removeAttribute('aria-current')));
  $('#su-back').hidden = n === 1;
  $('#su-next').textContent = n === 1 ? 'Next' : 'Start KelvinRGB';
  drawSetup();
}
function drawSetup() {
  if (!suOpen || !ST || !ST.setup) return;
  const x = ST.setup, n = ST.controls.length, ie = lightErr(ST)?.s === 'not found' ? lightErr(ST) : installErr(ST), fe = fanErr(ST);
  const rows = {
    openrgb: x.openrgb ? ['ok', 'Installed', ''] : ST.drivers.busy === 'openrgb' ? ['wait', 'Installing', ''] : ie ? ['bad', ie.t, ie.btn ? ie.btn[0] : '', ie.btn && ie.btn[1] !== 'openrgb' && ie.btn[1]] : ['need', 'Not found', 'Install'],
    pawnio: x.busy === 'pawnio' ? ['wait', 'Installing', ''] : x.pawnio ? ['ok', 'Running', ''] : ['need', 'Not installed', x.bundled ? 'Install' : 'Get PawnIO'],
    fans: n ? ['ok', 'Ready · ' + n + ' fan header' + (n === 1 ? '' : 's'), '']
      : ST.guard ? ['wait', 'Paused for Apex', '']
      : fe && fe.s !== 'no driver' ? ['bad', fe.t, fe.btn ? fe.btn[0] : '', fe.btn && fe.btn[1]]
      : !x.pawnio ? ['wait', 'Waits for the driver', '']
      : ['wait', ST.sensors.ok || reading() ? 'Reading sensors' : 'Starting', ''],
  };
  const more = (sel, e) => put(sel, e ? `<p class="ep">${esc(e.p)}</p>${detHtml(e.det)}` : '');
  more('#su-err-openrgb', rows.openrgb[0] === 'bad' && ie); more('#su-err-fans', rows.fans[0] === 'bad' && fe);
  for (const [k, [s, t, b, fix]] of Object.entries(rows)) {
    const card = $('#setup [data-k=' + k + '].card'), el = card.querySelector('.su-status'), btn = el.querySelector('.btn');
    card.classList.toggle('on', s === 'ok');
    el.dataset.s = s; el.querySelector('.t').textContent = t;
    btn.textContent = b; btn.hidden = !b; btn.disabled = !!ST.guard; btn.classList.toggle('go', s === 'bad');
    if (fix) btn.dataset.fix = fix; else delete btn.dataset.fix;
  }
  const au = ST.autostart || {};
  const on = { openrgb: !!x.openrgb, pawnio: !!x.pawnio, fans: n > 0, sensors: !!ST.sensors.ok && ST.sensors.admin !== false, apex: true, auto: !!au.on };
  const tiles = $$('#su-tiles .tile');
  tiles.forEach((t) => t.classList.toggle('on', on[t.dataset.k]));
  $('#su-cap').textContent = tiles.filter((t) => on[t.dataset.k]).length + ' of 6 on';
  if (suStep === 2) liveFeats('su');
  $('#su-what-pawnio').textContent = 'Kernel driver from pawnio.eu · 3.4 MB · ' + (x.bundled ? 'ships with KelvinRGB' : 'opens the download page') + ' · GPL-2, source at github.com/namazso/PawnIO · asks Windows for admin once';
  const left = Object.values(rows).filter((r) => r[0] !== 'ok').length;
  $('#su-sub').textContent = ST.guard ? 'Apex or Easy Anti-Cheat is running. Setup waits until the game closes.'
    : left ? 'Each one is optional. Install what you want and its part of KelvinRGB comes alive right away.'
    : 'Everything is in place. You can open this again from Settings.';
}
$('#setup').addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b && !b.disabled) rgb.setup(b.dataset.act); });
$$('#su-dots button').forEach((b, i) => (b.onclick = () => suGo(i + 1)));
$('#su-back').onclick = () => suGo(1);
$('#su-next').onclick = () => (suStep === 1 ? suGo(2) : closeSetup());
$('#setup').addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSetup(); });
addEventListener('focus', () => { if (suOpen) rgb.setup('recheck'); }); // back from the browser after a download

function conflicts(c) {
  const el = $('#conflicts');
  if (!c) { el.hidden = true; cfLast = ''; cfData = null; cfPending.clear(); return; }
  const key = JSON.stringify(c);
  if (key === cfLast) return;
  const opening = !cfLast;
  const was = opening ? [] : JSON.parse(cfLast);
  if (c.some((x) => !x.running && was.find((w) => w.name === x.name)?.running)) tick();
  cfLast = key; cfData = c;
  drawConflicts(opening);
}
function drawConflicts(opening) {
  const c = cfData, now = Date.now();
  const left = c.filter((x) => x.running).length;
  const state = (x) => !x.running ? 'closed'
    : !(x.closable || x.service) ? 'close it yourself'
    : cfPending.has(x.name) ? (now - cfPending.get(x.name) < 8000 ? 'closing' : 'still running') : 'running';
  $('#cf-count').textContent = left ? `${left} of ${c.length} running` : `all ${c.length} closed`;
  put('#cf-list', c.map((x) => `<li class="${x.running ? 'on' : 'off'}"><span class="dot"></span>
    <span class="grow">${esc(x.label)}${x.failed && x.running ? `<small class="et">${esc(serviceErr(x))}</small>${detHtml(x.failed.msg)}`
      : `${x.note && x.note !== x.name ? `<small>${esc(x.note)}</small>` : ''}${x.holds ? `<small>${esc(x.holds)}</small>` : ''}`}</span>
    <span class="lbl state${state(x) === 'still running' ? ' et' : ''}">${state(x)}</span></li>`).join(''));
  const closable = c.filter(canClose), busy = closable.some((x) => state(x) === 'closing');
  const all = $('#cf-all'), done = $('#cf-done');
  all.hidden = !closable.length;
  all.disabled = busy;
  all.textContent = busy ? 'Closing' : closable.some((x) => cfPending.has(x.name)) ? 'Try again' : 'Close all';
  all.classList.toggle('go', all.textContent === 'Try again');
  done.textContent = left ? 'Continue anyway' : 'Continue';
  done.classList.toggle('p', !closable.length);
  $('#conflicts').hidden = false;
  if (opening || !left) (all.hidden ? done : all).focus();
}
$('#cf-all').onclick = () => {
  for (const x of cfData.filter(canClose)) { cfPending.set(x.name, Date.now()); rgb.conflictClose(x.name); }
  drawConflicts();
  setTimeout(() => cfData && drawConflicts(), 8100); // flip any that refused to "still running"
};
$('#cf-done').onclick = () => rgb.conflictDone();
document.addEventListener('keydown', (e) => { if (cfLast && e.key === 'Escape') rgb.conflictDone(); });

function health(id, ok, warn, text, failed) {
  $(`#${id}`).textContent = text;
  $(`#${id}`).classList.toggle('et', !!failed);
  $(`#${id}-d`).className = 'dot ' + (failed ? 'bad' : ok ? 'ok' : warn ? 'warn' : 'bad');
}
function onState(s) {
  conflicts(s.conflicts);
  const fansChanged = !ST || ST.controls.map((c) => c.id).join() !== s.controls.map((c) => c.id).join();
  ST = s;
  for (const sn of sensors()) {
    const h = history.get(sn.id) || [];
    h.push(sn.value); if (h.length > 60) h.shift();
    history.set(sn.id, h);
  }
  health('st-openrgb', s.openrgb.ok, !s.guard, `OpenRGB ${s.openrgb.ok ? 'connected' : openrgbWord(s.openrgb)}`, lightErr(s));
  const sensorsFull = s.sensors.ok && s.sensors.admin !== false;
  health('st-sensors', sensorsFull, true, `Sensors ${sensorsFull ? 'live' : s.sensors.msg === 'reading sensors' ? 'reading…' : sensorWord(s.sensors)}`, sensorErr(s));
  const u = s.update || {}, fv = $('#ft-ver'), up = u.action === 'install';
  fv.textContent = `v${s.version || ''}` + (up || /^(Downloading|Installing)/.test(u.text || '') ? ` · ${u.text.toLowerCase()}` : '');
  fv.classList.toggle('up', up); fv.disabled = !up;
  if (!suAuto && s.setup && !s.conflicts && (!S.setupSeen || setupNeeds(s))) { suAuto = true; openSetup(); }
  drawSetup();
  health('st-guard', !s.guard, s.guard, s.guard ? 'Apex guard active' : 'Apex guard idle');
  if (page === 'fans' && fansChanged) pages[page].build();
  if (page === 'lighting' && !pages.lighting.dragging && pages.lighting.stripSig !== pages.lighting.caseSig()) pages.lighting.strips();
  pages[page].live();
}

rgb.get().then((r) => {
  if (!r) return;
  S = r.settings; FLOOR = r.floor; SMART = r.smart;
  applyGlass();
  footer();
  go(page);
  onState(r.state);
  rgb.onState(onState);
  rgb.onLeds((m) => { if (page === 'lighting') pages.lighting.paintStrips(m); });
  // the tray menu changed something: take main's copy and redraw
  rgb.onSettings((s) => { S = s; applyGlass(); footer(); if (page === 'lighting' || page === 'settings') go(page); if (page === 'home') pages.home.live(); if (suOpen && suStep === 2) suGo(2); });
});

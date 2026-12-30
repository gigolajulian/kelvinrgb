// The sidecar's safety loop (sidecar/pump.cs), compiled with Windows' csc into a harness with fake fans
// (sidecar/selftest.cs). No LibreHardwareMonitor and no admin needed. Windows only, like the app.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..', 'sidecar');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'krgb-sidecar-'));
const exe = path.join(dir, 'selftest.exe');
const csc = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
execFileSync(csc, ['/nologo', '/platform:x64', '/target:exe', `/out:${exe}`, path.join(root, 'pump.cs'), path.join(root, 'selftest.cs')]);
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

// Starts the harness; resolves with its output and exit code. steps(p) drives stdin.
function run(args, steps, ms = 8000) {
  return new Promise((resolve, reject) => {
    const p = spawn(exe, args, { windowsHide: true });
    let out = '';
    const kill = setTimeout(() => { p.kill(); reject(new Error(`no exit in ${ms} ms: ${out}`)); }, ms);
    p.stdout.on('data', (d) => { out += d; });
    p.on('exit', (code) => { clearTimeout(kill); resolve({ out, code }); });
    steps(p, () => out);
  });
}
const until = async (get, re, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (re.test(get())) return; throw new Error(`never saw ${re}: ${get()}`); };

test('sidecar: the app closing or being killed hands every fan back, then the sidecar exits', async () => {
  const { out, code } = await run(['pump', '60000'], async (p, get) => {
    await until(get, /ready/);
    p.stdin.write('set\nset\n');
    await new Promise((r) => setTimeout(r, 300));
    p.stdin.end(); // what a killed parent looks like from here: stdin closes
  });
  assert.match(out, /restored 2\r?\nexit/);
  assert.strictEqual(code, 0);
});

test('sidecar: an app that stops talking gets its fans handed back by the watchdog', async () => {
  const { out } = await run(['pump', '400'], async (p, get) => {
    await until(get, /ready/);
    p.stdin.write('set\n');
    await until(get, /restored 1/, 3000); // still running, nothing sent for 400 ms
    p.stdin.end();
  });
  assert.match(out, /watchdog: app silent/);
});

test('sidecar: a crash hands the fans back before the process dies', async () => {
  const { out, code } = await run(['pump', '60000'], async (p, get) => {
    await until(get, /ready/);
    p.stdin.write('set\ncrash\n');
  });
  assert.match(out, /log crash: .*boom/);
  assert.match(out, /restored 1/);
  assert.notStrictEqual(code, 0);
});

test('sidecar: boot time stays right past 24.9 days of uptime (the crash marker compares it)', () => {
  const now = Date.UTC(2026, 0, 31); // the harness's fixed "now"
  const TICKS = 10000; // .NET ticks per ms
  const EPOCH = 621355968000000000n; // .NET ticks at 1970-01-01
  for (const days of [1, 24, 25, 30, 60]) {
    const ms = days * 86400e3;
    const ticks = BigInt(execFileSync(exe, ['boot', String(ms)]).toString().trim());
    assert.strictEqual(ticks, EPOCH + BigInt(now - ms) * BigInt(TICKS), `${days} days of uptime`);
  }
});

// A stand-in for the OpenRGB server KelvinRGB started: a long ping, killed at the end of each test.
function standIn() {
  const p = spawn(path.join(process.env.SystemRoot || 'C:\Windows', 'System32', 'PING.EXE'), ['-n', '60', '127.0.0.1'], { windowsHide: true, stdio: 'ignore' });
  const gone = new Promise((r) => p.once('exit', () => r(true)));
  return { p, gone: () => Promise.race([gone, new Promise((r) => setTimeout(() => r(false), 1500))]) };
}

test('sidecar: KelvinRGB crashing or killed stops the OpenRGB server it started', async () => {
  const s = standIn();
  try {
    const { out } = await run(['pump', '60000'], async (p, get) => {
      await until(get, /ready/);
      p.stdin.write(`child ${s.p.pid} PING\n`);
      await new Promise((r) => setTimeout(r, 200));
      p.stdin.end(); // the app died without saying goodbye
    });
    assert.match(out, /app gone: stopped the OpenRGB server/);
    assert.ok(await s.gone(), 'the server is still running');
  } finally { s.p.kill(); }
});

test('sidecar: a planned stop or another program under that PID is never killed', async () => {
  // planned stop: the app sets the PID back to 0 first; reused PID: the process there has another name
  for (const line of [(pid) => [`child ${pid} PING`, 'child 0 PING'], (pid) => [`child ${pid} OpenRGB`]]) {
    const s = standIn();
    try {
      await run(['pump', '60000'], async (p, get) => {
        await until(get, /ready/);
        for (const l of line(s.p.pid)) p.stdin.write(`${l}\n`);
        await new Promise((r) => setTimeout(r, 200));
        p.stdin.end();
      });
      assert.ok(!(await s.gone()), 'killed something it should have left alone');
    } finally { s.p.kill(); }
  }
});

test('sidecar: a header another tool overwrote gets rewritten, a fresh or matching one does not', () => {
  const drift = (...a) => execFileSync(exe, ['drift', ...a.map(String)]).toString().trim();
  assert.strictEqual(drift(1, 31, 31, 60), 'True');   // we hold 31%, the header reads 60%
  assert.strictEqual(drift(1, 31, 31, 32.5), 'False'); // register rounding
  assert.strictEqual(drift(1, 31, 40, 60), 'False');  // a new duty writes anyway
  assert.strictEqual(drift(0, 31, 31, 60), 'False');  // BIOS has the header
  assert.strictEqual(drift(1, 31, 31, '-'), 'False');
});

// "file" mode: the harness also writes what happened to a file, for the cases where nobody can read its stdout.
let logs = 0;
const newLog = () => { const f = path.join(dir, `log-${++logs}.txt`); fs.writeFileSync(f, ''); return { f, get: () => fs.readFileSync(f, 'utf8') }; };

test('sidecar: a hardware read that never returns ends in a hand-over, never in a restore from the stuck process', async () => {
  for (const app of ['alive', 'gone']) {
    const l = newLog();
    let pings;
    const { out, code } = await run(['pump', '60000', '1000', l.f], async (p, get) => {
      await until(get, /ready/);
      p.stdin.on('error', () => {});
      p.stdin.write('set\nhang\n');
      if (app === 'alive') pings = setInterval(() => p.stdin.write('ping\n'), 100);
      else setTimeout(() => p.stdin.end(), 1300); // after the tick that hangs
    }).finally(() => clearInterval(pings));
    assert.match(out, /hardware read stuck/);
    assert.match(out, new RegExp(`stuck, app ${app}`));
    assert.doesNotMatch(out, /restored/);
    assert.notStrictEqual(code, 0); // what makes the app start the rescue
  }
});

test('sidecar: an app that stops reading cannot block the watchdog or the exit', async () => {
  const l = newLog();
  const p = spawn(exe, ['pump', '1500', '60000', l.f], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }); // stdout is never read
  const gone = new Promise((r) => p.once('exit', r));
  try {
    await until(l.get, /ready/);
    p.stdin.write('set\nflood\n'); // 400 KB a tick into a pipe that holds 64
    await until(l.get, /restored 1/, 6000);
    p.stdin.end();
    assert.strictEqual(await Promise.race([gone, new Promise((r) => setTimeout(() => r('still running'), 4000))]), 0);
  } finally { p.kill(); }
});

test('sidecar: it outlives a killed app long enough to hand the fans back', async () => {
  assert.match(fs.readFileSync(path.join(root, '..', 'main.js'), 'utf8'), /spawn\(SIDECAR, \['--floor'.*detached: true/);
  const l = newLog();
  const app = `const p = require('node:child_process').spawn(${JSON.stringify(exe)}, ['pump', '60000', '60000', ${JSON.stringify(l.f)}], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: true }); p.stdin.write('set\\n'); setInterval(() => {}, 1000);`;
  const p = spawn(process.execPath, ['-e', app], { windowsHide: true, stdio: 'ignore' });
  await until(l.get, /ready/);
  await new Promise((r) => setTimeout(r, 300));
  p.kill();
  await until(l.get, /restored 1\nexit/);
});

test('sidecar: a NaN or infinite reading goes out as null, so the tick still parses', () => {
  const num = (v) => JSON.parse(execFileSync(exe, ['num', v]).toString()).value;
  assert.strictEqual(num('NaN'), null);
  assert.strictEqual(num('Infinity'), null);
  assert.strictEqual(num('71.256'), 71.26);
});

// EXIT-2: nothing starts at login unless the user turns on Start with Windows. Static, like scripts/uninstall-check.js:
// the logon task is the only autostart KelvinRGB has, and only the Settings/Setup toggle and the tray checkbox create it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const main = read('main.js'), nsh = read('build/installer.nsh'), pkg = JSON.parse(read('package.json'));

test('setAutostart runs only from the user toggle (IPC) and the tray checkbox', () => {
  const calls = main.split('\n').filter((l) => /setAutostart\(/.test(l) && !/^function setAutostart\(/.test(l)).map((l) => l.trim());
  assert.strictEqual(calls.length, 2, calls.join('\n'));
  assert.ok(calls.some((l) => /^on\('autostart', \(v\) => setAutostart\(v === true\)\);$/.test(l)), 'IPC handler');
  assert.ok(calls.some((l) => /click: \(m\) => setAutostart\(m\.checked\)/.test(l)), 'tray checkbox');
});

test('no other way to start at login: no login item, Run key or Startup folder, and the installer adds none', () => {
  for (const [name, src] of [['main.js', main], ['installer.nsh', nsh]]) {
    assert.ok(!/setLoginItemSettings|openAtLogin/.test(src), `${name}: login item`);
    assert.ok(!/CurrentVersion\+Run/i.test(src), `${name}: Run key`);
    assert.ok(!/Programs\+Startup|SMSTARTUP|shell:startup/i.test(src), `${name}: Startup folder`);
  }
  assert.ok(!/schtasks[^\n]*\/Create/i.test(nsh), 'the installer creates no task');
  assert.ok(!/\/Create/.test(main.replace(/const args = on \? \['\/Create'/, '')), 'main.js creates a task only in setAutostart(on)');
  assert.notStrictEqual(pkg.build.nsis.runAtStartup, true);
});

test('the logon task has no time limit: Windows ends a schtasks task after 3 days', { skip: process.platform !== 'win32' }, (t) => {
  const { execFileSync } = require('node:child_process');
  const name = `KelvinRGB-test-${process.pid}`, sys = path.join(process.env.SystemRoot, 'System32');
  const ps = (c) => execFileSync(path.join(sys, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', c], { encoding: 'utf8', windowsHide: true, env: { ...process.env, PSModulePath: path.join(sys, 'WindowsPowerShell', 'v1.0', 'Modules') } }).trim();
  const limits = () => ps(`$s=(Get-ScheduledTask -TaskName '${name}').Settings; "$($s.ExecutionTimeLimit) $($s.StopIfGoingOnBatteries) $($s.DisallowStartIfOnBatteries)"`);
  t.after(() => execFileSync(path.join(sys, 'schtasks.exe'), ['/Delete', '/TN', name, '/F'], { stdio: 'ignore' }));
  execFileSync(path.join(sys, 'schtasks.exe'), ['/Create', '/TN', name, '/TR', 'cmd.exe /c exit', '/SC', 'ONCE', '/ST', '00:00', '/F'], { stdio: 'ignore' });
  assert.strictEqual(limits(), 'PT72H True True', 'what Windows gives it');
  const fix = require('../lib/tasklimit')(name);
  assert.strictEqual(ps(fix), 'fixed');
  assert.strictEqual(limits(), 'PT0S False False');
  assert.strictEqual(ps(fix), '', 'a second run changes nothing');
});

test('every start with the logon task on removes the limit', () => {
  assert.match(main, /function readAutostart\(\)[\s\S]{0,500}?if \(!err\) keepRunning\(\);/);
  assert.match(main, /NO_LIMIT\(TASK\)/);
});

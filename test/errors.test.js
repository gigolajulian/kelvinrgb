const test = require('node:test');
const assert = require('node:assert');
const E = require('../renderer/errors');

const st = (o = {}) => ({ guard: false, sensors: { ok: true, msg: 'ok', admin: true }, openrgb: { ok: true, msg: '3 devices' }, controls: [], hw: [{}], setup: { pawnio: true, bundled: true, busy: '' }, drivers: { msg: '', busy: '', openrgb: { act: 'install' } }, ...o });
const sens = (msg, ok = false, admin = true) => st({ sensors: { ok, msg, admin } });

test('waiting and paused states are not errors', () => {
  for (const m of ['starting', 'stopped', 'reading sensors', 'paused for apex']) assert.strictEqual(E.fanErr(sens(m)), null, m);
  for (const msg of ['connecting', 'starting openrgb', 'updating openrgb', 'paused for apex']) assert.strictEqual(E.lightErr(st({ openrgb: { ok: false, msg } })), null, msg);
  assert.strictEqual(E.fanErr(st({ hw: [] })), null); // ready, first reading not in yet
  assert.strictEqual(E.fanErr(st({ guard: true, sensors: { ok: false, msg: 'exited (1), restarting' } })), null);
});

test('sensor service: each cause gets its own line, raw text only in Details', () => {
  for (const m of ['run npm run build:sidecar', 'sensor files missing, reinstall KelvinRGB']) assert.strictEqual(E.fanErr(sens(m)).btn[1], 'releases');
  const e = E.fanErr({ ...sens('exited (3221225477), restarting'), controls: [{}] }); // the old fans are still listed
  assert.strictEqual(e.det, 'exited (3221225477), restarting');
  assert.doesNotMatch(e.t + e.p, /\d/);
  assert.strictEqual(E.sensorWord({ msg: 'exited (1), restarting' }), 'restarting');
  assert.strictEqual(E.sensorWord({ msg: 'no readings, restarting' }), 'restarting');
  assert.strictEqual(E.fanErr(sens('no admin', true, false)).btn[1], 'quit');
});

test('no fans: PawnIO is named only when Windows says it is not running', () => {
  const s = (setup) => E.fanErr(st({ setup }));
  assert.match(s({ pawnio: false, bundled: true, busy: '' }).t, /PawnIO/);
  assert.strictEqual(s({ pawnio: false, bundled: false, busy: '' }).btn[0], 'Get PawnIO');
  assert.doesNotMatch(s({ pawnio: true }).t, /PawnIO/);
  assert.strictEqual(s(undefined), null);
  assert.strictEqual(s({ pawnio: false, busy: 'pawnio' }), null);
});

test('unknown errors name no cause, keep the raw text and one button', () => {
  const all = [
    E.installErr(st({ drivers: { msg: 'EPERM: x', busy: '', openrgb: { act: 'install' } } })),
    E.updateErr({ kind: 'failed', step: 'check', msg: 'fetch failed' }),
    E.backupErr({ op: 'import', msg: 'EBUSY: x' }), E.backupErr({ op: 'export', msg: 'EBUSY: x' }),
  ];
  for (const e of all) { assert.match(e.p, /can't tell why/); assert.ok(e.det); assert.ok(e.btn); }
  assert.match(all[3].t, /save/);
});

test('a failed install keeps its button before the first driver check is in', () => {
  assert.strictEqual(E.installErr(st({ drivers: { msg: 'download failed (503)', busy: '', openrgb: {} } })).btn[1], 'openrgb');
});

test('service row: admin only when checked', () => {
  const c = { holds: 'Can hide ASUS board and RAM lights from KelvinRGB', failed: { msg: 'FAILED 1052' } };
  assert.strictEqual(E.serviceErr(c), 'I could not stop the service. It can hide ASUS board and RAM lights from me.');
  assert.match(E.serviceErr({ holds: '', failed: { admin: true } }), /not running as admin\.$/);
});

test('OpenRGB listed by Windows but not in Program Files: no Install button that does nothing', () => {
  const e = E.lightErr(st({ openrgb: { ok: false, msg: 'openrgb not installed' }, drivers: { msg: '', busy: '', openrgb: { installed: '1.1.0', act: '' } } }));
  assert.strictEqual(e.btn[1], 'openrgb-page');
});

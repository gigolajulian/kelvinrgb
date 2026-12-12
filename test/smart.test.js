const test = require('node:test');
const assert = require('node:assert');
const { step, pickTemps, roleOf } = require('../lib/smart');
const V = require('../lib/validate');

const run = (role, temps, secs, st = {}) => { let d; for (let i = 0; i < secs; i++) d = step(st, role, temps, 1, 25); return d; };

test('smart: quiet zone holds the floor', () => {
  assert.strictEqual(run('cpu', { cpu: 50, gpu: 45 }, 30), 25);
  assert.strictEqual(run('case', { cpu: 55, gpu: 60 }, 30), 25);
});

test('smart: a 2 s Tctl spike barely moves the fan', () => {
  const st = {};
  run('cpu', { cpu: 50, gpu: 45 }, 30, st);
  run('cpu', { cpu: 85, gpu: 45 }, 2, st);
  assert.ok(st.duty < 30, `duty ${st.duty}`);
});

test('smart: sustained load climbs to the curve, slowly', () => {
  const st = {};
  run('cpu', { cpu: 50, gpu: 45 }, 30, st);
  const after5 = run('cpu', { cpu: 80, gpu: 45 }, 5, st);
  assert.ok(after5 <= 25 + 4 * 5, `ramp limit, got ${after5}`);
  assert.strictEqual(run('cpu', { cpu: 80, gpu: 45 }, 120, st), 72); // 80 °C on the cpu curve = 72.5%, EMA lands just under
});

test('smart: falls slowly and only after the hysteresis gap', () => {
  const st = {};
  run('cpu', { cpu: 80, gpu: 45 }, 120, st);
  assert.strictEqual(run('cpu', { cpu: 78, gpu: 45 }, 60, st), 73); // 2 °C drop: inside hysteresis, no change
  const d = run('cpu', { cpu: 60, gpu: 45 }, 10, st);
  assert.ok(d >= 73 - 1.5 * 10 - 1, `fall limit, got ${d}`);
});

test('smart: case fans follow the hotter of CPU and GPU', () => {
  assert.strictEqual(run('case', { cpu: 50, gpu: 90 }, 120), 65);
  assert.strictEqual(run('case', { cpu: 80, gpu: 50 }, 120), 55);
});

test('smart: lost one sensor uses the other, lost both runs 100%', () => {
  assert.strictEqual(run('case', { cpu: null, gpu: 90 }, 120), 65);
  assert.strictEqual(run('case', { cpu: null, gpu: null }, 1), 100);
  assert.strictEqual(run('cpu', { cpu: null, gpu: null }, 1), 100);
});

test('smart: picks Tctl and GPU hotspot, ignores 0 °C', () => {
  const hw = [
    { type: 'Cpu', sensors: [{ type: 'Temperature', name: 'Core (Tctl/Tdie)', value: 81 }] },
    { type: 'GpuAmd', sensors: [{ type: 'Temperature', name: 'GPU Core', value: 52 }, { type: 'Temperature', name: 'GPU Hot Spot', value: 63 }] },
  ];
  assert.deepStrictEqual(pickTemps(hw), { cpu: 81, gpu: 63 });
  hw[0].sensors[0].value = 0;
  assert.strictEqual(pickTemps(hw).cpu, null);
});

test('smart: roles from header names, chipset left alone', () => {
  assert.strictEqual(roleOf('CPU Fan'), 'cpu');
  assert.strictEqual(roleOf('Chassis Fan #1'), 'case');
  assert.strictEqual(roleOf('Chipset Fan'), null);
});

test('smart: validate keeps role, defaults to case, needs no points', () => {
  assert.strictEqual(V.fan({ mode: 'smart', role: 'cpu' }, 25).role, 'cpu');
  assert.strictEqual(V.fan({ mode: 'smart', role: 'rm' }, 25).role, 'case');
});

const test = require('node:test');
const assert = require('node:assert');
const { step, pickTemps, roleOf, ceiling, duty } = require('../lib/smart');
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
  assert.strictEqual(run('cpu', { cpu: 80, gpu: 45 }, 120, st), 60); // 80 °C on the cpu curve = 60%, EMA lands just under
});

test('smart: falls slowly and only after the hysteresis gap', () => {
  const st = {};
  run('cpu', { cpu: 80, gpu: 45 }, 120, st);
  assert.strictEqual(run('cpu', { cpu: 78, gpu: 45 }, 60, st), 60); // 2 °C drop: inside hysteresis, no change
  const d = run('cpu', { cpu: 60, gpu: 45 }, 10, st);
  assert.ok(d >= 60 - 1.5 * 10 - 1, `fall limit, got ${d}`);
});

test('smart: case fans follow the hotter of CPU and GPU', () => {
  assert.strictEqual(run('case', { cpu: 50, gpu: 90 }, 120), 65);
  assert.strictEqual(run('case', { cpu: 80, gpu: 50 }, 120), 55);
});

test('smart: a case fan with the CPU sensor lost runs 100%, with only the GPU lost it follows the CPU', () => {
  assert.strictEqual(run('case', { cpu: null, gpu: 90 }, 1), 100);
  assert.strictEqual(run('case', { cpu: 80, gpu: null }, 120), 55);
  assert.strictEqual(run('case', { cpu: null, gpu: null }, 1), 100);
  assert.strictEqual(run('cpu', { cpu: null, gpu: null }, 1), 100);
});

test('smart: picks Tctl and GPU hotspot, ignores 0 °C', () => {
  const hw = [
    { type: 'Cpu', sensors: [{ type: 'Temperature', name: 'Core (Tctl/Tdie)', value: 81 }] },
    { type: 'GpuAmd', sensors: [{ type: 'Temperature', name: 'GPU Core', value: 52 }, { type: 'Temperature', name: 'GPU Hot Spot', value: 63 }] },
  ];
  assert.deepStrictEqual(pickTemps(hw), { cpu: 81, gpu: 63, chipset: null });
  hw.push({ type: 'SuperIO', sensors: [{ type: 'Temperature', name: 'CPU', value: 70 }, { type: 'Temperature', name: 'Chipset', value: 72.5 }] });
  assert.strictEqual(pickTemps(hw).chipset, 72.5);
  hw[0].sensors[0].value = 0;
  assert.strictEqual(pickTemps(hw).cpu, null);
});

test('smart: roles from header names', () => {
  assert.strictEqual(roleOf('CPU Fan'), 'cpu');
  assert.strictEqual(roleOf('Chassis Fan #1'), 'case');
  assert.strictEqual(roleOf('Chipset Fan'), 'chipset');
});

test('smart: chipset fan follows the chipset sensor only', () => {
  const { CURVES } = require('../lib/smart');
  const cool = CURVES.chipset[0][0] - 5, hot = CURVES.chipset.at(-1)[0] + 2;
  assert.strictEqual(run('chipset', { cpu: 95, gpu: 95, chipset: cool }, 30), 25);
  assert.strictEqual(run('chipset', { cpu: 40, gpu: 40, chipset: hot }, 60), 100);
});

test('smart: chipset fan with no chipset sensor goes back to the BIOS', () => {
  const st = {};
  run('chipset', { cpu: 60, gpu: 60, chipset: 70 }, 10, st);
  assert.strictEqual(step(st, 'chipset', { cpu: 60, gpu: 60, chipset: null }, 1, 25), null);
  assert.strictEqual(st.duty, null);
});

test('smart: validate keeps role, defaults to case, needs no points', () => {
  assert.strictEqual(V.fan({ mode: 'smart', role: 'cpu' }, 25).role, 'cpu');
  assert.strictEqual(V.fan({ mode: 'smart', role: 'rm' }, 25).role, 'case');
  assert.strictEqual(V.fan({ mode: 'smart', role: 'chipset' }, 25).role, 'chipset');
});

test('smart: a CPU fan with the CPU sensor lost runs 100%, whatever the GPU reads', () => {
  const st = {};
  run('cpu', { cpu: 50, gpu: 45 }, 30, st);
  assert.strictEqual(step(st, 'cpu', { cpu: null, gpu: 45 }, 1, 25), 100);
});

test('fans: null, NaN, 0 and out-of-range temperatures count as lost', () => {
  for (const value of [null, NaN, 0, -5, 127, 255, undefined]) {
    assert.strictEqual(pickTemps([{ type: 'Cpu', sensors: [{ type: 'Temperature', name: 'Core (Tctl/Tdie)', value }] }]).cpu, null, String(value));
    assert.strictEqual(duty({ mode: 'curve', points: [[40, 25], [80, 60]], shape: 'linear' }, {}, { temps: { cpu: 60 }, temp: value, hot: false, dt: 1 }, 25), 100, String(value));
  }
});

test('fans: curve and fixed keep their duty at normal heat, and run 100% when too hot or blind to the CPU', () => {
  const curve = { mode: 'curve', points: [[40, 25], [80, 65]], shape: 'linear' }, fixed = { mode: 'fixed', fixed: 25 };
  const at = (f, o) => duty(f, {}, { temps: { cpu: 60 }, temp: 60, hot: false, dt: 1, ...o }, 25);
  assert.strictEqual(at(curve), 45);
  assert.strictEqual(at(fixed), 25);
  for (const f of [curve, fixed]) {
    assert.strictEqual(at(f, { hot: true }), 100);
    assert.strictEqual(at(f, { temps: { cpu: null } }), 100);
  }
});

test('fans: the ceiling ignores a spike, trips on real heat, and lets go only once cool', () => {
  const heat = {};
  const go = (temps, secs) => { let h; for (let i = 0; i < secs; i++) h = ceiling(heat, { cpu: 70, gpu: 60, ...temps }, 1); return h; };
  assert.strictEqual(go({ cpu: 92 }, 2), false);
  assert.strictEqual(go({}, 1), false);
  assert.strictEqual(go({ cpu: 90 }, 3), true);
  assert.strictEqual(go({ cpu: 84 }, 60), true);  // between off and on
  assert.strictEqual(go({ cpu: null }, 5), true); // a lost sensor does not mean cool
  assert.strictEqual(go({ cpu: 82 }, 1), false);
  assert.strictEqual(go({ gpu: 100 }, 3), true);
  assert.strictEqual(go({ gpu: 89 }, 1), false);
});

test('fans: a hot PC puts smart fans at 100%, the chipset fan keeps to its own sensor', () => {
  const o = { temps: { cpu: 91, gpu: 60, chipset: 60 }, hot: true, dt: 1 };
  assert.strictEqual(duty({ mode: 'smart', role: 'cpu' }, {}, o, 25), 100);
  assert.strictEqual(duty({ mode: 'smart', role: 'case' }, {}, o, 25), 100);
  assert.strictEqual(duty({ mode: 'smart', role: 'chipset' }, {}, o, 25), 25);
});

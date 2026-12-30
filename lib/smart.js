// Smart fan mode: each fan follows the hottest part it cools, smoothed so short spikes never spin it up.
// CPU fans follow CPU Tctl. Case fans follow the higher of a CPU curve and a GPU hotspot curve.
// The chipset fan follows the board's chipset sensor, and goes back to the BIOS on boards without one.
// Pure: main.js keeps one state object per fan and calls step() on every sidecar tick.
const { curveDuty } = require('./math');

// [temp °C, duty %]. Below the first point is the quiet zone.
const CURVES = {
  cpu: [[60, 25], [70, 40], [80, 60], [88, 85], [92, 100]], // +5 °C (Julian, 2026-12-11): this CPU idles at 74-77 °C on the Wraith
  caseCpu: [[60, 25], [70, 35], [80, 55], [88, 80], [92, 100]],
  caseGpu: [[65, 25], [80, 40], [90, 65], [100, 100]],
  chipset: [[72, 25], [78, 40], [84, 60], [90, 100]], // measured 2026-12-12 under load: 70 °C at 100%, 73.5 at 40%, 77 at 25%
};
const TAU = 8;     // s, temperature smoothing (Ryzen Tctl jumps several degrees for a second at a time)
const HYST = 3;    // °C a temperature must fall before the fan slows
const UP = 4;      // max duty rise, %/s
const DOWN = 1.5;  // max duty fall, %/s

// Overheat ceiling [on, off] °C: at or over "on" for HOT_S seconds, every fan KelvinRGB drives runs at 100% until the
// part falls under "off". Ryzen 7 3700X: limit 95, idles at 74-77. RX 6700 XT: hotspot limit 110.
const HOT = { cpu: [90, 83], gpu: [100, 90] };
const HOT_S = 3;   // s, longer than a Tctl spike

const roleOf = (name) => (/chipset/i.test(name) ? 'chipset' : /cpu/i.test(name) ? 'cpu' : 'case');

// 0 °C means unreadable, not cold, and no part here still runs at 120 °C: anything outside counts as a lost sensor.
const real = (v) => typeof v === 'number' && v > 0 && v < 120;

// Sensors from the sidecar's hw list.
function pickTemps(hw) {
  const find = (hwRe, ...names) => {
    for (const re of names) for (const h of hw) if (hwRe.test(h.type)) {
      const s = h.sensors.find((x) => x.type === 'Temperature' && re.test(x.name) && real(x.value));
      if (s) return s.value;
    }
    return null;
  };
  return {
    cpu: find(/^Cpu$/, /Tctl|Tdie/, /Package/),
    gpu: find(/^Gpu/, /Hot ?Spot/i, /GPU Core|Edge/),
    chipset: find(/^(SuperIO|EmbeddedController)$/, /^Chipset$/),
  };
}

// One source: EMA, then hysteresis. Returns the temperature the curve should read.
function smooth(src, raw, dt) {
  if (raw == null) return null;
  src.ema = src.ema == null ? raw : src.ema + (raw - src.ema) * (1 - Math.exp(-dt / TAU));
  if (src.held == null || src.ema > src.held) src.held = src.ema;
  else if (src.ema < src.held - HYST) src.held = src.ema + HYST;
  return src.held;
}

// st: { cpu: {}, gpu: {}, chipset: {}, duty } per fan. temps: { cpu, gpu, chipset } raw °C or null. dt: seconds since the last step.
// Returns a duty, or null for a chipset fan with no chipset reading: the caller hands that fan back to the BIOS.
function step(st, role, temps, dt, floor) {
  st.cpu = st.cpu || {}; st.gpu = st.gpu || {}; st.chipset = st.chipset || {};
  const c = smooth(st.cpu, temps.cpu, dt), g = smooth(st.gpu, temps.gpu, dt);
  let target;
  if (role === 'chipset') {
    const k = smooth(st.chipset, temps.chipset, dt);
    if (k == null) { st.duty = null; st.chipset = {}; return null; }
    target = curveDuty(CURVES.chipset, k);
  } else if (role === 'cpu') target = c != null ? curveDuty(CURVES.cpu, c) : null; // the GPU says nothing about the CPU
  else target = c == null && g == null ? null : Math.max(c != null ? curveDuty(CURVES.caseCpu, c) : 0, g != null ? curveDuty(CURVES.caseGpu, g) : 0);
  // Sensor gone (for a case fan, both): run hard rather than guess, and skip the ramp.
  if (target == null) return (st.duty = 100);
  target = Math.max(floor, target);
  if (st.duty == null) st.duty = target; // taking over from the BIOS: start where the curve says
  else st.duty = target > st.duty ? Math.min(target, st.duty + UP * dt) : Math.max(target, st.duty - DOWN * dt);
  return Math.round(st.duty);
}

// st: kept between calls. True while the CPU or GPU is too hot. A lost sensor holds the last answer.
function ceiling(st, temps, dt) {
  for (const k in HOT) {
    const s = (st[k] = st[k] || { secs: 0, on: false }), t = temps[k];
    if (t == null) continue;
    s.secs = t >= HOT[k][0] ? s.secs + dt : 0;
    s.on = s.on ? t >= HOT[k][1] : s.secs >= HOT_S;
  }
  return (st.hot = Object.keys(HOT).some((k) => st[k].on));
}

// Duty for a fan on Smart, Curve or Fixed (f: its settings, temp: its curve's sensor), or null to hand it to the BIOS.
// A smart chipset fan keeps to its own sensor, which has its own 100% point.
function duty(f, st, { temps, temp, hot, dt }, floor) {
  if (f.mode === 'smart') {
    const d = step(st, f.role, temps, dt, floor);
    return hot && f.role !== 'chipset' ? (st.duty = 100) : d;
  }
  if (hot || temps.cpu == null) return 100; // with the CPU sensor lost, nothing would notice the heat
  if (f.mode === 'fixed') return f.fixed ?? 50;
  return real(temp) ? Math.max(floor, curveDuty(f.points, temp, f.shape)) : 100;
}

module.exports = { CURVES, HOT, roleOf, pickTemps, step, ceiling, duty };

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

const roleOf = (name) => (/chipset/i.test(name) ? 'chipset' : /cpu/i.test(name) ? 'cpu' : 'case');

// Sensors from the sidecar's hw list. A 0 °C reading means unreadable, not cold.
function pickTemps(hw) {
  const find = (hwRe, ...names) => {
    for (const re of names) for (const h of hw) if (hwRe.test(h.type)) {
      const s = h.sensors.find((x) => x.type === 'Temperature' && re.test(x.name) && x.value > 0);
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
  } else if (role === 'cpu') target = c != null ? curveDuty(CURVES.cpu, c) : g != null ? curveDuty(CURVES.caseCpu, g) : null;
  else target = c == null && g == null ? null : Math.max(c != null ? curveDuty(CURVES.caseCpu, c) : 0, g != null ? curveDuty(CURVES.caseGpu, g) : 0);
  // Both sensors gone: run hard rather than guess, and skip the ramp.
  if (target == null) return (st.duty = 100);
  target = Math.max(floor, target);
  if (st.duty == null) st.duty = target; // taking over from the BIOS: start where the curve says
  else st.duty = target > st.duty ? Math.min(target, st.duty + UP * dt) : Math.max(target, st.duty - DOWN * dt);
  return Math.round(st.duty);
}

module.exports = { CURVES, roleOf, pickTemps, step };

// Error copy, one place: what main reports in, { t: what happened, p: what it means, btn: [label, data-fix], det: raw text,
// s: one or two words for chips } out, or null when nothing failed. Waiting states are not errors, so they return null.
// Loaded before app.js; main.js uses the word helpers for the tray, test/errors.test.js checks the mapping.
const UNKNOWN = "I can't tell why, so the reason is below as it came.";

const sensorWord = (s) => (/missing|build:sidecar/.test(s.msg) ? 'missing' : s.msg.replace(/^.*, (?=restarting$)/, ''));
const openrgbWord = (o) => o.msg.replace(/ ?openrgb ?/, '');

function sensorErr(st) {
  const m = st.sensors, s = sensorWord(m);
  if (st.guard) return null;
  if (!m.ok && s === 'missing') return { s, t: 'The sensor service is missing from this install.', p: "I can't run fans until you install the latest release again.", btn: ['Open releases', 'releases'] };
  if (!m.ok && s === 'restarting') return { s, t: 'The sensor service stopped.', p: 'I am starting it again, and fans show here when it is back.', det: m.msg };
  if (m.ok && m.admin === false) return { s, t: 'I am not running as admin.', p: 'I need it to reach the fans. Quit me, start me again and click Yes when Windows asks.', btn: ['Quit KelvinRGB', 'quit'] };
  return null;
}
// Why there are no fans to show.
function fanErr(st) {
  const e = sensorErr(st), n = st.controls.length;
  if (e) return n && st.sensors.ok ? null : e;
  if (n || st.guard || !st.sensors.ok || !st.hw.length || !st.setup || st.setup.busy === 'pawnio') return null;
  if (!st.setup.pawnio) return { s: 'no driver', t: 'The PawnIO driver is not running.', p: 'I need it to reach the fan headers on the board.', btn: [st.setup.bundled ? 'Install PawnIO' : 'Get PawnIO', 'pawnio'] };
  return { s: 'no fans', t: 'No fan controller answered.', p: 'Fans on a hub or the GPU are not controlled here.' };
}
// An OpenRGB install that failed (lib/drivers.js installPinned).
function installErr(st) {
  const V = st.drivers, m = V.msg;
  if (!m || V.busy) return null;
  const p = /^Apex is running/.test(m) ? 'Apex was running, so I stopped. Nothing installs while it runs.'
    : /^checksum/.test(m) ? 'The download did not match its checksum, so I did not run it.'
    : /^download failed/.test(m) ? 'The download site answered with an error.'
    : /^installer exit/.test(m) ? 'The installer ended with an error.' : UNKNOWN;
  return { s: 'not installed', t: 'OpenRGB did not install.', p, det: m, btn: V.openrgb.act === '' ? null : V.openrgb.act === 'page' ? ['Get OpenRGB', 'openrgb-page'] : ['Install again', 'openrgb'] }; // act is undefined until the first driver check ends
}
function lightErr(st) {
  const o = st.openrgb, s = openrgbWord(o);
  if (st.guard || o.ok || st.drivers.busy === 'openrgb') return null;
  // Listed by Windows and current, so Install would do nothing: the exe is not where findOpenRgb looks.
  if (s === 'not installed' && st.drivers.openrgb.installed && !st.drivers.openrgb.act) return { s: 'not found', t: 'I could not find OpenRGB.', p: 'Windows lists it as installed, but it is not in Program Files, where I look.', btn: ['Get OpenRGB', 'openrgb-page'] };
  if (s === 'not installed') return installErr(st) || { s, t: 'OpenRGB is not installed.', p: 'I need it to reach your lights.', btn: [st.drivers.openrgb.act === 'page' ? 'Get OpenRGB' : 'Install OpenRGB', 'openrgb'] };
  if (s === 'disconnected') return { s, t: 'OpenRGB disconnected.', p: 'I look for it again every 3 seconds, and lights show here when it is back.' };
  return null;
}
function updateErr(u) {
  if (!u || u.kind !== 'failed') return null;
  const m = u.msg || '', check = u.step === 'check';
  const p = /^(checksum|signature)|bigger than/.test(m) ? 'I could not confirm the download is genuine, so I did not run it.'
    : /^download failed/.test(m) ? 'GitHub did not send the installer.'
    : /^no public release/.test(m) ? 'GitHub has no public release to offer.'
    : /^GitHub answered/.test(m) ? 'GitHub answered with an error.'
    : /^installs only/.test(m) ? 'Updates install only from the installed app.'
    : /^(no installer|installer version|release )/.test(m) ? 'The latest release is missing a part I check, so I left it alone.' : UNKNOWN;
  return { s: check ? 'check failed' : 'update failed', t: check ? 'Could not check for updates.' : 'The update did not install.', p, det: m, btn: ['Check again', 'check'] };
}
// r from main's backup handler: { op: export | import, foreign: the file was read and is not ours, msg }
function backupErr(r) {
  if (!r) return null;
  if (r.foreign) return { t: 'That file is not a KelvinRGB backup.', p: 'Your settings did not change.', btn: ['Choose another file', 'import'] };
  return r.op === 'export' ? { t: 'Could not save the backup.', p: UNKNOWN, det: r.msg, btn: ['Save it again', 'export'] }
    : { t: 'Could not load the backup.', p: UNKNOWN, det: r.msg, btn: ['Choose another file', 'import'] };
}
// c: a conflict row whose service refused to stop. c.holds reads "Holds X" or "Can hide X from KelvinRGB".
const serviceErr = (c) => `I could not stop the service${c.failed.admin ? ' because I am not running as admin' : ''}.${c.holds ? ` It ${c.holds[0].toLowerCase()}${c.holds.slice(1).replace('from KelvinRGB', 'from me')}.` : ''}`;

if (typeof module !== 'undefined') module.exports = { sensorWord, openrgbWord, sensorErr, fanErr, installErr, lightErr, updateErr, backupErr, serviceErr };

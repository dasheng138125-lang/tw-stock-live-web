// TXF night session cross-midnight (user 2026-12-24 07:52: chart
// showed only 00:30–05:00, evening 15:00–23:59 missing vs 籌碼K線
// full 15:00–05:00). Cause: MinuteStore calendar-day buckets +
// latest() returning only the newest bucket. Fix: latestMerged()
// for TXF + sessionWindow treats post-close morning (<08:45) as
// last night's session. Fixture mirrors 2026-12-23 15:00 →
// 2026-12-24 04:59 (open 37450 high 38203 low 37272 close 38162).
// Run: node tests/txf-night-cross-midnight-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra); }
}

const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');

// Extract MinuteStore + sessionWindow from app.js and run with stubs.
const storeStart = app.indexOf('const MinuteStore = {');
const storeEnd = app.indexOf('\n  };', storeStart) + 5;
const winStart = app.indexOf('function sessionWindow(points, opts) {');
const winEnd = app.indexOf('\n  function hmOf', winStart);
check('extracted MinuteStore/sessionWindow', storeStart > 0 && winStart > storeStart);

const sandbox = { console, Math, Date, Intl, JSON, Object, Array, isFinite };
sandbox.window = sandbox; sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(new URL('../js/livejudge.js', import.meta.url), 'utf8'), sandbox, { filename: 'livejudge.js' });
sandbox.TT = sandbox.TaipeiTime;
const lsData = {};
sandbox.LS = { get: (k, d) => (k in lsData ? lsData[k] : d), set: (k, v) => { lsData[k] = v; } };
sandbox.D = { todayIso: () => '2026-12-24' };
vm.runInContext(app.slice(storeStart, storeEnd) + '\nthis.MinuteStore = MinuteStore;', sandbox);
vm.runInContext(app.slice(winStart, winEnd) + '\nthis.sessionWindow = sessionWindow;', sandbox);
const { MinuteStore, sessionWindow, TT } = sandbox;

// Fixture: 1-min points 2026-12-23 15:00 → 2026-12-24 04:59 Taipei.
const startEpoch = Date.UTC(2026, 11, 23, 7, 0, 0) / 1000; // 15:00 Taipei
const pts = [];
for (let i = 0; i < 840; i++) {
  const close = 37450 + i; // monotonic, easy range checks
  pts.push({ epochSec: startEpoch + i * 60, open: close, high: close + 5, low: close - 5, close, volume: 10 });
}
check('fixture spans midnight', TT.taipeiDateIso(pts[0].epochSec) === '2026-12-23'
  && TT.taipeiDateIso(pts[pts.length - 1].epochSec) === '2026-12-24'
  && TT.hms(pts[pts.length - 1].epochSec).startsWith('04:59'));

MinuteStore.save('txf', pts);
const merged = MinuteStore.latestMerged('txf');
check('latestMerged returns full cross-midnight session', merged && merged.points.length === 840,
  merged && String(merged.points.length));
check('merged starts previous evening 15:00', merged && TT.hms(merged.points[0].epochSec).startsWith('15:00')
  && TT.taipeiDateIso(merged.points[0].epochSec) === '2026-12-23');
const latestOnly = MinuteStore.latest('txf');
check('old latest() indeed truncated (regression guard)', latestOnly.points.length === 300,
  String(latestOnly.points.length));

const sess = sessionWindow(merged.points, { txf: true });
check('sessionWindow night full 840 pts', sess.night === true && sess.points.length === 840,
  sess.points.length + ' night=' + sess.night);
check('session start = prev day 15:00', TT.hms(sess.start).startsWith('15:00')
  && TT.taipeiDateIso(sess.start) === '2026-12-23');
check('sessionMinutes 840', sess.sessionMinutes === 840);

// Post-close morning: last point exactly 05:00, viewed 07:51.
const pts0500 = pts.concat([{ epochSec: startEpoch + 840 * 60, open: 38290, high: 38290, low: 38290, close: 38290, volume: 1 }]);
const sess0500 = sessionWindow(pts0500, { txf: true });
check('last point 05:00 still night session', sess0500.night === true && sess0500.points.length === 841,
  sess0500.points.length + ' night=' + sess0500.night);

// Evening in-progress: last point 21:00 same day.
const evening = pts.slice(0, 361);
const sessEve = sessionWindow(evening, { txf: true });
check('evening in-progress night from 15:00', sessEve.night === true && sessEve.points.length === 361
  && TT.taipeiDateIso(sessEve.start) === '2026-12-23');

// Day session unaffected: 08:45–13:45 points.
const dayStart = Date.UTC(2026, 11, 24, 0, 45, 0) / 1000; // 08:45 Taipei
const dayPts = [];
for (let i = 0; i < 300; i++) dayPts.push({ epochSec: dayStart + i * 60, open: 38000, high: 38010, low: 37990, close: 38000 + i, volume: 5 });
const sessDay = sessionWindow(pts.concat(dayPts), { txf: true });
check('day session after 08:45 not night', sessDay.night === false && sessDay.points.length >= 270,
  sessDay.points.length + ' night=' + sessDay.night);

// Wiring: TXF detail uses merged store, never truncated latest('txf').
check('openTxfDetail uses latestMerged', app.includes("MinuteStore.latestMerged('txf')")
  && !app.includes("MinuteStore.latest('txf')"));
check('night note labels 電子盤 range', app.includes("'電子盤 ' + Fmt.mmdd(TT.taipeiDateIso(sess.start)) + ' 15:00–05:00'"));

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

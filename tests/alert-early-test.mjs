// 卡位提醒 09:15 early-slot tests (web v1.1.8 / APK v1.5.6.50 parity).
// Run: node tests/alert-early-test.mjs
// Covers: AlertScan grid (52 slots 09:15-13:30 from 2026-12-28), penguin grid unchanged
// (43 from 09:30), due/missed/epoch logic, computeAlert minute cutoff
// at 09:15 (post-slot bars ignored), 09:35 delegation to compute(),
// dedupe across early+regular slots, and app.js wiring strings.
import fs from 'node:fs';
import vm from 'node:vm';

const sandbox = { console, Intl, Date, Math, JSON, Set, Map, Promise, setTimeout, clearTimeout };
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
const load = f => vm.runInContext(
  fs.readFileSync(new URL('../js/' + f, import.meta.url), 'utf8'), sandbox, { filename: f });
for (const f of ['indicators.js', 'score.js', 'verdict.js', 'livejudge.js', 'paper.js']) load(f);
const A = sandbox.AlertScan;
const P = sandbox.PaperScan;
const PI = sandbox.PaperIntraday;
const Alerts = sandbox.PositionAlerts;

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra != null ? '| ' + extra : ''); }
}

// ---------- grids ----------
check('alert slots 52', A.SLOTS_MIN.length === 52 && A.SLOT_COUNT === 52);
check('slotsForDate pre-extension 46', A.slotsForDate('2026-12-24').length === 46 && A.slotsForDate('2026-12-25').length === 46);
check('slotsForDate 12/28 52', A.slotsForDate('2026-12-28').length === 52);
check('alert slots 09:15..13:30', A.SLOTS_MIN[0] === 555 && A.SLOTS_MIN[51] === 810);
check('alert step 5', A.SLOTS_MIN.every((s, i) => i === 0 || s - A.SLOTS_MIN[i - 1] === 5));
check('early slots', JSON.stringify(A.EARLY_SLOTS) === '[555,560,565]');
check('penguin slots 43 unchanged', P.SLOTS_MIN.length === 43 && P.SLOTS_MIN[0] === 570);
check('penguin window unchanged', P.TRADE_START_MIN === 565 && P.TRADE_END_MIN === 815);

// ---------- due / missed / epoch ----------
check('due 09:15', A.nextDue(555, new Set(), 0)?.slot === '09:15');
check('due 09:19 still 09:15', A.nextDue(559, new Set(), 0)?.slot === '09:15');
check('due 09:20', A.nextDue(560, new Set(['09:15']), 0)?.slot === '09:20');
check('due 09:25', A.nextDue(565, new Set(['09:15', '09:20']), 0)?.slot === '09:25');
check('before 09:15 none', A.nextDue(554, new Set(), 0) === null);
check('executed not due', A.nextDue(557, new Set(['09:15']), 0) === null);
check('currentSlot 09:27', A.currentSlot(567) === 565);
check('currentSlot pre-open null', A.currentSlot(554) === null);
check('no missed inside window', A.missedSlots(559, new Set(), 0).length === 0);
check('09:15 missed after window', JSON.stringify(A.missedSlots(560, new Set(), 0)) === '[555]');
check('missedBefore carried', JSON.stringify(A.nextDue(566, new Set(), 0)?.missedBefore) === '["09:15","09:20"]');
check('missedBefore single', JSON.stringify(A.nextDue(561, new Set(), 0)?.missedBefore) === '["09:15"]');
check('epoch suppresses', !A.missedSlots(700, new Set(), 600).includes(555) &&
  A.missedSlots(700, new Set(), 600).includes(600));
check('all missed after close', A.missedSlots(820, new Set(), 0).length === 52);
check('13:30 slot due', A.nextDue(810, new Set(A.SLOTS_MIN.slice(0,51).map(A.slotLabel)), 0)?.slot === '13:30');
check('doneCount', A.doneCount(new Set(['09:15', '09:30'])) === 2);
check('status n/52', A.statusText(new Set(['09:15']), 554, 0).includes('今日卡位已掃描 1/52'));
check('status next 09:20', A.statusText(new Set(['09:15']), 554, 0).includes('下次卡位掃描 09:20'));

// ---------- computeAlert cutoff ----------
const start = PI.sessionStartEpoch(Date.UTC(2026, 11, 21, 1, 15) / 1000); // 09:15 Taipei
const scanEpoch = start + 900;
const pts = [];
for (let m = 0; m <= 15; m++) {
  const close = 100 + m * 0.07;
  const bucketLow = 99.9 + Math.floor(m / 5) * 0.3;
  pts.push({ epochSec: start + m * 60, open: close, high: close + 0.05, low: bucketLow, close, volume: 1000 });
}
for (let m = 16; m <= 25; m++) {
  pts.push({ epochSec: start + m * 60, open: 90, high: 90.1, low: 89, close: 90, volume: 5000 });
}
const sig = PI.computeAlert(pts, 101.05, scanEpoch);
check('early ready', sig.ready === true);
check('early slope positive', sig.vwapSlope30 != null && sig.vwapSlope30 > 0, 'slope=' + sig.vwapSlope30);
check('early higher lows', sig.higherLows === true && sig.intradayLowBreak === false);
const sigCut = PI.computeAlert(pts.slice(0, 16), 101.05, scanEpoch);
check('post-09:15 bars ignored', sig.vwapDistPct === sigCut.vwapDistPct &&
  sig.vwapSlope30 === sigCut.vwapSlope30 && sig.openingRangeHigh === sigCut.openingRangeHigh);
const sigStd = PI.compute(pts, 101.05, scanEpoch);
check('standard compute cannot fire 09:15', !sigStd.ready || sigStd.vwapSlope30 == null);
check('early not ready 5 bars', PI.computeAlert(pts.slice(0, 5), 100.3, scanEpoch).ready === false);
// 09:35 delegation
const pts35 = [];
for (let m = 0; m <= 35; m++) {
  const close = 100 + m * 0.05;
  pts35.push({ epochSec: start + m * 60, open: close, high: close + 0.05, low: close - 0.1, close, volume: 1000 });
}
const a35 = PI.computeAlert(pts35, 101.75, start + 2100);
const c35 = PI.compute(pts35, 101.75, start + 2100);
check('09:35 delegates to compute', a35.ready === c35.ready &&
  a35.vwapSlope30 === c35.vwapSlope30 && a35.openingRangeHigh === c35.openingRangeHigh &&
  a35.higherLows === c35.higherLows);

// ---------- dedupe across early + regular ----------
function cand(pattern) {
  return {
    code: '2330', name: '測試股', price: 100, score: 60, prevClose: 98, industry: '半導體業',
    verdictPattern: pattern || Alerts.PATTERN_POSITION, adviceCategory: 'POSITION',
    ma10DistPct: 1.0, changePctToday: 2.0, limitUp: 0,
    intradayReady: true, vwapDistPct: 0.8, vwapSlope30: 0.1, openingRangeHigh: null,
    higherLows: true, intradayLowBreak: false,
    alertStopPrice: 97, alertTargetPrice: 112, alertTargetKind: '前高',
    adviceRiskRewardRatio: 4.0
  };
}
const exOf = { '2330': 'tse' };
const [all1, fresh1] = Alerts.evaluate([cand()], [], new Set(), '2026-12-21', '09:15', '09:15', exOf);
check('early slot alert fires', fresh1.length === 1, 'fresh=' + fresh1.length);
const [, fresh2] = Alerts.evaluate([cand()], all1, new Set(), '2026-12-21', '09:30', '09:30', exOf);
check('regular slot dedupes', fresh2.length === 0);
const [, fresh3] = Alerts.evaluate([cand(Alerts.PATTERN_LAUNCH)], all1, new Set(), '2026-12-21', '09:35', '09:35', exOf);
check('upgrade re-alerts', fresh3.length === 1);

// ---------- app.js wiring ----------
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
check('app alert scans wired', app.includes('function runAlertScan(') && app.includes('function checkAlertScans()'));
check('app alert epoch stamp', app.includes("LS.get('alert_epoch'") && app.includes('alert_enabled_since'));
check('app alert done on penguin scan', app.includes("alog[today][slotLabel] = { st: 'done'"));
check('app card text dynamic end', app.includes('卡位提醒掃描（09:15–') && app.includes('伺服器企鵝掃描（09:15–'));
check('app status text', app.includes('alertStatusText()'));
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
check('sw v30', sw.includes('twstock-web-v42') && sw.includes('?v=42'));
check('about v1.1.21', app.includes('網頁版 v1.1.33') && app.includes('App v1.5.6.51'));

console.log(`ALERT-EARLY pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);

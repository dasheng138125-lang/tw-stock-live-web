// Paper validation （紙上驗證） unit tests: synthetic tick sequences prove
// entry/exit/fees/idempotency/no-backfill/C-confirmation/day counting.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPaperValidation, metricsOf } from '../paper-validation.mjs';

let pass = 0, fail = 0;
const ok = (c, n) => { if (c) pass++; else { fail++; console.log('FAIL', n); } };
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-test-'));
const PV = createPaperValidation({
  statePath: path.join(tmp, 'state/paper-validation.json'),
  reportsDir: path.join(tmp, 'paper-reports'),
  summaryPath: path.join(tmp, 'data/paper_validation.json'),
  log: () => {}
});
const start = Date.UTC(2026, 11, 22, 1, 0, 0) / 1000; // 2026-12-22 09:00 Taipei
const bar = (min, close, hi, lo) => ({ endEpoch: start + min * 60, close, high: hi ?? close, low: lo ?? close, vwap: close, ma5: close, volume: 1000 });
function barsUpto(min, priceFn) {
  const out = [];
  for (let m = 5; m <= min; m += 5) out.push(priceFn(m));
  return out;
}
const buyMarker = (min, price, extra = {}) => Object.assign(
  { buy: true, type: '站上均價線', epochSec: start + min * 60, price, rangeBound: false }, extra);
const sellMarker = (min, price, extra = {}) => Object.assign(
  { buy: false, type: '跌破均價線', epochSec: start + min * 60, price, rangeBound: false }, extra);
function cacheOf(entries) { return new Map(entries); }
function tick(today, nowMin, cache) {
  return PV.processTick({ today, nowSec: start + nowMin * 60, nowMin: 540 + nowMin,
    sessionStartEpoch: start, cache, prices: {} });
}

// --- Day 1: A enters on price cross; C waits for MA confirmation ---
const bars1 = barsUpto(60, m => bar(m, 100 + m / 10, 100 + m / 10 + 0.5, 100 + m / 10 - 0.5));
const mA1 = [buyMarker(30, 103)];
const mC1 = [buyMarker(30, 103, { maConfirmedEpochSec: start + 40 * 60, maConfirmedPrice: 104 })];
let r = tick('2026-12-22', 35, cacheOf([['2330', { name: '台積電', rr: 2.5, bars5: bars1.filter(b => b.endEpoch <= start + 35 * 60), markersA: mA1, markersC: mC1 }]]));
ok(r.state.tradingDays.length === 0, 'day not counted with <20 codes (holiday guard)');
// pad cache to >=20 codes for day counting
const pad = [];
for (let i = 0; i < 25; i++) pad.push(['9' + String(100 + i), { name: 'x', rr: 2, bars5: bars1, markersA: [], markersC: [] }]);
r = tick('2026-12-22', 35, cacheOf([['2330', { name: '台積電', rr: 2.5, bars5: bars1.filter(b => b.endEpoch <= start + 35 * 60), markersA: mA1, markersC: mC1 }], ...pad]));
ok(r.state.tradingDays.length === 1 && r.summary.dayIndex === 1, 'trading day 1 counted');
ok(!!r.state.strategies.A.positions['2330'], 'A entered at signal bar');
ok(r.state.strategies.A.positions['2330'].entryPrice === 103, 'A entry price = signal bar close');
ok(!r.state.strategies.C.positions['2330'], 'C waits for MA confirmation bar');
// idempotency: same tick again -> no duplicate
r = tick('2026-12-22', 35, cacheOf([['2330', { name: '台積電', rr: 2.5, bars5: bars1.filter(b => b.endEpoch <= start + 35 * 60), markersA: mA1, markersC: mC1 }], ...pad]));
ok(Object.keys(r.state.strategies.A.positions).length === 1 && r.state.strategies.A.trades.length === 0, 'idempotent re-tick');
// C enters at MA-confirm bar 09:40 @104
r = tick('2026-12-22', 42, cacheOf([['2330', { name: '台積電', rr: 2.5, bars5: bars1.filter(b => b.endEpoch <= start + 42 * 60), markersA: mA1, markersC: mC1 }], ...pad]));
ok(!!r.state.strategies.C.positions['2330'] && r.state.strategies.C.positions['2330'].entryPrice === 104, 'C entered at MA-confirm bar');
// opposite signal exits both at bar close; fees applied
const mA2 = [...mA1, sellMarker(55, 105.5)];
const mC2 = [...mC1, sellMarker(55, 105.5)];
r = tick('2026-12-22', 57, cacheOf([['2330', { name: '台積電', rr: 2.5, bars5: bars1.filter(b => b.endEpoch <= start + 57 * 60), markersA: mA2, markersC: mC2 }], ...pad]));
ok(r.state.strategies.A.trades.length === 1 && r.state.strategies.C.trades.length === 1, 'opposite signal exits both');
const tA = r.state.strategies.A.trades[0];
ok(tA.exitReason.startsWith('反向訊號'), 'A exit reason opposite signal');
ok(near(tA.net, (105.5 * (1 - 0.001425 - 0.0015)) / (103 * (1 + 0.001425)) - 1, 0.0002), 'net includes fees+tax');
ok(r.state.strategies.C.trades[0].net < tA.net, 'C later entry -> lower net on same exit');

// --- stop-loss and take-profit (ticks stay monotonic after tick 57) ---
const bars2 = barsUpto(90, m => m < 65 ? bar(m, 100) : bar(m, 100, 101, 96.5)); // low hits -3% stop (97) at bar 65
r = tick('2026-12-22', 67, cacheOf([['2317', { name: '鴻海', rr: 3, bars5: bars2.filter(b => b.endEpoch <= start + 67 * 60), markersA: [buyMarker(60, 100)], markersC: [buyMarker(60, 100)] }], ...pad]));
ok(!!r.state.strategies.A.positions['2317'], 'stop-test position opened');
r = tick('2026-12-22', 72, cacheOf([['2317', { name: '鴻海', rr: 3, bars5: bars2.filter(b => b.endEpoch <= start + 72 * 60), markersA: [buyMarker(60, 100)], markersC: [buyMarker(60, 100)] }], ...pad]));
ok(r.state.strategies.A.trades.some(t => t.code === '2317' && t.exitReason === '停損-3%' && near(t.exitPrice, 97, 0.01)), 'stop-loss fills at -3%');
const bars3 = barsUpto(120, m => m < 80 ? bar(m, 100) : bar(m, 100, 107, 99)); // high hits +6% TP at bar 80
r = tick('2026-12-22', 82, cacheOf([['2454', { name: '聯發科', rr: 3, bars5: bars3.filter(b => b.endEpoch <= start + 82 * 60), markersA: [buyMarker(75, 100)], markersC: [buyMarker(75, 100)] }], ...pad]));
ok(!!r.state.strategies.A.positions['2454'], 'tp-test position opened');
r = tick('2026-12-22', 87, cacheOf([['2454', { name: '聯發科', rr: 3, bars5: bars3.filter(b => b.endEpoch <= start + 87 * 60), markersA: [buyMarker(75, 100)], markersC: [buyMarker(75, 100)] }], ...pad]));
ok(r.state.strategies.A.trades.some(t => t.code === '2454' && t.exitReason === '停利+6%' && near(t.exitPrice, 106, 0.01)), 'take-profit fills at +6%');

// --- no backfill: entry actionable during a missed window is skipped ---
const bars4 = barsUpto(180, m => bar(m, 50));
r = tick('2026-12-22', 90, cacheOf(pad)); // tick at 10:30
r = tick('2026-12-22', 150, cacheOf([['2301', { name: '光寶科', rr: 3, bars5: bars4, markersA: [buyMarker(110, 50)], markersC: [buyMarker(110, 50)] }], ...pad]));
ok(!r.state.strategies.A.positions['2301'], 'stale entry in missed window skipped (no backfill)');
ok(r.state.strategies.A.skippedStale >= 1, 'stale skip counted');
ok(r.state.days['2026-12-22'].missedWindows.length >= 1, 'missed window recorded');

// --- R:R<1 gate + range-bound gate ---
r = tick('2026-12-22', 157, cacheOf([['2412', { name: '中華電', rr: 0.6, bars5: bars4, markersA: [buyMarker(155, 50)], markersC: [buyMarker(155, 50)] }], ...pad]));
ok(!r.state.strategies.A.positions['2412'], 'R:R<1 buy skipped');
r = tick('2026-12-22', 162, cacheOf([['2412', { name: '中華電', rr: 3, bars5: bars4, markersA: [buyMarker(160, 50, { rangeBound: true })], markersC: [buyMarker(160, 50, { rangeBound: true })] }], ...pad]));
ok(!r.state.strategies.A.positions['2412'], 'range-bound buy skipped');

// --- 13:25 exit + finalize + report ---
const bars5 = barsUpto(265, m => bar(m, 50));
r = tick('2026-12-22', 262, cacheOf([['2308', { name: '台達電', rr: 3, bars5: bars5.filter(b => b.endEpoch <= start + 262 * 60), markersA: [buyMarker(260, 50)], markersC: [buyMarker(260, 50)] }], ...pad]));
ok(!!r.state.strategies.A.positions['2308'], 'late entry open before 13:25');
r = PV.processTick({ today: '2026-12-22', nowSec: start + 270 * 60, nowMin: 810, sessionStartEpoch: start,
  cache: cacheOf([['2308', { name: '台達電', rr: 3, bars5, markersA: [buyMarker(260, 50)], markersC: [buyMarker(260, 50)] }], ...pad]), prices: {} });
ok(r.state.strategies.A.trades.some(t => t.code === '2308' && t.exitReason === '13:25收盤'), '13:25 close exit');
ok(r.state.days['2026-12-22'].finalized === true, 'day finalized after 13:35');
ok(fs.existsSync(path.join(tmp, 'paper-reports/2026-12-22.md')), 'daily report written');
const report = fs.readFileSync(path.join(tmp, 'paper-reports/2026-12-22.md'), 'utf8');
ok(report.includes('第 1 / 10 個交易日'), 'report carries day counter');
ok(report.includes('紙上驗證・虛擬・非投資建議'), 'report carries paper label');

// --- metrics sanity ---
const m = metricsOf(r.state.strategies.A.trades);
ok(m.trades === r.state.strategies.A.trades.length && m.winRate >= 0 && m.winRate <= 1, 'metrics computed');
ok(Array.isArray(m.equityCurve) && m.equityCurve.length === 1, 'equity curve one day');

// --- 10-day completion freeze ---
const dates = ['2026-12-23', '2026-12-24', '2026-12-25', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-04', '2027-01-05'];
for (const d of dates) {
  const s0 = Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), 1, 0, 0) / 1000;
  const b = [];
  for (let mm = 5; mm <= 265; mm += 5) b.push({ endEpoch: s0 + mm * 60, close: 50, high: 50, low: 50, vwap: 50, ma5: 50, volume: 1000 });
  const c = new Map(pad.map(([code, v]) => [code, Object.assign({}, v, { bars5: b })]));
  PV.processTick({ today: d, nowSec: s0 + 30 * 60, nowMin: 570, sessionStartEpoch: s0, cache: c, prices: {} });
  r = PV.processTick({ today: d, nowSec: s0 + 270 * 60, nowMin: 810, sessionStartEpoch: s0, cache: c, prices: {} });
}
ok(r.state.tradingDays.length === 10, '10 trading days counted');
ok(r.state.completed === true && r.state.status === 'completed', 'validation completed + frozen');
ok(fs.existsSync(path.join(tmp, 'paper-reports/final-comparison.md')), 'final comparison written');
ok(r.summary.completed === true && r.summary.finalComparison != null, 'summary carries completion flag');
const before = JSON.stringify(r.state.strategies.A.trades.length);
r = PV.processTick({ today: '2027-01-06', nowSec: start, nowMin: 570, sessionStartEpoch: start, cache: cacheOf(pad), prices: {} });
ok(JSON.stringify(r.state.strategies.A.trades.length) === before && r.state.tradingDays.length === 10, 'no processing after freeze');

console.log(`paper-validation-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

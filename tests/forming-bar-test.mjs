// Forming daily candle (2026-12-21 fix: 當日K棒沒出來).
// Root cause: quote dates are YYYYMMDD, bars are ISO; withLiveBar
// compared them raw so today's candle never appended. The chart
// now uses LiveJudge.withFormingBar; score/verdict stay on
// completedBars (last completed close).
// Run: node tests/forming-bar-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const sandbox = { window: {}, console, Intl, Date, Math, JSON, Set, Map, Promise, setTimeout, clearTimeout };
sandbox.window = sandbox;
vm.createContext(sandbox);
for (const f of ['indicators.js', 'score.js', 'verdict.js', 'livejudge.js', 'chart.js']) {
  vm.runInContext(fs.readFileSync(new URL('../js/' + f, import.meta.url), 'utf8'), sandbox, { filename: f });
}
const { Indicators, BullBear, LiveJudge, KChart } = sandbox;

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra); }
}
function approx(name, got, want, tol = 1e-9) {
  check(name, got != null && Math.abs(got - want) <= tol, 'got=' + got + ' want=' + want);
}

// Taipei epoch helper: 2026-12-21 09:26 Taipei = 01:26 UTC.
const tpe = (iso, h, mi) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), h - 8, mi, 0) / 1000;
const MON_0926 = tpe('2026-12-21', 9, 26);   // Monday, in session
const MON_1500 = tpe('2026-12-21', 15, 0);   // Monday, after close
const SAT_1000 = tpe('2026-12-19', 10, 0);   // Saturday

// Fixture bars through Friday 2026-12-18 (25 bars, closes rising 1/day).
function mkBars(endIso, n, baseClose) {
  const out = [];
  let d = new Date(endIso + 'T00:00:00Z');
  while (out.length < n) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      const i = out.length;
      const close = baseClose - i; // newest first while building
      out.push({ date: d.toISOString().slice(0, 10), open: close - 0.5, high: close + 1, low: close - 1.5, close, volumeShares: 10000000 + i * 1000, isLive: false });
    }
    d = new Date(d.getTime() - 86400000);
  }
  return out.reverse();
}
const bars = mkBars('2026-12-18', 25, 211); // last close 211 on 12/18
check('fixture last bar 2026-12-18 close 211', bars[bars.length - 1].date === '2026-12-18' && bars[bars.length - 1].close === 211);

// Live quote Monday 09:26 （光寶科-like): open 213, high 217, low 211, last 216.5
const q = { date: '20261221', livePrice: 216.5, price: 216.5, open: 213, high: 217, low: 211, volumeLots: 5200, prevClose: 211 };

// 1) In-session: chart gains today's forming candle with quote OHLC.
const chart = LiveJudge.withFormingBar(bars, q, MON_0926);
const last = chart[chart.length - 1];
check('forming appended (len+1)', chart.length === bars.length + 1, 'len=' + chart.length);
check('forming date today', last.date === '2026-12-21');
check('forming isLive', last.isLive === true);
approx('forming open', last.open, 213);
approx('forming high', last.high, 217);
approx('forming low', last.low, 211);
approx('forming close = live price', last.close, 216.5);
check('forming volume = cumulative lots*1000', last.volumeShares === 5200000, 'vol=' + last.volumeShares);
check('prior bars untouched', chart[chart.length - 2].date === '2026-12-18' && chart[chart.length - 2].close === 211);

// 2) Score basis: completedBars excludes today; score identical to
//    scoring the raw fixture bars (no score-input change).
const completed = LiveJudge.completedBars(bars, MON_0926);
check('completed ends 12/18', completed[completed.length - 1].date === '2026-12-18');
const sRaw = BullBear.score(bars, Indicators.compute(bars), null).total;
const sCompleted = BullBear.score(completed, Indicators.compute(completed), null).total;
check('score unchanged (completed == raw fixture)', sRaw === sCompleted, sRaw + ' vs ' + sCompleted);
// A today partial bar inside fetched bars must not enter scoring in-session.
const barsWithPartial = bars.concat([{ date: '2026-12-21', open: 213, high: 217, low: 211, close: 216.5, volumeShares: 5200000, isLive: false }]);
check('completed drops in-session today partial', LiveJudge.completedBars(barsWithPartial, MON_0926).length === bars.length);
const chartFromPartial = LiveJudge.withFormingBar(barsWithPartial, q, MON_0926);
check('chart dedupes today partial (single 12/21 bar)', chartFromPartial.filter(b => b.date === '2026-12-21').length === 1 && chartFromPartial[chartFromPartial.length - 1].isLive === true);

// 3) MA10 / Bollinger on chart bars include the forming close.
const closes = chart.map(b => b.close);
const ma10 = Indicators.sma(closes, 10);
const wantMa10 = closes.slice(-10).reduce((s, v) => s + v, 0) / 10;
approx('MA10 includes forming close', ma10[ma10.length - 1], wantMa10);
const boll = Indicators.bollinger(closes, 20, 2);
check('Bollinger last point uses forming close', boll.upper[boll.upper.length - 1] != null && boll.upper[boll.upper.length - 1] > wantMa10);

// 4) Weekly/monthly aggregation carries the forming candle.
const weekly = KChart.aggregateBars(chart, 'week');
const wLast = weekly[weekly.length - 1];
check('weekly last candle isLive', wLast.isLive === true);
approx('weekly close = forming close', wLast.close, 216.5);
approx('weekly high includes forming high', wLast.high, 217);
const monthly = KChart.aggregateBars(chart, 'month');
approx('monthly close = forming close', monthly[monthly.length - 1].close, 216.5);
check('monthly last candle isLive', monthly[monthly.length - 1].isLive === true);
// Week of 12/21 starts Monday: weekly candle contains only today.
check('weekly candle dated 12/21 (new week)', wLast.date === '2026-12-21');

// 5) After close: official today bar stands alone, no duplicate.
const barsOfficial = bars.concat([{ date: '2026-12-21', open: 213, high: 218, low: 211, close: 217.5, volumeShares: 30000000, isLive: false }]);
const afterClose = LiveJudge.withFormingBar(barsOfficial, q, MON_1500);
check('post-close single today bar', afterClose.filter(b => b.date === '2026-12-21').length === 1);
check('post-close uses official close', afterClose[afterClose.length - 1].close === 217.5 && afterClose[afterClose.length - 1].isLive === false);
check('post-close completed includes today', LiveJudge.completedBars(barsOfficial, MON_1500)[barsOfficial.length - 1].date === '2026-12-21');

// 6) Weekend: no phantom candle (quote dated Friday).
const qFri = Object.assign({}, q, { date: '20261218' });
const sat = LiveJudge.withFormingBar(bars, qFri, SAT_1000);
check('weekend no forming candle', sat.length === bars.length && sat[sat.length - 1].date === '2026-12-18');
// Weekday holiday: quote not dated today -> no forming candle.
const holiday = LiveJudge.withFormingBar(bars, qFri, MON_0926);
check('holiday (stale quote date) no forming candle', holiday.length === bars.length);
// Pre-open Monday 08:30: no forming candle yet.
check('pre-open no forming candle', LiveJudge.withFormingBar(bars, q, tpe('2026-12-21', 8, 30)).length === bars.length);
// No live price (not traded yet): no forming candle.
check('no livePrice no forming candle', LiveJudge.withFormingBar(bars, Object.assign({}, q, { livePrice: null }), MON_0926).length === bars.length);

// 7) Quote date formats all normalize.
for (const dfmt of ['20261221', '2026-12-21', '2026/12/21']) {
  const c = LiveJudge.withFormingBar(bars, Object.assign({}, q, { date: dfmt }), MON_0926);
  check('quote date format ' + dfmt, c.length === bars.length + 1);
}
// OHLC clamping: high below live price is raised to live.
const clamped = LiveJudge.withFormingBar(bars, Object.assign({}, q, { high: 215, low: 214 }), MON_0926);
approx('high clamped >= close', clamped[clamped.length - 1].high, 216.5);
approx('low clamped <= open', clamped[clamped.length - 1].low, 213);

console.log('\n' + pass + ' pass, ' + fail + ' fail');
process.exit(fail ? 1 : 0);

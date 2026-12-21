// Post-close K-bar bridge + close-bar cache (2026-12-21 14:15 bug:
// 聯發科 detail showed 資料日 12/18 after close — the forming candle
// vanished at 13:30 while STOCK_DAY had not published 12/21 yet).
// Fix: post-close bridge bar synthesized from the quote OHLC,
// persisted to localStorage (twstock_closebar_<code>), replaced by
// the official bar on arrival; fetch-failure falls back to cache.
// Run: node tests/postclose-bridge-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra); }
}

// localStorage stub with a shared backing store so a "reload"
// (fresh sandbox) sees the same persisted cache.
function mkStorage(backing) {
  return {
    getItem: k => (k in backing ? backing[k] : null),
    setItem: (k, v) => { backing[k] = String(v); },
    removeItem: k => { delete backing[k]; }
  };
}
function mkSandbox(backing) {
  const sandbox = { console, Intl, Date, Math, JSON, Set, Map, Promise, setTimeout, clearTimeout, localStorage: mkStorage(backing) };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const f of ['indicators.js', 'score.js', 'verdict.js', 'livejudge.js', 'chart.js']) {
    vm.runInContext(fs.readFileSync(new URL('../js/' + f, import.meta.url), 'utf8'), sandbox, { filename: f });
  }
  return sandbox;
}

const tpe = (iso, h, mi) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), h - 8, mi, 0) / 1000;
const MON_1335 = tpe('2026-12-21', 13, 35);
const MON_1415 = tpe('2026-12-21', 14, 15);
const MON_1530 = tpe('2026-12-21', 15, 30);
const MON_0926 = tpe('2026-12-21', 9, 26);
const TUE_0830 = tpe('2026-12-22', 8, 30);
const SAT_1000 = tpe('2026-12-19', 10, 0);

function mkBars(endIso, n, baseClose) {
  const out = [];
  let d = new Date(endIso + 'T00:00:00Z');
  while (out.length < n) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      const i = out.length;
      const close = baseClose - i;
      out.push({ date: d.toISOString().slice(0, 10), open: close - 0.5, high: close + 1, low: close - 1.5, close, volumeShares: 10000000 + i * 1000, isLive: false });
    }
    d = new Date(d.getTime() - 86400000);
  }
  return out.reverse();
}
// Bars through Friday 12/18 (official 12/21 not published yet).
const bars = mkBars('2026-12-18', 25, 3630);
// 聯發科-like post-close quote: close 3,830 (+5.51%), dated today.
const qClose = { code: '2454', date: '20261221', livePrice: 3830, price: 3830, open: 3700, high: 3860, low: 3680, volumeLots: 11112, prevClose: 3630 };

const backing = {};
const sb = mkSandbox(backing);
const { LiveJudge, KChart } = sb;

// 1) Post-close bridge at 13:35 / 14:15 / 15:30 (official absent).
for (const [label, now] of [['13:35', MON_1335], ['14:15', MON_1415], ['15:30', MON_1530]]) {
  const chart = LiveJudge.withFormingBar(bars, qClose, now);
  const last = chart[chart.length - 1];
  check(label + ' bridge appended', chart.length === bars.length + 1 && last.date === '2026-12-21', 'len=' + chart.length + ' last=' + last.date);
  check(label + ' bridge isPostClose not isLive', last.isPostClose === true && !last.isLive);
  check(label + ' bridge OHLC from quote', last.open === 3700 && last.high === 3860 && last.low === 3680 && last.close === 3830);
  check(label + ' bridge volume from quote', last.volumeShares === 11112000);
}
// Cache persisted by the bridge.
const cached = LiveJudge.closeCacheGet('2454');
check('close cache written', !!cached && cached.date === '2026-12-21' && cached.close === 3830 && cached.source === 'quote', JSON.stringify(cached));

// 2) Score basis unchanged: completedBars still ends 12/18 post-close.
const completed = LiveJudge.completedBars(bars, MON_1415);
check('score basis stays 12/18 until official', completed[completed.length - 1].date === '2026-12-18');

// 3) Official bar arrival replaces bridge, no duplicate, cache refreshed.
const official = { date: '2026-12-21', open: 3700, high: 3860, low: 3680, close: 3825, volumeShares: 11120000, isLive: false };
const barsOfficial = bars.concat([official]);
const chartOff = LiveJudge.withFormingBar(barsOfficial, qClose, MON_1530);
check('official replaces bridge (no dup)', chartOff.length === barsOfficial.length && chartOff.filter(b => b.date === '2026-12-21').length === 1);
check('official close wins', chartOff[chartOff.length - 1].close === 3825 && !chartOff[chartOff.length - 1].isPostClose);
const cachedOff = LiveJudge.closeCacheGet('2454');
check('cache refreshed to official', cachedOff.close === 3825 && cachedOff.source === 'official');

// 4) Fetch failure post-close: quote null -> cached bar fills the gap.
const chartFail = LiveJudge.withFormingBar(bars, { code: '2454', date: '', livePrice: null, price: null }, MON_1415);
const lastFail = chartFail[chartFail.length - 1];
check('fetch-failure uses cache', chartFail.length === bars.length + 1 && lastFail.date === '2026-12-21' && lastFail.fromCache === true && lastFail.close === 3825);
check('cache bar carries savedAt', lastFail.cacheSavedAt === MON_1530);
// Quote entirely null: no code -> cannot look up cache, bars stand.
check('null quote no phantom', LiveJudge.withFormingBar(bars, null, MON_1415).length === bars.length);

// 5) Reload next morning: fresh sandbox, same storage. Official still
//    unpublished; quote dated yesterday (livePrice null pre-open).
const sb2 = mkSandbox(backing);
const qTue = { code: '2454', date: '20261221', livePrice: null, price: 3830, open: 3700, high: 3860, low: 3680, volumeLots: 11112, prevClose: 3630 };
const chartTue = sb2.LiveJudge.withFormingBar(bars, qTue, TUE_0830);
check('next-morning bridge from stale quote', chartTue.length === bars.length + 1 && chartTue[chartTue.length - 1].date === '2026-12-21' && chartTue[chartTue.length - 1].isPostClose === true);
const chartTueFail = sb2.LiveJudge.withFormingBar(bars, { code: '2454', date: '', livePrice: null, price: null }, TUE_0830);
check('next-morning cache survives reload', chartTueFail.length === bars.length + 1 && chartTueFail[chartTueFail.length - 1].fromCache === true);

// 6) Weekend: official Friday present -> nothing appended; Friday
//    missing -> bridge is Friday's real bar, never a Saturday phantom.
const qFri = { code: '2454', date: '20261218', livePrice: null, price: 3630, open: 3625, high: 3650, low: 3610, volumeLots: 9000, prevClose: 3600 };
check('weekend official present: no append', sb.LiveJudge.withFormingBar(bars, qFri, SAT_1000).length === bars.length);
const barsThu = mkBars('2026-12-17', 25, 3600);
const chartSat = sb.LiveJudge.withFormingBar(barsThu, qFri, SAT_1000);
check('weekend bridges Friday only', chartSat.length === barsThu.length + 1 && chartSat[chartSat.length - 1].date === '2026-12-18');

// 7) Pre-open Monday with Friday quote: no phantom Monday bar.
check('pre-open no phantom', sb.LiveJudge.withFormingBar(bars, qFri, tpe('2026-12-21', 8, 30)).length === bars.length);

// 8) Intraday forming unchanged.
const qLive = { code: '2454', date: '20261221', livePrice: 3750, price: 3750, open: 3700, high: 3760, low: 3680, volumeLots: 5000, prevClose: 3630 };
const chartLive = sb.LiveJudge.withFormingBar(bars, qLive, MON_0926);
check('intraday forming still isLive', chartLive[chartLive.length - 1].isLive === true && chartLive[chartLive.length - 1].close === 3750);

// 9) Weekly/monthly aggregation propagates the bridge flag.
const chartBridge = sb.LiveJudge.withFormingBar(bars, qClose, MON_1415);
const wk = KChart.aggregateBars(chartBridge, 'week');
check('weekly candle carries bridge', wk[wk.length - 1].isPostClose === true && wk[wk.length - 1].close === 3830);
const mo = KChart.aggregateBars(chartBridge, 'month');
check('monthly candle carries bridge', mo[mo.length - 1].isPostClose === true && mo[mo.length - 1].close === 3830);

// 10) Static wiring: fetchBars no longer freezes on savedDate===today;
//     labels present in app.js.
const dataSrc = fs.readFileSync(new URL('../js/data.js', import.meta.url), 'utf8');
check('fetchBars cache gate uses expectedLastBarDate + fetchedAtSec throttle',
  dataSrc.includes('lastBarDate >= expectedLastBarDate()') && dataSrc.includes('fetchedAtSec') && !dataSrc.includes('cached.savedDate === today ||'));
const appSrc = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
check('app labels bridge/cache', appSrc.includes('盤後・官方資料待更新') && appSrc.includes('盤後快取') && appSrc.includes('barStateSuffix'));
const chartSrc = fs.readFileSync(new URL('../js/chart.js', import.meta.url), 'utf8');
check('chart draws post-close dashed frame', chartSrc.includes('isPostClose') && chartSrc.includes('setLineDash'));

console.log('\npostclose-bridge: pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);

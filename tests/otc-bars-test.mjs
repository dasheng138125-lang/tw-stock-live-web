// OTC bars snapshot tests (user 2026-12-20: 華星光 4979 detail showed
// 「日K資料暫時抓不到」+ a placeholder 50 中性 badge).
// Verifies: TPEx snapshot files convert to real bars, score/verdict compute
// from them, and the 資料不足 badge guards exist in app.js.
// Run: node tests/otc-bars-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const sandbox = { window: {}, console, Intl, Date, Math, JSON, Set, Map, Promise, setTimeout, clearTimeout };
sandbox.window = sandbox;
vm.createContext(sandbox);
for (const f of ['indicators.js', 'score.js', 'verdict.js', 'livejudge.js']) {
  vm.runInContext(fs.readFileSync(new URL('../js/' + f, import.meta.url), 'utf8'), sandbox, { filename: f });
}
const { Indicators, BullBear, PatternVerdict } = sandbox;

let pass = 0, fail = 0;
function check(name, ok, extra) {
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' | ' + extra : ''));
  ok ? pass++ : fail++;
}
const num = s => { const v = parseFloat(String(s).replace(/,/g, '')); return isNaN(v) ? null : v; };

// --- snapshot -> bars (same conversion as data.js otcSnapshotBars) ---
const ix = JSON.parse(fs.readFileSync(new URL('../data/otc-bars/index.json', import.meta.url), 'utf8'));
check('snapshot index has dates+codes', ix.dates.length >= 200 && ix.codes.includes('4979'),
  ix.dates.length + ' days, ' + ix.codes.length + ' codes, last=' + ix.dates[ix.dates.length - 1]);

function snapBars(code) {
  const j = JSON.parse(fs.readFileSync(new URL('../data/otc-bars/' + code + '.json', import.meta.url), 'utf8'));
  const bars = [];
  for (let i = 0; i < ix.dates.length; i++) {
    const close = num(j.c && j.c[i]);
    if (close == null) continue;
    bars.push({ date: ix.dates[i], open: num(j.o && j.o[i]) ?? close, high: num(j.h && j.h[i]) ?? close,
      low: num(j.l && j.l[i]) ?? close, close, volumeShares: parseInt(j.v && j.v[i], 10) || 0, isLive: false });
  }
  return bars;
}

const bars = snapBars('4979');
check('4979 bars >= 200', bars.length >= 200, bars.length + ' bars');
const last = bars[bars.length - 1];
check('4979 last bar = 2026-12-18 O283 H290 L261 C270 V15980409',
  last.date === '2026-12-18' && last.open === 283 && last.high === 290 && last.low === 261 &&
  last.close === 270 && last.volumeShares === 15980409, JSON.stringify(last));
check('4979 bars strictly ascending, all finite',
  bars.every((b, i) => (i === 0 || b.date > bars[i - 1].date) && [b.open, b.high, b.low, b.close].every(Number.isFinite)));

// cross-check a mid bar against FinMind (independent source)
{
  const r = await fetch('https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockPrice&data_id=4979&start_date=2026-12-01&end_date=2026-12-18');
  const j = await r.json();
  const fm = (j.data || []).find(x => x.date === '2026-12-18');
  check('4979 12/18 matches FinMind', !!fm && fm.close === 270 && fm.open === 283 && fm.Trading_Volume === 15980409,
    fm ? JSON.stringify(fm) : 'FinMind unavailable');
}

// --- score + verdict compute from snapshot bars (the user-visible fix) ---
const ind = Indicators.compute(bars);
const score = BullBear.score(bars, ind, null);
check('4979 score computed from real bars', typeof score.total === 'number' && score.total >= 0 && score.total <= 100,
  'total=' + score.total + ' label=' + score.label);
const verdict = PatternVerdict.analyze(bars, ind, score, null, false, false);
check('4979 verdict computed', !!verdict && !!verdict.pattern && verdict.pattern !== '資料不足' && !!verdict.priceAdvice,
  verdict ? verdict.pattern + '/' + verdict.rating + ' advice=' + (verdict.priceAdvice && verdict.priceAdvice.category) : 'null');

// a second OTC name from the pool for breadth
const bars2 = snapBars('6488');
check('6488 （環球晶） bars >= 200', bars2.length >= 200, bars2.length + ' bars, last=' + (bars2[bars2.length - 1] || {}).date);

// --- badge guards + wiring (source assertions) ---
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
check('detail head badge guarded by liveBars>=25', app.includes('c.liveBars.length >= 25') && app.includes("'<span class=\"score-badge na\">資料不足</span>'"));
check('empty-bars card has retry button', app.includes('bars-retry'));
const data = fs.readFileSync(new URL('../js/data.js', import.meta.url), 'utf8');
check('data.js uses OTC snapshot primary', data.includes('otcSnapshotBars') && data.includes('data/otc-bars/index.json'));
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
check('SW v10 + otc-bars cache branch', sw.includes('twstock-web-v10') && sw.includes('/data/otc-bars/'));
const idx = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
check('index.html assets ?v=10', idx.includes('js/data.js?v=10') && idx.includes('js/app.js?v=10') && !idx.includes('?v=9'));

console.log('\n' + pass + ' pass, ' + fail + ' fail');
process.exit(fail ? 1 : 0);

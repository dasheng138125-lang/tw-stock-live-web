import fs from 'node:fs';
import vm from 'node:vm';
const src = fs.readFileSync(new URL('../js/indicators.js', import.meta.url), 'utf8');
const ctx = { window: {} }; vm.createContext(ctx); vm.runInContext(src, ctx);
const I = ctx.window.Indicators;
let p = 0, f = 0; const c = (n, v) => { v ? p++ : f++; console.log(v ? 'PASS' : 'FAIL', n); };
// 12 bars, lows: oldest two are lowest (must roll out of 10-day window)
const bars = Array.from({ length: 12 }, (_, i) => ({
  date: '2026-12-' + String(i + 1).padStart(2, '0'),
  open: 100, high: 110, close: 105, volumeShares: 1000,
  low: i === 0 ? 80 : i === 1 ? 85 : 90 + i,
}));
const r = I.rollingLow(bars, 10, null);
c('rolling 10d excludes oldest 2', r.low === 92 && r.count === 10 && r.from === '2026-12-03' && r.to === '2026-12-12');
const r2 = I.rollingLow(bars, 10, '2026-12-12'); // intraday: today forming excluded
c('exclude today forming bar', r2.to === '2026-12-11' && r2.low === 85 && r2.from === '2026-12-02' && r2.count === 10);
const r3 = I.rollingLow([...bars, { date: '2026-12-13', open: 1, high: 1, close: 1, low: 70, volumeShares: 1 }], 10, null);
c('new day rolls in (post-close)', r3.low === 70 && r3.date === '2026-12-13');
c('empty safe', I.rollingLow([], 10, null) === null && I.rollingLow(null, 10, null) === null);
c('bad lows filtered', I.rollingLow([{ date: '2026-12-01', low: 0 }, { date: '2026-12-02', low: 50 }], 10, null).low === 50);
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
c('badge right after price', app.includes("Fmt.price(price) + '</span>' + detailLow10Html(c, price)"));
c('label 近十低 small', app.includes('dh-low10-k">近十低</span>'));
c('intraday excludes today, else rolls', app.includes("rollingLow(bars, 10, inSession() ? D.todayIso() : null)"));
const css = fs.readFileSync(new URL('../css/app.css', import.meta.url), 'utf8');
c('small font css', css.includes('.dh-low10 {') && css.includes('font-size: 12px') && css.includes('.dh-low10-k { font-size: 11px'));
console.log(p + ' pass / ' + f + ' fail'); process.exit(f ? 1 : 0);

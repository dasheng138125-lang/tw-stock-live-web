import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const F = require('../js/forecast.js');
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL'), m); if (!c) fail++; };
const j = JSON.parse(readFileSync('data/index-bars.json', 'utf8'));
const bars = j.dates.map((d, i) => ({ date: d, open: j.o[i], high: j.h[i], low: j.l[i], close: j.c[i], volumeShares: j.v[i] }));
ok(bars.length >= 750, 'history >=3y: ' + bars.length + ' days ' + bars[0].date + '..' + bars[bars.length - 1].date);
const f = F.forecast(bars, bars.length - 1);
ok(!!f && f.n === 40, 'forecast n=40');
ok(f.upProb >= 0 && f.upProb <= 100, 'upProb ' + f.upProb.toFixed(1));
ok(f.candle.high >= Math.max(f.candle.open, f.candle.close) && f.candle.low <= Math.min(f.candle.open, f.candle.close), 'candle sane');
ok(f.candle.closeLo <= f.candle.close && f.candle.close <= f.candle.closeHi, 'IQR band');
// no lookahead: forecast at i must not change if future bars change
const i = bars.length - 30;
const a = F.forecast(bars, i);
const mutated = bars.map((b, x) => x > i ? { ...b, close: b.close * 2, open: b.open * 2, high: b.high * 2, low: b.low * 2 } : b);
const b2 = F.forecast(mutated, i);
ok(Math.abs(a.upProb - b2.upProb) < 1e-9, 'no lookahead');
const bt = F.backtest(bars, 250);
ok(bt && bt.days >= 200, 'backtest days ' + (bt && bt.days));
console.log('BACKTEST', JSON.stringify(bt));
console.log('FORECAST last', bars[bars.length - 1].date, JSON.stringify(f));
// 2026-12-23 23:01 display rules: solid yellow only, no band/label,
// post-close visibility gate.
const chartSrc = readFileSync(new URL('../js/chart.js', import.meta.url), 'utf8');
const appSrc = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
if (chartSrc.includes("const lbl = '明日預測'")) throw new Error('forecast label still drawn');
if (chartSrc.includes('rgba(240,180,41,0.13)')) throw new Error('IQR band still drawn');
if (!appSrc.includes('mins >= 810 || mins < 540')) throw new Error('visibility gate missing');
console.log('forecast display rules ok');
process.exit(fail ? 1 : 0);

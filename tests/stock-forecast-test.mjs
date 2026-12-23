// Per-stock tomorrow forecast (user 2026-12-24): detail yellow candle +
// probability line, same visibility rules as index forecast.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const F = createRequire(import.meta.url)('../js/forecast.js');
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL'), m); if (!c) fail++; };
// synthetic 300d stock bars with volume
const bars = [];
let px = 100;
for (let i = 0; i < 300; i++) {
  const ret = Math.sin(i / 9) * 0.02 + ((i * 37) % 11 - 5) * 0.002;
  const open = px, close = px * (1 + ret);
  bars.push({ date: '2026-01-' + String(1 + (i % 28)).padStart(2, '0'), open, high: Math.max(open, close) * 1.01, low: Math.min(open, close) * 0.99, close, volumeShares: 1e6 * (1 + (i % 7) * 0.3) });
  px = close;
}
const f = F.forecast(bars, bars.length - 1);
ok(!!f && f.n === 40 && f.pool > 200, 'stock forecast n=40 pool=' + (f && f.pool));
ok(f.candle.high >= Math.max(f.candle.open, f.candle.close) && f.candle.low <= Math.min(f.candle.open, f.candle.close), 'candle sane');
ok(F.forecast(bars.slice(0, 80), 79) === null, 'short history -> null （資料不足）');
const bt = F.backtest(bars, 120);
ok(bt && bt.days >= 100, 'backtest days ' + (bt && bt.days));
const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
ok(app.includes('stockForecastHtml') && app.includes("id=\"detail-forecast\""), 'detail forecast wired');
ok(app.includes("kPeriod !== 'day' || !forecastVisible()"), 'TW: day-K + post-13:30 gate');
ok(app.includes("usSessionInfo().label !== '美股盤中'"), 'US: hidden in US session');
ok((app.match(/forecastCandle: fcR \? fcR\.f\.candle : null/g) || []).length >= 3, 'yellow candle passed TW+US');
process.exit(fail ? 1 : 0);

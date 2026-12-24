// Night-session blend (user 2026-12-24 14:07): TXF night % adjusts
// up-probability / expected return / predicted candle, labeled 夜盤調整.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const F = require('../js/forecast.js');
const { makeEntry, fetchTxfNightPct } = await import('../tools/forecast-ledger.mjs');

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; };
const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

const base = {
  n: 40, pool: 1000, close: 37271.13, upProb: 57, gapUpProb: 55,
  avgRet: 0.05, medRet: 0.13,
  candle: { open: 37280, high: 37500, low: 37000, close: 37320, closeLo: 37137, closeHi: 37485 },
};

// 12/23 night +2.14% (the gap-up day that prompted this): index w=0.5
const adj = F.nightAdjust(base, 2.14);
ok(near(adj.night.adjRet, 1.07), 'adjRet = 0.5*2.14 = +1.07');
ok(near(adj.avgRet, 1.12), 'avgRet 0.05 -> 1.12');
ok(near(adj.upProb, 57 + 1.07 * 12, 1e-9), 'upProb 57 -> ~69.8');
ok(adj.gapUpProb === 55 + 30, 'gapUpProb shift capped +30');
ok(near(adj.candle.open, 37271.13 * 1.0214, 1e-6), 'open = close*(1+night%)');
ok(adj.candle.close > base.candle.close && adj.candle.closeLo > base.candle.closeLo, 'close/range shift up');
ok(adj.candle.high >= adj.candle.open && adj.candle.low <= adj.candle.close, 'candle sane');
ok(base.upProb === 57 && base.candle.close === 37320, 'base not mutated');

// night crash: cautious
const down = F.nightAdjust(base, -2.0);
ok(near(down.night.adjRet, -1.0) && down.upProb < 50 && down.avgRet < 0, 'night -2% -> prob/avg down');
ok(down.candle.open < base.close && down.candle.low <= down.candle.open, 'open gaps down');

// stocks: smaller weight
const stk = F.nightAdjust(base, 2.14, { weight: F.NIGHT_WEIGHT_STOCK });
ok(near(stk.night.adjRet, 0.35 * 2.14), 'stock adjRet = 0.35*night');
ok(stk.upProb < adj.upProb, 'stock prob shift smaller than index');

// caps + no-op cases
const extreme = F.nightAdjust({ ...base, upProb: 90 }, 9.9);
ok(extreme.night.adjRet === 2.5 && extreme.upProb === 95, 'night clamped 5%, prob clamped 95');
ok(F.nightAdjust(base, null) === base, 'null night -> base');
ok(F.nightAdjust(base, 0.01) === base, 'tiny night -> base');
ok(F.nightAdjust(base, NaN) === base, 'NaN -> base');

// ledger entry records adjusted values + audit fields
const synth = Array.from({ length: 300 }, (_, i) => {
  const d = new Date(Date.UTC(2025, 0, 1 + i));
  const c = 100 + Math.sin(i / 9) * 5 + i * 0.02;
  return { date: d.toISOString().slice(0, 10), open: c, high: c * 1.01, low: c * 0.99, close: c, volumeShares: 1000 + i };
});
const lastDate = synth[synth.length - 1].date;
const params = { k: 40, weights: [1.6, 0.8, 0.8, 0.5, 0.7, 0.7] };
const plain = makeEntry({ date: lastDate, symbol: 'TAIEX', name: '加權指數', bars: synth, params });
const withNight = makeEntry({ date: lastDate, symbol: 'TAIEX', name: '加權指數', bars: synth, params, nightPct: 2.14 });
ok(plain.nightPct === null && plain.baseUpProb === null, 'no night -> null audit fields');
ok(withNight.nightPct === 2.14 && withNight.nightAdj === 1.07, 'entry night fields');
ok(withNight.baseUpProb === plain.upProb && withNight.upProb > plain.upProb, 'entry adjusted prob > base');
ok(withNight.predClose > plain.predClose, 'entry adjusted predClose > base');
const stkEntry = makeEntry({ date: lastDate, symbol: '2330', name: '台積電', bars: synth, params, nightPct: 2.14 });
ok(stkEntry.nightAdj === 0.75, 'stock entry adj = 0.35*2.14 = 0.75');

// daytime guard: 14:00 Taipei must not fetch day-session change as night
ok(await fetchTxfNightPct(new Date('2026-12-24T06:00:00Z')) === null, 'daytime guard null');

// UI wiring: label + TW-only stock blend
const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
ok(app.includes('夜盤調整') && app.includes('nightPctNow'), 'UI 夜盤調整 label wired');
ok(app.includes('stockForecast(d.code, completed, { night: true })'), 'TW detail night blend');
ok(app.includes('stockForecast(item.symbol, bars)'), 'US detail no night blend');

console.log(`forecast-night-test ${pass}/${pass} pass`);

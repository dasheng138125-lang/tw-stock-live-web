// 明日預測 (user 2026-12-23): historical-analog forecast for TAIEX.
// Features from completed daily bars only: today return, distance to
// MA10/MA20, volume ratio vs 20d, close position in day range, 5d return.
// kNN analogs (standardized) -> next-day distribution. Breadth/night
// futures have no long history here, so they are context only (night gap
// shifts the predicted open), never silently baked into the probability.
(function (root) {
  'use strict';
  function sma(bars, i, n) {
    if (i + 1 < n) return null;
    let s = 0; for (let j = i - n + 1; j <= i; j++) s += bars[j].close;
    return s / n;
  }
  function features(bars, i) {
    if (i < 21 || i >= bars.length) return null;
    const b = bars[i], prev = bars[i - 1];
    if (!b.close || !prev.close) return null;
    const ma10 = sma(bars, i, 10), ma20 = sma(bars, i, 20);
    let vSum = 0, vN = 0;
    for (let j = i - 20; j < i; j++) { const v = bars[j].volumeShares || bars[j].volume || 0; if (v > 0) { vSum += v; vN++; } }
    const vol = b.volumeShares || b.volume || 0;
    const volRatio = (vol > 0 && vN >= 10) ? vol / (vSum / vN) : 1;
    const range = (b.high - b.low) > 0 ? (b.close - b.low) / (b.high - b.low) : 0.5;
    return [
      (b.close / prev.close - 1) * 100,          // today %
      (b.close / ma10 - 1) * 100,                // vs MA10 %
      (b.close / ma20 - 1) * 100,                // vs MA20 %
      Math.log(Math.max(0.2, Math.min(4, volRatio))),
      range,                                     // 0 low .. 1 high
      (b.close / bars[i - 5].close - 1) * 100    // 5d %
    ];
  }
  const WEIGHTS = [1.6, 0.8, 0.8, 0.5, 0.7, 0.7];
  const DEFAULT_PARAMS = { k: 40, weights: WEIGHTS.slice() };
  // Self-adjustment (user 2026-12-24): params may be tuned by the
  // forecast-ledger loop (tools/forecast-ledger.mjs tune) and shipped
  // via data/forecast-params.json; defaults stay the shipped values.
  function normParams(opts) {
    const o = (opts && typeof opts === 'object') ? opts : {};
    const k = Number(o.k) > 0 ? Math.round(Number(o.k)) : DEFAULT_PARAMS.k;
    const w = (Array.isArray(o.weights) && o.weights.length === 6 &&
      o.weights.every(x => Number.isFinite(Number(x)) && Number(x) >= 0))
      ? o.weights.map(Number) : DEFAULT_PARAMS.weights;
    return { k, weights: w };
  }
  function quantile(sorted, q) {
    if (!sorted.length) return null;
    const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }
  // Analog forecast for day after bars[endIdx]. Only days < endIdx with a
  // known next day are candidates (no lookahead).
  function forecast(bars, endIdx, opts) {
    const params = normParams(typeof opts === 'number' ? { k: opts } : opts);
    const k = params.k;
    const target = features(bars, endIdx);
    if (!target) return null;
    const rows = [];
    for (let i = 21; i < endIdx; i++) {
      const f = features(bars, i);
      if (f) rows.push({ i, f });
    }
    if (rows.length < 60) return null;
    const dims = target.length, mean = [], sd = [];
    for (let d = 0; d < dims; d++) {
      let m = 0; for (const r of rows) m += r.f[d]; m /= rows.length;
      let v = 0; for (const r of rows) v += (r.f[d] - m) * (r.f[d] - m);
      mean.push(m); sd.push(Math.sqrt(v / rows.length) || 1);
    }
    for (const r of rows) {
      let dist = 0;
      for (let d = 0; d < dims; d++) { const z = (r.f[d] - target[d]) / sd[d]; dist += params.weights[d] * z * z; }
      r.dist = Math.sqrt(dist);
    }
    rows.sort((a, b) => a.dist - b.dist);
    const near = rows.slice(0, Math.min(k, rows.length));
    const rets = [], opens = [], highs = [], lows = [];
    let up = 0, gapUp = 0;
    for (const r of near) {
      const cur = bars[r.i], nxt = bars[r.i + 1];
      const ret = (nxt.close / cur.close - 1) * 100;
      rets.push(ret); if (ret > 0) up++;
      const o = (nxt.open / cur.close - 1) * 100;
      opens.push(o); if (o > 0) gapUp++;
      highs.push((nxt.high / cur.close - 1) * 100);
      lows.push((nxt.low / cur.close - 1) * 100);
    }
    const sRet = rets.slice().sort((a, b) => a - b);
    const sO = opens.slice().sort((a, b) => a - b);
    const sH = highs.slice().sort((a, b) => a - b);
    const sL = lows.slice().sort((a, b) => a - b);
    const close = bars[endIdx].close;
    const med = q => quantile(sRet, q);
    return {
      n: near.length, pool: rows.length,
      upProb: up / near.length * 100,
      gapUpProb: gapUp / near.length * 100,
      avgRet: rets.reduce((a, b) => a + b, 0) / rets.length,
      medRet: med(0.5),
      candle: {
        open: close * (1 + quantile(sO, 0.5) / 100),
        high: close * (1 + quantile(sH, 0.5) / 100),
        low: close * (1 + quantile(sL, 0.5) / 100),
        close: close * (1 + med(0.5) / 100),
        closeLo: close * (1 + med(0.25) / 100),
        closeHi: close * (1 + med(0.75) / 100)
      },
      features: target
    };
  }
  // Walk-forward backtest over the last `days` completed days.
  function backtest(bars, days, opts) {
    days = days || 250;
    let hit = 0, total = 0, baseUp = 0, brier = 0, brierBase = 0;
    const start = Math.max(80, bars.length - 1 - days);
    // base rate from training pool before start
    let bu = 0, bn = 0;
    for (let i = 21; i < start; i++) { bn++; if (bars[i + 1].close > bars[i].close) bu++; }
    const baseRate = bn ? bu / bn : 0.5;
    for (let i = start; i < bars.length - 1; i++) {
      const f = forecast(bars, i, opts);
      if (!f) continue;
      const actualUp = bars[i + 1].close > bars[i].close;
      total++; if (actualUp) baseUp++;
      if ((f.upProb >= 50) === actualUp) hit++;
      const p = f.upProb / 100, y = actualUp ? 1 : 0;
      brier += (p - y) * (p - y);
      brierBase += (baseRate - y) * (baseRate - y);
    }
    if (!total) return null;
    return {
      days: total, hitRate: hit / total * 100,
      baseUpRate: baseUp / total * 100,
      brier: brier / total, brierBase: brierBase / total
    };
  }
  const api = { features, forecast, backtest, DEFAULT_PARAMS, normParams };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.IndexForecast = api;
})(typeof window !== 'undefined' ? window : globalThis);

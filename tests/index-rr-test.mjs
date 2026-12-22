// 大盤風報比 (user 2026-12-22): index R:R via isIndex verdict on
// snapshot bars; 60-day series computable, levels sane.
// Run: node tests/index-rr-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const check = (n, c, x = '') => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, x); } };
const sb = { console }; sb.window = sb; sb.globalThis = sb; vm.createContext(sb);
for (const f of ['js/indicators.js', 'js/score.js', 'js/verdict.js', 'js/livejudge.js']) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sb, { filename: f });
}
const d = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/index-bars.json'), 'utf8'));
const bars = d.dates.map((date, i) => ({ date, open: d.o[i], high: d.h[i], low: d.l[i], close: d.c[i], volumeShares: (d.v && d.v[i]) || 0 }));
const live = sb.LiveJudge.completedBars(bars, Date.UTC(2026, 11, 22, 9, 0) / 1000);
check('snapshot bars >= 200', live.length >= 200, String(live.length));
const rrAt = end => {
  const slice = live.slice(0, end);
  const ind = sb.Indicators.compute(slice);
  const score = sb.BullBear.scoreIndex(slice, ind);
  const v = sb.PatternVerdict.analyze(slice, ind, score, null, false, true);
  return v && v.priceAdvice;
};
const a = rrAt(live.length);
check('index advice exists', !!a);
check('index RR finite', a && isFinite(a.riskRewardRatio), a && String(a.riskRewardRatio));
check('stop below price', a && a.stopPrice < live[live.length - 1].close);
check('target above price', a && a.riskRewardTargetPrice > live[live.length - 1].close);
// Series uses direct RR (mirror of priceAdvice logic) so NOBUY days
// still plot; below MA10 = 0.
const closes = live.map(b => b.close);
const ma10s = sb.Indicators.sma(closes, 10);
const ma60s = sb.Indicators.sma(closes, 60);
const directRR = i => {
  const price = closes[i], ma10 = ma10s[i];
  if (!price || !ma10) return null;
  if (price <= ma10) return 0;
  const prior = live.slice(Math.max(0, i - 20), i);
  const priorHigh = Math.max(...prior.map(b => b.high));
  const priorLow = Math.min(...prior.map(b => b.low));
  let target;
  if (price > priorHigh) target = Math.min(priorHigh + (priorHigh - priorLow), priorHigh * 1.25);
  else {
    const cands = [];
    if (priorHigh > price) cands.push(priorHigh);
    if (ma60s[i] != null && ma60s[i] > price) cands.push(ma60s[i]);
    const near = cands.length ? Math.min(...cands) : null;
    target = near != null && near / price - 1 <= 0.20 ? near : price * 1.15;
  }
  return (target - price) / (price - ma10);
};
const series = [];
for (let i = live.length - 60; i < live.length; i++) series.push(directRR(i));
check('60d series computable', series.filter(v => v != null).length >= 55,
  String(series.filter(v => v != null).length));
check('direct RR matches verdict RR at last bar',
  Math.abs(series[series.length - 1] - a.riskRewardRatio) < 0.05,
  series[series.length - 1] + ' vs ' + a.riskRewardRatio);
console.log('  last bar', live[live.length - 1].date, live[live.length - 1].close,
  'RR', a.riskRewardRatio.toFixed(2), 'stop', Math.round(a.stopPrice),
  'target', Math.round(a.riskRewardTargetPrice), a.riskRewardTargetKind);
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

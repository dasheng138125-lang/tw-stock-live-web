// IntradaySignals JS port verification vs APK fixtures.
// 1) Synthetic whipsaw （華碩 12/18 open pattern): sell then immediate cross-back
//    must NOT show buy+sell together (v43 hysteresis).
// 2) Real 2330 2026-12-18 minutes (Cnyes): APK v42 found exactly one marker —
//    09:25 賣點 跌破開盤低點 (orLow 2,140, price 2,135).
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const IS = require('../js/intradaysignals.js');

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra); }
}

// session start: 2026-12-18 09:00 Taipei = 01:00 UTC
const START = Date.UTC(2026, 11, 18, 1, 0, 0) / 1000;

// --- synthetic: build 1-min points from 5-min bar specs [close, vol] ---
function synth(bars) {
  const pts = [];
  bars.forEach(([c, v], bi) => {
    for (let m = 0; m < 5; m++) {
      pts.push({ epochSec: START + bi * 300 + m * 60, open: c, high: c * 1.001, low: c * 0.999, close: c, volume: v / 5 });
    }
  });
  // closing point at 13:30-ish end so last bucket closes
  pts.push({ epochSec: START + bars.length * 300, open: bars.at(-1)[0], high: bars.at(-1)[0], low: bars.at(-1)[0], close: bars.at(-1)[0], volume: 0 });
  return pts;
}

// Whipsaw: flat open ~100, dip below VWAP with volume (sell), cross back above
// next bar with weak volume (buy candidate) -> hysteresis must suppress buy.
const whip = synth([
  [100, 1000], [100.2, 1000], [100.1, 1000], [100.3, 1000],
  [99.4, 2000],           // bar4: below VWAP, vol 2x -> 賣點 跌破均價線
  [100.4, 1300],          // bar5: back above VWAP, vol 1.3x -> buy cand, unconfirmed
  [100.5, 1300], [100.6, 1300], [100.7, 1300], [100.8, 1300],
  [100.9, 1300], [101.0, 1300]
]);
const wm = IS.compute(whip, START);
console.log('whipsaw markers:', wm.map(m => `${m.buy ? '買' : '賣'} ${m.type} @${(m.epochSec - START) / 60}min`).join(' | '));
check('whipsaw: sell present', wm.some(m => !m.buy));
check('whipsaw: no buy within 20min after sell', !wm.some(m => m.buy && wm.some(s => !s.buy && m.epochSec - s.epochSec <= 1200)));

// Strong reversal: cross back with 2 bars above VWAP + 2x volume -> buy confirmed.
const strong = synth([
  [100, 1000], [100.2, 1000], [100.1, 1000], [100.3, 1000],
  [99.4, 2000], [100.4, 2500], [100.6, 2500], [100.8, 1500],
  [101.0, 1500], [101.2, 1500], [101.4, 1500], [101.6, 1500]
]);
const sm = IS.compute(strong, START);
console.log('strong markers:', sm.map(m => `${m.buy ? '買' : '賣'} ${m.type} @${(m.epochSec - START) / 60}min`).join(' | '));
check('strong reversal: buy eventually confirmed', sm.some(m => m.buy));

// No-repaint: prefix computation equals full computation filtered to closed bars.
const full = IS.compute(strong, START);
const prefixPts = strong.filter(p => p.epochSec < START + 8 * 300);
const prefix = IS.compute(prefixPts, START);
check('no repaint: prefix markers subset of full', prefix.every(pm => full.some(fm => fm.epochSec === pm.epochSec && fm.buy === pm.buy && fm.type === pm.type)));

// --- real 2330 2026-12-18 ---
async function fetchMinutes(symbol) {
  const url = `https://ws.api.cnyes.com/ws/api/v1/charting/history?symbol=${symbol}&resolution=1&from=${START - 86400}&to=${START + 86400}`;
  const r = await fetch(url, { headers: { Origin: 'https://dasheng138125-lang.github.io' } });
  const j = await r.json();
  const d = j.data; const pts = [];
  for (let i = 0; i < d.t.length; i++) {
    if (d.c[i] == null) continue;
    pts.push({ epochSec: Math.trunc(d.t[i]), open: d.o[i] ?? d.c[i], high: d.h[i] ?? d.c[i], low: d.l[i] ?? d.c[i], close: d.c[i], volume: d.v[i] || 0 });
  }
  return pts.sort((a, b) => a.epochSec - b.epochSec).filter(p => p.epochSec >= START && p.epochSec < START + 5 * 3600);
}
try {
  const pts2330 = await fetchMinutes('TSE:2330:STOCK');
  if (pts2330.length < 50) throw new Error('12/18 minutes no longer retained by Cnyes (' + pts2330.length + ' pts)');
  const m2330 = IS.compute(pts2330, START);
  console.log('2330 12/18 markers:', m2330.map(m => `${m.buy ? '買' : '賣'} ${m.type} 價${m.price} @${new Date(m.epochSec * 1000).toISOString().slice(11, 16)}Z`).join(' | ') || '(none)');
  check('2330: exactly one marker', m2330.length === 1, 'got ' + m2330.length);
  check('2330: sell 跌破開盤低點', m2330.length === 1 && !m2330[0].buy && m2330[0].type === '跌破開盤低點');
  const pts2357 = await fetchMinutes('TSE:2357:STOCK');
  const m2357 = IS.compute(pts2357, START);
  console.log('2357 12/18 markers:', m2357.map(m => `${m.buy ? '買' : '賣'} ${m.type} 價${m.price} @${new Date(m.epochSec * 1000).toISOString().slice(11, 16)}Z`).join(' | ') || '(none)');
  check('2357: no opposite markers within 20min', !m2357.some(m => m2357.some(o => o.buy !== m.buy && Math.abs(o.epochSec - m.epochSec) <= 1200 && o.epochSec < m.epochSec)));
} catch (e) { console.log('real-data fetch skipped:', e.message); }

// --- real 2026-12-21 morning (v51 early-cross fix) ---
// 2301 crossed VWAP at the 09:05-09:10 bar (VWAP still falling, volMult
// was null under the old ≥3-prior rule) -> old engine: no signal ever.
// v51: hold-confirmation fires 買點 09:15. 2454 old engine fired a false
// 高檔量縮背離 sell at 09:25 (push volume = opening bar); v51: 買點 09:20.
// 2317: 賣點 09:20 跌破均價線， weak-volume cross back up withheld.
// 2330: below VWAP all morning, never crossed -> no markers.
const START21 = Date.UTC(2026, 11, 21, 1, 0, 0) / 1000;
async function fetchMinutes21(symbol) {
  const url = `https://ws.api.cnyes.com/ws/api/v1/charting/history?symbol=${symbol}&resolution=1&from=${START21 - 86400}&to=${START21 + 86400}`;
  const r = await fetch(url, { headers: { Origin: 'https://dasheng138125-lang.github.io' } });
  const j = await r.json();
  const d = j.data; const pts = [];
  for (let i = 0; i < d.t.length; i++) {
    if (d.c[i] == null) continue;
    pts.push({ epochSec: Math.trunc(d.t[i]), open: d.o[i] ?? d.c[i], high: d.h[i] ?? d.c[i], low: d.l[i] ?? d.c[i], close: d.c[i], volume: d.v[i] || 0 });
  }
  // as-of 09:25 snapshot (bar4 closes with the 09:25 point)
  return pts.sort((a, b) => a.epochSec - b.epochSec).filter(p => p.epochSec >= START21 && p.epochSec < START21 + 1560);
}
try {
  const m2301 = IS.compute(await fetchMinutes21('TSE:2301:STOCK'), START21);
  console.log('2301 12/21 markers:', m2301.map(m => `${m.buy ? '買' : '賣'} ${m.type} @${(m.epochSec - START21) / 60}min`).join(' | ') || '(none)');
  check('2301: buy 09:15 站上均價線 (hold-confirm)', m2301.some(m => m.buy && m.type === '站上均價線' && m.epochSec === START21 + 900));
  check('2301: no sell', !m2301.some(m => !m.buy));
  const m2454 = IS.compute(await fetchMinutes21('TSE:2454:STOCK'), START21);
  console.log('2454 12/21 markers:', m2454.map(m => `${m.buy ? '買' : '賣'} ${m.type} @${(m.epochSec - START21) / 60}min`).join(' | ') || '(none)');
  check('2454: buy 09:20 站上均價線', m2454.some(m => m.buy && m.type === '站上均價線' && m.epochSec === START21 + 1200));
  check('2454: no false divergence sell', !m2454.some(m => !m.buy));
  const m2317 = IS.compute(await fetchMinutes21('TSE:2317:STOCK'), START21);
  console.log('2317 12/21 markers:', m2317.map(m => `${m.buy ? '買' : '賣'} ${m.type} @${(m.epochSec - START21) / 60}min`).join(' | ') || '(none)');
  check('2317: sell 09:20 跌破均價線', m2317.some(m => !m.buy && m.type === '跌破均價線' && m.epochSec === START21 + 1200));
  check('2317: weak cross-back buy withheld', !m2317.some(m => m.buy));
  const m2330b = IS.compute(await fetchMinutes21('TSE:2330:STOCK'), START21);
  check('2330 12/21: no markers (never crossed)', m2330b.length === 0, 'got ' + m2330b.length);
} catch (e) { console.log('12/21 fetch skipped:', e.message); }

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

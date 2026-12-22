// One-off replay: 攻擊量 gate sensitivity on 2026-12-22 Top200.
// Thresholds none/1.2/1.5/2.0/2.5 × early buys: count, win rate,
// avg net (fees 0.1425%×2 + 0.15% tax; exits: opposite signal /
// −3% stop / +6% take / 13:25), notify-eligible (tech8 + feed R:R≥2).
// Run from web repo root: node server/replay-early-attack.mjs
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const IS = require('../js/intradaysignals.js');

const feed = JSON.parse(fs.readFileSync('data/live_feed.json', 'utf8'));
const idb = JSON.parse(fs.readFileSync('../server/state/idb_cache.json', 'utf8'));
const industry = JSON.parse(fs.readFileSync('data/industry_map.json', 'utf8'));
const TECH8 = ['半導體業', '電腦及週邊設備業', '光電業', '通信網路業', '電子零組件業', '電子通路業', '資訊服務業', '其他電子業'];
const indOf = code => {
  const m = industry.map || industry;
  const v = m[code];
  return typeof v === 'string' ? v : (v && (v.industry || v.name)) || null;
};
const START = Date.UTC(2026, 11, 22, 1, 0, 0) / 1000;
const FEE = 0.001425 * 2 + 0.0015;

async function fetchMinutes(code, ex) {
  const sym = (ex === 'otc' ? 'OTC:' : 'TSE:') + code + ':STOCK';
  const now = Math.floor(Date.now() / 1000);
  const url = `https://ws.api.cnyes.com/ws/api/v1/charting/history?symbol=${sym}&resolution=1&from=${now - 4 * 86400}&to=${now}`;
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  const j = await r.json();
  const d = j && j.data;
  if (!d || !Array.isArray(d.t)) return [];
  const pts = [];
  for (let i = 0; i < d.t.length; i++) {
    if (d.c[i] == null) continue;
    pts.push({ epochSec: Math.trunc(d.t[i]), open: d.o[i] ?? d.c[i], high: d.h[i] ?? d.c[i],
      low: d.l[i] ?? d.c[i], close: d.c[i], volume: d.v[i] || 0 });
  }
  return pts.filter(p => p.epochSec >= START && p.epochSec <= START + 270 * 60 + 180)
    .sort((a, b) => a.epochSec - b.epochSec);
}

function exitNet(pts, entry, sellEpochs) {
  const stop = entry.price * 0.97, take = entry.price * 1.06;
  for (const p of pts) {
    if (p.epochSec <= entry.epochSec) continue;
    if (sellEpochs.some(e => e > entry.epochSec && e <= p.epochSec)) {
      const s = sellEpochs.find(e => e > entry.epochSec);
      const sp = pts.find(x => x.epochSec >= s);
      return (sp ? sp.close : p.close) / entry.price - 1 - FEE;
    }
    if (p.close <= stop) return -0.03 - FEE;
    if (p.close >= take) return 0.06 - FEE;
    if (p.epochSec >= START + 265 * 60) return p.close / entry.price - 1 - FEE;
  }
  const last = pts[pts.length - 1];
  return last.close / entry.price - 1 - FEE;
}

const codes = Object.keys(feed.signalsByCode);
const rows = [];
let cursor = 0;
async function worker() {
  while (cursor < codes.length) {
    const code = codes[cursor++];
    const meta = feed.signalsByCode[code];
    const barsRec = idb['bars_' + code];
    const bars = barsRec && barsRec.bars ? barsRec.bars : [];
    const yBar = [...bars].reverse().find(b => b.date < '2026-12-22');
    const prevDayVolumeLots = yBar && yBar.volumeShares > 0 ? yBar.volumeShares / 1000 : null;
    let pts = [];
    try { pts = await fetchMinutes(code, meta.ex); } catch (e) { /* skip */ }
    if (pts.length < 30) continue;
    const sells = IS.replay(pts, START, { prevClose: meta.prevClose })
      .filter(m => !m.buy).map(m => m.epochSec);
    rows.push({ code, name: meta.name, industry: meta.industry || indOf(code),
      prevClose: meta.prevClose, prevDayVolumeLots, pts, sells,
      rr: (feed.rrByCode || {})[code] });
  }
}
await Promise.all(Array.from({ length: 8 }, worker));
console.log('stocks with minutes+yesterdayVol:', rows.filter(r => r.prevDayVolumeLots).length, '/', codes.length);

for (const th of [null, 1.2, 1.5, 2.0, 2.5]) {
  const trades = [];
  for (const r of rows) {
    const markers = th == null
      ? IS.earlyMarkers(r.pts, START, r.prevClose)
      : (r.prevDayVolumeLots ? IS.earlyMarkers(r.pts, START, r.prevClose, r.prevDayVolumeLots, th) : []);
    const buy = markers.find(m => m.buy);
    if (!buy) continue;
    trades.push({ code: r.code, name: r.name, time: buy.epochSec, price: buy.price,
      ratio: buy.projVolRatio, net: exitNet(r.pts, buy, r.sells),
      notify: TECH8.includes(r.industry) && r.rr != null && r.rr >= 2 });
  }
  const wins = trades.filter(t => t.net > 0).length;
  const avg = trades.length ? trades.reduce((s, t) => s + t.net, 0) / trades.length : 0;
  console.log(`threshold ${th == null ? 'none' : th.toFixed(1) + 'x'}: n=${trades.length} win=${trades.length ? (wins / trades.length * 100).toFixed(0) : '-'}% avgNet=${(avg * 100).toFixed(2)}% notify=${trades.filter(t => t.notify).length}`);
  if (th === 1.5) {
    const h = trades.find(t => t.code === '4979');
    console.log('  4979 at 1.5x:', h ? `entry ${h.price} ratio ${h.ratio && h.ratio.toFixed(1)} net ${(h.net * 100).toFixed(2)}%` : 'BLOCKED');
    console.log('  survivors:', trades.map(t => `${t.code}${t.name}`).join(' '));
  }
}

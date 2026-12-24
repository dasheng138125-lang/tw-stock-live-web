// MA5×VWAP intraday signal (user 2026-12-21 20:28 「好，用5分K的MA5做」):
// MA5 of 5-min closes vs 均價線 (VWAP). Cross up = 四分MA站上均價線 (buy),
// cross down = 四分MA跌破均價線 (sell); same whipsaw/range/follow-through/
// R:R gates with MA5-vs-VWAP distances; an MA cross within 30 min after a
// price cross confirms it （四分MA確認） instead of notifying twice.
// Run: node tests/signal-ma5-test.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const IS = require('../js/intradaysignals.js');
const TW = require('../js/tightwatch.js');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra != null ? JSON.stringify(extra).slice(0, 400) : ''); }
}

const START = Date.UTC(2026, 11, 21, 1, 0, 0) / 1000; // 2026-12-21 09:00 Taipei
const hm = e => { const m = 540 + Math.round((e - START) / 60); return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
function synth(bars) {
  const pts = [];
  bars.forEach(([c, v], bi) => {
    for (let m = 0; m < 4; m++) pts.push({ epochSec: START + bi * 240 + m * 60, open: c, high: c * 1.001, low: c * 0.999, close: c, volume: v / 4 });
  });
  pts.push({ epochSec: START + bars.length * 240, open: bars.at(-1)[0], high: bars.at(-1)[0], low: bars.at(-1)[0], close: bars.at(-1)[0], volume: 0 });
  return pts;
}
const seg = (n, close, vol) => Array.from({ length: n }, () => [close, vol]);

// ---------- 1. aggregate carries ma5 (mean of last 5 closes) ----------
{
  const bars = IS.aggregate(synth([[100, 1000], [101, 1000], [102, 1000], [103, 1000], [104, 1000], [105, 1000]]), START);
  check('aggregate: ma5 null before 5 bars', bars[3].ma5 === null);
  check('aggregate: ma5 at bar4 = mean(100..104)', Math.abs(bars[4].ma5 - 102) < 1e-9, bars[4].ma5);
  check('aggregate: ma5 at bar5 = mean(101..105)', Math.abs(bars[5].ma5 - 103) < 1e-9, bars[5].ma5);
}

// ---------- 2. MA cross up standalone (price cross too weak on volume) ----------
const A_BARS = [[100,1000],[100,1000],[100,1000],[100,1000],[99,2000],[98.5,2000],[98.8,600],[99.4,600],[100.2,600],[101,600],[101.8,600],[102.6,600],[103.4,600],[104.2,600],[105,600],[105.8,600],[106.6,600],[107.4,600],[108.2,600],[109,600]];
{
  const ms = IS.compute(synth(A_BARS), START, { prevClose: 100 });
  const buy = ms.find(m => m.buy);
  check('MA up: standalone 四分MA站上均價線 buy', !!buy && buy.type === '四分MA站上均價線', ms.map(m => m.type));
  check('MA up: reason carries MA5 + VWAP + 量比', !!buy && /四分MA5 [\d.,]+ 站上均價線 [\d.,]+，量比/.test(buy.reason), buy && buy.reason);
  check('MA up: marker carries ma5/vwap/maVwapDistPct', !!buy && buy.ma5 != null && buy.vwap != null && buy.maVwapDistPct != null);
  check('MA up: notifyEligible on trend day', !!buy && buy.notifyEligible === true && !buy.rangeBound);
  check('MA up: no price-cross buy duplicated', !ms.some(m => m.type === '站上均價線'));
  // whipsaw: the MA cross (09:50) came <30 min after the 09:25 sell with
  // weak volume, so the guard held it until the window passed (10:05).
  check('MA up: whipsaw-held until window passed', !!buy && buy.epochSec === START + 3600, buy && hm(buy.epochSec));
}

// ---------- 3. MA cross down standalone ----------
{
  const B_BARS = [[100,1000],[100,1000],[100,1000],[100,1000],[101,2000],[101.5,2000],[101.2,600],[100.6,600],[99.8,600],[99,600],[98.2,600],[97.4,600],[96.6,600],[95.8,600],[95,600],[94.2,600],[93.4,600],[92.6,600],[91.8,600],[91,600]];
  const ms = IS.compute(synth(B_BARS), START, { prevClose: 100 });
  const sell = ms.find(m => !m.buy && m.type === '四分MA跌破均價線');
  check('MA down: standalone 四分MA跌破均價線 sell', !!sell, ms.map(m => m.type));
  check('MA down: reason carries MA5 + VWAP', !!sell && /四分MA5 [\d.,]+ 跌破均價線/.test(sell.reason), sell && sell.reason);
}

// ---------- 4. Insufficient bars: no MA signal before a previous MA5 exists ----------
{
  const ms = IS.compute(synth([[100,1000],[101,1000],[102,1000],[103,1000],[104,1000]]), START, { prevClose: 100 });
  check('insufficient bars: no MA-cross marker with only 5 bars', !ms.some(m => IS.MA_CROSS_TYPES.includes(m.type)), ms.map(m => m.type));
  const ms6 = IS.compute(synth([[100,1000],[100,1000],[100,1000],[100,1000],[100,1000],[101,1000]]), START, { prevClose: 100 });
  check('insufficient bars: 6th bar is the earliest possible MA cross (09:24)',
    ms6.every(m => !IS.MA_CROSS_TYPES.includes(m.type) || m.epochSec >= START + 1440), ms6.map(m => [m.type, m.epochSec - START]));
}

// ---------- 5. Range day: MA crosses classified 盤整洗盤， never notify ----------
{
  const rangeBars = [];
  for (let i = 0; i < 40; i++) rangeBars.push([100 + (i % 10 === 4 ? 0.25 : i % 10 === 9 ? -0.25 : 0), 1000]);
  const ms = IS.compute(synth(rangeBars), START, { prevClose: 100 });
  const maMs = ms.filter(m => IS.MA_CROSS_TYPES.includes(m.type));
  check('range day: MA markers exist but all range-bound', maMs.length >= 1 && maMs.every(m => m.rangeBound && m.notifyEligible === false && m.quality === 'range'),
    maMs.map(m => [m.type, m.quality, m.maVwapDistPct && +m.maVwapDistPct.toFixed(3)]));
  check('range day: zero notify-eligible markers overall', ms.every(m => m.rangeBound), ms.filter(m => !m.rangeBound).map(m => m.type));
  // MA distance basis: |MA5-VWAP| <= 0.3% at classification.
  check('range day: MA range distance measured on MA5 vs VWAP',
    maMs.every(m => m.maVwapDistPct == null || Math.abs(m.maVwapDistPct) <= 0.3 + 1e-9),
    maMs.map(m => m.maVwapDistPct));
}

// ---------- 6. Confirm merge: pending price cross + MA cross ----------
{
  const G2 = [[100.5,1000],[100.4,1000],[100.5,1000],[100.3,1000],[98.8,2000],[98.4,2000],[99.2,1500],[100.6,2500],[101.4,1500],[102.2,1500],[103,1500],[103.8,1500],[104.6,1500],[105.4,1500],[106.2,1500],[107,1500],[107.8,1500]];
  const ms = IS.compute(synth(G2), START, { prevClose: 100 });
  const buys = ms.filter(m => m.buy);
  check('confirm: exactly one buy marker (no duplicate)', buys.length === 1, ms.map(m => m.type));
  check('confirm: buy is the price cross carrying 四分MA確認', buys.length === 1 && buys[0].type === '站上均價線' && buys[0].reason.includes('四分MA確認'), buys[0] && buys[0].reason);
  check('confirm: maConfirmedEpochSec = MA bar 09:50, price = MA bar close',
    buys.length === 1 && buys[0].maConfirmedEpochSec === START + 2400 && buys[0].maConfirmedPrice === 102.2,
    buys[0] && { t: buys[0].maConfirmedEpochSec - START, p: buys[0].maConfirmedPrice });
  check('confirm: no standalone MA marker remains', !ms.some(m => IS.MA_CROSS_TYPES.includes(m.type)));
}

// ---------- 7. Confirm merge: range price cross upgraded by MA cross ----------
{
  const F2 = [[100,1000],[100,1000],[100,1000],[99.7,1200],[99.5,1200],[99.9,1500],[100.4,1500],[101,1200],[101.7,1200],[102.5,1200],[103.4,1200],[104.4,1200]];
  const ms = IS.compute(synth(F2), START, { prevClose: 100 });
  const buy = ms.find(m => m.buy);
  check('MA upgrade: range price cross upgraded to ma-confirmed',
    !!buy && buy.type === '站上均價線' && buy.quality === 'ma-confirmed' && buy.notifyEligible === true && !buy.rangeBound,
    buy && { q: buy.quality, rb: buy.rangeBound });
  check('MA upgrade: confirmedEpochSec = actionable bar 09:50, maConfirmed = MA bar 09:40',
    !!buy && buy.confirmedEpochSec === START + 2880 && buy.maConfirmedEpochSec === START + 1920,
    buy && { c: buy.confirmedEpochSec - START, m: buy.maConfirmedEpochSec - START });
  check('MA upgrade: reason has 四分MA確認 and no range suffix',
    !!buy && buy.reason.includes('四分MA確認') && !buy.reason.includes('盤整區間・參考性低'), buy && buy.reason);
  check('MA upgrade: notificationLevel normal', !!buy && IS.notificationLevel({ side: 'BUY', rangeBound: buy.rangeBound, quality: buy.quality, rr: 2.5 }) === 'normal');
}

// ---------- 8. Same-bar price + MA cross merge ----------
{
  const H2 = [[100.5,1000],[100.4,1000],[100.5,1000],[100.3,1000],[99.0,3000],[98.6,3000],[98.8,3000],[99.0,3000],[99.2,3000],[103.5,3000],[104.3,1500],[105.1,1500],[105.9,1500],[106.7,1500],[107.5,1500],[108.3,1500],[109.1,1500],[109.9,1500]];
  const ms = IS.compute(synth(H2), START, { prevClose: 100 });
  const buy = ms.find(m => m.buy);
  check('same-bar: single buy, price cross confirmed at its own bar',
    !!buy && buy.type === '站上均價線' && buy.maConfirmedEpochSec === START + 2400 && buy.reason.includes('四分MA確認'),
    buy && { t: buy.maConfirmedEpochSec - START, r: buy.reason });
  check('same-bar: MA sell cross standalone present', ms.some(m => m.type === '四分MA跌破均價線'));
}

// ---------- 9. Whipsaw guard on MA distance: strong MA reversal confirms early ----------
{
  // MA cross up at bar9 with vol 3.0x and MA5 >0.3% beyond VWAP within
  // 30 min of the sell -> 反轉加強確認 with MA5離均價線 wording.
  const I = [[100,1000],[100,1000],[100,1000],[100,1000],[99,2000],[98.5,2000],[98.8,600],[99.4,600],[100.2,600],[101,3000],[101.8,3000],[102.6,600],[103.4,600]];
  const ms = IS.compute(synth(I), START, { prevClose: 100 });
  const buy = ms.find(m => m.buy);
  check('whipsaw MA: buy confirmed inside 30 min on strength', !!buy && buy.epochSec - START <= 1800 + 1500, buy && hm(buy.epochSec));
}

// ---------- 10. Replay parity + mergeSignals confirmation freshness ----------
{
  const ptsA = synth(A_BARS);
  const replayed = IS.replay(ptsA, START, { prevClose: 100 });
  const union = new Map();
  const bars = IS.aggregate(ptsA, START);
  for (let k = 4; k <= bars.length; k++) {
    const endK = bars[k - 1].endEpoch;
    for (const m of IS.compute(ptsA.filter(p => p.epochSec <= endK), START, { prevClose: 100 })) {
      union.set((m.buy ? 'B' : 'S') + '|' + m.type + '|' + m.epochSec, m);
    }
  }
  check('replay parity: replay == union of prefix computes',
    JSON.stringify([...union.keys()].sort()) ===
    JSON.stringify(replayed.map(m => (m.buy ? 'B' : 'S') + '|' + m.type + '|' + m.epochSec).sort()),
    { u: [...union.keys()], r: replayed.map(m => m.type) });
  check('replay parity: MA buy present in replay', replayed.some(m => m.type === '四分MA站上均價線'));

  // mergeSignals: MA-confirmed range upgrade notifies from confirmedEpochSec.
  const now = START + 20000;
  const rec = { id: 'ma1', code: '2317', name: '鴻海', side: 'BUY', type: '站上均價線',
    epochSec: now - 2400, confirmedEpochSec: now - 120, maConfirmedEpochSec: now - 120,
    maConfirmedPrice: 224, price: 222.5, desc: 'x；四分MA確認', stop: 218, target: 235, rr: 2.8,
    quality: 'ma-confirmed', rangeBound: false };
  const m1 = IS.mergeSignals([], [rec], now);
  check('merge: ma-confirmed record notifies from confirmation bar', m1.notify.length === 1 && m1.list[0].countsUnread === true);
  // Existing normal record gaining a confirmation updates silently.
  const prev = Object.assign({}, rec, { quality: 'normal', confirmedEpochSec: null, maConfirmedEpochSec: null, desc: 'x' });
  const m2 = IS.mergeSignals([prev], [rec], now);
  check('merge: confirmation on existing normal record does not re-notify',
    m2.notify.length === 0 && m2.list[0].maConfirmedEpochSec === now - 120 && m2.list[0].desc.includes('四分MA確認'),
    { n: m2.notify.length, d: m2.list[0].desc });
  // Low-R:R MA buy stays list-only.
  const lowRec = Object.assign({}, rec, { id: 'ma2', type: '四分MA站上均價線', rr: 0.5, confirmedEpochSec: null });
  const m3 = IS.mergeSignals([], [lowRec], now);
  check('merge: MA buy R:R<1 list-only （風報比低）', m3.notify.length === 0 && m3.list[0].lowRR === true && m3.list[0].countsUnread === false);
}

// ---------- 11. 緊盯 eligibility: MA signals fire, range MA signals do not ----------
{
  const snap = { code: '2317', price: 224, prevClose: 222.5, score: 50, pattern: '', ma10Price: null, bars5: [] };
  const maBuy = { buy: true, type: '四分MA站上均價線', epochSec: START + 3300, price: 224, reason: '四分MA5 222.70 站上均價線 222.34，量比 0.9×' };
  const r1 = TW.evaluate(Object.assign({}, snap, { signals: [maBuy] }), null, []);
  check('tightwatch: MA buy fires UP/signal', r1.events.length === 1 && r1.events[0].kind === 'signal' && r1.events[0].side === 'UP', r1.events);
  const r2 = TW.evaluate(Object.assign({}, snap, { signals: [Object.assign({}, maBuy, { rangeBound: true, notifyEligible: false })] }), null, []);
  check('tightwatch: range MA buy produces no event', r2.events.length === 0, r2.events);
}

// ---------- 12. Strategy opts: maCross:false = pre-MA engine; onlyMaCross = pure MA ----------
{
  const off = IS.compute(synth(A_BARS), START, { prevClose: 100, maCross: false });
  check('opts: maCross:false yields no MA markers and no MA buy', !off.some(m => IS.MA_CROSS_TYPES.includes(m.type)) && !off.some(m => m.buy), off.map(m => m.type));
  const only = IS.compute(synth(A_BARS), START, { prevClose: 100, onlyMaCross: true });
  check('opts: onlyMaCross yields MA markers only', only.length >= 1 && only.every(m => IS.MA_CROSS_TYPES.includes(m.type)), only.map(m => m.type));
}

// ---------- 13. Real 2026-12-21: 2317 MA confirmation, 2412 count discipline ----------
async function fetchMinutes(code) {
  const url = 'https://ws.api.cnyes.com/ws/api/v1/charting/history?resolution=1&symbol=TWS:' + code + ':STOCK&quote=1';
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!r.ok) throw new Error('http ' + r.status);
  const j = await r.json(); const d = j.data; const out = [];
  for (let i = 0; i < d.t.length; i++) out.push({ epochSec: d.t[i], close: d.c[i], high: d.h[i], low: d.l[i], volume: d.v[i] || 0 });
  return out.filter(p => p.epochSec >= START && p.epochSec < START + 27000);
}
try {
  const [p2317, p2301, p2454, p2412] = await Promise.all(['2317', '2301', '2454', '2412'].map(fetchMinutes));
  const s2317 = IS.replay(p2317, START, { prevClose: 222.5 });
  const buy = s2317.find(s => s.buy && s.epochSec === START + 2700);
  check('2317 real: 09:45 buy 222.50 MA-confirmed at 09:55 @224 (earlier than 10:05 follow-through)',
    !!buy && buy.quality === 'ma-confirmed' && buy.maConfirmedEpochSec === START + 3300 && buy.maConfirmedPrice === 224 && buy.confirmedEpochSec === START + 3300,
    buy && { q: buy.quality, mc: buy.maConfirmedEpochSec - START, p: buy.maConfirmedPrice });
  const b2317 = IS.replay(p2317, START, { prevClose: 222.5, onlyMaCross: true });
  check('2317 real: pure-MA buy at 09:55 @224', b2317.some(s => s.type === '四分MA站上均價線' && s.epochSec === START + 3300 && s.price === 224), b2317.map(s => [s.type, s.epochSec - START]));
  const a2317 = IS.replay(p2317, START, { prevClose: 222.5, maCross: false });
  check('2317 real: pre-MA engine upgrades at 10:05 (comparison baseline)',
    a2317.some(s => s.quality === 'breakout-confirmed' && s.upgradedEpochSec === START + 3900), a2317.map(s => [s.type, s.quality]));
  check('2317 real: notify count unchanged (2)', s2317.filter(s => !s.rangeBound).length === a2317.filter(s => !s.rangeBound).length);

  const s2301 = IS.replay(p2301, START, { prevClose: 211 });
  const a2301 = IS.replay(p2301, START, { prevClose: 211, maCross: false });
  check('2301 real: notify count unchanged vs pre-MA (7)', s2301.filter(s => !s.rangeBound).length === a2301.filter(s => !s.rangeBound).length,
    { c: s2301.filter(s => !s.rangeBound).length, a: a2301.filter(s => !s.rangeBound).length });
  check('2301 real: MA crosses merged as confirmations (no standalone MA marker)',
    !s2301.some(s => IS.MA_CROSS_TYPES.includes(s.type)) && s2301.filter(s => s.maConfirmedEpochSec).length >= 3,
    s2301.map(s => [s.type, !!s.maConfirmedEpochSec]));

  const s2454 = IS.replay(p2454, START, { prevClose: 3630 });
  check('2454 real: 09:20 buy MA-confirmed 09:30, still 3 markers',
    s2454.length === 3 && s2454[0].maConfirmedEpochSec === START + 1800, s2454.map(s => [s.type, s.maConfirmedEpochSec && s.maConfirmedEpochSec - START]));

  const s2412 = IS.replay(p2412, START, { prevClose: 172.5 });
  const a2412 = IS.replay(p2412, START, { prevClose: 172.5, maCross: false });
  check('2412 real: notify count does not increase (range MA crosses suppressed)',
    s2412.filter(s => !s.rangeBound).length <= a2412.filter(s => !s.rangeBound).length,
    { c: s2412.filter(s => !s.rangeBound).length, a: a2412.filter(s => !s.rangeBound).length });
  check('2412 real: MA markers all range-bound', s2412.filter(s => IS.MA_CROSS_TYPES.includes(s.type)).every(s => s.rangeBound));
} catch (e) {
  console.log('SKIP real-data MA replay (fetch failed):', e.message);
}

// ---------- 14. Static wiring ----------
{
  const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const chart = readFileSync(new URL('../js/chart.js', import.meta.url), 'utf8');
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  check('chart: 四分MA5 line drawn when showMa5', chart.includes('opts.showMa5') && chart.includes('四分MA5') && chart.includes('data-ma5-points'));
  check('app: MA5 line follows signal toggle', app.includes('showMa5: show'));
  check('app: records carry MA confirmation fields', app.includes('maConfirmedEpochSec: s.maConfirmedEpochSec') && app.includes('confirmedEpochSec: s.confirmedEpochSec'));
  check('app: MA signal note text', app.includes('橘線為四分MA5'));
  check('app: detail note mentions 橘線為四分MA5', app.includes('橘線為四分MA5'));
  check('sw v112', sw.includes('twstock-web-v112'));
  check('about v1.1.103', app.includes('網頁版 v1.1.103'));
}

// ---------- 15. Browser: orange 四分MA5 line follows the signal toggle ----------
{
  const { chromium } = await import('playwright-core');
  const http = (await import('node:http')).default;
  const fs = (await import('node:fs')).default;
  const path = (await import('node:path')).default;
  const { fileURLToPath } = await import('node:url');
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let p = decodeURIComponent(url.pathname);
    if (p === '/data/live_feed.json') {
      const now = Math.floor(Date.now() / 1000);
      const d = new Date(); const iso = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ version: 1, generatedAt: now, generatedAtHm: '00:00', date: iso, basisDate: iso, market: null, pool: [], picks: null, picksArchive: [], alerts: { date: iso, list: [] }, signalsByCode: {}, rrByCode: {}, penguin: { status: 'pending', startDate: '2026-12-22' }, scanStatus: null }));
      return;
    }
    if (p === '/') p = '/index.html';
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ORIGIN = 'http://127.0.0.1:' + server.address().port;
  const BUNDLED = process.env.HOME + '/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome';
  const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE || (fs.existsSync(BUNDLED) ? BUNDLED : '/opt/meta-chromium/chrome'), args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await page.route(/^https?:\/\//, async route => {
      if (route.request().url().startsWith(ORIGIN)) { await route.continue(); return; }
      await route.abort();
    });
    await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.KChart && window.IntradaySignals, null, { timeout: 15000 });
    const result = await page.evaluate((start) => {
      const bars = [[100,1000],[100,1000],[100,1000],[100,1000],[99,2000],[98.5,2000],[98.8,600],[99.4,600],[100.2,600],[101,600],[101.8,600],[102.6,600],[103.4,600],[104.2,600],[105,600],[105.8,600],[106.6,600],[107.4,600],[108.2,600],[109,600]];
      const pts = [];
      bars.forEach(([c, v], bi) => { for (let m = 0; m < 5; m++) pts.push({ epochSec: start + bi * 300 + m * 60, open: c, high: c * 1.001, low: c * 0.999, close: c, volume: v / 5 }); });
      pts.push({ epochSec: start + bars.length * 300, open: 104.2, high: 104.2, low: 104.2, close: 104.2, volume: 0 });
      const canvas = document.createElement('canvas');
      canvas.style.width = '390px'; canvas.style.height = '220px';
      document.body.appendChild(canvas);
      const markers = window.IntradaySignals.compute(pts, start, { prevClose: 100 });
      const orangePixels = () => {
        const g = canvas.getContext('2d');
        const img = g.getImageData(0, 0, canvas.width, canvas.height).data;
        let n = 0;
        for (let i = 0; i < img.length; i += 4) {
          if (Math.abs(img[i] - 240) < 25 && Math.abs(img[i + 1] - 136) < 25 && Math.abs(img[i + 2] - 62) < 25) n++;
        }
        return n;
      };
      window.KChart.drawMinutes(canvas, pts, 100, { markers, showMarkers: true, showMa5: true, sessionStart: start });
      const on = { points: canvas.getAttribute('data-ma5-points'), orange: orangePixels(), markers: markers.map(m => m.type) };
      window.KChart.drawMinutes(canvas, pts, 100, { markers, showMarkers: false, showMa5: false, sessionStart: start });
      const off = { points: canvas.getAttribute('data-ma5-points'), orange: orangePixels() };
      return { on, off };
    }, START);
    check('browser: MA5 line drawn (data-ma5-points > 0, orange pixels present)',
      Number(result.on.points) > 0 && result.on.orange > 20, result.on);
    check('browser: MA5 line hidden when toggle off', result.off.points === '0' && result.off.orange === 0, result.off);
    check('browser: in-page engine produces MA buy marker', result.on.markers.includes('四分MA站上均價線'), result.on.markers);
    await page.screenshot({ path: '/tmp/ma5-chart-check.png' });
  } finally {
    await browser.close();
    server.close();
  }
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

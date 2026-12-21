// Browser check: daily K shows today's forming candle in-session
// (2026-12-21 fix). Fixed clock Mon 2026-12-21 09:26 Taipei, mocked
// Cnyes quotes + TWSE STOCK_DAY bars through Fri 12/18.
// Run: node tests/forming-bar-browser-test.mjs
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const ORIGIN = 'http://127.0.0.1:' + server.address().port;

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra); } };

const EPOCH_0926 = Date.UTC(2026, 11, 21, 1, 26, 0) / 1000; // 09:26 Taipei

// ---- fixtures ----
function weekdayBars(endIso, n, baseClose) {
  const out = [];
  let d = new Date(endIso + 'T00:00:00Z');
  while (out.length < n) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      const i = out.length;
      const close = baseClose - i * 0.7;
      out.push({ date: d.toISOString().slice(0, 10), open: close - 0.5, high: close + 1.2, low: close - 1.4, close, vol: 12000000 + i * 137000 });
    }
    d = new Date(d.getTime() - 86400000);
  }
  return out.reverse();
}
const BARS_2301 = weekdayBars('2026-12-18', 280, 211);
const roc = iso => (+iso.slice(0, 4) - 1911) + '/' + iso.slice(5, 7) + '/' + iso.slice(8, 10);
function stockDayJson(monthYmd) {
  const ym = monthYmd.slice(0, 4) + '-' + monthYmd.slice(4, 6);
  const rows = BARS_2301.filter(b => b.date.startsWith(ym)).map(b => [
    roc(b.date), String(b.vol), '1,000,000,000', b.open.toFixed(2), b.high.toFixed(2), b.low.toFixed(2), b.close.toFixed(2), '+0.50', '10,000'
  ]);
  return { stat: 'OK', fields: ['日期', '成交股數', '成交金額', '開盤價', '最高價', '最低價', '收盤價', '漲跌價差', '成交筆數'], data: rows };
}
function cnyesRow(sym) {
  const is2301 = sym.includes('2301');
  const isIndex = sym.includes('INDEX');
  const base = isIndex ? 28000 : is2301 ? 211 : 100;
  const last = isIndex ? 28250 : is2301 ? 216.5 : 101.5;
  return {
    '200010': sym.split(':')[1] || '', '200009': is2301 ? '光寶科' : isIndex ? '指數' : '測試股',
    '800013': sym, '6': last, '21': base, '200007': EPOCH_0926,
    '200013': is2301 ? 5200 : 3000, '19': is2301 ? 213 : base + 1, '12': is2301 ? 217 : last + 1, '13': is2301 ? 211 : base - 1,
    '200067': 1100000000, '56': ((last / base - 1) * 100).toFixed(2)
  };
}
function minutesJson() {
  const t = [], o = [], h = [], l = [], c = [], v = [];
  for (let i = 26; i >= 0; i--) { // descending like the real API
    const close = 211 + i * 0.21;
    t.push(EPOCH_0926 - (26 - i) * 60);
    o.push(close - 0.2); h.push(close + 0.5); l.push(close - 0.6); c.push(close); v.push(120 + i * 3);
  }
  return { statusCode: 200, data: { s: 'ok', t, o, h, l, c, v } };
}

const BUNDLED = process.env.HOME + '/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome';
const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE || (fs.existsSync(BUNDLED) ? BUNDLED : '/opt/meta-chromium/chrome'), args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
await page.addInitScript((fixedMs) => {
  Date.now = () => fixedMs;
  const pool = [{ code: '2301', name: '光寶科', ex: 'tse', prevValue: 3e9 }, { code: '2330', name: '台積電', ex: 'tse', prevValue: 2.9e9 }];
  for (let i = 0; i < 98; i++) pool.push({ code: String(9000 + i), name: '測試' + i, ex: 'tse', prevValue: 1e8 - i });
  localStorage.setItem('twweb_watchlist', JSON.stringify(['2301', '2330']));
  localStorage.setItem('twweb_pool', JSON.stringify({ date: '2026-12-18', pool }));
  const entries = pool.map(p => ({ code: p.code, name: p.name, ex: 'tse', close: 100, tradeValue: p.prevValue, date: '2026-12-18' }));
  // Fillers carry tradeValue>0: since v1.1.28 a seeded nameindex
    // must pass trade-value coverage acceptance (>=100 & >=50% of
    // listed) or it is healed away as a poisoned cache.
    for (let i = 0; i < 500; i++) entries.push({ code: 'X' + i, name: '填充' + i, ex: 'tse', close: 10, tradeValue: 1000 + i, date: '2026-12-18' });
  localStorage.setItem('twweb_nameindex', JSON.stringify({ date: '2026-12-21', entries }));
}, EPOCH_0926 * 1000);

await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, async (route) => {
  const url = route.request().url();
  const json = (obj) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
  try {
    if (url.includes('ws.api.cnyes.com/ws/api/v1/quote/quotes/')) {
      const syms = decodeURIComponent(url.split('/quotes/')[1]).split(',');
      return json({ data: syms.map(cnyesRow) });
    }
    if (url.includes('charting/history')) return json(minutesJson());
    if (url.includes('STOCK_DAY')) {
      const m = url.match(/date=(\d{8})/);
      return json(stockDayJson(m ? m[1] : '20261201'));
    }
    if (url.includes('MI_INDEX')) return json({ stat: 'OK', tables: [] });
    return route.abort('failed');
  } catch (e) { return route.abort('failed'); }
});

await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(6000);
// Go to watch tab, open 2301 detail.
await page.evaluate(() => { const t = document.querySelector('[data-view="watch"]'); if (t) t.click(); });
await page.waitForTimeout(1500);
const opened = await page.evaluate(() => {
  const tile = document.querySelector('#watch-list [data-code="2301"], .watch-tile[data-code="2301"], [data-code="2301"]');
  if (tile) { tile.click(); return true; }
  return false;
});
check('2301 detail opened from watchlist', opened);
await page.waitForTimeout(5000);

const kDate = await page.evaluate(() => (document.getElementById('k-data-date') || {}).textContent || '');
check('K 資料日 = 2026/12/21（盤中）', kDate.includes('2026/12/21') && kDate.includes('盤中'), kDate);
const readout = await page.evaluate(() => (document.getElementById('ohlc-readout') || {}).innerText || '');
check('readout shows today forming candle', readout.includes('2026/12/21') && readout.includes('216.50') && readout.includes('盤中即時'), readout.replace(/\n/g, ' '));
const detailText = await page.evaluate(() => document.getElementById('view-detail').innerText);
check('score basis still 2026/12/18', detailText.includes('2026/12/18'), detailText.slice(0, 300).replace(/\n/g, ' '));
// Amber outline pixels on the forming candle (right side of chart).
const amber = await page.evaluate(() => {
  const cv = document.getElementById('k-canvas');
  if (!cv) return 0;
  const ctx = cv.getContext('2d');
  const img = ctx.getImageData(0, 0, cv.width, cv.height).data;
  let n = 0;
  for (let i = 0; i < img.length; i += 4) {
    if (Math.abs(img[i] - 240) < 25 && Math.abs(img[i + 1] - 180) < 25 && Math.abs(img[i + 2] - 41) < 30) n++;
  }
  return n;
});
check('forming candle amber outline drawn', amber > 5, 'amberPx=' + amber);
// Weekly view keeps today's forming candle.
await page.evaluate(() => { const b = document.querySelector('[data-kp="week"]'); if (b) b.click(); });
await page.waitForTimeout(800);
const readoutW = await page.evaluate(() => (document.getElementById('ohlc-readout') || {}).innerText || '');
check('weekly readout still 2026/12/21 forming', readoutW.includes('2026/12/21') && readoutW.includes('216.50'), readoutW.replace(/\n/g, ' '));
await page.evaluate(() => { const b = document.querySelector('[data-kp="day"]'); if (b) b.click(); const k = document.getElementById('k-card'); if (k) k.scrollIntoView(); });
await page.waitForTimeout(800);
await page.screenshot({ path: 'tests/shot-forming-bar.png' });
console.log('screenshot: tests/shot-forming-bar.png');

await browser.close();
server.close();
console.log('\n' + pass + ' pass, ' + fail + ' fail');
process.exit(fail ? 1 : 0);

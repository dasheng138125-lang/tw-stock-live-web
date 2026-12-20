// 當沖候選 performance test: the nightly screen must never freeze the
// page. Simulates a slow data source (delayed STOCK_DAY / MI_INDEX) and
// verifies: (1) penguin tab paints the in-card progress <1s after click,
// (2) tab switches stay <1s while compute runs, (3) main-thread interval
// gaps stay small, (4) cold compute produces the expected candidates
// with <=3 month-fetches per listed stock (light screen bars, not 13),
// (5) warm revisit paints the cached list instantly with zero screen
// network requests. Run: node tests/daytrade-perf-test.mjs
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

// ---------- fixtures: 14 listed gainers, 6 pass-pattern, 8 fail-pattern ----------
const BASIS = '2026-12-18';
const PASS_CODES = ['1101', '1216', '1301', '1402', '1504', '1605'];
const FAIL_CODES = ['1102', '1303', '1326', '1702', '1802', '1904', '2002', '2015'];
const NAMES = { '1101': '台泥', '1216': '統一', '1301': '台塑', '1402': '遠東新', '1504': '東元', '1605': '華新', '1102': '亞泥', '1303': '南亞', '1326': '台化', '1702': '南僑', '1802': '台玻', '1904': '正隆', '2002': '中鋼', '2015': '豐興' };

function tradingDays() {
  const days = [];
  const d = new Date(Date.UTC(2026, 9, 1));
  const end = new Date(Date.UTC(2026, 11, 18));
  while (d <= end) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) days.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return days;
}
const DAYS = tradingDays();
const r2 = v => Math.round(v * 100) / 100;
function barsFor(code) {
  const isPass = PASS_CODES.includes(code);
  const n = DAYS.length;
  return DAYS.map((date, i) => {
    let close = isPass ? 100 * Math.pow(1.005, i) : 100 * Math.pow(0.997, i);
    if (!isPass && i === n - 1) close = 100 * Math.pow(0.997, n - 2) * 1.01; // basis-day uptick: enters universe, fails MA/gain5
    close = r2(close);
    const open = r2(close * 0.998);
    let vol = 1000000;
    if (i >= n - 10) vol = 1200000;
    if (i >= n - 5) vol = 1350000;
    if (i === n - 1) vol = 1400000;
    return { date, open, high: r2(close * 1.004), low: r2(close * 0.996), close, volumeShares: vol };
  });
}
const BARS = {};
for (const c of [...PASS_CODES, ...FAIL_CODES]) BARS[c] = barsFor(c);
const roc = iso => (parseInt(iso.slice(0, 4)) - 1911) + '/' + iso.slice(5, 7) + '/' + iso.slice(8, 10);
const fmtN = v => v.toLocaleString('en-US');

function miIndexFixture() {
  const fields = ['證券代號', '證券名稱', '成交股數', '成交筆數', '成交金額', '開盤價', '最高價', '最低價', '收盤價', '漲跌(+/-)', '漲跌價差', '最後揭示買價', '最後揭示買量', '最後揭示賣價', '最後揭示賣量', '本益比'];
  const data = [...PASS_CODES, ...FAIL_CODES].map(code => {
    const bs = BARS[code];
    const last = bs[bs.length - 1], prev = bs[bs.length - 2];
    const diff = r2(last.close - prev.close);
    return [code, NAMES[code], fmtN(last.volumeShares), '1,000', fmtN(Math.round(last.close * last.volumeShares)),
      String(last.open), String(last.high), String(last.low), String(last.close),
      diff >= 0 ? '+' : '-', String(Math.abs(diff)), String(last.close), '10', String(last.close), '10', '10.00'];
  });
  return { stat: 'OK', date: '20261218', tables: [{ title: '每日收盤行情', fields, data }] };
}
function stockDayFixture(code, monthIso) {
  const fields = ['日期', '成交股數', '成交金額', '開盤價', '最高價', '最低價', '收盤價', '漲跌價差', '成交筆數'];
  const rows = (BARS[code] || []).filter(b => b.date.startsWith(monthIso.slice(0, 7)))
    .map(b => [roc(b.date), fmtN(b.volumeShares), fmtN(Math.round(b.close * b.volumeShares)),
      String(b.open), String(b.high), String(b.low), String(b.close), '+0.10', '1,000']);
  return { stat: 'OK', fields, data: rows };
}

// ---------- browser ----------
const BUNDLED = process.env.HOME + '/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome';
const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE || (fs.existsSync(BUNDLED) ? BUNDLED : '/opt/meta-chromium/chrome'), args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await ctx.newPage();
page.on('pageerror', e => console.log('PAGEERROR', e.message));

// Freeze "now" at Sunday 2026-12-20 08:00 Taipei -> basis day 2026-12-18.
await page.addInitScript(() => {
  const FIXED = new Date('2026-12-20T08:00:00+08:00').getTime();
  const Orig = Date;
  class FrozenDate extends Orig {
    constructor(...a) { super(...(a.length ? a : [FIXED])); }
    static now() { return FIXED; }
  }
  window.Date = FrozenDate;
  // Main-thread responsiveness probe: worst gap of a 50ms interval.
  window.__maxGap = 0;
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    window.__maxGap = Math.max(window.__maxGap, now - last);
    last = now;
  }, 50);
});

let miIndexCount = 0;
const stockDayCount = {};
const DELAY = 500;
await page.route(/^https?:\/\//, async (route) => {
  const url = route.request().url();
  if (url.startsWith(ORIGIN)) { await route.continue(); return; }
  if (url.includes('MI_INDEX')) {
    miIndexCount++;
    await new Promise(r => setTimeout(r, DELAY));
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(miIndexFixture()) });
    return;
  }
  if (url.includes('STOCK_DAY')) {
    const u = new URL(url);
    const code = u.searchParams.get('stockNo') || '';
    const date = u.searchParams.get('date') || '20261201';
    stockDayCount[code] = (stockDayCount[code] || 0) + 1;
    await new Promise(r => setTimeout(r, DELAY));
    const monthIso = date.slice(0, 4) + '-' + date.slice(4, 6) + '-01';
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(stockDayFixture(code, monthIso)) });
    return;
  }
  await route.abort();
});

const t0 = Date.now();
console.log('STEP goto');
await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
console.log('STEP loaded, clicking penguin');
// First visit installs the service worker, whose controllerchange
// reload would eat the click; wait for it to settle first.
await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 15000 }).catch(() => {});
await page.waitForTimeout(800);

// (1) Penguin tab paints progress <1s after click.
const clickStart = Date.now();
await page.click('[data-view="penguin"]');
await page.waitForSelector('#dt-progress', { timeout: 5000 }).catch(() => {});
const paintMs = Date.now() - clickStart;
const progText1 = await page.evaluate(() => {
  const el = document.getElementById('dt-progress');
  return el ? el.innerText : '';
});
check('penguin tab paints progress <1s', paintMs < 1000 && /計算中/.test(progText1), 'paintMs=' + paintMs + ' text=' + progText1.slice(0, 80));

// (2) Tab switches stay <1s during compute.
const swStart = Date.now();
await page.click('[data-view="watch"]');
await page.waitForFunction(() => !document.getElementById('view-watch').classList.contains('hidden'), null, { timeout: 3000 }).catch(() => {});
const swMs = Date.now() - swStart;
check('tab switch during compute <1s', swMs < 1000, 'swMs=' + swMs);
await page.click('[data-view="penguin"]');
await page.waitForTimeout(1600);
const progText2 = await page.evaluate(() => {
  const el = document.getElementById('dt-progress');
  return el ? el.innerText : '';
});
const doneOf = t => { const m = t.match(/(\d+)\/(\d+)/); return m ? +m[1] : null; };
check('progress advances (or finished)', doneOf(progText2) == null || doneOf(progText1) == null || doneOf(progText2) >= doneOf(progText1),
  'p1=' + progText1.slice(0, 60) + ' p2=' + progText2.slice(0, 60));

// (3) Cold compute completes with expected candidates.
console.log('STEP waiting for compute, miIndexCount=' + miIndexCount + ' stockDay=' + JSON.stringify(stockDayCount));
await page.waitForFunction(() => {
  const box = document.getElementById('daytrade-box');
  return box && box.querySelectorAll('[data-dt-code]').length > 0 && !document.getElementById('dt-progress');
}, null, { timeout: 120000 }).catch(() => {});
const coldMs = Date.now() - t0;
const codes = await page.evaluate(() =>
  [...document.querySelectorAll('[data-dt-code]')].map(el => el.getAttribute('data-dt-code')));
check('cold compute lists top-5 candidates', codes.length === 5, 'codes=' + codes.join(','));
for (const c of FAIL_CODES) check('fail excluded ' + c, !codes.includes(c), 'codes=' + codes.join(','));
check('fixture passer in top5', codes.some(c => PASS_CODES.includes(c)), 'codes=' + codes.join(','));
const archiveInfo = await page.evaluate(() => {
  try {
    const a = JSON.parse(localStorage.getItem('twweb_daytrade_archive') || '[]');
    const e = a.find(x => x.basisDate === '2026-12-18');
    return e ? { passedCount: e.passedCount, candidates: e.candidates.length } : null;
  } catch (err) { return null; }
});
check('archive: >=8 passed filter, 5 stored', !!archiveInfo && archiveInfo.passedCount >= 8 && archiveInfo.candidates === 5,
  JSON.stringify(archiveInfo));
check('cold compute <60s', coldMs < 60000, 'coldMs=' + coldMs);

// (4) Light bars: <=3 month fetches per fixture listed stock.
const maxFetches = Math.max(0, ...Object.values(stockDayCount));
check('<=3 STOCK_DAY fetches per stock', maxFetches <= 3, 'counts=' + JSON.stringify(stockDayCount));

// (5) Main thread stayed responsive.
const maxGap = await page.evaluate(() => window.__maxGap);
check('main-thread max interval gap <1500ms', maxGap < 1500, 'maxGap=' + Math.round(maxGap));

// (6) Warm revisit: cached list instantly, zero screen network.
const miBefore = miIndexCount;
const sdBefore = { ...stockDayCount };
await page.reload({ waitUntil: 'domcontentloaded' });
const warmStart = Date.now();
await page.click('[data-view="penguin"]');
await page.waitForFunction(() => document.querySelectorAll('[data-dt-code]').length > 0, null, { timeout: 5000 }).catch(() => {});
const warmMs = Date.now() - warmStart;
const warmCodes = await page.evaluate(() =>
  [...document.querySelectorAll('[data-dt-code]')].map(el => el.getAttribute('data-dt-code')));
check('warm revisit paints candidates <1s', warmMs < 1000 && warmCodes.length > 0, 'warmMs=' + warmMs + ' codes=' + warmCodes.join(','));
await page.waitForTimeout(2500);
check('warm revisit: no MI_INDEX refetch', miIndexCount === miBefore, 'mi ' + miBefore + '->' + miIndexCount);
const sdGrew = Object.keys(stockDayCount).some(k => (stockDayCount[k] || 0) !== (sdBefore[k] || 0));
check('warm revisit: no STOCK_DAY refetch for screen', !sdGrew, 'before=' + JSON.stringify(sdBefore) + ' after=' + JSON.stringify(stockDayCount));

await page.screenshot({ path: new URL('./shot-daytrade-perf-390.png', import.meta.url).pathname });
await browser.close();
server.close();
console.log('\ncoldMs=' + coldMs + ' paintMs=' + paintMs + ' swMs=' + swMs + ' warmMs=' + warmMs + ' maxGap=' + Math.round(maxGap));
console.log(pass + ' pass, ' + fail + ' fail');
process.exit(fail ? 1 : 0);

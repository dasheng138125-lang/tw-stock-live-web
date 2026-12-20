// 日韓股市合併一格 (user 2026-12-20): homepage JP/KR tiles merged into one
// 「日韓股市」 tile with two % lines. Cnyes US quotes are fixture-mocked;
// all other external traffic is aborted. Run: node tests/jpkr-tile-test.mjs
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

const QUOTES = {
  EWJ: { '21': 88.37, '11': 0.26, '56': 0.29 },
  EWY: { '21': 128.78, '11': -3.40, '56': -2.64 },
  QQQ: { '21': 667.39, '11': 10.51, '56': 1.57 }
};

const BUNDLED = '/home/hatch/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome';
const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE || (fs.existsSync(BUNDLED) ? BUNDLED : '/opt/meta-chromium/chrome'), args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, async route => {
  const url = route.request().url();
  const m = url.match(/USS:([A-Z]+):STOCK/);
  if (m && QUOTES[m[1]]) {
    await route.fulfill({ status: 200, contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({ data: [QUOTES[m[1]]] }) });
    return;
  }
  await route.abort('failed');
});
page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 160)));

await page.goto(ORIGIN + '/index.html', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => {
  const el = document.querySelector('#index-tiles .jk-row[data-open-us="EWJ"] .jk-pct');
  return el && el.textContent.includes('0.29%');
}, null, { timeout: 60000 });

const info = await page.evaluate(() => {
  const tiles = [...document.querySelectorAll('#index-tiles .tile')];
  const names = tiles.map(t => (t.querySelector('.t-name') || {}).textContent || '');
  const jk = tiles.find(t => (t.querySelector('.t-name') || {}).textContent === '日韓股市');
  const rows = jk ? [...jk.querySelectorAll('.jk-row')].map(r => ({
    sym: r.getAttribute('data-open-us'),
    text: r.textContent.replace(/\s+/g, ' ').trim(),
    pctClass: (r.querySelector('.jk-pct') || {}).className || ''
  })) : [];
  return {
    tileCount: tiles.length, names, rows,
    sub: jk ? (jk.querySelector('.t-sub') || {}).textContent || '' : '',
    scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth
  };
});
check('exactly 6 homepage tiles', info.tileCount === 6, JSON.stringify(info.names));
check('no separate 日本股市/韓國股市 tiles', !info.names.includes('日本股市') && !info.names.includes('韓國股市'), JSON.stringify(info.names));
check('one 日韓股市 tile with 2 rows', info.rows.length === 2, JSON.stringify(info.rows));
check('日本 row ▲ +0.29% up', info.rows[0] && info.rows[0].sym === 'EWJ' && info.rows[0].text.includes('日本') && info.rows[0].text.includes('▲') && info.rows[0].text.includes('+0.29%') && info.rows[0].pctClass.includes('up'), JSON.stringify(info.rows[0]));
check('韓國 row ▼ -2.64% down', info.rows[1] && info.rows[1].sym === 'EWY' && info.rows[1].text.includes('韓國') && info.rows[1].text.includes('▼') && info.rows[1].text.includes('-2.64%') && info.rows[1].pctClass.includes('down'), JSON.stringify(info.rows[1]));
check('ETF proxy sublabel kept', info.sub.includes('美股ETF'), info.sub);
check('no horizontal overflow @390', info.scrollW <= info.innerW, info.scrollW + '>' + info.innerW);

await page.screenshot({ path: path.join(ROOT, 'tests/shot-jpkr-390.png') });

// 320px: rows must not clip the % text.
await page.setViewportSize({ width: 320, height: 700 });
await page.waitForTimeout(300);
const narrow = await page.evaluate(() => {
  const rows = [...document.querySelectorAll('#index-tiles .jk-row')];
  return {
    scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth,
    clipped: rows.some(r => r.scrollWidth > r.clientWidth + 1)
  };
});
check('no overflow/clipping @320', narrow.scrollW <= narrow.innerW && !narrow.clipped, JSON.stringify(narrow));
await page.setViewportSize({ width: 390, height: 844 });

// Tapping the 韓國 row opens its US detail.
await page.click('#index-tiles .jk-row[data-open-us="EWY"]');
await page.waitForFunction(() => {
  const d = document.getElementById('view-detail');
  return d && !d.classList.contains('hidden') && d.innerText.includes('韓國股市');
}, null, { timeout: 30000 }).catch(() => {});
const detailOk = await page.evaluate(() => {
  const d = document.getElementById('view-detail');
  return !!(d && !d.classList.contains('hidden') && d.innerText.includes('韓國股市'));
});
check('tap 韓國 row opens EWY detail', detailOk);

await browser.close();
server.close();
console.log(`\njpkr-tile-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

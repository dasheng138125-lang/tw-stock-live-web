// Futures institutional （台指期法人未平倉） removed (user 2026-12-21: source
// CORS-blocked, card errored): no TAIFEX fetches anywhere, no futures card on
// 盤後， no 法人未平倉 side card in TXF detail. Kept: 台指期/電子盤 tiles and
// TXF quote/minutes (Cnyes). Stale after_cache futures key is purged on load.
// Run: node tests/no-futures-test.mjs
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

// ---------- static wiring checks ----------
const jsFiles = fs.readdirSync(path.join(ROOT, 'js')).filter(f => f.endsWith('.js'));
for (const f of jsFiles) {
  const src = fs.readFileSync(path.join(ROOT, 'js', f), 'utf8');
  check('js/' + f + ': no taifex string', !/taifex/i.test(src));
  check('js/' + f + ': no futures-institutional fetcher', !src.includes('fetchFutures') && !src.includes('TaiwanFuturesInstitutionalInvestors'));
  check('js/' + f + ': no 未平倉 text', !src.includes('未平倉'));
}
const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
const data = fs.readFileSync(path.join(ROOT, 'js/data.js'), 'utf8');
const index = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
check('app.js: no 法人未平倉 card/share/retry wiring',
  !app.includes('法人未平倉') && !app.includes('txf-futures') && !app.includes('futures-retry') &&
  !app.includes("shareBtn('futures')") && !app.includes('期貨法人'));
check('app.js: no futures after-hours fetch wiring (cache purge kept)',
  !app.includes('fetchFuturesLatest') && !app.includes('AFTER_PUBLISH.futures') &&
  app.includes('delete data.futures'));
check('index/sw: no taifex string', !/taifex/i.test(index) && !/taifex/i.test(sw));
check('keepers: TXF quote/minutes fetchers in data.js',
  data.includes('fetchTxfMinutes') && data.includes('fetchTxfQuote') && data.includes('TWF:TXF:FUTURES'));
check('keepers: TXF tiles + detail in app.js',
  app.includes("txfTile('台指期近月'") && app.includes("txfTile('電子盤台指期'") &&
  app.includes('openTxfDetail') && app.includes('D.fetchTxfMinutes') && app.includes('D.fetchTxfQuote'));

// ---------- browser checks ----------
const BUNDLED = process.env.HOME + '/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome';
const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE || (fs.existsSync(BUNDLED) ? BUNDLED : '/opt/meta-chromium/chrome'), args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await ctx.newPage();
const reqs = [];
const pageErrors = [];
page.on('request', r => reqs.push(r.url()));
page.on('pageerror', e => pageErrors.push(String(e && e.message || e)));
await page.route(/^https?:\/\//, async (route) => {
  if (route.request().url().startsWith(ORIGIN)) { await route.continue(); return; }
  await route.abort();
});
await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.tab-penguin', { timeout: 15000 });
await page.waitForFunction(() => typeof window.__unackedNotifCount === 'function', null, { timeout: 15000 });
await page.waitForTimeout(800); // let SW controllerchange reload settle

// Seed a stale after-cache carrying the removed futures section; it must be
// purged on load and never rendered.
const seed = JSON.stringify({ savedAt: Date.now(), data: {
  futures: { days: [{ date: '2026/12/18', rows: [{ party: '外資', tradeNet: 1, oiNet: 2, oiLong: 3, oiShort: 1 }] }], source: '期交所', error: false },
  bfi: { date: '2026-12-18', foreign: 1000000000, trust: 200000000, self: 0, hedge: 0, total: 1200000000 },
} });
await page.evaluate((s) => { localStorage.setItem('twweb_after_cache_v1', s); }, seed);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.tab-penguin', { timeout: 15000 });
await page.waitForFunction(() => typeof window.__unackedNotifCount === 'function', null, { timeout: 15000 });
await page.waitForTimeout(1500);

// Home: TXF tiles kept.
await page.waitForSelector('[data-open="txf"]', { timeout: 60000 });
const home = await page.evaluate(() => {
  const tiles = document.getElementById('index-tiles');
  return { text: tiles ? tiles.textContent : '' };
});
check('home: 台指期近月 tile kept', home.text.includes('台指期近月'));
check('home: 電子盤台指期 tile kept', home.text.includes('電子盤台指期'));

// 盤後： no futures card, stale cache purged, other cards still render.
await page.click('#tabbar .tab[data-view="after"]');
await page.waitForFunction(() => /三大法人買賣金額/.test(document.getElementById('after-root').innerText), null, { timeout: 60000 });
await page.waitForTimeout(2500); // loadAfterData purge + aborted refetches settle
const after = await page.evaluate(() => {
  const root = document.getElementById('after-root');
  const heads = [...root.querySelectorAll('.card h2')].map(h => h.textContent);
  let cache = null;
  try { cache = JSON.parse(localStorage.getItem('twweb_after_cache_v1')); } catch (e) {}
  return {
    heads,
    hasOiText: root.textContent.includes('未平倉'),
    hasRetry: !!document.getElementById('futures-retry') || !!document.getElementById('futures-retry2'),
    hasShare: !!root.querySelector('[data-share-after="futures"]'),
    cacheHasFutures: !!(cache && cache.data && 'futures' in cache.data),
    hScroll: document.documentElement.scrollWidth > window.innerWidth + 1,
  };
});
check('after: no 法人未平倉 card', !after.heads.some(h => h.includes('未平倉')), after.heads.join('|'));
check('after: no 未平倉 text / retry / share wiring', !after.hasOiText && !after.hasRetry && !after.hasShare);
check('after: 三大法人/融資融券 cards still present', after.heads.some(h => h.includes('三大法人買賣金額')) && after.heads.some(h => h.includes('融資融券')));
check('after: stale futures cache purged', !after.cacheHasFutures);
check('after: mobile no horizontal scroll', !after.hScroll);
await page.screenshot({ path: path.join(ROOT, 'tests/shot-after-no-futures.png') });

// TXF detail: minutes kept, no 法人未平倉 side card.
await page.click('#tabbar .tab[data-view="home"]');
await page.waitForSelector('[data-open="txf"]', { timeout: 30000 });
await page.click('[data-open="txf"]');
await page.waitForSelector('#minutes-canvas', { timeout: 30000 });
await page.waitForTimeout(1500);
const txf = await page.evaluate(() => {
  const d = document.getElementById('view-detail');
  return {
    text: d ? d.textContent : '',
    hasMinutes: !!document.getElementById('minutes-canvas'),
    hasFuturesBox: !!document.getElementById('txf-futures'),
    hasSide: !!d.querySelector('.detail-side'),
  };
});
check('txf detail: 分時走勢 kept', txf.hasMinutes && txf.text.includes('分時走勢'));
check('txf detail: 台指期（近月） head kept', txf.text.includes('台指期（近月）'));
check('txf detail: no 法人未平倉 side card', !txf.hasFuturesBox && !txf.hasSide && !txf.text.includes('未平倉'));
await page.screenshot({ path: path.join(ROOT, 'tests/shot-txf-no-futures.png') });

check('no taifex network requests', !reqs.some(u => /taifex/i.test(u)), reqs.filter(u => /taifex/i.test(u)).join(','));
check('no page errors', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 300));

await browser.close();
server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

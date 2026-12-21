// Day-trade picks card （當沖精選五檔） removed (user 2026-12-21: 參考性不大):
// penguin page has no day-trade card, no nightly screen / stage fetches,
// 每日精選五檔 unchanged, stored daytrade_archive left untouched.
// Run: node tests/daytrade-removed-test.mjs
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
const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
const data = fs.readFileSync(path.join(ROOT, 'js/data.js'), 'utf8');
const index = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
check('no daytrade.js script', !index.includes('daytrade.js') && !fs.existsSync(path.join(ROOT, 'js/daytrade.js')));
check('no DayTradeEngine wiring', !app.includes('DayTradeEngine') && !app.includes('daytrade-box') && !app.includes('computeDayTrade'));
check('no day-trade screen fetches in data.js', !data.includes('fetchDayGainers') && !data.includes('fetchBarsScreen') && !data.includes('otc-screen.json'));
check('sw asset list has no daytrade', !sw.includes("'./js/daytrade.js") && !sw.includes("'./data/otc-screen.json"));
const swVer = (sw.match(/twstock-web-v(\d+)/) || [])[1];
check('sw/index asset versions aligned', !!swVer && index.includes('?v=' + swVer) && sw.includes('?v=' + swVer), 'sw v' + swVer);
check('about notes removal', app.includes('當沖精選五檔已移除'));

// ---------- browser checks ----------
const BUNDLED = process.env.HOME + '/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome';
const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE || (fs.existsSync(BUNDLED) ? BUNDLED : '/opt/meta-chromium/chrome'), args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await ctx.newPage();
const reqs = [];
page.on('request', r => reqs.push(r.url()));
await page.route(/^https?:\/\//, async (route) => {
  if (route.request().url().startsWith(ORIGIN)) { await route.continue(); return; }
  await route.abort();
});
await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.tab-penguin', { timeout: 15000 });
await page.waitForFunction(() => typeof window.__unackedNotifCount === 'function', null, { timeout: 15000 });
await page.waitForTimeout(800); // let SW controllerchange reload settle

// Seed a stored daytrade archive; it must survive untouched (no UI reads it).
const seedArchive = JSON.stringify([{ basisDate: '2026-12-18', candidates: [{ code: '4916', name: '事欣科' }] }]);
await page.evaluate((seed) => { localStorage.setItem('twweb_daytrade_archive', seed); }, seedArchive);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.tab-penguin', { timeout: 15000 });
await page.waitForFunction(() => typeof window.__unackedNotifCount === 'function', null, { timeout: 15000 });
await page.waitForTimeout(2500);

await page.click('#tabbar .tab[data-view="penguin"]');
await page.waitForFunction(() => document.querySelectorAll('#penguin-root > .card').length >= 6, null, { timeout: 60000 });
await page.waitForTimeout(1500);

const pg = await page.evaluate(() => {
  const root = document.getElementById('penguin-root');
  const heads = [...root.querySelectorAll('.card h2')].map(h => h.textContent);
  return {
    heads,
    hasDaytradeBox: !!document.getElementById('daytrade-box'),
    hasDaytradeText: root.textContent.includes('當沖精選'),
    archive: localStorage.getItem('twweb_daytrade_archive'),
    hScroll: document.documentElement.scrollWidth > window.innerWidth + 1,
  };
});
check('penguin: no daytrade card/box', !pg.hasDaytradeBox && !pg.heads.some(h => h.includes('當沖精選')), pg.heads.join('|'));
check('penguin: no 當沖精選 text', !pg.hasDaytradeText);
check('penguin: 每日精選五檔 still present', pg.heads.some(h => h.includes('每日精選五檔')));
check('penguin: 卡位/訊號/緊盯 cards present', pg.heads.some(h => h.includes('卡位提醒')) && pg.heads.some(h => h.includes('盤中訊號')) && pg.heads.some(h => h.includes('緊盯')));
check('stored daytrade_archive untouched', pg.archive === seedArchive, String(pg.archive).slice(0, 80));
check('mobile no horizontal scroll', !pg.hScroll);
check('no daytrade network fetches', !reqs.some(u => /daytrade|otc-screen/.test(u)), reqs.filter(u => /daytrade|otc-screen/.test(u)).join(','));
await page.screenshot({ path: path.join(ROOT, 'tests/shot-penguin-no-daytrade.png') });

await browser.close();
server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

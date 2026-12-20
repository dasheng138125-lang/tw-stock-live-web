// 當沖候選 card browser smoke test: local serve + seeded daytrade_archive
// fixture (render path, stage chips, full-pass highlight, tap-to-detail,
// no horizontal overflow). Compute logic is covered by daytrade-test.mjs
// and daytrade-rehearsal.mjs. Run: node tests/daytrade-browser-test.mjs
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

const BUNDLED = process.env.HOME + '/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome';
const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE || (fs.existsSync(BUNDLED) ? BUNDLED : '/opt/meta-chromium/chrome'), args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await ctx.newPage();
page.on('pageerror', e => console.log('PAGEERROR', e.message));

// Seed a daytrade archive: basis 2026-12-18 with two candidates, one
// full-pass (stages recorded), one missed; follow-through present.
const fixture = [{
  basisDate: '2026-12-18', computedAt: Date.now(), universeCount: 260, screenedCount: 152, passedCount: 8, otcSource: '上櫃快照（櫃買日行情）',
  candidates: [
    { code: '4916', name: '事欣科', ex: 'tse', basisDate: '2026-12-18', basisClose: 115.5, priorGainPct: 3.12, gain5Pct: 10.0, volLots: 41581, volRatio: 1.76, volBuildRatio: 1.5, ma5: 108.4, ma10: 107.9, ma20: 104.16, maAligned: true, ma10DistPct: 7.0, limitUp: false, shrinkLimitUp: false, rankScore: 54.8, rank: 1 },
    { code: '4541', name: '晟田', ex: 'otc', basisDate: '2026-12-18', basisClose: 53.9, priorGainPct: 1.70, gain5Pct: 9.22, volLots: 2588, volRatio: 1.22, volBuildRatio: 1.3, ma5: 51.28, ma10: 49.54, ma20: 46.24, maAligned: true, ma10DistPct: 8.8, limitUp: false, shrinkLimitUp: false, rankScore: 44.9, rank: 2 }
  ],
  stages: {
    '4916': { open: { status: 'pass', highOpen: true, gainPct: 3.0, label: '高開・09:00 +3.00%' }, outer: { status: 'pass', outerPct: 72, pace: 0.08, label: '外盤估算 72%・量能 8.0%（昨量）' }, notified: true },
    '4541': { open: { status: 'missed', label: '未執行（頁面未開啟或錯過檢查窗）' }, outer: { status: 'missed', label: '未執行（頁面未開啟或錯過檢查窗）' } }
  },
  follow: {
    '4916': { date: '2026-12-21', limitUpHit: true, maxGainPct: 10.0, closeVsOpenPct: 5.2, closePct: 9.8, open: 119, high: 127, low: 118, close: 126.8 }
  }
}];
await page.addInitScript(fx => {
  try { localStorage.setItem('twweb_daytrade_archive', JSON.stringify(fx)); } catch (e) {}
}, fixture);

// Block external network entirely: card render must work from seeded archive.
await page.route(/^https?:\/\//, async (route) => {
  if (route.request().url().startsWith(ORIGIN)) await route.continue();
  else await route.abort();
});

await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1500);
await page.click('[data-view="penguin"]');
await page.waitForTimeout(1200);

const cardText = await page.evaluate(() => {
  const el = document.getElementById('daytrade-box');
  return el ? el.innerText : '';
});
const layout = await page.evaluate(() => {
  const root = document.getElementById('penguin-root');
  const heads = [...root.querySelectorAll('h2')].map(h => h.innerText);
  const picksInPenguin = !!root.querySelector('#picks-home');
  const picksIdx = heads.findIndex(h => h.includes('每日精選五檔'));
  const dtIdx = heads.findIndex(h => h.includes('當沖精選五檔'));
  const holdIdx = heads.findIndex(h => h.includes('目前持股'));
  return { heads, picksInPenguin, orderOk: holdIdx >= 0 && picksIdx > holdIdx && dtIdx > picksIdx };
});
check('picks card on penguin page', layout.picksInPenguin, layout.heads.join('|'));
check('order 持股→每日精選五檔→當沖精選五檔', layout.orderOk, layout.heads.join('|'));
check('daytrade subtitle 取前', cardText.includes('取前'));
check('card renders candidates', cardText.includes('事欣科') && cardText.includes('晟田'), cardText.slice(0, 200));
check('basis + universe note', cardText.includes('基準日') && cardText.includes('260'));
check('trial honest chip', cardText.includes('試撮 未開放'));
check('full-pass highlight', cardText.includes('完整符合'));
check('missed chips', cardText.includes('未執行'));
check('follow-through line', cardText.includes('盤中觸及漲停'));
check('disclaimer', cardText.includes('虛擬篩選・非投資建議'));
check('outer label honest', cardText.includes('外盤估算（分鐘方向）'));

const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
check('no horizontal overflow @390', overflow);

const fullRow = await page.evaluate(() => !!document.querySelector('.dt-row-full'));
check('full-pass row class', fullRow);

// Tap candidate -> detail view opens
await page.click('[data-dt-code="4916"]');
await page.waitForTimeout(800);
const detailVisible = await page.evaluate(() => !document.getElementById('view-detail').classList.contains('hidden'));
check('tap opens detail', detailVisible);

await page.screenshot({ path: new URL('./shot-daytrade-390.png', import.meta.url).pathname });
await browser.close();
server.close();
console.log('\n' + pass + ' pass, ' + fail + ' fail');
process.exit(fail ? 1 : 0);

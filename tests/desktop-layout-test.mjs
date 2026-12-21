// Desktop responsive layout (user 2026-12-21): ≥1024px top nav + wide grids,
// ≥1440px two-column ranking; mobile (<1024px) must stay single-column with
// bottom tab bar. Serves the local site, proxies real APIs (CORS-faithful).
// Run: node tests/desktop-layout-test.mjs
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';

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

let curlSeq = 0;
function curlFetch(url, reqHeaders) {
  return new Promise((resolve, reject) => {
    const id = ++curlSeq;
    const hFile = '/tmp/desk-h-' + process.pid + '-' + id, bFile = '/tmp/desk-b-' + process.pid + '-' + id;
    const args = ['-sS', '--max-time', '30', '-D', hFile, '-o', bFile, '-w', '%{http_code}'];
    for (const k of ['origin', 'accept', 'accept-language', 'user-agent', 'referer']) if (reqHeaders[k]) args.push('-H', k + ': ' + reqHeaders[k]);
    args.push(url);
    execFile('curl', args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      try {
        const status = parseInt(String(stdout).trim(), 10) || 0;
        const rawH = fs.existsSync(hFile) ? fs.readFileSync(hFile, 'utf8') : '';
        const headers = {};
        for (const line of rawH.split(/\r?\n/)) { const i = line.indexOf(':'); if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim(); }
        const body = fs.existsSync(bFile) ? fs.readFileSync(bFile) : Buffer.alloc(0);
        fs.rmSync(hFile, { force: true }); fs.rmSync(bFile, { force: true });
        if (err && !status) reject(err); else resolve({ status, headers, body });
      } catch (e) { reject(e); }
    });
  });
}

const BUNDLED = process.env.HOME + '/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome';
const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE || (fs.existsSync(BUNDLED) ? BUNDLED : '/opt/meta-chromium/chrome'), args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

async function newPage(width, height) {
  const ctx = await browser.newContext({ viewport: { width, height } });
  const page = await ctx.newPage();
  await page.route(/^https?:\/\//, async (route) => {
    const req = route.request(); const url = req.url();
    if (url.startsWith(ORIGIN)) { await route.continue(); return; }
    try {
      const r = await curlFetch(url, req.headers());
      const acao = r.headers['access-control-allow-origin'];
      if (!(acao === '*' || acao === ORIGIN)) { await route.abort('failed'); return; }
      await route.fulfill({ status: r.status || 200, headers: r.headers, body: r.body });
    } catch (e) { await route.abort('failed'); }
  });
  page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 160)));
  return { ctx, page };
}
const noHScroll = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const box = (page, sel) => page.evaluate(s => { const el = document.querySelector(s); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, sel);

// ---------- Desktop 1440×900 ----------
{
  const { ctx, page } = await newPage(1440, 900);
  await page.goto(ORIGIN + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#ranking-list .stock-row').length >= 90, null, { timeout: 600000 });
  await page.waitForTimeout(1500);

  check('1440 no horizontal scroll (home)', await noHScroll(page));
  const tb = await box(page, '#tabbar');
  check('1440 tabbar is top nav', tb && tb.y < 110 && tb.y > 30, JSON.stringify(tb));
  const main = await box(page, '#main');
  check('1440 main max-width 1280 centered', main && main.w <= 1281 && main.x > 40, JSON.stringify(main));
  const tile0 = await box(page, '#index-tiles .tile');
  const tile3 = await page.evaluate(() => { const t = document.querySelectorAll('#index-tiles .tile')[3]; if (!t) return null; const r = t.getBoundingClientRect(); return { x: r.x, y: r.y }; });
  check('1440 tiles 3 across (tile4 wraps below tile1)', tile0 && tile3 && tile3.y > tile0.y + 10 && Math.abs(tile3.x - tile0.x) < 3, JSON.stringify({ tile0, tile3 }));
  const score = await box(page, '#market-score-card');
  const chart = await box(page, '#home-chart-card');
  check('1440 score+chart side by side', score && chart && chart.x > score.x + score.w - 5 && Math.abs(chart.y - score.y) < 4, JSON.stringify({ score, chart }));
  const rankCols = await page.evaluate(() => {
    const rows = document.querySelectorAll('#ranking-list .stock-row');
    if (rows.length < 101) return null;
    const a = rows[0].getBoundingClientRect(), b = rows[100].getBoundingClientRect();
    return { ax: a.x, bx: b.x };
  });
  check('1440 ranking two-column (row101 in right column)', rankCols && rankCols.bx > rankCols.ax + 100, JSON.stringify(rankCols));
  const mini = await box(page, '#ranking-list .s-mini');
  check('1440 mini chart enlarged (>=140px)', mini && mini.w >= 140, JSON.stringify(mini));
  await page.screenshot({ path: path.join(ROOT, 'tests/shot-desktop-home.png') });

  // Watch: 4 columns at 1440
  await page.click('#tabbar .tab[data-view="watch"]');
  await page.waitForTimeout(1200);
  check('1440 no horizontal scroll (watch)', await noHScroll(page));
  const wt = await page.evaluate(() => {
    const tiles = document.querySelectorAll('#watch-list .watch-tile');
    if (tiles.length < 5) return null;
    const a = tiles[0].getBoundingClientRect(), b = tiles[4].getBoundingClientRect();
    return { ax: a.x, bx: b.x, by: b.y, ay: a.y };
  });
  check('1440 watch tiles 4 across (tile5 wraps)', wt && Math.abs(wt.bx - wt.ax) < 3 && wt.by > wt.ay + 10, JSON.stringify(wt));
  await page.screenshot({ path: path.join(ROOT, 'tests/shot-desktop-watch.png') });

  // Detail: two columns + keyboard nav
  await page.click('#tabbar .tab[data-view="home"]');
  await page.waitForTimeout(600);
  await page.click('#ranking-list .stock-row');
  await page.waitForFunction(() => document.querySelector('#detail-body .detail-side .verdict-head'), null, { timeout: 120000 });
  await page.waitForTimeout(800);
  check('1440 no horizontal scroll (detail)', await noHScroll(page));
  const dMain = await box(page, '.detail-main');
  const dSide = await box(page, '.detail-side');
  check('1440 detail two-column (side right of main, ~35%)', dMain && dSide && dSide.x > dMain.x + dMain.w - 5 && dSide.w / (dMain.w + dSide.w) > 0.28 && dSide.w / (dMain.w + dSide.w) < 0.42, JSON.stringify({ dMain, dSide }));
  const kCanvas = await box(page, '#k-canvas');
  check('1440 K canvas tall (>=480px)', kCanvas && kCanvas.h >= 480, JSON.stringify(kCanvas));
  const nameBefore = await page.evaluate(() => document.querySelector('.dh-name')?.textContent);
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(prev => document.querySelector('.dh-name')?.textContent !== prev, nameBefore, { timeout: 60000 });
  const pos = await page.evaluate(() => document.querySelector('.nav-pos')?.textContent || '');
  check('1440 ArrowRight → 下一檔 (2/200)', /2\/200/.test(pos), pos);
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(prev => document.querySelector('.dh-name')?.textContent === prev, nameBefore, { timeout: 60000 });
  check('1440 ArrowLeft → 上一檔 back', true);
  await page.screenshot({ path: path.join(ROOT, 'tests/shot-desktop-detail.png') });

  // Penguin: two columns
  await page.click('#d-back');
  await page.waitForTimeout(400);
  await page.click('#tabbar .tab[data-view="penguin"]');
  await page.waitForFunction(() => document.querySelectorAll('#penguin-root > .card').length >= 6, null, { timeout: 120000 });
  await page.waitForTimeout(1000);
  check('1440 no horizontal scroll (penguin)', await noHScroll(page));
  const pg = await page.evaluate(() => {
    const cards = document.querySelectorAll('#penguin-root > .card');
    const r = i => { const b = cards[i].getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width }; };
    const heads = [...cards].map(c => (c.querySelector('h2') || {}).textContent || '');
    return { hero: r(0), holdings: r(1), picks: r(2), alerts: r(3), heads };
  });
  check('1440 penguin hero spans, holdings/picks left, alerts right, no daytrade card',
    pg.hero.w > pg.holdings.w * 1.8 && Math.abs(pg.picks.x - pg.holdings.x) < 3 && pg.alerts.x > pg.holdings.x + 100 &&
    pg.heads.some(h => h.includes('卡位提醒')) && !pg.heads.some(h => h.includes('當沖精選')), JSON.stringify(pg));
  await page.screenshot({ path: path.join(ROOT, 'tests/shot-desktop-penguin.png') });

  // After-hours two columns
  await page.click('#tabbar .tab[data-view="after"]');
  await page.waitForFunction(() => document.querySelectorAll('#after-root > .card').length >= 3, null, { timeout: 120000 });
  await page.waitForTimeout(800);
  check('1440 no horizontal scroll (after)', await noHScroll(page));
  const af = await page.evaluate(() => {
    const cards = document.querySelectorAll('#after-root > .card');
    const a = cards[0].getBoundingClientRect(), b = cards[1].getBoundingClientRect();
    return { ax: a.x, bx: b.x };
  });
  check('1440 after cards two-column', af && af.bx > af.ax + 100, JSON.stringify(af));
  await ctx.close();
}

// ---------- Desktop 1280 & 1920 spot checks ----------
for (const w of [1280, 1920]) {
  const { ctx, page } = await newPage(w, 900);
  await page.goto(ORIGIN + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#ranking-list .stock-row').length >= 90, null, { timeout: 600000 });
  await page.waitForTimeout(800);
  check(w + ' no horizontal scroll', await noHScroll(page));
  const tb = await box(page, '#tabbar');
  check(w + ' top nav visible', tb && tb.y < 110, JSON.stringify(tb));
  const rankCols = await page.evaluate(() => {
    const rows = document.querySelectorAll('#ranking-list .stock-row');
    const a = rows[0].getBoundingClientRect(), b = rows[100].getBoundingClientRect();
    return { ax: a.x, bx: b.x };
  });
  if (w >= 1440) check(w + ' ranking two-column', rankCols.bx > rankCols.ax + 100, JSON.stringify(rankCols));
  else check(w + ' ranking single column', Math.abs(rankCols.bx - rankCols.ax) < 3, JSON.stringify(rankCols));
  await ctx.close();
}

// ---------- Mobile 390 unchanged ----------
{
  const { ctx, page } = await newPage(390, 844);
  await page.goto(ORIGIN + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#ranking-list .stock-row').length >= 90, null, { timeout: 600000 });
  await page.waitForTimeout(800);
  check('390 no horizontal scroll', await noHScroll(page));
  const tb = await box(page, '#tabbar');
  check('390 tabbar at bottom', tb && tb.y > 700, JSON.stringify(tb));
  const main = await box(page, '#main');
  check('390 main narrow (<=560)', main && main.w <= 391, JSON.stringify(main));
  const mini = await box(page, '#ranking-list .s-mini');
  check('390 mini chart mobile size (<=80px)', mini && mini.w <= 80, JSON.stringify(mini));
  await page.screenshot({ path: path.join(ROOT, 'tests/shot-mobile390-home.png') });
  await page.click('#ranking-list .stock-row');
  await page.waitForFunction(() => document.querySelector('#detail-body .detail-side .verdict-head'), null, { timeout: 120000 });
  await page.waitForTimeout(600);
  const cols = await page.evaluate(() => {
    const m = document.querySelector('.detail-main .card').getBoundingClientRect();
    const s = document.querySelector('.detail-side .card').getBoundingClientRect();
    return { my: m.y, sy: s.y, mx: m.x, sx: s.x };
  });
  check('390 detail single column (side below main)', cols.sy > cols.my + 100 && Math.abs(cols.sx - cols.mx) < 3, JSON.stringify(cols));
  await page.screenshot({ path: path.join(ROOT, 'tests/shot-mobile390-detail.png') });
  await ctx.close();
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
await browser.close();
server.close();
process.exit(fail ? 1 : 0);

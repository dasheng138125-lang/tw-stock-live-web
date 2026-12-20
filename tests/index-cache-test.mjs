// Homepage market-score / market-chart cache-first test (user iPhone
// screenshot 2026-12-20 09:33: stuck at 大盤評分計算中 / 日K資料載入中）.
// Scenarios:
//  A. Cold cache + TWSE index endpoints HANG: score + chart must paint
//     from the embedded TAIEX snapshot within ~3s (no 計算中/載入中）.
//  B. Cold cache + TWSE hangs + snapshot blocked: within the 10s
//     watchdog (+margin) the UI must settle on 暫時無法取得 + 重試；
//     after unblocking, 重試 paints score + chart.
//  C. Warm revisit (cache from A): score + chart paint <1s even with
//     TWSE hanging again.
// Run: node tests/index-cache-test.mjs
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

async function newPage(blockSnapshot) {
  // Scenario B blocks service workers too: cache.addAll precache fetches
  // bypass Playwright routing, so routing alone cannot starve the snapshot.
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    serviceWorkers: blockSnapshot ? 'block' : 'allow'
  });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('PAGEERROR', e.message));
  await page.addInitScript(() => {
    const FIXED = new Date('2026-12-20T08:00:00+08:00').getTime(); // Sunday -> basis 2026-12-18
    const Orig = Date;
    class FrozenDate extends Orig {
      constructor(...a) { super(...(a.length ? a : [FIXED])); }
      static now() { return FIXED; }
    }
    window.Date = FrozenDate;
  });
  const state = { blockSnapshot, indexReqs: 0 };
  // context.route (not page.route) so service-worker precache fetches
  // are intercepted too — scenario B must truly starve the snapshot.
  await ctx.route(/^https?:\/\//, async (route) => {
    const url = route.request().url();
    if (url.startsWith(ORIGIN)) {
      if (state.blockSnapshot && url.includes('data/index-bars.json')) { await route.abort(); return; }
      await route.continue(); return;
    }
    if (url.includes('MI_5MINS_HIST') || url.includes('FMTQIK')) {
      state.indexReqs++;
      await new Promise(r => setTimeout(r, 60000)); // hang: fetchJson abort (8s) must cut it
      await route.abort().catch(() => {});
      return;
    }
    await route.abort().catch(() => {});
  });
  return { ctx, page, state };
}

async function homeState(page) {
  return page.evaluate(() => {
    const score = document.getElementById('market-score-card');
    const status = document.getElementById('home-chart-status');
    const cv = document.getElementById('home-k-canvas');
    let painted = 0;
    if (cv && cv.width > 0) {
      try {
        const ctx2 = cv.getContext('2d');
        const img = ctx2.getImageData(0, 0, cv.width, cv.height).data;
        for (let i = 3; i < img.length; i += 16) if (img[i] > 0) painted++;
      } catch (e) { /* ignore */ }
    }
    return {
      scoreText: score ? score.innerText : '',
      hasScoreBig: !!(score && score.querySelector('.score-big')),
      statusText: status ? status.innerText : '',
      painted
    };
  });
}
// Painted = the score card rendered its big number (the stuck state was
// the whole card reading 大盤評分計算中…; a 市場廣度計算中 footnote is fine).
const scorePainted = s => s.hasScoreBig && /大盤多空評分/.test(s.scoreText);

// ---------- A: cold cache, TWSE hangs, snapshot serves ----------
{
  const { ctx, page } = await newPage(false);
  const t0 = Date.now();
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => {
    const el = document.getElementById('market-score-card');
    return el && el.querySelector('.score-big');
  }, null, { timeout: 15000 }).catch(() => {});
  const paintMs = Date.now() - t0;
  await page.waitForTimeout(600);
  const s = await homeState(page);
  check('A: score paints from snapshot <3s (TWSE hanging)', scorePainted(s) && paintMs < 3000,
    'paintMs=' + paintMs + ' score=' + s.scoreText.slice(0, 80));
  check('A: home K chart painted (non-blank canvas)', s.painted > 100, 'painted=' + s.painted);
  check('A: chart status shows data date / cache label, not 載入中',
    /資料日/.test(s.statusText) && !/載入中/.test(s.statusText), 'status=' + s.statusText);
  check('A: score data date is 2026/12/18 (snapshot last day)', /2026\/12\/18/.test(s.scoreText),
    'score=' + s.scoreText.slice(0, 120));
  await page.screenshot({ path: new URL('./shot-index-cache-cold.png', import.meta.url).pathname });

  // ---------- C: warm revisit ----------
  const t1 = Date.now();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => {
    const el = document.getElementById('market-score-card');
    return el && el.querySelector('.score-big');
  }, null, { timeout: 8000 }).catch(() => {});
  const warmMs = Date.now() - t1;
  const s2 = await homeState(page);
  check('C: warm revisit paints score <1.5s', scorePainted(s2) && warmMs < 1500,
    'warmMs=' + warmMs + ' score=' + s2.scoreText.slice(0, 80));
  check('C: warm revisit chart painted', s2.painted > 100, 'painted=' + s2.painted);
  await ctx.close();
}

// ---------- B: everything hangs/blocked -> watchdog failure state + retry ----------
{
  const { ctx, page, state } = await newPage(true);
  const t0 = Date.now();
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => {
    const el = document.getElementById('market-score-card');
    return el && /暫時無法取得/.test(el.innerText);
  }, null, { timeout: 25000 }).catch(() => {});
  const failMs = Date.now() - t0;
  const s = await homeState(page);
  check('B: watchdog settles on failure state (not eternal 計算中）', /暫時無法取得/.test(s.scoreText),
    'failMs=' + failMs + ' score=' + s.scoreText.slice(0, 80));
  check('B: failure state within watchdog+margin (<20s)', failMs < 20000, 'failMs=' + failMs);
  check('B: chart status also settled (暫時無法取得/重試）', /暫時無法取得/.test(s.statusText), 'status=' + s.statusText);
  const hasRetry = await page.evaluate(() => !!document.getElementById('ms-retry'));
  check('B: retry button present', hasRetry);
  // Unblock snapshot, click retry -> paints.
  state.blockSnapshot = false;
  await page.click('#ms-retry').catch(() => {});
  await page.waitForFunction(() => {
    const el = document.getElementById('market-score-card');
    return el && el.querySelector('.score-big');
  }, null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(600);
  const s2 = await homeState(page);
  check('B: retry after unblock paints score', scorePainted(s2), 'score=' + s2.scoreText.slice(0, 80));
  check('B: retry paints chart', s2.painted > 100, 'painted=' + s2.painted);
  await ctx.close();
}

await browser.close();
server.close();
console.log('\n' + pass + ' pass, ' + fail + ' fail');
process.exit(fail ? 1 : 0);

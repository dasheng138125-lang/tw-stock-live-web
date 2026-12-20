// Mini intraday 15-min K-bars in ranking rows / watch tiles (user 2026-12-20).
// Serves the local site, proxies real APIs (CORS-faithful), but stubs Cnyes
// charting minutes for 2330/3105 with a deterministic 2026-12-18 session so
// aggregation + drawing are verified exactly. Run: node tests/mini-kbars-test.mjs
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

// Deterministic 2026-12-18 session (09:00 Taipei = 01:00 UTC), 271 minutes.
function fixtureMinutes(base, drift) {
  const start = Date.UTC(2026, 11, 18, 1, 0, 0) / 1000;
  const t = [], o = [], h = [], l = [], c = [], v = [];
  let prev = base;
  for (let i = 0; i <= 270; i++) {
    const wave = Math.sin(i / 22) * base * 0.004 + Math.sin(i / 7) * base * 0.0012;
    const close = +(base + drift * (i / 270) + wave).toFixed(2);
    const open = prev;
    t.push(start + i * 60); o.push(open);
    h.push(+(Math.max(open, close) + base * 0.0006).toFixed(2));
    l.push(+(Math.min(open, close) - base * 0.0006).toFixed(2));
    c.push(close); v.push(1000 + (i % 13) * 37);
    prev = close;
  }
  return { statusCode: 200, data: { t, o, h, l, c, v } };
}
const FIXTURES = { 'TSE:2330:STOCK': fixtureMinutes(2090, 35), 'OTC:3105:STOCK': fixtureMinutes(600, -14) };

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra); } };

const BUNDLED = process.env.HOME + '/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome';
const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE || (fs.existsSync(BUNDLED) ? BUNDLED : '/opt/meta-chromium/chrome'), args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await ctx.newPage();
// Sandbox Chromium cannot tunnel out; node fetch ignores proxy env. Proxy
// external requests through curl (honors https_proxy) and enforce CORS
// faithfully: responses without ACAO:* (or our origin) are aborted, exactly
// as a real browser would block them. Fixture minutes are stubbed directly.
import { execFile } from 'node:child_process';
let curlSeq = 0;
function curlFetch(url, reqHeaders) {
  return new Promise((resolve, reject) => {
    const id = ++curlSeq;
    const hFile = '/tmp/mini-h-' + process.pid + '-' + id, bFile = '/tmp/mini-b-' + process.pid + '-' + id;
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
await page.route(/^https?:\/\//, async (route) => {
  const req = route.request(); const url = req.url();
  if (url.startsWith(ORIGIN)) { await route.continue(); return; }
  const sym = new URL(url).searchParams.get('symbol');
  if (url.includes('ws.api.cnyes.com/ws/api/v1/charting/history') && FIXTURES[sym]) {
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(FIXTURES[sym]) });
    return;
  }
  try {
    const r = await curlFetch(url, req.headers());
    const acao = r.headers['access-control-allow-origin'];
    if (!(acao === '*' || acao === ORIGIN)) { await route.abort('failed'); return; }
    const outHeaders = {};
    for (const [k, v] of Object.entries(r.headers)) if (k !== 'content-encoding' && k !== 'content-length' && k !== 'transfer-encoding') outHeaders[k] = v;
    await route.fulfill({ status: r.status || 200, headers: outHeaders, body: r.body });
  } catch (e) { await route.abort('failed'); }
});
page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 200)));
page.on('console', m => { if (m.text().includes('[mini]')) console.log(m.text().slice(0, 200)); });
await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => document.querySelectorAll('#ranking-list .stock-row').length >= 50, null, { timeout: 60000 });
// user scrolls the ranking into view (lazy minis load near viewport)
await page.evaluate(() => document.querySelector('#ranking-list').scrollIntoView());
await page.waitForTimeout(600);
await page.evaluate(() => window.scrollBy(0, 300));
await page.waitForFunction(() => {
  const cv = document.querySelector('.stock-row[data-code="2330"] canvas.mini-kbars');
  return cv && cv.classList.contains('drawn');
}, null, { timeout: 60000 }).catch(async () => {
  console.log('DEBUG mini state:', JSON.stringify(await page.evaluate(async () => {
    const cv = document.querySelector('.stock-row[data-code="2330"] canvas.mini-kbars');
    return {
      canvas: !!cv, seen: cv && cv.getAttribute('data-mini-seen'), drawn: cv && cv.classList.contains('drawn'),
      cw: cv && cv.clientWidth, ch: cv && cv.clientHeight,
      ls2330: !!localStorage.getItem('twweb_minutes_v2_2330'),
      manual: await (async () => { try { const m = await window.TwData.fetchTwMinutes('2330', 'tse', 2090); return m ? ('pts=' + m.points.length) : 'null'; } catch (e) { return 'ERR ' + String(e).slice(0, 120); } })(),
      manualDraw: await (async () => { try { const m = await window.TwData.fetchTwMinutes('2330', 'tse', 2090); const start = window.TaipeiTime.sessionStartEpoch(m.points[m.points.length - 1].epochSec); const candles = window.KChart.aggregateMiniCandles(m.points, start); const cv2 = document.querySelector('.stock-row[data-code="2330"] canvas.mini-kbars'); const ok = window.KChart.drawMiniBars(cv2, candles, 2090); return 'candles=' + candles.length + ' ok=' + ok + ' cw=' + cv2.clientWidth + ' ch=' + cv2.clientHeight + ' first=' + JSON.stringify(candles[0]); } catch (e) { return 'ERR ' + String(e).slice(0, 160); } })(),
      minis: document.querySelectorAll('canvas.mini-kbars').length,
      seenCount: document.querySelectorAll('canvas.mini-kbars[data-mini-seen]').length,
      drawnCount: document.querySelectorAll('canvas.mini-kbars.drawn').length,
      kchart: typeof window.KChart, agg: !!(window.KChart && window.KChart.aggregateMiniCandles)
    };
  })));
  throw new Error('2330 mini never drawn');
});

const stats = await page.evaluate(() => {
  function px(cv) {
    const g = cv.getContext('2d');
    const img = g.getImageData(0, 0, cv.width, cv.height).data;
    let red = 0, green = 0, amber = 0;
    for (let i = 0; i < img.length; i += 4) {
      const r = img[i], gg = img[i + 1], b = img[i + 2], a = img[i + 3];
      if (a < 40) continue;
      if (r > 200 && gg < 120 && b < 120) red++;                    // #F85149
      else if (r < 120 && gg > 150 && b < 120) green++;              // #3FB950
      else if (r > 190 && gg > 140 && gg < 230 && b < 120) amber++;  // prev-close baseline
    }
    return { red, green, amber, w: cv.width, h: cv.height, cw: cv.clientWidth, ch: cv.clientHeight };
  }
  const out = {};
  for (const code of ['2330', '3105']) {
    const cv = document.querySelector('.stock-row[data-code="' + code + '"] canvas.mini-kbars');
    out[code] = cv ? { drawn: cv.classList.contains('drawn'), date: cv.getAttribute('data-mini-date'), ...px(cv) } : null;
  }
  out.scrollW = document.documentElement.scrollWidth;
  out.innerW = window.innerWidth;
  out.rowH = document.querySelector('.stock-row[data-code="2330"]').getBoundingClientRect().height;
  out.drawnCount = document.querySelectorAll('#ranking-list canvas.mini-kbars.drawn').length;
  out.totalMini = document.querySelectorAll('#ranking-list canvas.mini-kbars').length;
  const dc = document.querySelector('.stock-row[data-code="2330"] canvas.day-candle');
  out.day2330 = dc ? { drawn: dc.classList.contains('drawn'), ...px(dc) } : null;
  out.totalDay = document.querySelectorAll('#ranking-list canvas.day-candle').length;
  out.dayDrawn = document.querySelectorAll('#ranking-list canvas.day-candle.drawn').length;
  return out;
});
console.log(JSON.stringify(stats, null, 1));
check('2330 mini drawn', stats['2330'] && stats['2330'].drawn);
check('2330 mini date = last trading day 2026-12-18', stats['2330'] && stats['2330'].date === '2026-12-18', stats['2330'] && stats['2330'].date);
check('2330 has red up-bars', stats['2330'] && stats['2330'].red > 20, stats['2330'] && stats['2330'].red);
check('2330 has green down-bars', stats['2330'] && stats['2330'].green > 5, stats['2330'] && stats['2330'].green);
check('2330 prev-close baseline drawn', stats['2330'] && stats['2330'].amber > 3, stats['2330'] && stats['2330'].amber);
check('3105 (OTC) mini drawn', stats['3105'] && stats['3105'].drawn);
check('no horizontal overflow @390', stats.scrollW <= stats.innerW, stats.scrollW + '>' + stats.innerW);
check('row height stays compact (<76px)', stats.rowH < 76, stats.rowH);
check('every ranking row has a mini canvas', stats.totalMini >= 50 && stats.totalMini === await page.evaluate(() => document.querySelectorAll('#ranking-list .stock-row').length));
// single daily candle （當日K棒）: 2330 12/18 close 2125 < open 2155 -> green body
check('2330 day candle drawn', stats.day2330 && stats.day2330.drawn);
check('2330 day candle green body', stats.day2330 && stats.day2330.green > 20, stats.day2330 && stats.day2330.green);
check('2330 day candle prev-close tick', stats.day2330 && stats.day2330.amber > 0, stats.day2330 && stats.day2330.amber);
check('every ranking row has a day candle', stats.totalDay === stats.totalMini && stats.dayDrawn >= 50, stats.dayDrawn + '/' + stats.totalDay);

// watch tile mini (2330 is a default watchlist entry)
await page.evaluate(() => { const b = [...document.querySelectorAll('.tab')].find(x => x.textContent.includes('自選')); if (b) b.click(); });
await page.waitForFunction(() => {
  const cv = document.querySelector('.watch-tile[data-code="2330"] canvas.mini-kbars');
  return cv && cv.classList.contains('drawn');
}, null, { timeout: 30000 }).catch(() => {});
const watchDrawn = await page.evaluate(() => {
  const cv = document.querySelector('.watch-tile[data-code="2330"] canvas.mini-kbars');
  return !!(cv && cv.classList.contains('drawn'));
});
check('watch tile 2330 mini drawn', watchDrawn);
await page.evaluate(() => { const b = [...document.querySelectorAll('.tab')].find(x => x.textContent.includes('總覽')); if (b) b.click(); });
await page.waitForTimeout(800);
await page.evaluate(() => document.querySelector('.stock-row[data-code="2330"]').scrollIntoView({ block: 'center' }));
await page.waitForTimeout(700);
await page.screenshot({ path: 'tests/shot-mini-kbars-390.png' });

// row tap still opens detail
await page.evaluate(() => document.querySelector('.stock-row[data-code="2330"]').click());
await page.waitForFunction(() => {
  const d = document.querySelector('#view-detail');
  return d && !d.classList.contains('hidden') && d.textContent.includes('台積電');
}, null, { timeout: 90000 }).catch(() => {});
check('row tap opens detail', await page.evaluate(() => {
  const d = document.querySelector('#view-detail');
  return !!(d && !d.classList.contains('hidden') && d.textContent.includes('台積電'));
}));
await page.waitForFunction(() => document.querySelector('#view-detail').textContent.includes('技術線型評比'), null, { timeout: 90000 }).catch(() => {});
check('detail verdict renders', await page.evaluate(() => document.querySelector('#view-detail').textContent.includes('技術線型評比')));

await browser.close();
server.close();
console.log('mini-kbars-test: pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);

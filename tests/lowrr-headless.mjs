// Cold-load verification for low-R:R 「低」 tags (web v1.1.32): fresh
// browser profile, NO detail-page taps — ranking rows must show 低
// for low-R:R stocks (2330/2454/3661 on 2026-12-21) and none for a
// >=2:1 stock (2308). Run B seeds a legacy score cache without the
// rr field (pre-v1.1.30 entries — the 17:37 root cause).
// External requests are forwarded through Node fetch with faithful
// CORS (same harness as perf-measure.mjs; sandbox Chrome cannot use
// the egress proxy directly).
// Run: node tests/lowrr-headless.mjs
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
const BUNDLED = process.env.HOME + '/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome';
const browser = await chromium.launch({ executablePath: fs.existsSync(BUNDLED) ? BUNDLED : '/opt/meta-chromium/chrome', args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const feed = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/live_feed.json'), 'utf8'));
const priceOf = c => { const p = feed.pool.find(x => x.code === c); return p ? p.price : null; };

async function attachProxy(page) {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, async route => {
    const req = route.request(); const url = req.url();
    try {
      const headers = {}; const rh = req.headers();
      for (const k of ['origin', 'accept', 'accept-language', 'user-agent', 'referer']) if (rh[k]) headers[k] = rh[k];
      const resp = await fetch(url, { method: req.method(), headers, redirect: 'follow', signal: AbortSignal.timeout(30000) });
      const acao = resp.headers.get('access-control-allow-origin');
      const buf = Buffer.from(await resp.arrayBuffer());
      if (!(acao === '*' || acao === ORIGIN)) { await route.abort('failed'); return; }
      const outHeaders = {}; resp.headers.forEach((v, k) => { outHeaders[k] = v; });
      delete outHeaders['content-encoding']; delete outHeaders['content-length'];
      await route.fulfill({ status: resp.status, headers: outHeaders, body: buf });
    } catch (e) { await route.abort('failed').catch(() => {}); }
  });
}

async function probe(page, label) {
  const t0 = Date.now();
  let state = null, markAt = null;
  while (Date.now() - t0 < 150000) {
    state = await page.evaluate(() => {
      const grab = code => {
        const row = document.querySelector('.stock-row[data-code="' + code + '"]');
        if (!row) return { row: false };
        const slot = row.querySelector('.s-lowrr-slot');
        const badge = row.querySelector('.s-score');
        return { row: true, mark: slot ? slot.textContent.trim() : null, badge: badge ? badge.textContent.trim() : null };
      };
      return { '2330': grab('2330'), '2454': grab('2454'), '3661': grab('3661'), '2308': grab('2308'),
        rows: document.querySelectorAll('.stock-row').length,
        marks: document.querySelectorAll('.s-lowrr-slot .lowrr-mark').length };
    });
    if (markAt == null && state['2330'].mark === '低') markAt = Math.round((Date.now() - t0) / 1000);
    if (state['2330'].mark === '低' && state['2454'].mark === '低' && state['3661'].mark === '低') break;
    await page.waitForTimeout(2000);
  }
  console.log(label, 'elapsed', Math.round((Date.now() - t0) / 1000) + 's', 'firstMarkAt', markAt + 's', JSON.stringify(state));
  const pass = state['2330'].mark === '低' && state['2454'].mark === '低' && state['3661'].mark === '低' &&
    state['2308'].row && state['2308'].mark !== '低';
  console.log(label, pass ? 'PASS' : 'FAIL');
  return pass;
}

let allPass = true;
{
  const ctx = await browser.newContext({ viewport: { width: 420, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('PAGEERR', String(e).slice(0, 160)));
  await attachProxy(page);
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  allPass = await probe(page, 'A fresh:') && allPass;
  await ctx.close();
}
{
  const ctx = await browser.newContext({ viewport: { width: 420, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('PAGEERR', String(e).slice(0, 160)));
  await attachProxy(page);
  await page.addInitScript(({ date, prices }) => {
    const m = {};
    for (const [code, price] of Object.entries(prices)) {
      m[code] = { dataDate: date, price, score: { total: 50 }, savedAt: Date.now() }; // no rr key: legacy
    }
    localStorage.setItem('score_cache_v1', JSON.stringify(m));
  }, { date: feed.basisDate, prices: { '2330': priceOf('2330'), '2454': priceOf('2454'), '3661': priceOf('3661'), '2308': priceOf('2308') } });
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  allPass = await probe(page, 'B legacy-cache:') && allPass;
  await ctx.close();
}
console.log(allPass ? 'LOWRR-HEADLESS ALL PASS' : 'LOWRR-HEADLESS FAIL');
await browser.close(); server.close();
process.exit(allPass ? 0 : 1);

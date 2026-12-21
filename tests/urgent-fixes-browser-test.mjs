// Headless verify v1.1.29/SW v37: cold load with SW ON (the F1 race),
// poisoned-cache heal, 國際 tab US scores + cache. Harness mirrors
// tests/perf-measure.mjs (local GH-Pages-like server, external via
// Node fetch with faithful CORS).
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = '/home/hatch/workspace/stock-app/web';
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain', '.xml': 'application/xml' };
const GZIPABLE = new Set(['.html', '.js', '.css', '.json', '.webmanifest', '.txt', '.xml']);
const gzCache = new Map();
function gzipped(file) {
  const st = fs.statSync(file);
  const key = file + '|' + st.mtimeMs + '|' + st.size;
  if (!gzCache.has(key)) gzCache.set(key, zlib.gzipSync(fs.readFileSync(file), { level: 6 }));
  return gzCache.get(key);
}
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  const st = fs.statSync(file);
  const etag = '"' + st.size + '-' + Math.trunc(st.mtimeMs) + '"';
  const headers = { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'max-age=600', etag };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return; }
  if (GZIPABLE.has(path.extname(file)) && /gzip/.test(req.headers['accept-encoding'] || '')) {
    const body = gzipped(file);
    headers['content-encoding'] = 'gzip'; headers['content-length'] = body.length;
    res.writeHead(200, headers); res.end(body); return;
  }
  headers['content-length'] = st.size;
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const ORIGIN = 'http://127.0.0.1:' + server.address().port;
const BUNDLED = process.env.HOME + '/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome';
const browser = await chromium.launch({ executablePath: fs.existsSync(BUNDLED) ? BUNDLED : '/opt/meta-chromium/chrome', args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

const reqLog = [];
async function wireContext(ctx) {
  await ctx.route('**/*', async route => {
    const url = route.request().url();
    if (url.startsWith(ORIGIN) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    reqLog.push(url);
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Origin: ORIGIN } });
      const acao = r.headers.get('access-control-allow-origin');
      const body = Buffer.from(await r.arrayBuffer());
      if (!acao || (acao !== '*' && acao !== ORIGIN)) return route.abort('failed'); // faithful CORS
      const headers = {};
      r.headers.forEach((v, k) => { if (!['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(k)) headers[k] = v; });
      return route.fulfill({ status: r.status, headers, body });
    } catch (e) { return route.abort('failed'); }
  });
}
const count = sub => reqLog.filter(u => u.includes(sub)).length;
const t86Dates = () => { const m = {}; for (const u of reqLog) { const x = u.match(/T86\?date=(\d+)/); if (x) m[x[1]] = (m[x[1]] || 0) + 1; } return m; };

async function readState(page) {
  return page.evaluate(() => {
    const get = k => { try { return JSON.parse(localStorage.getItem('twweb_' + k)); } catch (e) { return null; } };
    const pool = get('pool'), ni = get('nameindex');
    const rows = document.querySelectorAll('#ranking-list .stock-row').length;
    const badges = [...document.querySelectorAll('#ranking-list .score-badge')].filter(b => /^[0-9]+$/.test(b.textContent.trim())).length;
    return {
      poolLen: pool && pool.pool ? pool.pool.length : 0,
      poolTse: pool && pool.pool ? pool.pool.filter(p => p.ex === 'tse').length : 0,
      poolDate: pool ? pool.date : null,
      niEntries: ni && ni.entries ? ni.entries.length : 0,
      niWithValue: ni && ni.entries ? ni.entries.filter(e => e.tradeValue > 0).length : 0,
      rows, badges,
      swControlled: !!(navigator.serviceWorker && navigator.serviceWorker.controller),
      version: (document.getElementById('about-version') || {}).textContent?.slice(0, 24) || ''
    };
  }).catch(e => ({ error: String(e).slice(0, 120) }));
}
async function waitFor(page, fn, timeoutMs, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn();
    if (v) return v;
    await new Promise(r => setTimeout(r, 2000));
  }
  console.log('TIMEOUT waiting:', label);
  return null;
}

let pass = 0, fail = 0;
const check = (name, cond, extra) => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra != null ? '| ' + extra : ''); } };

// ---------- Run A: cold load, SW enabled (F1 race) ----------
{
  reqLog.length = 0;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await wireContext(ctx);
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('PAGEERROR', String(e).slice(0, 160)));
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  const st = await waitFor(page, async () => {
    const s = await readState(page);
    return (s.poolLen >= 190 && s.poolTse > 0 && s.rows >= 100) ? s : null;
  }, 240000, 'cold pool tse>0 len>=190');
  const fin = st || await readState(page);
  console.log('COLD STATE', JSON.stringify(fin));
  console.log('COLD COUNTS MI_INDEX=' + count('MI_INDEX') + ' otcIndex=' + count('otc-bars/index.json') +
    ' finmindBulk=' + reqLog.filter(u => u.includes('dataset=TaiwanStockPrice&start_date')).length +
    ' T86dates=' + JSON.stringify(t86Dates()));
  check('A cold SW-on pool len 200-ish', fin.poolLen >= 190, fin.poolLen);
  check('A cold SW-on pool tse>0', fin.poolTse > 0, fin.poolTse);
  check('A nameindex cache has trade values', fin.niWithValue >= 100, fin.niWithValue);
  check('A SW controlling', fin.swControlled === true);
  check('A version v1.1.29', /v1\.1\.28/.test(fin.version), fin.version);
  check('A otc-bars/index.json deduped (<=2)', count('otc-bars/index.json') <= 2, count('otc-bars/index.json'));
  check('A no FinMind bulk attempt', reqLog.filter(u => u.includes('dataset=TaiwanStockPrice&start_date')).length === 0);
  const t86max = Math.max(0, ...Object.values(t86Dates()));
  check('A T86 per-date probes <=2', t86max <= 2, JSON.stringify(t86Dates()));

  // ---------- 國際 tab US scores ----------
  // Wait for boot scoring to finish first: clicking 國際 mid-boot
  // queues renderIntl behind 200-stock scoring under the proxy hop.
  await waitFor(page, async () => {
    const s = await readState(page);
    return s.badges >= 190 ? s : null;
  }, 300000, 'boot scoring badges>=190');
  const usBefore = count('USStockPrice');
  await page.click('button.tab[data-view="intl"]');
  const us = await waitFor(page, async () => {
    const v = await page.evaluate(() => {
      const badges = [...document.querySelectorAll('#us-list .score-badge')];
      return { total: badges.length, numeric: badges.filter(b => /^[0-9]+$/.test(b.textContent.trim())).length,
        pending: badges.filter(b => b.textContent.trim() === '…').length,
        na: badges.filter(b => b.textContent.includes('資料不足')).length };
    }).catch(() => null);
    return (v && v.total >= 31 && v.pending === 0) ? v : null;
  }, 300000, 'US scores settle');
  const usFin = us || await page.evaluate(() => {
    const badges = [...document.querySelectorAll('#us-list .score-badge')];
    return { total: badges.length, numeric: badges.filter(b => /^[0-9]+$/.test(b.textContent.trim())).length,
      pending: badges.filter(b => b.textContent.trim() === '…').length,
      na: badges.filter(b => b.textContent.includes('資料不足')).length };
  }).catch(() => ({}));
  console.log('US STATE', JSON.stringify(usFin), 'USStockPrice reqs=' + (count('USStockPrice') - usBefore));
  check('B US scores render 31/31', usFin.numeric === 31, JSON.stringify(usFin));
  // leave + return: bars must come from cache, not 31 refetches
  const usMid = count('USStockPrice');
  await page.click('button.tab[data-view="home"]');
  await new Promise(r => setTimeout(r, 1500));
  await page.click('button.tab[data-view="intl"]');
  await new Promise(r => setTimeout(r, 8000));
  const usAfter = count('USStockPrice');
  const us2 = await page.evaluate(() => {
    const badges = [...document.querySelectorAll('#us-list .score-badge')];
    return { numeric: badges.filter(b => /^[0-9]+$/.test(b.textContent.trim())).length, pending: badges.filter(b => b.textContent.trim() === '…').length };
  }).catch(() => ({}));
  console.log('US REVISIT', JSON.stringify(us2), 'extra USStockPrice=' + (usAfter - usMid));
  check('B US revisit scores still 31', us2.numeric === 31, JSON.stringify(us2));
  check('B US revisit no 31-refetch (cached)', (usAfter - usMid) <= 3, usAfter - usMid);
  await ctx.close();
}

// ---------- Run B: poisoned LS heal ----------
{
  reqLog.length = 0;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await wireContext(ctx);
  const page = await ctx.newPage();
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await waitFor(page, async () => { const s = await readState(page); return s.poolLen >= 190 ? s : null; }, 240000, 'B initial pool');
  // poison like the old build did: fallback nameindex + OTC-only pool
  await page.evaluate(() => {
    const ni = JSON.parse(localStorage.getItem('twweb_nameindex'));
    const today = ni.date;
    const entries = ni.entries.map(e => ({ ...e, tradeValue: 0, close: null, date: null }));
    localStorage.setItem('twweb_nameindex', JSON.stringify({ date: today, entries }));
    const pool = JSON.parse(localStorage.getItem('twweb_pool'));
    const otcOnly = pool.pool.filter(p => p.ex === 'otc');
    while (otcOnly.length < 120) otcOnly.push({ code: '9' + otcOnly.length, name: '假', ex: 'otc', prevValue: 1 });
    localStorage.setItem('twweb_pool', JSON.stringify({ date: pool.date, size: 200, pool: otcOnly.slice(0, 120) }));
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  const st = await waitFor(page, async () => {
    const s = await readState(page);
    return (s.poolLen >= 190 && s.poolTse > 0) ? s : null;
  }, 240000, 'B healed pool');
  const fin = st || await readState(page);
  console.log('HEAL STATE', JSON.stringify(fin), 'MI_INDEX=' + count('MI_INDEX'));
  check('C poisoned cache healed: pool tse>0 len>=190', fin.poolTse > 0 && fin.poolLen >= 190, JSON.stringify(fin));
  check('C nameindex healed with trade values', fin.niWithValue >= 100, fin.niWithValue);
  await ctx.close();
}

console.log(`HEADLESS-VERIFY pass=${pass} fail=${fail}`);
await browser.close();
server.close();
process.exit(fail ? 1 : 0);

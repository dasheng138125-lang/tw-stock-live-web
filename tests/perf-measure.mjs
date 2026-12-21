// Performance measurement for 台股即時看盤 web (達達即時看盤) — v2.
// Phases: COLD (fresh context) -> 國際 tab -> 盤後 tab -> WARM reload ->
// WARM2 reload -> 65s idle. Exports full per-phase request timelines so
// tail shape (requests/10s bucket, last-request time) is measurable even
// when background work never fully stops.
//
// Harness notes (same constraints as tests/browser-test.mjs):
//  - Sandbox egress goes through a proxy Chrome cannot use directly, so
//    external requests are forwarded through Node fetch and fulfilled ONLY
//    when the real upstream response carries Access-Control-Allow-Origin
//    (* or page origin) — faithful CORS simulation of a real browser on
//    GitHub Pages. Timings include the sandbox proxy hop; counts and
//    decoded byte sizes are exact. Wire-byte estimates for gzip origins
//    are computed by re-gzipping the decoded body (level 6).
//  - The local static server mimics GitHub Pages: gzip, max-age=600, ETag.
//  - Byte counts: CDP Network.loadingFinished.encodedDataLength. For
//    SW-served same-origin responses CDP reports 0 on the page session;
//    those are flagged fromSW and sized from disk in the report notes.
//  - Settle detection ignores zombie in-flight requests (killed by the
//    SW controllerchange reload, or in-flight >40s).
//
// Run: node tests/perf-measure.mjs   (writes /tmp/perf-report.json)
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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
  const headers = { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'max-age=600', etag, 'last-modified': st.mtime.toUTCString() };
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
const browser = await chromium.launch({ executablePath: fs.existsSync(BUNDLED) ? BUNDLED : '/opt/meta-chromium/chrome', args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-precise-memory-info'] });

const INIT = `
window.__perf = { longtasks: [], paints: {}, lcp: null, milestones: {}, errors: [] };
try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__perf.longtasks.push({ start: Math.round(e.startTime), dur: Math.round(e.duration) }); }).observe({ type: 'longtask', buffered: true }); } catch (e) {}
try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__perf.paints[e.name] = Math.round(e.startTime); }).observe({ type: 'paint', buffered: true }); } catch (e) {}
try { new PerformanceObserver(l => { const es = l.getEntries(); if (es.length) window.__perf.lcp = Math.round(es[es.length - 1].startTime); }).observe({ type: 'largest-contentful-paint', buffered: true }); } catch (e) {}
window.addEventListener('error', e => window.__perf.errors.push(String(e.message || e).slice(0, 160)));
(() => {
  const M = window.__perf.milestones;
  const check = () => {
    const t = performance.now();
    const tiles = document.getElementById('index-tiles');
    if (!M.tilesShell && tiles && tiles.children.length) M.tilesShell = Math.round(t);
    if (!M.tilesNumeric && tiles && /[0-9],[0-9]{3}/.test(tiles.innerText || '')) M.tilesNumeric = Math.round(t);
    const ms = document.getElementById('market-score-card');
    if (!M.marketScore && ms && /大盤多空評分/.test(ms.innerText) && /[0-9]/.test(ms.innerText)) M.marketScore = Math.round(t);
    const rows = document.querySelectorAll('#ranking-list .stock-row');
    if (!M.rankingFirst && rows.length >= 1) M.rankingFirst = Math.round(t);
    if (!M.ranking90 && rows.length >= 90) M.ranking90 = Math.round(t);
    if (!M.ranking200 && rows.length >= 190) M.ranking200 = Math.round(t);
    const badges = [...document.querySelectorAll('#ranking-list .score-badge')].filter(b => /^[0-9]+$/.test(b.textContent.trim())).length;
    if (!M.scores1 && badges >= 1) M.scores1 = Math.round(t);
    if (!M.scores60 && badges >= 60) M.scores60 = Math.round(t);
    if (!M.scores150 && badges >= 150) M.scores150 = Math.round(t);
    if (!M.scores190 && badges >= 190) M.scores190 = Math.round(t);
    const prog = document.getElementById('progress-bar');
    if (prog && !prog.classList.contains('hidden')) M.progressSeen = true;
    if (!M.bootProgressHidden && M.progressSeen && prog && prog.classList.contains('hidden')) M.bootProgressHidden = Math.round(t);
    const hc = document.getElementById('home-chart-status');
    if (!M.homeChart && hc && hc.innerText.trim()) M.homeChart = Math.round(t);
  };
  const iv = setInterval(check, 50);
  setTimeout(() => clearInterval(iv), 900000);
})();
`;

function newLedger() { return { reqs: new Map(), list: [], upstream: [] }; }
function hostOf(u) { try { return new URL(u).hostname; } catch { return '?'; } }
function endpointOf(u) {
  try { const x = new URL(u); return x.hostname + x.pathname; } catch { return u; }
}
function summarize(list, phaseT0) {
  const byHost = {}, byEndpoint = {};
  let bytes = 0, failed = 0, httpErr = 0, corsBlocked = 0, upstreamBytes = 0;
  for (const r of list) {
    const h = r.host, ep = endpointOf(r.url);
    byHost[h] = byHost[h] || { count: 0, bytes: 0, failed: 0, httpErr: 0, corsBlocked: 0, statuses: {} };
    byEndpoint[ep] = byEndpoint[ep] || { count: 0, bytes: 0, failed: 0, corsBlocked: 0, totalDurMs: 0, maxDurMs: 0 };
    const b = byHost[h], e = byEndpoint[ep];
    b.count++; e.count++;
    b.bytes += r.encodedBytes || 0; e.bytes += r.encodedBytes || 0; bytes += r.encodedBytes || 0;
    if (r.upstreamBytes) upstreamBytes += r.upstreamBytes;
    if (r.corsBlocked) { b.corsBlocked++; e.corsBlocked++; corsBlocked++; }
    if (r.failed) { b.failed++; e.failed++; failed++; }
    if (r.status) b.statuses[r.status] = (b.statuses[r.status] || 0) + 1;
    if (r.status >= 400) { b.httpErr++; httpErr++; }
    if (r.durMs != null) { e.totalDurMs += r.durMs; e.maxDurMs = Math.max(e.maxDurMs, r.durMs); }
  }
  for (const e of Object.values(byEndpoint)) { e.avgDurMs = Math.round(e.totalDurMs / Math.max(1, e.count)); e.maxDurMs = Math.round(e.maxDurMs); delete e.totalDurMs; }
  const dup = {};
  for (const r of list) { const k = r.url; dup[k] = (dup[k] || 0) + 1; }
  const topDupExact = Object.entries(dup).filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]).slice(0, 20).map(([url, n]) => ({ url: url.slice(0, 170), n }));
  const slowest = [...list].filter(r => r.durMs != null).sort((a, b) => b.durMs - a.durMs).slice(0, 12)
    .map(r => ({ url: r.url.slice(0, 170), durMs: Math.round(r.durMs), status: r.status, bytes: r.encodedBytes, failed: r.failed || null, error: r.errorText || null, corsBlocked: !!r.corsBlocked }));
  const biggest = [...list].sort((a, b) => (b.encodedBytes || 0) - (a.encodedBytes || 0)).slice(0, 12)
    .map(r => ({ url: r.url.slice(0, 170), bytes: r.encodedBytes, status: r.status, durMs: r.durMs != null ? Math.round(r.durMs) : null, fromSW: !!r.fromSW }));
  // timeline buckets (10s) + last activity
  const buckets = {};
  let lastStart = 0, lastEnd = 0;
  for (const r of list) {
    const off = (r.startWall - phaseT0) / 1000;
    const bk = Math.floor(off / 10) * 10;
    buckets[bk] = (buckets[bk] || 0) + 1;
    lastStart = Math.max(lastStart, off);
    if (r.endWall) lastEnd = Math.max(lastEnd, (r.endWall - phaseT0) / 1000);
  }
  const timeline = list.map(r => ({ u: r.url.slice(0, 200), at: Math.round(r.startWall - phaseT0), dur: r.durMs != null ? Math.round(r.durMs) : null, b: r.encodedBytes, s: r.status, f: r.failed ? (r.errorText || 'failed') : null, cb: r.corsBlocked || undefined, sw: r.fromSW || undefined, ub: r.upstreamBytes || undefined }));
  return { totalRequests: list.length, totalEncodedBytes: bytes, upstreamBytesBlocked: upstreamBytes, failed, httpErr, corsBlocked, byHost, byEndpoint, topDuplicateExactUrls: topDupExact, slowest, biggest, buckets10s: buckets, lastRequestStartS: +lastStart.toFixed(1), lastRequestEndS: +lastEnd.toFixed(1), timeline };
}

async function attach(page, ledger) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Performance.enable').catch(() => {});
  cdp.on('Network.requestWillBeSent', e => {
    const r = { id: e.requestId, url: e.request.url, host: hostOf(e.request.url), type: e.type, startWall: Date.now(), startTs: e.timestamp, status: null, encodedBytes: 0, fromSW: false, fromCache: false, failed: false, errorText: null, durMs: null, endWall: null, upstreamBytes: null, corsBlocked: false };
    ledger.reqs.set(e.requestId, r); ledger.list.push(r);
  });
  cdp.on('Network.responseReceived', e => {
    const r = ledger.reqs.get(e.requestId); if (!r) return;
    r.status = e.response.status; r.fromSW = !!e.response.fromServiceWorker; r.fromCache = !!e.response.fromDiskCache;
  });
  cdp.on('Network.loadingFinished', e => {
    const r = ledger.reqs.get(e.requestId); if (!r) return;
    r.encodedBytes = e.encodedDataLength || 0; r.durMs = (e.timestamp - r.startTs) * 1000; r.endWall = Date.now();
  });
  cdp.on('Network.loadingFailed', e => {
    const r = ledger.reqs.get(e.requestId); if (!r) return;
    r.failed = true; r.errorText = e.errorText; r.durMs = (e.timestamp - r.startTs) * 1000; r.endWall = Date.now();
  });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, async route => {
    const req = route.request(); const url = req.url();
    const t0 = Date.now();
    try {
      const headers = {}; const rh = req.headers();
      for (const k of ['origin', 'accept', 'accept-language', 'user-agent', 'referer']) if (rh[k]) headers[k] = rh[k];
      const resp = await fetch(url, { method: req.method(), headers, redirect: 'follow', signal: AbortSignal.timeout(30000) });
      const acao = resp.headers.get('access-control-allow-origin');
      const allowed = acao === '*' || acao === ORIGIN;
      const buf = Buffer.from(await resp.arrayBuffer());
      const ce = resp.headers.get('content-encoding');
      ledger.upstream.push({ url: url.slice(0, 200), status: resp.status, decodedBytes: buf.length, gzipEstBytes: ce && /gzip|br/.test(ce) ? zlib.gzipSync(buf, { level: 6 }).length : buf.length, contentEncoding: ce, acao, allowed, ms: Date.now() - t0 });
      if (!allowed) {
        const r = [...ledger.reqs.values()].reverse().find(x => x.url === url && x.upstreamBytes == null && x.durMs == null);
        if (r) { r.upstreamBytes = buf.length; r.corsBlocked = true; }
        await route.abort('failed'); return;
      }
      const outHeaders = {}; resp.headers.forEach((v, k) => { outHeaders[k] = v; });
      delete outHeaders['content-encoding']; delete outHeaders['content-length'];
      await route.fulfill({ status: resp.status, headers: outHeaders, body: buf });
    } catch (e) {
      ledger.upstream.push({ url: url.slice(0, 200), error: String(e).slice(0, 120), ms: Date.now() - t0 });
      await route.abort('failed').catch(() => {});
    }
  });
  return cdp;
}

async function heap(cdp) {
  try {
    const m = await cdp.send('Performance.getMetrics');
    const g = n => { const x = m.metrics.find(i => i.name === n); return x ? x.value : null; };
    return { jsHeapUsedMB: g('JSHeapUsedSize') ? +(g('JSHeapUsedSize') / 1048576).toFixed(1) : null, jsHeapTotalMB: g('JSHeapTotalSize') ? +(g('JSHeapTotalSize') / 1048576).toFixed(1) : null, nodes: g('Nodes'), layoutCount: g('LayoutCount'), scriptDurationS: g('ScriptDuration') != null ? +g('ScriptDuration').toFixed(2) : null, taskDurationS: g('TaskDuration') != null ? +g('TaskDuration').toFixed(2) : null };
  } catch { return null; }
}
async function pagePerf(page) {
  return page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] || {};
    return {
      nav: { domContentLoaded: Math.round(nav.domContentLoadedEventEnd || 0), load: Math.round(nav.loadEventEnd || 0), responseStart: Math.round(nav.responseStart || 0), domInteractive: Math.round(nav.domInteractive || 0) },
      paints: window.__perf.paints, lcp: window.__perf.lcp, milestones: window.__perf.milestones,
      longtasks: window.__perf.longtasks, errors: window.__perf.errors.slice(0, 10),
      nowMs: Math.round(performance.now()),
      mem: performance.memory ? { usedMB: +(performance.memory.usedJSHeapSize / 1048576).toFixed(1), totalMB: +(performance.memory.totalJSHeapSize / 1048576).toFixed(1) } : null,
      storage: (() => { let ls = 0; for (const k of Object.keys(localStorage)) ls += (localStorage.getItem(k) || '').length; return { localStorageChars: ls, keys: Object.keys(localStorage).length }; })(),
    };
  }).catch(e => ({ error: String(e).slice(0, 200) }));
}
function ltSummary(lt) {
  if (!lt || !lt.length) return { count: 0, totalMs: 0, maxMs: 0, over200: 0 };
  return { count: lt.length, totalMs: lt.reduce((a, x) => a + x.dur, 0), maxMs: Math.max(...lt.map(x => x.dur)), over200: lt.filter(x => x.dur > 200).length, top: [...lt].sort((a, b) => b.dur - a.dur).slice(0, 8) };
}
// Settle: no NEW requests for quietMs and no live in-flight (started in
// this phase, age <40s). Zombies from earlier navigations are ignored.
async function waitSettled(page, ledger, phaseT0, { quietMs = 4000, maxMs = 180000, label = '' } = {}) {
  const t0 = Date.now(); let lastCount = -1, quietSince = Date.now();
  while (Date.now() - t0 < maxMs) {
    const now = Date.now();
    const live = ledger.list.filter(r => r.startWall >= phaseT0 && r.durMs == null && now - r.startWall < 40000).length;
    const n = ledger.list.length;
    if (live === 0 && n === lastCount) { if (now - quietSince >= quietMs) break; }
    else { quietSince = now; lastCount = n; }
    await page.waitForTimeout(500);
  }
  const quiet = Date.now() - quietSince >= quietMs;
  console.log('  settled(' + label + ') after ' + Math.round((Date.now() - t0) / 1000) + 's quiet=' + quiet + ' requests=' + ledger.list.length);
  return quiet;
}

const report = { measuredAt: new Date().toISOString(), origin: ORIGIN, harness: 'playwright-core + local GH-Pages-like server; external via Node fetch with faithful CORS; timings include sandbox proxy hop', phases: {} };
const log = (...a) => console.log(...a);

const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: process.env.PERF_NOSW ? 'block' : 'allow' });
if (process.env.PERF_NOSW) {
  // Block SW entirely (route interception does not catch the SW script
  // fetch in this Playwright build): register() rejects, the app catches
  // it, and boot#1 runs without the controllerchange reload.
  report.noSW = true;
}
const page = await ctx.newPage();
await page.addInitScript(INIT);
const ledger = newLedger();
const cdp = await attach(page, ledger);
page.on('pageerror', e => log('  [pageerror]', String(e).slice(0, 160)));

// ================= COLD =================
log('=== COLD ===');
const coldT0 = Date.now();
await page.goto(ORIGIN + '/', { waitUntil: 'commit', timeout: 60000 });
try {
  await page.waitForFunction(() => { const p = window.__perf && window.__perf.milestones; return p && p.bootProgressHidden && p.ranking90; }, null, { timeout: 300000 });
  log('  boot done at ' + Math.round((Date.now() - coldT0) / 1000) + 's');
} catch { log('  cold boot wait timed out'); }
const coldQuiet = await waitSettled(page, ledger, coldT0, { quietMs: 5000, maxMs: 240000, label: 'cold-tail' });
const coldPerf = await pagePerf(page);
const coldState = await page.evaluate(() => {
  const poolC = JSON.parse(localStorage.getItem('twweb_pool') || 'null');
  const niC = JSON.parse(localStorage.getItem('twweb_nameindex') || 'null');
  return {
    rows: document.querySelectorAll('#ranking-list .stock-row').length,
    scored: [...document.querySelectorAll('#ranking-list .score-badge')].filter(b => /^[0-9]+$/.test(b.textContent.trim())).length,
    failedCells: [...document.querySelectorAll('#ranking-list .score-badge')].filter(b => /資料不足/.test(b.textContent)).length,
    rankingStatus: (document.getElementById('ranking-status') || {}).innerText || '',
    poolCache: poolC ? { date: poolC.date, size: poolC.size, len: (poolC.pool || []).length, tse: (poolC.pool || []).filter(p => p.ex === 'tse').length, otc: (poolC.pool || []).filter(p => p.ex === 'otc').length } : null,
    nameindexCache: niC ? { date: niC.date, entries: (niC.entries || []).length, withTradeValue: (niC.entries || []).filter(e => e.tradeValue > 0).length } : null,
  };
}).catch(() => ({}));
report.phases.cold = { wallMs: Date.now() - coldT0, reachedQuiet: coldQuiet, state: coldState, nav: coldPerf.nav, paints: coldPerf.paints, lcp: coldPerf.lcp, milestones: coldPerf.milestones, longtasks: ltSummary(coldPerf.longtasks), heap: await heap(cdp), pageMem: coldPerf.mem, storage: coldPerf.storage, errors: coldPerf.errors, net: summarize(ledger.list.slice(), coldT0) };
{
  const fcp = coldPerf.paints && coldPerf.paints['first-contentful-paint'];
  const tiles = coldPerf.milestones && coldPerf.milestones.tilesNumeric;
  // NOTE: SW controllerchange reloads the page ~1.2s in; milestone clock
  // restarts at reload. Request offsets use wall clock from first nav, so
  // add the reload offset (~1.2s) when comparing; splits below are approx.
  const rel = r => r.startWall - coldT0;
  const split = t => t == null ? null : { before: ledger.list.filter(r => rel(r) < t).length, beforeBytes: ledger.list.filter(r => rel(r) < t).reduce((a, r) => a + (r.encodedBytes || 0), 0), beforeHosts: [...new Set(ledger.list.filter(r => rel(r) < t).map(r => r.host))] };
  report.phases.cold.beforeFcpApprox = split(fcp);
  report.phases.cold.beforeTilesApprox = split(tiles);
}
await page.screenshot({ path: '/tmp/perf-cold.png' }).catch(() => {});

// live_feed bench (current on-disk feed) + 1.4MB intraday feed parse bench from git blob
report.liveFeedBench = await page.evaluate(async () => {
  const out = {};
  let t0 = performance.now();
  const r = await fetch('data/live_feed.json?t=' + Math.floor(Date.now() / 60000), { cache: 'no-store' });
  const txt = await r.text();
  out.fetchTextMs = Math.round(performance.now() - t0); out.chars = txt.length;
  const parses = [];
  for (let i = 0; i < 5; i++) { const s = performance.now(); JSON.parse(txt); parses.push(+(performance.now() - s).toFixed(2)); }
  out.parseMs = parses;
  const f = JSON.parse(txt);
  out.generatedAtHm = f.generatedAtHm; out.signalsCodes = f.signalsByCode ? Object.keys(f.signalsByCode).length : 0;
  return out;
}).catch(e => ({ error: String(e).slice(0, 200) }));
log('  live_feed bench:', JSON.stringify(report.liveFeedBench));

// ================= 國際 tab (before warm: FinMind breaker untripped) =================
log('=== 國際 tab ===');
const intlMark = ledger.list.length; const intlT0 = Date.now();
await page.click('[data-view="intl"]');
try { await page.waitForFunction(() => { const el = document.getElementById('us-list'); return el && el.querySelectorAll('.stock-row').length >= 10; }, null, { timeout: 120000 }); } catch { log('  intl rows wait timed out'); }
const intlRowsMs = Date.now() - intlT0;
const intlQuiet = await waitSettled(page, ledger, intlT0, { quietMs: 4000, maxMs: 240000, label: 'intl' });
await page.waitForTimeout(8000); // let any post-fetch scoring/rendering land before reading state
const intlState = await page.evaluate(() => ({
  rows: document.querySelectorAll('#us-list .stock-row').length,
  scored: [...document.querySelectorAll('#us-list .score-badge')].filter(b => /^[0-9]+$/.test(b.textContent.trim())).length,
  pending: [...document.querySelectorAll('#us-list .score-badge')].filter(b => /…/.test(b.textContent)).length,
  tiles: (document.getElementById('intl-tiles') || {}).innerText?.replace(/\n/g, ' ').slice(0, 160),
})).catch(() => ({}));
report.phases.intlTab = { rowsMs: intlRowsMs, wallMs: Date.now() - intlT0, reachedQuiet: intlQuiet, state: intlState, net: summarize(ledger.list.slice(intlMark), intlT0) };
await page.screenshot({ path: '/tmp/perf-intl.png' }).catch(() => {});

// ================= 盤後 tab =================
log('=== 盤後 tab ===');
const afterMark = ledger.list.length; const afterT0 = Date.now();
await page.click('[data-view="after"]');
try { await page.waitForFunction(() => /三大法人買賣金額/.test(document.getElementById('after-root').innerText), null, { timeout: 120000 }); } catch { log('  after content wait timed out'); }
const afterContentMs = Date.now() - afterT0;
const afterQuiet = await waitSettled(page, ledger, afterT0, { quietMs: 4000, maxMs: 180000, label: 'after' });
const afterState = await page.evaluate(() => ({
  text: (document.getElementById('after-root') || {}).innerText?.replace(/\n/g, ' ').slice(0, 300),
})).catch(() => ({}));
report.phases.afterTab = { contentMs: afterContentMs, wallMs: Date.now() - afterT0, reachedQuiet: afterQuiet, state: afterState, net: summarize(ledger.list.slice(afterMark), afterT0) };
await page.screenshot({ path: '/tmp/perf-after.png' }).catch(() => {});

// ================= WARM reload x2 =================
for (const label of ['warm', 'warm2']) {
  log('=== ' + label.toUpperCase() + ' reload ===');
  const mark = ledger.list.length; const t0 = Date.now();
  await page.reload({ waitUntil: 'commit', timeout: 60000 });
  try {
    await page.waitForFunction(() => { const p = window.__perf && window.__perf.milestones; return p && p.bootProgressHidden && p.ranking90; }, null, { timeout: 180000 });
    log('  boot done at ' + Math.round((Date.now() - t0) / 1000) + 's');
  } catch { log('  boot wait timed out'); }
  const quiet = await waitSettled(page, ledger, t0, { quietMs: 5000, maxMs: 180000, label: label + '-tail' });
  const perf = await pagePerf(page);
  perf.state = await page.evaluate(() => ({
    rows: document.querySelectorAll('#ranking-list .stock-row').length,
    scored: [...document.querySelectorAll('#ranking-list .score-badge')].filter(b => /^[0-9]+$/.test(b.textContent.trim())).length,
  })).catch(() => ({}));
  const list = ledger.list.slice(mark);
  report.phases[label] = { wallMs: Date.now() - t0, reachedQuiet: quiet, state: perf.state, nav: perf.nav, paints: perf.paints, lcp: perf.lcp, milestones: perf.milestones, longtasks: ltSummary(perf.longtasks), heap: await heap(cdp), pageMem: perf.mem, storage: perf.storage, net: summarize(list, t0), swServed: list.filter(r => r.fromSW).length };
  await page.screenshot({ path: '/tmp/perf-' + label + '.png' }).catch(() => {});
}

// ================= idle 65s =================
log('=== idle 65s ===');
await page.click('[data-view="home"]');
await page.waitForTimeout(2000);
const idleMark = ledger.list.length; const idleT0 = Date.now();
await page.waitForTimeout(65000);
report.phases.idle65s = { wallMs: Date.now() - idleT0, net: summarize(ledger.list.slice(idleMark), idleT0) };
report.finalHeap = await heap(cdp);

// upstream aggregates (wire estimates)
const upAgg = {};
for (const u of ledger.upstream) {
  const h = hostOf(u.url);
  upAgg[h] = upAgg[h] || { n: 0, errors: 0, blocked: 0, decodedBytes: 0, gzipEstBytes: 0, encodings: {} };
  const a = upAgg[h]; a.n++;
  if (u.error) a.errors++; else { if (!u.allowed) a.blocked++; a.decodedBytes += u.decodedBytes || 0; a.gzipEstBytes += u.gzipEstBytes || 0; a.encodings[u.contentEncoding || 'none'] = (a.encodings[u.contentEncoding || 'none'] || 0) + 1; }
}
report.upstreamByHost = upAgg;
report.upstreamBiggest = [...ledger.upstream].filter(u => u.decodedBytes).sort((a, b) => b.decodedBytes - a.decodedBytes).slice(0, 12);

// ---------- wire probes (fetch; wire bytes estimated by re-gzip when the
// origin serves gzip — raw https.get is gated by the sandbox egress proxy) ----------
fs.writeFileSync('/tmp/perf-report.json', JSON.stringify(report, null, 1)); // incremental: phases survive a probe stall
async function probe(url) {
  const t0 = Date.now();
  try {
    const resp = await fetch(url, { headers: { origin: 'https://dasheng138125-lang.github.io', 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(30000) });
    const buf = Buffer.from(await resp.arrayBuffer());
    const ce = resp.headers.get('content-encoding');
    return { url: url.slice(0, 170), status: resp.status, decodedBytes: buf.length, wireEstBytes: ce && /gzip|br/.test(ce) ? zlib.gzipSync(buf, { level: 6 }).length : buf.length, contentEncoding: ce, acao: resp.headers.get('access-control-allow-origin'), ms: Date.now() - t0 };
  } catch (e) { return { url: url.slice(0, 170), error: String(e).slice(0, 120), ms: Date.now() - t0 }; }
}
log('=== wire probes ===');
const today = new Date().toISOString().slice(0, 10);
report.wireProbes = [];
for (const u of [
  'https://openapi.tdcc.com.tw/v1/opendata/1-5',
  'https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?response=json&type=ALLBUT0999',
  'https://www.twse.com.tw/rwd/zh/fund/T86?date=20261218&selectType=ALLBUT0999&response=json',
  'https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=20261201&stockNo=2330&response=json',
  'https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockPrice&start_date=2026-12-18&end_date=2026-12-18',
  'https://api.finmindtrade.com/api/v4/data?dataset=USStockPrice&data_id=NVDA&start_date=2024-12-21&end_date=2026-12-21',
  'https://ws.api.cnyes.com/ws/api/v1/quote/quotes/TSE:2330:STOCK,TSE:2317:STOCK,TSE:2454:STOCK',
]) { const p = await probe(u); report.wireProbes.push(p); log('  probe', JSON.stringify(p)); }

fs.writeFileSync('/tmp/perf-report.json', JSON.stringify(report, null, 1));
log('\n=== SUMMARY ===');
for (const [name, ph] of Object.entries(report.phases)) {
  const n = ph.net;
  log(name + ': reqs=' + n.totalRequests + ' bytes=' + n.totalEncodedBytes + ' failed=' + n.failed + ' corsBlocked=' + n.corsBlocked + ' quiet=' + ph.reachedQuiet + ' lastReqEnd=' + n.lastRequestEndS + 's hosts=' + JSON.stringify(Object.fromEntries(Object.entries(n.byHost).map(([h, v]) => [h, v.count]))));
}
log('cold milestones:', JSON.stringify(report.phases.cold.milestones));
log('warm milestones:', JSON.stringify(report.phases.warm.milestones));
log('warm2 milestones:', JSON.stringify(report.phases.warm2.milestones));
log('report -> /tmp/perf-report.json');
await browser.close(); server.close();

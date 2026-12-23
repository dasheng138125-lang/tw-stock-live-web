// Performance slimming (2026-12-21 audit /tmp/perf-audit.md §1):
// static assertions that the slimming stays in place — feed poll
// cadence, recompute memoization, quote dedupe, visible-only tick
// renders, feed-first boot, US batching, minutes TTL, detail caches,
// dead CORS paths removed, SW data cache-first, slim server feed.
// Run: node tests/perf-slim-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };
const read = p => fs.readFileSync(path.join(WEB, p), 'utf8');
const app = read('js/app.js');
const data = read('js/data.js');
const sw = read('sw.js');
const html = read('index.html');
const scanPath = path.resolve(WEB, '..', 'server', 'scan.mjs');
const scan = fs.existsSync(scanPath) ? fs.readFileSync(scanPath, 'utf8') : '';

// --- dead CORS paths stay removed ---
ok(!/taifex/i.test(data) && !/taifex/i.test(app), 'no TAIFEX references');
ok(!data.includes('fetchFuturesLatest') && !app.includes('fetchFuturesLatest'), 'futures institutional fetcher removed');
ok(!data.includes('faireconomy') && !data.includes('parseForexFactory'), 'ForexFactory fetch removed (BLS-only calendar)');
ok(data.includes('applyBlsActuals') && data.includes('embeddedEvents'), 'calendar = embedded + BLS');
ok(!data.includes('tpex.org.tw') && !data.includes('tpexBarsFailed'), 'TPEx probe removed');
ok(!fs.existsSync(path.join(WEB, 'data/otc-screen.json')), 'data/otc-screen.json deleted');
ok(!app.includes('otc-screen') && !data.includes('otc-screen') && !sw.includes('otc-screen'), 'no otc-screen references');

// --- feed polling aligned to server 5-min cadence ---
ok(app.includes('FEED_POLL_IN_SESSION_MS = 120000'), 'feed poll 120s in-session');
ok(app.includes('FEED_POLL_OFF_SESSION_MS = 300000'), 'feed poll 300s off-session');
ok(/function maybeFetchFeed\(\) \{\s*\n\s*if \(!S\.booted\) return;\s*\n\s*if \(document\.hidden\) return;/.test(app), 'feed poll skips hidden tabs');
ok(app.includes("addEventListener('visibilitychange'"), 'feed fetch on visibility return');
ok(app.includes("fetch('data/live_feed.json?t=' + Math.floor(Date.now() / 60000)"), 'minute cache-bust kept');
ok(!app.includes('Date.now() - lastFeedFetchAt < 60000'), 'old 60s feed poll gone');

// --- recomputeWithLive memoization on completed-bar basis ---
ok(app.includes('function liveMemoKey('), 'liveMemoKey exists');
ok(app.includes("if (c._liveKey === key)"), 'recompute skips pipeline when basis unchanged');
ok(app.includes('_liveKey: liveMemoKey(liveBars, series, bars)'), 'ensureComputed seeds memo key');
const recomputeBody = app.slice(app.indexOf('function recomputeWithLive'), app.indexOf('// ---------- quotes / ranking'));
ok(!recomputeBody.includes('MiniDaily.paintCode'), 'recompute no longer paints per code');
ok(app.includes('MiniDaily.repaintVisible()'), 'visible-only forming-bar repaint exists');

// --- refreshQuotes dedupe + single-symbol detail nav ---
ok(app.includes('let quotesInFlight = null'), 'quotes in-flight dedupe state');
ok(/function refreshQuotes\(extraPairs\) \{\s*\n\s*if \(quotesInFlight\) return quotesInFlight;/.test(app), 'refreshQuotes shares in-flight promise');
ok(app.includes('async function refreshDetailQuote('), 'refreshDetailQuote exists');
ok(app.includes('await refreshDetailQuote(code, ex)'), 'openDetail uses single-symbol quote');
ok(!app.includes('await refreshQuotes([{ code, ex }])'), 'openDetail no longer refreshes full scope');
ok(app.includes('Date.now() - lastFullQuoteAt < 30000'), 'detail quote skips when full refresh <30s old');

// --- tick renders visible view only ---
ok(app.includes('const viewDirty = { home: false, watch: false }'), 'viewDirty flags exist');
ok(app.includes("if (activeView === 'home') { renderTiles(); renderRanking({ inPlace: true });"), 'tick renders home only when visible (in-place)');
ok(app.includes("if (name === 'home' && viewDirty.home)"), 'showView flushes dirty home');
ok(app.includes("if (name === 'watch' && viewDirty.watch)"), 'showView flushes dirty watch');
const openDetailBody = app.slice(app.indexOf('async function openDetail'), app.indexOf('function currentView'));
ok(!openDetailBody.includes('renderRanking(); renderWatch();'), 'openDetail tail renders dropped');

// --- boot: feed first, picks deferred, prefetch at idle ---
ok(app.includes('await fetchFeed().catch(() => {});'), 'boot fetches feed before picks');
ok(app.includes('async function ensurePicks()'), 'ensurePicks exists');
ok(app.includes('picksDeferred = true'), 'stale-feed boot defers local picks');
ok(app.includes('requestIdleCallback(idlePrefetch'), 'insti prefetch at idle');
ok(!app.includes('computePicks().then(() => { renderPicks(); scanIntradaySignals'), 'boot no longer computes picks unconditionally');
ok(data.includes('sentinelLast'), 'prefetch sentinel cache check');
ok(!data.includes('for (const code of codeSet) {\n        const s = cachedInstiSeries(code);'), 'per-date x per-code LS parse loop gone');

// --- TXF parallel with quotes ---
ok((app.match(/Promise\.all\(\[D\.fetchTxfQuote\(\)/g) || []).length >= 3, 'TXF parallelized at boot/tick/manual refresh');
ok(!app.includes('S.txf = await D.fetchTxfQuote();'), 'no serial TXF await remains');

// --- minutes TTL 60s ---
ok(/minutesCache[\s\S]{0,300}Date\.now\(\) - hit\.at < 60000/.test(data), 'minutes TTL 60s');
ok(!data.includes('Date.now() - hit.at < 20000'), 'minutes 20s TTL gone');

// --- US quotes batched + memo ---
ok(data.includes('async function fetchUsQuotes('), 'fetchUsQuotes batch exists');
ok(data.includes("chunk.map(s => 'USS:' + s + ':STOCK').join(',')"), 'US batch comma list chunks of 40');
ok(data.includes('usQuoteMemo'), 'US 60s memo exists');
ok(app.includes('D.fetchUsQuotes(S.usWatchlist)'), 'renderIntl batches watchlist');
ok(app.includes('D.fetchUsQuotes(INTL_TILES)'), 'intl tiles share the batch/memo');
ok(app.includes('D.fetchUsQuotes(usMissing.map'), 'homepage US tiles batched + in-flight guard');
ok(app.includes('renderTiles._usInFlight'), 'homepage US tile in-flight guard');

// --- detail caches + holder_snaps hoist ---
ok(data.includes("LS.get('sbl_cache_v1'"), 'SBL daily LS cache');
ok(data.includes("'mainforce_' + code.toLowerCase()"), 'main-force LS cache');
ok(data.includes("'epsyoy_' + code.toLowerCase()"), 'EPS YoY LS cache');
ok(data.includes('function holderSnapsParsed()'), 'holder_snaps memoized parse');
ok(app.includes('const snaps = D.holderSnaps();'), 'sector-leader hoists snaps parse');
const leaderBody = app.slice(app.indexOf('// sector line + 龍頭'), app.indexOf('// 主力券商 table'));
ok(!leaderBody.includes("LS.get('holder_snaps'"), 'no per-peer holder_snaps parse in leader loop');

// --- SW: data cache-first + versioned URLs ---
ok(sw.includes("const CACHE = 'twstock-web-v42'"), 'SW v37');
ok(sw.includes("'./data/sector_map.json?v=42'"), 'SW shell data URLs versioned');
ok(sw.includes("url.pathname.includes('/data/') && url.pathname.endsWith('.json')"), 'SW data cache-first branch');
ok(data.includes("fetchJson('data/sector_map.json?v=42')"), 'data.js fetches versioned sector_map');
ok(html.includes('?v=42') && !html.includes('?v=36'), 'index.html assets v37');
ok(app.includes('網頁版 v1.1.33'), 'about version v1.1.29');

// --- server feed slimming ---
if (scan) {
  ok(!scan.includes('signals, rawSignals, bars5'), 'server drops rawSignals duplication');
  ok(scan.includes('[r2(b.close), r2(b.vwap), r2(b.ma5), b.endEpoch'), 'server bars5 slim array fields');
  ok(app.includes('signals: f.signals || f.rawSignals || []'), 'web tight-watch reads signals superset');
} else {
  console.log('SKIP server scan checks (scan.mjs not found)');
}

console.log(`perf-slim-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

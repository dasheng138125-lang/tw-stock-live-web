// Low-R:R 「低」 tags on first load (web v1.1.32 / SW v41, user
// 2026-12-21 17:37: tags appeared only after tapping into a detail
// page). Root cause: legacy score-cache entries (pre-v1.1.30) carry
// no rr field, and the post-close cache shortcut in scoreOne reused
// them forever without recomputing, so adviceRRValueOf stayed null
// until a detail visit forced ensureComputed. Fix: (1) the shortcut
// requires a known rr (ch.rr !== undefined), (2) recomputeWithLive
// persists rr on basis roll, (3) the server feed publishes rrByCode
// (pool Top200 + picks) and the web paints tags from it immediately,
// local computed/cache values overriding.
// Run: node tests/lowrr-firstload-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const sandbox = { console, Intl, Date, Math, JSON, Set, Map, Promise, setTimeout, clearTimeout, AbortController };
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
const load = f => vm.runInContext(
  fs.readFileSync(new URL('../js/' + f, import.meta.url), 'utf8'), sandbox, { filename: f });
for (const f of ['indicators.js', 'score.js', 'verdict.js']) load(f);
const RR = sandbox.RiskReward;

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra != null ? '| ' + extra : ''); }
}

// ---------- resolution precedence fixtures ----------
// Mirror of adviceRRValueOf precedence: computed > cache rr >
// explicit-null cache (local NOBUY) > feed rrByCode.
function resolveRR({ computed, cache, feed }) {
  if (computed) {
    if (!computed.liveBars || computed.liveBars.length < 25) return null;
    return RR.adviceRatio(computed.verdict ? computed.verdict.priceAdvice : null);
  }
  if (cache && cache.rr != null) return cache.rr;
  if (cache && cache.rr === null) return null;
  return feed != null ? feed : null;
}
const bars30 = Array.from({ length: 30 }, () => ({}));
check('computed rr wins over cache+feed',
  resolveRR({ computed: { liveBars: bars30, verdict: { priceAdvice: { riskRewardRatio: 1.2 } } }, cache: { rr: 2.5 }, feed: 0.9 }) === 1.2);
check('computed <25 bars -> null (資料不足, no feed rescue)',
  resolveRR({ computed: { liveBars: [{}], verdict: { priceAdvice: { riskRewardRatio: 1.2 } } }, cache: null, feed: 1.2 }) === null);
check('cache rr wins over feed',
  resolveRR({ computed: null, cache: { rr: 2.5 }, feed: 1.2 }) === 2.5);
check('explicit-null cache (local NOBUY) blocks feed',
  resolveRR({ computed: null, cache: { rr: null }, feed: 1.2 }) === null);
check('legacy cache (rr undefined) falls to feed',
  resolveRR({ computed: null, cache: { score: { total: 58 } }, feed: 1.2 }) === 1.2);
check('no cache -> feed rr (cold first load)',
  resolveRR({ computed: null, cache: null, feed: 0.9 }) === 0.9);
check('nothing anywhere -> null (no tag)',
  resolveRR({ computed: null, cache: null, feed: null }) === null);
check('feed 2330-style 1.2 -> low tag', RR.isLow(resolveRR({ computed: null, cache: null, feed: 1.2 })));
check('feed >=2:1 -> no tag', !RR.isLow(resolveRR({ computed: null, cache: null, feed: 2.6 })));

// ---------- static wiring: web ----------
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const scan = fs.readFileSync(new URL('../../server/scan.mjs', import.meta.url), 'utf8');

check('feedRRValueOf reads feed rrByCode, same-date gated',
  app.includes('function feedRRValueOf(code)') &&
  app.includes('S.feed.date !== D.todayIso()') &&
  app.includes('S.feed.rrByCode[String(code).toUpperCase()]'));
check('adviceRRValueOf: cache rr first, explicit-null blocks feed, else feed',
  app.includes('if (ch && ch.rr != null) return ch.rr;') &&
  app.includes('if (ch && ch.rr === null) return null;') &&
  app.includes('return feedRRValueOf(code);'));
check('scoreOne cache shortcut requires known rr (legacy entries recompute)',
  app.includes('if (ch && ch.rr !== undefined && q && ch.price != null'));
check('recomputeWithLive persists rr on basis roll',
  app.includes('ScoreCache.set(code, out.dataDate, quote ? quote.price : null, score,\n      window.RiskReward.adviceRatio(verdict.priceAdvice));'));
check('refreshLowRRSlots repaints ranking + watch slots',
  app.includes('function refreshLowRRSlots()') &&
  app.includes("'.stock-row[data-code] .s-lowrr-slot'") &&
  app.includes("'.watch-tile[data-code] .wt-lowrr-slot'"));
check('applyFeed refreshes low-R:R slots when feed lands',
  app.includes('refreshLowRRSlots(); // feed rrByCode landed'));
check('boot fetches feed in parallel before scoring settles',
  app.includes('fetchFeed().catch(() => {});\n    showProgress(\'載入股票清單與產業分類…\', 0.05);'));
check('fetchFeed dedupes in-flight calls',
  app.includes('if (feedFetchInFlight) return feedFetchInFlight;'));
check('updateScoreCell still refreshes slots per computed stock',
  app.includes("'.stock-row[data-code=\"' + code + '\"] .s-lowrr-slot'") &&
  app.includes("'.watch-tile[data-code=\"' + code + '\"] .wt-lowrr-slot'"));
check('SW v41', sw.includes('twstock-web-v42') && sw.includes('?v=42'));
check('index assets v41', html.includes('?v=42') && !html.includes('?v=40'));
check('about v1.1.32 + 首載 note',
  app.includes('網頁版 v1.1.33') && app.includes('低風報比標記首載即顯示'));

// ---------- static wiring: server feed ----------
check('server buildRRByCode uses verdict adviceRatio, >=25 bars, 1dp',
  scan.includes('function buildRRByCode(picksEntry)') &&
  scan.includes('E.RiskReward.adviceRatio(c.verdict ? c.verdict.priceAdvice : null)') &&
  scan.includes('c.liveBars.length < 25') &&
  scan.includes('Math.round(rr * 10) / 10'));
check('server rrByCode covers pool + picks',
  scan.includes('for (const p of pool) add(p.code);') &&
  scan.includes('Array.isArray(picksEntry.picks)) for (const p of picksEntry.picks) add(p.code);'));
check('server starved-tick guard preserves previous rrByCode',
  scan.includes('preserving previous rrByCode') && scan.includes('prevRR * 0.5'));
check('feed object carries rrByCode', scan.includes('    rrByCode,'));

console.log(`\nlowrr-firstload: pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);

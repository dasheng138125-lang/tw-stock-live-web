// Scan pool expansion 成交值 Top100 -> Top200 (web v1.1.22 / SW v31,
// user 2026-12-21 12:42 「掃描池擴大到前200」).
// Run: node tests/pool200-test.mjs
// Covers: POOL_SIZE=200 single source of truth, pure pool builder
// (200 sorted/deduped, rank-150 included), cache size guard, a rank-150
// tech stock can 卡位-alert / penguin-qualify / be picked by 每日精選，
// today's picks archive untouched by the wider pool, quote batches
// <=40, scope labels 前200 everywhere, scan-pass timing over 200.
import fs from 'node:fs';
import vm from 'node:vm';

const sandbox = { console, Intl, Date, Math, JSON, Set, Map, Promise, setTimeout, clearTimeout, AbortController };
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
const load = f => vm.runInContext(
  fs.readFileSync(new URL('../js/' + f, import.meta.url), 'utf8'), sandbox, { filename: f });
for (const f of ['indicators.js', 'score.js', 'verdict.js', 'livejudge.js', 'paper.js', 'weeklypicks.js', 'data.js']) load(f);
const D = sandbox.TwData;
const Alerts = sandbox.PositionAlerts;
const E = sandbox.PaperEngine;
const W = sandbox.WeeklyPicksEngine;

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra != null ? '| ' + extra : ''); }
}

// ---------- pool builder ----------
check('POOL_SIZE = 200', D.POOL_SIZE === 200, D.POOL_SIZE);
const listed = [];
for (let i = 0; i < 220; i++) listed.push({ code: 'L' + i, name: '上市' + i, ex: 'tse', prevValue: 1e10 - i * 1e7 });
// rank-150 target: value between L148 and L149 -> lands at index 149
const TARGET = { code: '3037', name: '欣興', ex: 'tse', prevValue: 1e10 - 149 * 1e7 + 5e6 };
listed.push(TARGET);
const otc = [];
for (let i = 0; i < 120; i++) otc.push({ code: 'O' + i, name: '上櫃' + i, ex: 'otc', prevValue: 5e9 - i * 1e7 });
otc.push({ code: 'L0', name: '重複', ex: 'otc', prevValue: 9e9 }); // duplicate code must dedupe
otc.push({ code: 'ZERO', name: '零量', ex: 'otc', prevValue: 0 }); // zero turnover excluded
const t0 = Date.now();
const pool = D.buildTurnoverPool(listed, otc, D.POOL_SIZE);
const buildMs = Date.now() - t0;
check('pool returns 200', pool.length === 200, pool.length);
check('pool sorted by turnover desc', pool.every((p, i) => i === 0 || pool[i - 1].prevValue >= p.prevValue));
check('pool deduped', new Set(pool.map(p => p.code)).size === 200);
check('zero-turnover excluded', !pool.some(p => p.code === 'ZERO'));
const targetIdx = pool.findIndex(p => p.code === '3037');
check('rank-150 tech stock in pool', targetIdx === 149, 'idx=' + targetIdx);
check('pool build fast (<200ms)', buildMs < 200, buildMs + 'ms');
console.log('INFO pool build ' + buildMs + 'ms');

// ---------- rank-150 can alert / qualify / be picked ----------
function alertCand(code, industry, extra) {
  return Object.assign({
    code, name: '測試' + code, price: 100, score: 60, prevClose: 98,
    industry, verdictPattern: Alerts.PATTERN_POSITION, adviceCategory: 'POSITION',
    ma10DistPct: 1.0, ma20DistPct: 1.0, changePctToday: 2.0, limitUp: 0,
    intradayReady: true, vwapDistPct: 0.8, vwapSlope30: 0.1, openingRangeHigh: null,
    higherLows: true, intradayLowBreak: false,
    alertStopPrice: 97, alertTargetPrice: 112, alertTargetKind: '前高',
    adviceRiskRewardRatio: 4.0,
    trend: 'BULL', macdHist: 0.2, prevMacdHist: 0.1, kdCross: null, macdCross: null,
    rsi14: 55, volRatio5v20: 1.0, ma10Price: 99, rrTargetPrice: 112
  }, extra || {});
}
// Only the rank-150 target qualifies; the other 199 fail every prefilter
// (score below penguin buy band, non-tech for alerts).
const cands = pool.map(p => alertCand(p.code, p.code === '3037' ? '電子零組件業' : '金融保險',
  p.code === '3037' ? {} : { score: 40 }));
const exOf = {}; for (const p of pool) exOf[p.code] = p.ex;
const t1 = Date.now();
const [, fresh] = Alerts.evaluate(cands, [], new Set(), '2026-12-21', '10:05', '10:05', exOf);
const evalMs = Date.now() - t1;
check('rank-150 tech stock alerts', fresh.length === 1 && fresh[0].code === '3037', JSON.stringify(fresh.map(f => f.code)));
check('rank-150 penguin dailyQualifies', E.dailyQualifies(alertCand('3037', '電子零組件業')) === true);
check('200-candidate alert evaluate fast (<500ms)', evalMs < 500, evalMs + 'ms');
console.log('INFO alert evaluate over 200 candidates ' + evalMs + 'ms');
// minutes attach set = prefilter passers only (tiered fetching)
const minuteTargets = cands.filter(c => E.dailyQualifies(c) || E.qualityDailyQualifies(c) || Alerts.dailyPrefilter(c));
check('minutes fetched only for prefilter passers', minuteTargets.length === 1 && minuteTargets[0].code === '3037', minuteTargets.length);

// picks: 200 inputs, only rank-150 eligible
function pickInput(code, eligible) {
  return {
    code, name: '測試' + code, ex: 'tse', sector: eligible ? '電子零組件業' : '金融保險', isTech: eligible,
    basisClose: 100, weeklyChangePct: 3.0, weekVolChangePct: 30.0, weeklyAboveMa5: true,
    scoreTotal: eligible ? 70 : 40, trendPts: 30,
    verdictPattern: eligible ? '站回轉強（卡位）' : '盤整', ratingLevel: eligible ? 2 : 0, rating: '中性偏多',
    volumePhrase: '價漲量增', ma10DistPct: 2.0, adviceCategory: 'POSITION',
    rrGatePassed: eligible, rrRatio: eligible ? 3.0 : null,
    stopPrice: 97, stopLabel: '十日線', ma10Price: 98, targetPrice: 112, targetKind: '前高',
    breakoutTargetPrice: null, entryPrice2To1: null, confirmedBreakout: false,
    chipsTier: eligible ? 'BUY' : '', chipsPhrase: '', weekNetFtLots: eligible ? 500 : null,
    weekSharePct: eligible ? 5.0 : null, foreignBuyStreak: 0, trustBuyStreak: 0,
    holderDPp: 0.3, holderDLots: 100, basisLimitUp: false, basisDate: '2026-12-18'
  };
}
const inputs = pool.map(p => pickInput(p.code, p.code === '3037'));
const t2 = Date.now();
const result = W.rank(inputs, '2026-12-18', '2026-12-18', Date.now(), pool.length, '', '');
const rankMs = Date.now() - t2;
check('picks universe = 200', result.universeCount === 200, result.universeCount);
check('rank-150 tech stock picked', result.picks.length === 1 && result.picks[0].code === '3037', JSON.stringify(result.picks.map(p => p.code)));
check('picks rank fast (<500ms)', rankMs < 500, rankMs + 'ms');
console.log('INFO picks rank over 200 inputs ' + rankMs + 'ms');

// today's archive untouched: merging a new-basis result keeps the old entry verbatim
const oldEntry = Object.assign({}, result, { basisDate: '2026-12-18', picks: [{ code: 'OLD1' }] });
const archive = W.archiveMerge([oldEntry], Object.assign({}, result, { basisDate: '2026-12-21' }));
const kept = archive.find(r => W.archiveDateOf(r) === '2026-12-18');
check('archive keeps prior entry verbatim', !!kept && kept.picks[0].code === 'OLD1' && archive.length === 2);

// ---------- wiring / labels / batching ----------
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const data = fs.readFileSync(new URL('../js/data.js', import.meta.url), 'utf8');
const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
check('app reads D.POOL_SIZE', app.includes('const POOL_SIZE = D.POOL_SIZE || 200'));
check('ranking slice uses POOL_SIZE', app.includes('.slice(0, POOL_SIZE)'));
check('ranking gate scales with pool', app.includes('Math.floor(S.pool.length * 0.9)') && app.includes('prevUsable'));
check('cache size guard (Top100 cache rejected)', data.includes('cached.size === POOL_SIZE') && data.includes("LS.set('pool', { date: basisDate, size: POOL_SIZE, pool })"));
check('listed candidates widened', data.includes('.slice(0, POOL_SIZE + 20)'));
check('quote batches <=40', data.includes('symbols.slice(i, i + 40)') && data.includes('i += 40'));
check('scan duration recorded', app.includes('scanMs') && app.includes('const scanT0 = Date.now()'));
check('index title Top 200', index.includes('成交值排行 Top 200'));
check('holder scope label 前200', app.includes('成交值前200＋自選・共比對') && app.includes('400張以上・成交值前200＋自選'));
check('picks label 前200', app.includes('掃描成交值前200科技股'));
check('preview label 前200', app.includes('掃描成交值前200日線條件'));
check('no stale 前100 scope labels', !app.includes('成交值前100') && !index.includes('Top 100') && !app.includes('Top100 科技股') && !app.includes('Top100 日線'));
check('picks today-archive early return intact', app.includes('existing.computedFor === D.todayIso()'));
check('sw v31', sw.includes('twstock-web-v41') && sw.includes('?v=41'));
check('about v1.1.22 + 前200 note', app.includes('網頁版 v1.1.32') && app.includes('掃描池擴大為成交值前200'));

console.log(`POOL200 pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);

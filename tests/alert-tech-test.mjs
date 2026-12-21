// 卡位提醒僅科技股 (web v1.1.14 / SW v23, user 2026-12-21).
// Run: node tests/alert-tech-test.mjs
// Covers: official industry_map.json sanity (2412 通信網路業=tech,
// 2881 金融保險 / 2603 航運業 non-tech, 2330 半導體業), PositionAlerts
// tech-only gate (qualifying non-tech → no alert; qualifying tech →
// alert; missing industry → excluded + countable), penguin engine
// untouched (dailyQualifies still industry-agnostic), app.js wiring.
import fs from 'node:fs';
import vm from 'node:vm';

const sandbox = { console, Intl, Date, Math, JSON, Set, Map, Promise, setTimeout, clearTimeout };
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
const load = f => vm.runInContext(
  fs.readFileSync(new URL('../js/' + f, import.meta.url), 'utf8'), sandbox, { filename: f });
for (const f of ['indicators.js', 'score.js', 'verdict.js', 'livejudge.js', 'paper.js']) load(f);
const Alerts = sandbox.PositionAlerts;
const E = sandbox.PaperEngine;

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra != null ? '| ' + extra : ''); }
}

// ---------- industry snapshot ----------
const imap = JSON.parse(fs.readFileSync(new URL('../data/industry_map.json', import.meta.url), 'utf8'));
check('map has 2000+ codes', Object.keys(imap.industry).length >= 2000, Object.keys(imap.industry).length);
check('2330 半導體業', imap.industry['2330'] === '半導體業');
check('2412 通信網路業 (tech)', imap.industry['2412'] === '通信網路業');
check('2881 金融保險 (non-tech)', imap.industry['2881'] === '金融保險');
check('2603 航運業 (non-tech)', imap.industry['2603'] === '航運業');
check('2301 電腦及週邊設備業', imap.industry['2301'] === '電腦及週邊設備業');
check('OTC code present (5347 世界 半導體業)', imap.industry['5347'] === '半導體業', imap.industry['5347']);
check('tech8 list matches gate', JSON.stringify([...Alerts.TECH8].sort()) === JSON.stringify([...imap.tech8].sort()));

// ---------- gate ----------
function cand(code, industry, extra) {
  return Object.assign({
    code, name: '測試' + code, price: 100, score: 60, prevClose: 98,
    industry,
    verdictPattern: Alerts.PATTERN_POSITION, adviceCategory: 'POSITION',
    ma10DistPct: 1.0, changePctToday: 2.0, limitUp: 0,
    intradayReady: true, vwapDistPct: 0.8, vwapSlope30: 0.1, openingRangeHigh: null,
    higherLows: true, intradayLowBreak: false,
    alertStopPrice: 97, alertTargetPrice: 112, alertTargetKind: '前高',
    adviceRiskRewardRatio: 4.0
  }, extra || {});
}
const exOf = { '2330': 'tse', '2412': 'tse', '2881': 'tse', '2603': 'tse', '9999': 'tse' };

check('tech 2330 prefilter passes', Alerts.dailyPrefilter(cand('2330', '半導體業')) === true);
check('tech 2412 prefilter passes', Alerts.dailyPrefilter(cand('2412', '通信網路業')) === true);
check('non-tech 2881 blocked', Alerts.dailyPrefilter(cand('2881', '金融保險')) === false);
check('non-tech 2603 blocked', Alerts.dailyPrefilter(cand('2603', '航運業')) === false);
check('missing industry blocked', Alerts.dailyPrefilter(cand('9999', null)) === false);
check('industryMissing flag', Alerts.industryMissing(cand('9999', null)) === true &&
  Alerts.industryMissing(cand('2330', '半導體業')) === false);
check('數位雲端 not in tech8 (strict 8)', Alerts.dailyPrefilter(cand('2330', '數位雲端')) === false);
for (const t of Alerts.TECH8) check('tech8 member ' + t, Alerts.isTech8({ industry: t }) === true);

// evaluate: mixed pool → only tech alerts; missing counted by caller pattern
const pool = [cand('2881', '金融保險'), cand('2330', '半導體業'), cand('9999', null), cand('2603', '航運業')];
const [all, fresh] = Alerts.evaluate(pool, [], new Set(), '2026-12-21', '10:05', '10:05', exOf);
check('only tech alert fires', fresh.length === 1 && fresh[0].code === '2330', JSON.stringify(fresh.map(f => f.code)));
check('alert rec carries industry', fresh[0].industry === '半導體業');
const missingCount = pool.filter(c => Alerts.industryMissing(c)).length;
check('missing-industry count = 1', missingCount === 1);
// upgrade path still gated: non-tech upgrade never fires
const [, freshUp] = Alerts.evaluate([cand('2881', '金融保險', { verdictPattern: Alerts.PATTERN_LAUNCH })],
  [{ code: '2881', pattern: Alerts.PATTERN_POSITION, dateIso: '2026-12-21' }], new Set(), '2026-12-21', '10:10', '10:10', exOf);
check('non-tech upgrade blocked', freshUp.length === 0);
// history preserved: yesterday-style existing non-tech alert stays in list
const [allHist] = Alerts.evaluate([], [{ code: '2881', pattern: Alerts.PATTERN_POSITION, dateIso: '2026-12-21' }],
  new Set(), '2026-12-21', '10:15', '10:15', exOf);
check('existing non-tech alert kept (history)', allHist.length === 1 && allHist[0].code === '2881');

// ---------- penguin untouched ----------
const peng = cand('2881', '金融保險', {
  ma20DistPct: 1.0, rsi: 55, macdHist: 0.2, prevMacdHist: 0.1, kdCross: null, macdCross: null,
  volRatio: 1.0, intradayWeak: false, score: 60
});
check('penguin dailyQualifies industry-agnostic', typeof E.dailyQualifies(peng) === 'boolean');
check('penguin dailyQualifies ignores industry field',
  E.dailyQualifies(peng) === E.dailyQualifies(cand('2881', null, {
    ma20DistPct: 1.0, rsi: 55, macdHist: 0.2, prevMacdHist: 0.1, kdCross: null, macdCross: null,
    volRatio: 1.0, intradayWeak: false, score: 60
  })));

// ---------- app.js / data.js / sw wiring ----------
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const data = fs.readFileSync(new URL('../js/data.js', import.meta.url), 'utf8');
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
check('data loads industry_map', data.includes("fetchJson('data/industry_map.json?v=39')") && data.includes('loadIndustryMap'));
check('app attaches industry to candidates', app.includes('cand.industry = S.industryMap[p.code] || null'));
check('app card subtitle 僅科技股（電子八大類）', app.includes('卡位提醒・僅科技股（電子八大類）（虛擬）'));
check('app home card subtitle', app.includes('今日卡位提醒・僅科技股（電子八大類）'));
check('app missing-industry note', app.includes('產業資料不足 ') && app.includes('alertIndustryMissingCount'));
check('sw v30 + industry_map cached', sw.includes('twstock-web-v39') && sw.includes('?v=39') && sw.includes('./data/industry_map.json'));
check('about v1.1.21', app.includes('網頁版 v1.1.30') && app.includes('卡位提醒僅科技股'));

console.log(`ALERT-TECH pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);

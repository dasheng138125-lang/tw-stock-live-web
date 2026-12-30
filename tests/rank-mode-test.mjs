// Ranking sort toggle 成交值｜分數｜漲幅 (web v1.1.29 / SW v38,
// user 2026-12-21 16:46 + 16:47 預設排行 persistence).
// Run: node tests/rank-mode-test.mjs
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

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra != null ? '| ' + extra : ''); }
}

// turnover-ordered pool rows (as published)
const rows = [
  { code: '2330', name: '台積電', ex: 'tse' },
  { code: '2454', name: '聯發科', ex: 'tse' },
  { code: '3661', name: '世芯-KY', ex: 'tse' },
  { code: '3105', name: '穩懋', ex: 'otc' },
  { code: '3037', name: '欣興', ex: 'tse' },
  { code: '1303', name: '南亞', ex: 'tse' },
];
const scores = { '2330': 58, '2454': 56, '3661': 84, '3105': 73, '3037': 58, '1303': null };
const pcts = { '2330': 3.29, '2454': 5.51, '3661': 2.40, '3105': -1.19, '3037': 2.84, '1303': 2.03 };
const scoreOf = c => (c in scores ? scores[c] : null);
const pctOf = c => (c in pcts ? pcts[c] : null);
const codes = list => list.map(r => r.code).join(',');

check('turnover mode keeps published order', codes(D.sortRanking(rows, 'turnover', scoreOf, pctOf)) === '2330,2454,3661,3105,3037,1303');
check('unknown mode falls back to turnover order', codes(D.sortRanking(rows, 'bogus', scoreOf, pctOf)) === '2330,2454,3661,3105,3037,1303');
check('score mode desc, tie keeps turnover order, null last',
  codes(D.sortRanking(rows, 'score', scoreOf, pctOf)) === '3661,3105,2330,3037,2454,1303',
  codes(D.sortRanking(rows, 'score', scoreOf, pctOf)));
check('change mode desc incl. negatives',
  codes(D.sortRanking(rows, 'change', scoreOf, pctOf)) === '2454,2330,3037,3661,1303,3105',
  codes(D.sortRanking(rows, 'change', scoreOf, pctOf)));
check('all-null scores keep turnover order at bottom (no fake order)',
  codes(D.sortRanking(rows, 'score', () => null, pctOf)) === '2330,2454,3661,3105,3037,1303');
check('sortRanking does not mutate input', rows[0].code === '2330' && rows.length === 6);
check('empty rows safe', D.sortRanking([], 'score', scoreOf, pctOf).length === 0);

// ---------- 開口排行 (gap, ascending |gap|) ----------
const gaps = { '2330': 2.31, '2454': 0.55, '3661': -0.83, '3105': 0.1, '3037': -2.4, '1303': null };
const gr = D.gapRankings(rows, c => (c in gaps ? gaps[c] : null));
check('gap long asc small->large, <0.2 noise excluded',
  gr.long.map(x => x.r.code).join(',') === '2454,2330', gr.long.map(x => x.r.code).join(','));
check('gap short asc |gap|, null excluded',
  gr.short.map(x => x.r.code).join(',') === '3661,3037', gr.short.map(x => x.r.code).join(','));
check('gapPctOfBars last completed ma5 bar',
  Math.abs(D.gapPctOfBars([{ma5:null,vwap:100,endEpoch:100},{ma5:101,vwap:100,endEpoch:200},{ma5:103,vwap:100,endEpoch:9999}], 300) - 1) < 1e-9);
check('gapPctOfBars null safe', D.gapPctOfBars(null, 1) === null && D.gapPctOfBars([], 1) === null);
check('gap thresholds', D.GAP_RANK_MIN_PCT === 0.2 && D.GAP_SWEET_MIN_PCT === 0.4 && D.GAP_SWEET_MAX_PCT === 1.5);

// ---------- static wiring ----------
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../css/app.css', import.meta.url), 'utf8');

check('segmented control present, 開口空 removed （不做空）',
  html.includes('data-rank-mode="turnover"') && html.includes('data-rank-mode="score"') && html.includes('data-rank-mode="change"') && html.includes('data-rank-mode="gapLong">開口多') && !html.includes('gapShort') && !html.includes('開口空') && !html.includes('data-rank-mode="gap"'));
check('ranking title has id for mode updates', html.includes('id="ranking-title"'));
check('mode persisted via LS rank_mode', app.includes("LS.set('rank_mode', mode)") && app.includes("LS.get('rank_mode', 'turnover')"));
check('initial default is turnover, old gap/gapShort maps to gapLong', app.includes("m === 'gapShort'") && app.includes("'gapLong', 'strong'") && !app.includes('開口空排行'));
check('renderRanking uses rankingOrdered', app.includes('ordered = rankingOrdered();'));
check('title follows mode', app.includes("RANK_MODE_LABEL[S.rankMode] + (S.rankMode.startsWith('gap') ? '' : ' Top 200')"));
check('score mode re-sorts as scores resolve (debounced)', app.includes('rankResortTimer'));
check('scoreValueOf requires >=25 bars (資料不足 -> null)', app.includes('c.liveBars.length >= 25'));
check('active button styling toggled', app.includes("b.classList.toggle('active'"));
check('CSS for segmented control', css.includes('.rank-mode-btn.active'));
check('SW v38', sw.includes('twstock-web-v42'));
check('about v1.1.29 + 排行切換 note', app.includes('網頁版 v1.1.33') && app.includes('排行切換'));

console.log(`\nrank-mode: pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);

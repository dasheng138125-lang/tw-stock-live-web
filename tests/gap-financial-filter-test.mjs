// 開口多排除金融股 (user 2026-12-24 16:17 「多方開口刪除金融股」):
// official 產業別 金融保險 leaves 開口多 (counted in header); 開口空 unchanged;
// unknown industry stays listed. Run: node tests/gap-financial-filter-test.mjs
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

// 2886 兆豐金/2882 國泰金/2891 中信金 (financial, long), 3005 神基 (tech, long),
// 9999 unknown industry (long), 2881 富邦金 (financial, SHORT gap — must stay)
const rows = ['2886', '2882', '3005', '9999', '2881', '2891'].map(code => ({ code, name: code, ex: 'tse' }));
const gaps = { '2886': 0.21, '2882': 0.27, '3005': 0.21, '9999': 0.5, '2881': -0.6, '2891': 0.46 };
const ratios = { '2886': 0.82, '2882': 0.73, '3005': 0.82, '9999': 1.1, '2881': 0.5, '2891': 0.5 };
const industries = { '2886': '金融保險', '2882': '金融保險', '3005': '電腦及週邊設備業', '9999': null, '2881': '金融保險', '2891': '金融保險' };
const gr = D.gapRankings(rows, c => gaps[c], c => ratios[c], c => industries[c]);

check('excluded industry exported', D.GAP_LONG_EXCLUDED_INDUSTRY === '金融保險');
check('financial long excluded, tech + unknown kept, asc order',
  gr.long.map(x => x.r.code).join(',') === '3005,9999', gr.long.map(x => x.r.code).join(','));
check('financial excluded count reported (2891 counted financial, not volume)',
  gr.excludedLongFinancial === 3, gr.excludedLongFinancial);
check('volume count not double-counting financials', gr.excludedLongVolume === 0, gr.excludedLongVolume);
check('short side keeps financials (開口空 unchanged)',
  gr.short.map(x => x.r.code).join(',') === '2881');
check('no industry callback = legacy behavior (financials listed)',
  D.gapRankings(rows, c => gaps[c], c => ratios[c]).long.map(x => x.r.code).includes('2886'));

// app wiring
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
check('ranking passes industry into gapRankings',
  app.includes('D.gapRankings(S.ranking, feedGapPctOf, feedProjectedVolumeRatioOf, feedIndustryOf, feedGapSlopeOf)'));
check('industry from feed, industry_map fallback',
  app.includes('(e && e.industry) || S.industryMap[code] || null'));
check('header shows 金融股已排除 count', app.includes('金融股已排除'));
check('gapLong note states 金融股不列', app.includes('金融股不列'));

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

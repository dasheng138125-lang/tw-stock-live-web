// 開口多 volume filter + detail volume badge (user 2026-12-24 11:36):
// 開口轉多但量縮逾30% (projected <0.7× yesterday) leaves 開口多;
// detail header shows 預估量增/預估量縮 badge next to score/偏多.
// Run: node tests/gap-volume-filter-test.mjs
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

const rows = ['A', 'B', 'C', 'D', 'E', 'F'].map(code => ({ code, name: code, ex: 'tse' }));
const gaps = { A: 0.3, B: 0.5, C: 0.8, D: 1.2, E: -0.6, F: 0.1 };
const ratios = { A: 0.69, B: 0.7, C: null, D: 1.4, E: 0.3, F: 0.2 };
const gr = D.gapRankings(rows, c => gaps[c], c => ratios[c]);
check('threshold exported 0.7', D.GAP_LONG_MIN_VOLUME_RATIO === 0.7);
check('long <0.7 excluded, =0.7 kept, unknown kept, asc order',
  gr.long.map(x => x.r.code).join(',') === 'B,C,D', gr.long.map(x => x.r.code).join(','));
check('excluded count reported', gr.excludedLongVolume === 1, gr.excludedLongVolume);
check('short side untouched by volume filter',
  gr.short.map(x => x.r.code).join(',') === 'E' && gr.excludedLongVolume === 1);
check('no volume callback = legacy behavior (all long listed)',
  D.gapRankings(rows, c => gaps[c]).long.map(x => x.r.code).join(',') === 'A,B,C,D');
check('volumeRatio carried on long entries',
  gr.long.find(x => x.r.code === 'D').volumeRatio === 1.4);

// app wiring
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../css/app.css', import.meta.url), 'utf8');
check('ranking passes projected-volume ratio into gapRankings',
  app.includes('D.gapRankings(S.ranking, feedGapPctOf, feedProjectedVolumeRatioOf, feedIndustryOf, feedGapSlopeOf)'));
check('ratio pace-projected at feed time, actual post-close',
  app.includes('paceFractionAtMinute(feedMin)') && app.includes('lots / e.prevDayVolumeLots'));
check('header shows excluded count', app.includes('量縮逾30%已排除'));
check('gapLong note states 0.7 floor', app.includes('預估量<昨日0.7倍不列'));
check('strong list shares ratio helper, stricter >=1 gate kept',
  app.includes('const volRatio = feedProjectedVolumeRatioOf(r.code)') && app.includes('volRatio < 1'));
check('detail badge next to score, before spacer/judge',
  app.includes('detailVolumeBadgeHtml(d, q, c)') &&
  app.indexOf('detailVolumeBadgeHtml(d, q, c)') < app.indexOf('id="btn-judge"'));
check('badge labels 預估量增/量縮 with %',
  app.includes("(projected ? '預估' : '') + (up ? '量增 +' : '量縮 ')") &&
  app.includes("label + pct.toFixed(0) + '%</span>'"));
check('badge red增 green縮 styles',
  css.includes('.dh-vol-badge.up') && css.includes('.dh-vol-badge.down'));

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

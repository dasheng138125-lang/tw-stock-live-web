// 加重提醒 web predicate (user 2026-12-28 全球傳動 4540, then
// 「只要有突破買加一次的攻擊量就可以通知」+ 網頁加重也同步放寬):
// single attack volume suffices. Web vs LINE since diverged by
// user choice: web keeps gapLong （兩線往上） + near-high markers;
// LINE pushes on 開口>0 but only a REAL break of the high.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const IS = require('../js/intradaysignals.js');
import { isHeavyRecord, isTrueBreakout, gapPositive } from '../server/line-heavy.mjs';
let pass = 0, fail = 0;
const check = (n, c) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', n); };
const base = { code: '3037', attackBreakout: true, attackNearHigh: false, attackStreak: true, gapLong: true, heavyVolRatio: 1.2, industry: '電子零組件業', volMult: 3.0, reason: '攻擊量突破整理高點，量比 3.0×' };
const cases = [
  ['eligible tech+gapLong+vol', base, true],
  ['4540-like non-tech gapLong=false', { ...base, code: '4540', industry: '電機機械', gapLong: false, heavyVolRatio: 3.082 }, false],
  ['4540-like non-tech gapLong=true (2026-12-28 rule)', { ...base, code: '4540', industry: '電機機械', gapLong: true, heavyVolRatio: 3.082 }, true],
  ['tech but gapLong=false', { ...base, gapLong: false }, false],
  ['gapLong unstamped', { ...base, gapLong: null }, false],
  ['vol shrink >10%', { ...base, heavyVolRatio: 0.89 }, false],
  ['vol exactly 0.9', { ...base, heavyVolRatio: 0.9 }, true],
  ['vol unknown kept', { ...base, heavyVolRatio: null }, true],
  ['financial', { ...base, industry: '金融保險' }, false],
  ['ETF', { ...base, code: '0050' }, false],
  ['no streak (single attack suffices)', { ...base, attackStreak: false }, true],
  ['no breakout', { ...base, attackBreakout: false }, false],
  ['industry missing', { ...base, industry: null }, false],
];
for (const [n, r, want] of cases) {
  check(n, IS.isHeavyEligible(r, r.industry) === want);
}
check('no streak: web == LINE true', isHeavyRecord({ ...base, attackStreak: false }, { industry: base.industry }) === true
  && IS.isHeavyEligible({ ...base, attackStreak: false }, base.industry) === true);
// near-high: web still labels 加重， LINE does not push (2026-12-28)
check('near-high web+LINE both excluded (2026-12-28 strict)',
  IS.isHeavyEligible({ ...base, attackNearHigh: true }, base.industry) === false
  && isHeavyRecord({ ...base, attackNearHigh: true }, { industry: base.industry }) === false);
check('no attack proof web excluded', IS.isHeavyEligible({ ...base, volMult: null, reason: '攻擊量突破整理高點，量比—' }, base.industry) === false);
// industry fallback arg (detail chip: entry industry when rec lacks it)
check('industry fallback', IS.isHeavyEligible({ ...base, industry: null }, '半導體業') === true);
// today's feed: web vs LINE may differ ONLY by the two intended
// divergences — near-high (web yes / LINE no) and gapLong wait
// (LINE 開口>0 yes / web no).
const feed = JSON.parse(fs.readFileSync(new URL('../data/live_feed.json', import.meta.url), 'utf8'));
let mis = 0, elig = 0, agree = true;
for (const [code, e] of Object.entries(feed.signalsByCode || {})) {
  for (const s of e.signals || []) {
    if (!(s.attackBreakout && !s.gapFlip)) continue;
    const web = IS.isHeavyEligible(s, s.industry || e.industry);
    const line = isHeavyRecord(s, e);
    if (web !== line) {
      const nearDiff = web && !line && s.gapLong === true; // web gapLong catch-up vs LINE 開口>0 at trigger
      const gapDiff = line && !web && (s.gapLong !== true || !IS.hasAttackVolumeProof(s)) && gapPositive(s);
      if (!nearDiff && !gapDiff) agree = false;
    }
    if (web) elig++; else mis++;
  }
}
check('today feed web/LINE differ only by intended rules', agree);
const s4540 = ((feed.signalsByCode['4540'] || {}).signals || []).find(s => s.attackBreakout);
if (feed.date === '2026-12-28' && s4540) check('4540 eligible iff gapLong stamped (non-tech allowed)',
  IS.isHeavyEligible(s4540, s4540.industry || '電機機械') === (s4540.gapLong === true));
console.log('today breakouts: eligible', elig, 'not-eligible', mis);
// app surfaces use the predicate, no streak-only 加重 label left
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
check('detail chip gated', app.includes("isHeavyEligible(s, s.industry") && !app.includes("s.attackStreak ? '🔔突破買・加重提醒'"));
check('heavy list gated', app.includes('const heavyOk = a => window.IntradaySignals.isHeavyEligible'));
check('sound/banner gated x3', (app.match(/isHeavyEligible\(a, a\.industry \|\| S\.industryMap/g) || []).length === 3);
console.log(pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);

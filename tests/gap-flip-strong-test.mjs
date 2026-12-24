// 開口翻多 + 強勢延續 (user 2026-12-24 11:28, 信邦 3023 flip 09:56).
// Run: node tests/gap-flip-strong-test.mjs
import { createRequire } from 'module';
import fs from 'fs';
const require = createRequire(import.meta.url);
const IS = require('../js/intradaysignals.js');
let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra != null ? JSON.stringify(extra).slice(0, 300) : ''); }
};
const START = Date.UTC(2026, 11, 24, 1, 0, 0) / 1000;
const hm = e => { const m = 540 + Math.round((e - START) / 60); return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
// bars from gap% list (vwap=100, ma5=100+gap)
const barsOf = gaps => gaps.map((g, i) => ({
  startEpoch: START + i * 240, endEpoch: START + (i + 1) * 240,
  open: 100, high: 101, low: 99, close: 100 + g, volume: 1000,
  vwap: 100, ma5: g == null ? null : 100 + g, volMult: 1.2 }));

// 信邦 shape: -0.08 -> -0.37 -> -0.18 -> +0.26 fires at +0.26 bar
const flip = IS.applyGapFlip([], barsOf([null, -0.08, -0.37, -0.18, 0.26, 1.08, 3.55]));
const f = flip.filter(m => m.gapFlip);
check('flip fires once at >=+0.2 bar', f.length === 1 && hm(f[0].epochSec) === '09:20', f);
check('flip type/reason/gap', f[0] && f[0].type === '開口翻多' && Math.abs(f[0].gapPct-0.26)<1e-9 &&
  f[0].reason.includes('開口由空翻多') && f[0].buy === true, f[0]);
// 2 consecutive positive (each <0.2) after negative excursion
const f2 = IS.applyGapFlip([], barsOf([-0.3, 0.05, 0.1, 0.15])).filter(m => m.gapFlip);
check('two positive bars confirm', f2.length === 1 && Math.abs(f2[0].gapPct-0.1)<1e-9, f2);
// whipsaw around zero: negative never <= -0.1
check('zero whipsaw no flip', !IS.applyGapFlip([], barsOf([-0.05, 0.3, -0.05, 0.3])).some(m => m.gapFlip));
// always positive: no flip
check('always long no flip', !IS.applyGapFlip([], barsOf([0.3, 0.5, 1.2])).some(m => m.gapFlip));
// single positive blip then back negative: no flip
check('one blip no flip', !IS.applyGapFlip([], barsOf([-0.3, 0.1, -0.2, 0.1])).some(m => m.gapFlip));
// same-bar buy annotated, no duplicate
const same = IS.applyGapFlip([{ epochSec: START + 5 * 240, buy: true, type: '爆量突破', price: 100.26, reason: '爆量突破', notifyEligible: true }],
  barsOf([null, -0.08, -0.37, -0.18, 0.26]));
check('same-bar buy annotated', same.length === 1 && same[0].gapFlip === true, same);
// notificationLevel: tech push R:R-exempt, non-tech list-only
check('flip tech lowRR still pushes', IS.notificationLevel({ gapFlip: true, side: 'BUY', tech: true, rr: 1.06 }) === 'normal');
check('flip non-tech list-only', IS.notificationLevel({ gapFlip: true, side: 'BUY', tech: false, rr: 3 }) === 'lowRR');
// mergeSignals replay labeling
const now = START + 4 * 3600;
const rec = { id: 'sig|x', code: '3023', side: 'BUY', type: '開口翻多', gapFlip: true, tech: true, rr: 1.06,
  epochSec: START + 56 * 60, desc: '09:56 買點・開口翻多' };
const merged = IS.mergeSignals([], [rec], now);
check('late flip replay-labeled, no unread', merged.list[0].replay === true && merged.list[0].countsUnread === false && merged.notify.length === 0, merged.list[0]);
// app wiring: strong mode + badge + pool join
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const idx = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
check('strong toggle in index', idx.includes('data-rank-mode="strong">強勢'));
check('strongList gates', app.includes('gap < 1') && app.includes('score < 70') && app.includes('price <= last.vwap') && app.includes('volRatio < 1'));
check('strong chronological + flip info', app.includes('翻多時間序') && app.includes('翻多後'));
check('gapLong flip badge', app.includes("feedFlipOf(x.r.code) ? '<span class=\"flip-badge\">翻多</span>'"));
check('pool-wide flip join + title', app.includes('rec.gapFlip || rec.attackBreakout)) continue') && app.includes("'開口翻多：'"));
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

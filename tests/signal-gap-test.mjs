// Gap lane 開口擴大 (user 2026-12-22 22:59, 4979 vs 2313):
// MA5−VWAP gap widening after first buy = 開口擴大・第二次買點；
// repeat buys with flat gap downgraded 開口未擴大・洗盤 (list-only).
// Run: node tests/signal-gap-test.mjs
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const IS = require('../js/intradaysignals.js');
let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra != null ? JSON.stringify(extra).slice(0, 300) : ''); }
};
const START = Date.UTC(2026, 11, 22, 1, 0, 0) / 1000;
const hm = e => { const m = 540 + Math.round((e - START) / 60); return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
// 5-min bars from [endMin, close, vwap, ma5]
const barsOf = rows => rows.map(([m, c, v, ma]) => ({
  startEpoch: START + (m - 5) * 60, endEpoch: START + m * 60,
  open: c, high: c, low: c, close: c, volume: 1000, vwap: v, ma5: ma, volMult: 1.0 }));
const marker = (m, buy, type, price) => ({ epochSec: START + m * 60, buy, type, price,
  reason: type, notifyEligible: true, quality: 'normal', strength: 1 });

// --- 4979 華星光 2026-12-22 shape (probe: gap 09:35 1.01% → 09:40 2.31% → 09:45 3.23%) ---
const b4979 = barsOf([
  [5,295.5,301.28,null],[10,297,299.23,null],[15,299.5,299.54,null],[20,304.5,300.25,null],
  [25,322,303.64,303.70],[30,326.5,311.24,309.90],[35,325.5,312.43,315.60],[40,321.5,312.78,320.00],
  [45,320,313.01,323.10],[50,320.5,313.24,322.80],[55,322,313.34,321.90],[60,317.5,313.52,320.30],
  [140,310,313.72,313.80],[250,315,311.53,307.30],[270,308,311.53,310.60]]);
const m4979 = [marker(25, true, '站上均價線', 322), marker(140, false, '跌破均價線', 310),
  marker(250, true, '站上均價線', 315)];
const g4979 = IS.applyGapLane(m4979.map(m => ({ ...m })), b4979, START);
const sec4979 = g4979.filter(m => m.gapExpand);
check('4979 second buy fires 09:40 @321.5', sec4979.length === 1 && hm(sec4979[0].epochSec) === '09:40' && sec4979[0].price === 321.5, sec4979);
check('4979 second buy type/reason', sec4979[0] && sec4979[0].type === '開口擴大・第二次買點' && sec4979[0].reason.includes('開口擴大至 2.31%'), sec4979[0]);
check('4979 13:10 repeat buy suppressed (gap negative)', g4979.some(m => m.gapFlat && hm(m.epochSec) === '13:10' && m.notifyEligible === false), g4979);
check('4979 first buy unchanged', g4979[0].type === '站上均價線' && !g4979[0].gapFlat, g4979[0]);

// --- 2313 華通 shape (gap peaks 0.98% 09:40 then flat; repeats wash) ---
const b2313 = barsOf([
  [5,177,177.68,null],[10,179.5,178.71,null],[15,183.5,180.60,null],[20,185,182.13,null],
  [25,186.5,182.85,182.30],[30,189,184.52,184.70],[35,186.5,184.86,186.10],[40,186.5,184.89,186.70],
  [45,184.5,184.91,186.60],[50,186,184.93,186.50],[55,188.5,185.21,186.40],[60,188,185.33,186.70],
  [85,182.5,185.17,185.30],[115,186,185.11,185.20],[135,185.5,185.12,185.40],[165,183.5,185.09,184.40]]);
const m2313 = [marker(15, true, '站上均價線', 183.5), marker(20, true, '開盤區間突破', 185),
  marker(50, true, '回測均價線守住', 186), marker(85, false, '跌破均價線', 182.5),
  marker(115, true, '四分MA站上均價線', 186), marker(135, true, '回測均價線守住', 185.5),
  marker(165, false, '跌破均價線', 183.5)];
const g2313 = IS.applyGapLane(m2313.map(m => ({ ...m })), b2313, START);
check('2313 no second buy (gap max 0.98% < 1.0%)', !g2313.some(m => m.gapExpand), g2313);
const sup2313 = g2313.filter(m => m.gapFlat).map(m => hm(m.epochSec));
check('2313 repeats 09:50/10:55/11:15 suppressed', JSON.stringify(sup2313) === JSON.stringify(['09:50', '10:55', '11:15']), sup2313);
check('2313 09:20 breakout kept (no MA5 yet, cannot judge)',
  g2313.some(m => hm(m.epochSec) === '09:20' && !m.gapFlat && m.notifyEligible !== false), g2313);
check('2313 suppressed reason labeled 洗盤', g2313.find(m => m.gapFlat).reason.includes('開口未擴大・洗盤'), g2313.find(m => m.gapFlat));

// --- synthetic widening vs flat via compute() integration ---
const ptsFromCloses = closes => {
  const pts = [];
  closes.forEach((c, bi) => { for (let m = 0; m < 5; m++)
    pts.push({ epochSec: START + (bi * 5 + m) * 60, open: c, high: c * 1.001, low: c * 0.999, close: c, volume: 1000 }); });
  pts.push({ epochSec: START + closes.length * 5 * 60, open: closes[closes.length - 1], high: closes[closes.length - 1], low: closes[closes.length - 1], close: closes[closes.length - 1], volume: 0 });
  return pts;
};
const rising = ptsFromCloses([100, 100.2, 100.4, 100.6, 101.5, 102.5, 103.5, 104.5, 105.5, 106.5, 107.5, 108.5]);
const withGap = IS.compute(rising, START, { prevClose: 100, gapLane: true });
const withoutGap = IS.compute(rising, START, { prevClose: 100 });
check('rising series: gapLane emits second buy', withGap.some(m => m.gapExpand), withGap.map(m => hm(m.epochSec) + m.type));
check('gapLane off = paper rules unchanged (no gap markers)',
  !withoutGap.some(m => m.gapExpand || m.gapFlat), withoutGap.map(m => m.type));
const flat = ptsFromCloses([100, 100.6, 100.1, 100.7, 100.2, 100.8, 100.3, 100.9, 100.4, 101.0, 100.5, 101.1]);
const flatGap = IS.compute(flat, START, { prevClose: 100, gapLane: true });
check('flat series: no second buy', !flatGap.some(m => m.gapExpand), flatGap.map(m => hm(m.epochSec) + m.type));

// --- notification gates ---
check('gapFlat list-only', IS.notificationLevel({ side: 'BUY', gapFlat: true, rr: 3 }) === 'lowRR');
check('gapExpand rr<2 list-only', IS.notificationLevel({ side: 'BUY', gapExpand: true, rr: 1.5 }) === 'lowRR');
check('gapExpand rr unknown list-only', IS.notificationLevel({ side: 'BUY', gapExpand: true, rr: null }) === 'lowRR');
check('gapExpand rr>=2 normal', IS.notificationLevel({ side: 'BUY', gapExpand: true, rr: 2.4 }) === 'normal');
const old = IS.mergeSignals([], [{ id: 'x1', side: 'BUY', gapExpand: true, rr: 3, epochSec: START + 2400, desc: 'd' }], START + 2400 + 3600);
check('gapExpand replay overlay: labeled, no toast, no unread',
  old.list[0].replay === true && old.notify.length === 0 && old.list[0].countsUnread === false, old);
const fresh = IS.mergeSignals([], [{ id: 'x2', side: 'BUY', gapExpand: true, rr: 3, epochSec: START + 2400, desc: 'd' }], START + 2400 + 120);
check('gapExpand fresh notifies', fresh.notify.length === 1 && fresh.list[0].countsUnread === true, fresh);

// --- replay convergence: same set from full-day replay ---
const rep = IS.replay(rising, START, { prevClose: 100, gapLane: true });
check('replay contains second buy once', rep.filter(m => m.gapExpand).length === 1, rep.map(m => hm(m.epochSec) + m.type));

// --- 開口縮小賣出提醒: 3706 神達 shape (peak 1.23% 10:10, contract 12:10) ---
const b3706 = barsOf([
  [25,70.8,70.07,69.76],[30,71.3,70.25,70.28],[35,71.4,70.38,70.70],[40,71.3,70.47,71.08],
  [45,71,70.59,71.16],[50,71.5,70.63,71.30],[55,72,70.87,71.44],[60,72.2,70.93,71.60],
  [65,72.2,70.99,71.78],[70,71.7,71.04,71.92],[75,71.6,71.06,71.94],[80,71.7,71.08,71.88],
  [85,71.4,71.10,71.72],[90,71.9,71.13,71.66],[120,71.9,71.38,71.94],[185,71.5,71.38,71.84],
  [190,71.6,71.39,71.76],[195,71.3,71.39,71.64],[200,71,71.38,71.46]]);
const m3706 = [marker(18, true, '開盤搶先・一分突破', 70.1), marker(195, false, '跌破均價線', 71.3)];
m3706[0].early = true;
const g3706 = IS.applyGapLane(m3706.map(m => ({ ...m })), b3706, START);
// 2026-12-25 縮賣降級: 3706 @71.6 still above VWAP 71.38, gap +0.53%
// -> 回檔觀察, not a sell reminder (user: 照縮賣賣飛).
const exit3706 = g3706.filter(m => m.pullback);
check('3706 pullback watch 12:10 @71.6, no gapExit', exit3706.length === 1 && hm(exit3706[0].epochSec) === '12:10' && exit3706[0].price === 71.6 && !g3706.some(m => m.gapExit), exit3706);
check('3706 pullback type/reason', exit3706[0] && exit3706[0].type === '回檔觀察' && exit3706[0].reason.includes('峰值 1.24%'), exit3706[0]);
check('4979 exit reminder fires (gap 3.23% peak contracts)', (() => {
  const bars = b4979.concat(barsOf([[65,318.5,313.59,319.70],[70,316,313.62,318.90],[75,315,313.65,317.80],[80,311.5,313.62,315.70]])).sort((x,y)=>x.endEpoch-y.endEpoch);
  const g = IS.applyGapLane(m4979.map(m => ({ ...m })), bars, START);
  const ex = g.filter(m => m.gapExit);
  return ex.length === 1 && hm(ex[0].epochSec) === '10:20';
})());
check('2313 no exit reminder (gap never >=1%)', !g2313.some(m => m.gapExit), g2313);
check('gapExit non-tech list-only', IS.notificationLevel({ side: 'SELL', gapExit: true, tech: false, exitScope: true }) === 'lowRR');
check('gapExit out-of-scope list-only', IS.notificationLevel({ side: 'SELL', gapExit: true, tech: true, exitScope: false }) === 'lowRR');
check('gapExit tech+scope normal', IS.notificationLevel({ side: 'SELL', gapExit: true, tech: true, exitScope: true }) === 'normal');
check('gapExpand non-tech list-only', IS.notificationLevel({ side: 'BUY', gapExpand: true, tech: false, rr: 3 }) === 'lowRR');
const oldExit = IS.mergeSignals([], [{ id: 'x3', side: 'SELL', gapExit: true, tech: true, exitScope: true, epochSec: START + 7200, desc: 'd' }], START + 7200 + 3600);
check('gapExit replay overlay labeled/no toast/no unread',
  oldExit.list[0].replay === true && oldExit.notify.length === 0 && oldExit.list[0].countsUnread === false, oldExit);

check('3706 watch tier fires before pullback, list-only', (() => {
  const w = g3706.filter(m => m.gapWatch && !m.pullback);
  return w.length === 1 && w[0].epochSec < exit3706[0].epochSec && w[0].notifyEligible === false;
})(), g3706.filter(m => m.gapWatch));
check('gapWatch never pushes', IS.notificationLevel({ side: 'SELL', gapWatch: true, tech: true, exitScope: true }) === 'lowRR');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

// 開盤搶先 early lane (user 2026-12-22): 1-min K 09:00–09:25, then
// 5-min engine; handoff merge, anti-chase gates, replay overlay rules.
// Run: node tests/signal-early-test.mjs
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
// 1-min points from [minOffset, close, vol, high?, low?]
const pts1 = rows => rows.map(([m, c, v, h, l]) => ({
  epochSec: START + m * 60, open: c, high: h ?? c * 1.001, low: l ?? c * 0.999, close: c, volume: v }));

// --- 4979 華星光 2026-12-22 actual early bars (Cnyes 1-min) ---
const h4979 = pts1([
  [0,304,837,305,298],[2,300,371,306,299],[3,295.5,250,300.5,295.5],[5,297,482,299.5,295],
  [6,297,246,298.5,296],[7,299,308,299,297],[8,296.5,426,299.5,295.5],[9,297,158,298,296.5],
  [10,299,164,299,296.5],[11,303,281,303.5,299],[12,300.5,339,303,300.5],[13,298.5,225,302,298],
  [14,299.5,90,299.5,298],[15,301.5,102,302,299.5],[16,301,111,302,301],[17,301.5,111,301.5,299.5],
  [18,305.5,331,305.5,302],[19,304.5,271,306.5,304.5],[20,304,137,305.5,304],[21,306,141,306,304],
  [22,315,614,315,306],[23,317.5,554,317.5,312.5],[24,322,303,322,317],
  // tail: hold above VWAP so the 5-min engine confirms after 09:25
  [26,314.5,1125,325.5,314],[27,323.5,578,324,314],[28,326.5,2578,326.5,322.5],
  [30,326.5,66],[35,324,300],[40,322,300],[45,320,300],[50,318,300],[55,316,300],[60,314,300],
  [65,312,300],[70,311,300],[75,310,300],[80,309,300],[90,309,300],[120,309,300],[180,309,300],[265,309,0]
]);
const early = IS.earlyMarkers(h4979, START, 297);
check('4979 early buy fires before 09:25', early.length >= 1 && early[0].buy && early[0].epochSec <= START + 25 * 60, early);
check('4979 early entry ≤306 (vs 09:25 5-min @322)', early[0] && early[0].price <= 306, early[0]);
console.log('  4979 early:', early.map(m => hm(m.epochSec) + ' ' + m.type + ' @' + m.price).join(' | '));

const full = IS.compute(h4979, START, { prevClose: 297, earlyLane: true });
const earlyInFull = full.filter(m => m.early);
check('compute includes early marker', earlyInFull.length === 1, full.map(m => hm(m.epochSec) + m.type));
check('no duplicate same-side 5-min buy within handoff window',
  !full.some(m => !m.early && m.buy && m.epochSec - earlyInFull[0].epochSec <= 35 * 60),
  full.map(m => hm(m.epochSec) + ' ' + m.type));
const noEarly = IS.compute(h4979, START, { prevClose: 297 });
check('earlyLane off = paper-validation rules unchanged (no early markers)',
  !noEarly.some(m => m.early), noEarly.map(m => m.type));

// replay before 09:20 (only early bars exist) still emits early marker
const morningOnly = h4979.filter(p => p.epochSec <= START + 20 * 60);
const rep = IS.replay(morningOnly, START, { prevClose: 297, earlyLane: true });
check('replay at 09:20 emits early marker (gap filled)', rep.some(m => m.early && m.buy), rep);

// --- whipsaw open: chop around VWAP, no momentum → no early signal ---
const chop = pts1(Array.from({ length: 26 }, (_, m) =>
  [m, 100 + (m % 2 ? 0.15 : -0.15), 500]));
check('whipsaw open: no early signal', IS.earlyMarkers(chop, START, 100).length === 0,
  IS.earlyMarkers(chop, START, 100));

// --- anti-chase: gap +6% and runaway far above VWAP → blocked ---
const chase = pts1(Array.from({ length: 26 }, (_, m) =>
  [m, 106 + m * 0.3, 1000]));
check('anti-chase gain cap blocks +6% open', IS.earlyMarkers(chase, START, 100).filter(m => m.buy).length === 0,
  IS.earlyMarkers(chase, START, 100));

// --- sell mirror: breakdown below opening range ---
const drop = pts1([
  [0,100,800],[1,100.2,400],[2,99.8,400],[3,100.1,300],[4,99.9,300],[5,100,300],
  [6,100.1,300],[7,99.9,300],[8,100,300],[9,99.8,300],[10,99.9,300],
  [11,99.2,600],[12,98.8,700],[13,98.5,700],[14,98.2,600],[15,98,600],[20,97.5,500],[25,97,500]
]);
const sellEarly = IS.earlyMarkers(drop, START, 100);
check('搶賣 removed: no early sell on breakdown (long-only v1.1.44)', !sellEarly.some(m => !m.buy), sellEarly);

// --- notification gates ---
const rec = (over) => Object.assign({ id: 'x', side: 'BUY', early: true, epochSec: START + 19 * 60,
  desc: '09:19 買點・開盤搶先', rr: 2.5, projVolRatio: 2.0, tech: true }, over);
check('early buy attack+tech+rr≥2 notifies (normal)', IS.notificationLevel(rec({})) === 'normal');
check('搶買無攻擊量不推 (ratio<1.5 list-only)', IS.notificationLevel(rec({ projVolRatio: 1.2 })) === 'lowRR');
check('搶買攻擊量未知不推 (ratio null list-only)', IS.notificationLevel(rec({ projVolRatio: null })) === 'lowRR');
check('搶買非科技不推 (tech=false list-only)', IS.notificationLevel(rec({ tech: false })) === 'lowRR');
const noAttackLive = IS.mergeSignals([], [rec({ projVolRatio: 1.1 })], START + 24 * 60);
check('搶買無攻擊量 live merge 不推不計未讀', noAttackLive.notify.length === 0 && noAttackLive.list[0].countsUnread === false, noAttackLive);
// R:R gate removed 2026-12-23 (user: 風報比低也直接推，早上機會一閃即逝）
check('搶買風報比低照推 (rr1.5 normal)', IS.notificationLevel(rec({ rr: 1.5 })) === 'normal');
check('搶買風報比未知照推 (rr null normal)', IS.notificationLevel(rec({ rr: null })) === 'normal');
// 中磊 5388 2026-12-23 09:08: attack 2.22x, tech, rr 0.71 → must notify
check('中磊型搶買照推 (attack2.22+tech+rr0.71 normal)',
  IS.notificationLevel(rec({ projVolRatio: 2.22, rr: 0.71 })) === 'normal');
const zhongleiLive = IS.mergeSignals([], [rec({ projVolRatio: 2.22, rr: 0.71 })], START + 24 * 60);
check('中磊型搶買 live merge 推播計未讀',
  zhongleiLive.notify.length === 1 && zhongleiLive.list[0].countsUnread === true, zhongleiLive);
check('搶賣 record dropped from list (range removal)', IS.notificationLevel(rec({ side: 'SELL', rr: null })) === 'range');

// replay overlay: first seen tonight → no notify, no unread, labeled 回放
const tonight = START + 10 * 3600;
const merged = IS.mergeSignals([], [rec({})], tonight);
check('replay overlay: no toast', merged.notify.length === 0, merged.notify);
check('replay overlay: countsUnread=false', merged.list[0].countsUnread === false && merged.list[0].replay === true, merged.list[0]);
check('replay overlay: desc labeled 回放', merged.list[0].desc.includes('回放'), merged.list[0].desc);
// live: seen within 10 min → notifies
const live = IS.mergeSignals([], [rec({})], START + 24 * 60);
check('live early buy notifies within window', live.notify.length === 1, live.notify);
// second merge keeps replay state (no unread resurrection)
const again = IS.mergeSignals(merged.list, [rec({})], tonight + 600);
check('replay state persists across merges', again.list[0].countsUnread === false && again.notify.length === 0, again.list[0]);

// --- 攻擊量 gate: 預估量 ≥ 2× 昨日量 (user 2026-12-22 17:00) ---
// 4979 cum vol to 09:19 ≈ 5,503張, pace frac(09:19)≈0.176 →
// 預估量 ≈ 3.1萬張; yesterday actual ≈ 5,177張 (today 24,123張
// 量增366%) → ratio ≈ 6×, survives.
const gated = IS.earlyMarkers(h4979, START, 297, 5177);
check('攻擊量: 4979 survives 2x gate', gated.some(m => m.buy && m.price <= 306), gated);
check('攻擊量: projVolRatio recorded ≥1.5', gated[0] && gated[0].projVolRatio >= 1.5, gated[0]);
check('攻擊量: reason carries 攻擊量', gated[0] && gated[0].reason.includes('攻擊量'), gated[0] && gated[0].reason);
// Same tape, yesterday volume 30,000張 → ratio peaks <1.5 before
// 09:25 → no early buy at all.
const blocked = IS.earlyMarkers(h4979, START, 297, 30000);
check('攻擊量: ratio<1.5 blocks early buy', !blocked.some(m => m.buy), blocked);
// Sell lane unchanged by the gate.
const sellGated = IS.earlyMarkers(drop, START, 100, 999999);
check('攻擊量: early sell removed regardless', !sellGated.some(m => !m.buy), sellGated);
// No yesterday volume supplied → gate inert (index/legacy callers).
check('攻擊量: inert without prevDayVolumeLots', IS.earlyMarkers(h4979, START, 297).some(m => m.buy));

// --- 搶買 in 盤中訊號通知 list (v1.1.42 wiring) ---
const appSrc = (await import('node:fs')).readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
check('feed pool-wide 搶買入清單', appSrc.includes('early-lane BUY signals') && appSrc.includes("rec.tech = !!(rec.industry"));
check('搶買 chip label', appSrc.includes("a.early ? '搶買'"));
check('搶賣 filtered from feed+stored list', appSrc.includes("rec.early && rec.side === 'SELL'") && appSrc.includes("a.early && a.side === 'SELL'"));
// color split (user 2026-12-22 17:48): 搶買 light red, 搶賣 light green
const cssSrc = (await import('node:fs')).readFileSync(new URL('../css/app.css', import.meta.url), 'utf8');
const chartSrc = (await import('node:fs')).readFileSync(new URL('../js/chart.js', import.meta.url), 'utf8');
check('搶買 light-red chip css', cssSrc.includes('.sig-chip.early-up') && cssSrc.includes('#f3b3ae'));
check('搶賣 light-green chip css', cssSrc.includes('.sig-chip.early-down') && cssSrc.includes('#a9dcb2'));
check('no amber early chip left', !cssSrc.includes('.sig-chip.early {') && !chartSrc.includes("'#b8860b'"));
check('chart markers light red/green', chartSrc.includes("a.buy ? '#f3b3ae' : '#a9dcb2'"));
check('量未達攻擊量 tag', appSrc.includes('量未達攻擊量'));
check('搶買 toast title', appSrc.includes("'搶買：'"));
// --- denominator cutoff regression (2026-12-23: 搶買還是不見) ---
// Viewing 12/22 session on 12/23 morning: denominator must be the
// bar before the DISPLAYED date (12/21, ~5,177張）, not before today
// (12/22 own 24,123張 → ratio <1.5, marker eaten).
const wrongDenom = IS.earlyMarkers(h4979, START, 297, 24123);
check('denominator=session-day volume eats 搶買 (bug repro)', !wrongDenom.some(m => m.buy), wrongDenom);
const fullGap = IS.compute(h4979, START, { prevClose: 297, earlyLane: true, gapLane: true, prevDayVolumeLots: 5177 });
check('4979 搶買 09:19 @304.5 with correct denominator',
  fullGap.some(m => m.early && m.buy && hm(m.epochSec) === '09:19' && m.price === 304.5),
  fullGap.map(m => hm(m.epochSec) + ' ' + m.type + ' @' + m.price));
check('denominator cutoff = displayed session date (wiring)',
  appSrc.includes('function prevDayVolumeLotsOf(code, beforeIso)') &&
  appSrc.includes('opts.prevDayVolumeLotsOf(sess.dateIso)') &&
  appSrc.includes('prevDayVolumeLotsOf(code, sess.dateIso)') &&
  !appSrc.includes('find(b => b.date < D.todayIso())'));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

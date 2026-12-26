// Server penguin breakout rules (2026-12-26): heavy-eligible buy +
// line checklist, odd-lot sizing, idempotency, stale, caps/brake,
// trailing/gapExit/hard-stop/MA10 exits, fees/tax, legacy holding.
import { decidePenguinBreakout, lineCheck, sharesForBudget, migratePenguin,
  trailingLevelOf, fee, sellTax, isLimitUp } from '../penguin-breakout.mjs';

let pass = 0, fail = 0;
const ok = (c, n) => { if (c) pass++; else { fail++; console.log('FAIL', n); } };
const TODAY = '2026-12-28';
const T0 = Math.floor(Date.UTC(2026, 11, 28, 2, 0, 0) / 1000); // 10:00 Taipei
const hm = '10:02';

function rec(code, over) {
  return Object.assign({ code, name: '股' + code, time: '10:00', price: 100, epochSec: T0,
    id: 'sig|' + TODAY + '|' + code + '|BUY|攻擊量突破整理|10:00',
    attackBreakout: true, attackStreak: true, gapLong: true, gapLongEpochSec: T0,
    heavyVolRatio: 1.1, industry: '半導體業', volMult: 3.2, ma5: 101, vwap: 100,
    reason: '攻擊量突破整理' }, over || {});
}
function entry(code, over) {
  return Object.assign({ code, name: '股' + code, industry: '半導體業', price: 101,
    prevClose: 98, score: 48, ma10Price: 97, trend: 'SIDE', signals: [] }, over || {});
}
function feedOf(entries, over) {
  const signalsByCode = {};
  for (const e of entries) signalsByCode[e.code] = e;
  return Object.assign({ date: TODAY, signalsByCode }, over || {});
}
function freshPenguin(over) {
  return Object.assign({ cash: 1500000, holdings: [], trades: [], weeklyReports: [],
    startedDate: '2026-12-22', lastSettlementFriday: '2026-12-18', weekStartAssets: 1500000 }, over || {});
}
const candOf = (code, over) => ({ [code]: Object.assign({ code, price: 101, prevClose: 98,
  ma10Price: 97, ma10DistPct: 4.12, trend: 'SIDE', changePctToday: 3.06, score: 48,
  riskRewardRatio: 1.4 }, over || {}) });
const run = (penguin, feed, candidates, nowSec) =>
  decidePenguinBreakout({ penguin, feed, candidates: candidates || {}, today: TODAY,
    nowSec: nowSec != null ? nowSec : T0 + 120, nowHm: hm });

// --- buy: heavy eligible + line OK, odd lots ~assets/5, slippage logged ---
{
  const f = feedOf([entry('2330', { signals: [rec('2330')] })]);
  const r = run(freshPenguin(), f, candOf('2330'));
  ok(r.actions.length === 1 && r.actions[0].side === 'BUY', 'heavy+lineOK buys');
  const t = r.actions[0];
  ok(t.shares === 2966 && t.shares * 101 + t.fee <= 300000, 'odd-lot ~30萬 shares=' + t.shares);
  ok(t.price === 101 && t.signalPrice === 100 && Math.abs(t.slippagePct - 1) < 0.01, 'fill at seen price, slippage +1%');
  ok(t.lineCheck && t.lineCheck.aboveMa10.ok && t.score === 48 && t.rr === 1.4, 'lineCheck/score/rr recorded, not gating');
  ok(r.penguin.holdings[0].trailHigh === 101 && trailingLevelOf(r.penguin.holdings[0]) === 98.98, 'trail high=fill, level -2%');
  // idempotent: same tick again -> no duplicate buy
  const r2 = run(r.penguin, f, candOf('2330'), T0 + 240);
  ok(r2.actions.length === 0 && r2.penguin.holdings.length === 1, 'repeat tick no duplicate (held/idempotent)');
}
// --- eligibility gates: each failing gate blocks ---
for (const [name, over] of [
  ['no streak', { attackStreak: false }], ['not gapLong', { gapLong: false }],
  ['vol shrink >10%', { heavyVolRatio: 0.85 }], ['financial', { industry: '金融保險' }],
  ['non-tech', { industry: '航運業' }], ['no breakout', { attackBreakout: false }],
]) {
  const f = feedOf([entry('2330', { industry: over.industry || '半導體業', signals: [rec('2330', over)] })]);
  ok(run(freshPenguin(), f, candOf('2330')).actions.length === 0, 'blocked: ' + name);
}
{ // ETF code blocked even with tech industry stamp
  const f = feedOf([entry('00878', { signals: [rec('00878')] })]);
  ok(run(freshPenguin(), f, candOf('00878')).actions.length === 0, 'blocked: ETF');
}
// --- line checklist gates ---
for (const [name, cover, eover] of [
  ['below MA10', { ma10DistPct: -1, ma10Price: 102 }, { ma10Price: 102 }],
  ['MA10 dist >6%', { ma10DistPct: 7 }, {}],
  ['BEAR trend', { trend: 'BEAR' }, { trend: 'BEAR' }],
  ['slippage >1.5%', { price: 102 }, { price: 102 }],
  ['day gain >8%', { changePctToday: 8.5 }, {}],
  ['trend unknown', { trend: null }, { trend: null }],
]) {
  const f = feedOf([entry('2330', Object.assign({ signals: [rec('2330')] }, eover))]);
  const r = run(freshPenguin(), f, candOf('2330', cover));
  ok(r.actions.length === 0 && r.skipped.some(s => s.reason.startsWith('line-check')), 'line gate: ' + name);
}
{ // limit-up never bought
  const f = feedOf([entry('2330', { price: 107.5, prevClose: 98, signals: [rec('2330', { price: 107 })] })]);
  const r = run(freshPenguin(), f, candOf('2330', { price: 107.5, changePctToday: 9.69 }));
  ok(r.actions.length === 0, 'limit-up blocked');
  ok(isLimitUp(107.5, 98) && !isLimitUp(107, 98), 'limitUpPrice tick floor');
}
// --- stale / future / carry feed never buys ---
{
  const f = feedOf([entry('2330', { signals: [rec('2330')] })]);
  ok(run(freshPenguin(), f, candOf('2330'), T0 + 901).actions.length === 0, 'stale >15min no buy');
  ok(run(freshPenguin(), f, candOf('2330'), T0 + 900).actions.length === 1, 'exactly 15min still buys');
  ok(run(freshPenguin(), feedOf([entry('2330', { signals: [rec('2330')] })], { date: '2026-12-24' }),
    candOf('2330')).actions.length === 0, 'prev-day feed no trade');
  ok(run(freshPenguin(), feedOf([entry('2330', { signals: [rec('2330')] })], { prevSessionCarry: true }),
    candOf('2330')).actions.length === 0, 'carry feed no trade');
  const f2 = feedOf([entry('2330', { price: null, signals: [rec('2330')] })]);
  ok(run(freshPenguin(), f2, {}).actions.length === 0, 'missing price no buy');
}
// --- caps: max 5 holdings, 5 buys/day, first-triggered first ---
{
  const entries = [], cands = {};
  for (let i = 0; i < 7; i++) {
    const code = String(3000 + i);
    entries.push(entry(code, { signals: [rec(code, { epochSec: T0 + i * 60, gapLongEpochSec: T0 + i * 60 })] }));
    Object.assign(cands, candOf(code));
  }
  const r = run(freshPenguin(), feedOf(entries), cands, T0 + 600);
  ok(r.actions.filter(a => a.side === 'BUY').length === 5, 'daily buy cap 5 / max holdings 5');
  ok(r.penguin.holdings.map(h => h.code).join() === '3000,3001,3002,3003,3004', 'first-triggered first');
}
// --- sizing: high-priced name via odd lots; cash constraint ---
ok(sharesForBudget(6480, 300000, 1500000) === 46, '創意6480 odd-lot 46 shares');
ok(sharesForBudget(101, 300000, 10000) === 99 || sharesForBudget(101, 300000, 10000) === 98, 'cash-capped sizing');
ok(sharesForBudget(400000, 300000, 1500000) === 0, 'price above budget -> 0');
// --- fees/tax ---
ok(fee(10000) === 20 && Math.abs(fee(300000) - 427.5) < 1e-9, 'fee 0.1425% min20');
ok(sellTax(100000, true) === 150 && sellTax(100000, false) === 300, 'tax day 0.15% / overnight 0.3%');

// helper: penguin holding one breakout position
function holdingPenguin(hOver, pOver) {
  const h = Object.assign({ code: '2330', name: '股2330', shares: 2969, avgCost: 101.15,
    entryDate: TODAY, entryEpochSec: T0, rule: 'breakout-v1', trailHigh: 110,
    trailSinceEpochSec: T0, exitWatchSinceEpochSec: T0 }, hOver || {});
  return freshPenguin(Object.assign({ cash: 1200000, holdings: [h] }, pOver || {}));
}
// --- trailing stop sell (day trade tax) ---
{
  const f = feedOf([entry('2330', { price: 107.7 })]); // 110*0.98=107.8
  const r = run(holdingPenguin(), f, candOf('2330', { price: 107.7 }));
  ok(r.actions.length === 1 && r.actions[0].exitKind === 'trailing', 'trailing -2% sells');
  ok(Math.abs(r.actions[0].tax - 107.7 * 2969 * 0.0015) < 0.01, 'day-trade tax applied');
  ok(r.penguin.holdings.length === 0, 'position closed');
  // no rebuy same day even if a fresh heavy signal appears
  const f2 = feedOf([entry('2330', { signals: [rec('2330', { epochSec: T0 + 3600, gapLongEpochSec: T0 + 3600, time: '11:00' })] })]);
  const r2 = decidePenguinBreakout({ penguin: r.penguin, feed: f2, candidates: candOf('2330'),
    today: TODAY, nowSec: T0 + 3720, nowHm: '11:02' });
  ok(r2.actions.length === 0 && r2.skipped.some(s => s.reason === 'sold-today-no-rebuy'), 'no same-day rebuy');
}
// --- trail high ratchets up with seen prices, carried in state ---
{
  const f = feedOf([entry('2330', { price: 115, prevClose: 110 })]);
  const r = run(holdingPenguin(), f, candOf('2330', { price: 115, prevClose: 110 }));
  ok(r.actions.length === 0 && r.penguin.holdings[0].trailHigh === 115, 'trail high ratchets to seen price');
  ok(trailingLevelOf(r.penguin.holdings[0]) === 112.7, 'trailing level follows high');
}
// --- gapExit sells; pullback does not ---
{
  const gap = { code: '2330', type: '縮口賣', gapExit: true, epochSec: T0 + 1800, time: '10:30', price: 105 };
  const f = feedOf([entry('2330', { price: 104.8, signals: [gap] })]);
  const r = run(holdingPenguin({ trailHigh: 106 }), f, candOf('2330', { price: 104.8 }), T0 + 1920);
  ok(r.actions.length === 1 && r.actions[0].exitKind === 'gapExit', 'gapExit sells');
  const pull = Object.assign({}, gap, { gapExit: false, pullback: true });
  const f2 = feedOf([entry('2330', { price: 104.8, signals: [pull] })]);
  ok(run(holdingPenguin({ trailHigh: 106 }), f2, candOf('2330', { price: 104.8 }), T0 + 1920)
    .actions.length === 0, 'pullback does not sell');
  // gapExit before entry ignored
  const old = Object.assign({}, gap, { epochSec: T0 - 600 });
  const f3 = feedOf([entry('2330', { price: 104.8, signals: [old] })]);
  ok(run(holdingPenguin({ trailHigh: 106 }), f3, candOf('2330', { price: 104.8 }), T0 + 1920)
    .actions.length === 0, 'pre-entry gapExit ignored');
}
// --- hard stop -5% ---
{
  const f = feedOf([entry('2330', { price: 96 })]); // avgCost 101.15 -> -5.09%
  const r = run(holdingPenguin({ trailHigh: 101 }), f, candOf('2330', { price: 96 }));
  ok(r.actions.length === 1 && r.actions[0].exitKind === 'hardStop', 'hard stop -5% sells first');
}
// --- overnight MA10 break; same-day does not use MA10 exit ---
{
  const f = feedOf([entry('2330', { price: 99, ma10Price: 100 })]);
  const over = holdingPenguin({ entryDate: '2026-12-24', trailHigh: 100.5 });
  const r = run(over, f, candOf('2330', { price: 99, ma10Price: 100, ma10DistPct: -1 }));
  ok(r.actions.length === 1 && r.actions[0].exitKind === 'ma10Break', 'overnight MA10 break sells');
  ok(Math.abs(r.actions[0].tax - 99 * 2969 * 0.003) < 0.01, 'overnight tax 0.3%');
  const same = holdingPenguin({ trailHigh: 100.5 });
  ok(run(same, f, candOf('2330', { price: 99, ma10Price: 100, ma10DistPct: -1 }))
    .actions.length === 0, 'same-day MA10 dip alone does not sell');
}
// --- legacy holding （亞翔）: tagged, trail from first seen price, history intact ---
{
  const legacy = freshPenguin({ cash: 904118.3125, holdings: [
    { code: '6139', name: '亞翔', shares: 1000, avgCost: 580.8265, entryDate: '2026-12-23',
      entryScore: 67, entryReason: '卡位買進（舊）' }],
    trades: [{ date: '2026-12-23', time: '12:06', code: '6139', name: '亞翔', side: 'BUY',
      shares: 1000, price: 580, fee: 826.5, tax: 0, pnl: null, cancelled: false }] });
  const m = migratePenguin(legacy, TODAY);
  ok(m.cash === 904118.3125 && m.trades.length === 1 && m.holdings[0].legacyRule === true &&
    m.holdings[0].trailHigh === null, 'migration tags legacy, cash/history untouched');
  const f = feedOf([entry('6139', { name: '亞翔', price: 592, prevClose: 578, ma10Price: 561.8 })]);
  const r = run(legacy, f, { '6139': { code: '6139', price: 592, prevClose: 578, ma10Price: 561.8,
    ma10DistPct: 5.38, trend: 'SIDE', changePctToday: 2.42, score: 62 } });
  ok(r.actions.length === 0 && r.penguin.holdings[0].trailHigh === 592, 'legacy trail starts at first seen price');
  ok(trailingLevelOf(r.penguin.holdings[0]) === 580.16, 'legacy trailing level 592*0.98');
  // then a -2% drop from that high sells it under new exits
  const f2 = feedOf([entry('6139', { name: '亞翔', price: 580, prevClose: 592, ma10Price: 561.8 })]);
  const r2 = run(r.penguin, f2, { '6139': { code: '6139', price: 580, prevClose: 592,
    ma10Price: 561.8, ma10DistPct: 3.24, trend: 'SIDE', changePctToday: -2.03, score: 60 } }, T0 + 3600);
  ok(r2.actions.length === 1 && r2.actions[0].exitKind === 'trailing' && r2.actions[0].legacyRule === true,
    'legacy holding exits by new trailing rule');
}
// --- daily brake: realized+unrealized <= -2% assets stops buys ---
{
  const p = holdingPenguin({ shares: 10000, avgCost: 100, trailHigh: 100 },
    { cash: 500000, trades: [{ date: TODAY, time: '09:40', code: '2317', name: 'x', side: 'SELL',
      shares: 1000, price: 90, fee: 128, tax: 135, pnl: -20000, cancelled: false }] });
  // unrealized at 97: -30000; realized -20000; assets ~1.47M -> -3.4% brake
  const f = feedOf([entry('2330', { price: 97 }), entry('2454', { signals: [rec('2454')] })]);
  const r = run(p, f, Object.assign(candOf('2330', { price: 97 }), candOf('2454')));
  ok(r.brake === true && !r.actions.some(a => a.side === 'BUY'), 'daily -2% brake stops buys');
}
// --- lineCheck unit: score/rr recorded only ---
{
  const lc = lineCheck({ signalPrice: 100, price: 101, entry: entry('2330'), candidate: candOf('2330')['2330'] });
  ok(lc.ok && lc.score === 48 && lc.rr === 1.4, 'lineCheck ok with low score/rr recorded');
}

console.log('penguin-breakout: pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);

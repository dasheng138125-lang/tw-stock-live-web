// Server penguin breakout rules (user approved 2026-12-26 「照預設規劃
// 實作」): simulated auto-order test, virtual only, no real money.
// Buy ONLY 加重提醒-eligible 突破買, tech-only (LINE heavy lifted
// tech gate 2026-12-28; penguin buys did NOT)
// after a recorded 線型 checklist; sell on trailing stop (post-entry
// seen high -2%, carried overnight), 縮口真賣 gapExit, -5% hard stop,
// or overnight MA10 break. Odd-lot sizing ~assets/5, max 5 holdings.
// Ledger is never reset: pre-rule holdings are tagged legacy and
// managed by the new exits, with the trailing high tracked only from
// the first price actually seen after activation (never backfilled).
import { extractHeavy, triggerEpoch } from './line-heavy.mjs';

export const PENGUIN_RULE_VERSION = 'breakout-v1';
export const FRESH_WINDOW_SEC = 900;          // buy only within 15 min of trigger
export const MAX_HOLDINGS = 5;
export const MAX_BUYS_PER_DAY = 5;
export const SLIPPAGE_CAP_PCT = 1.5;          // fill price <= signal +1.5%
export const MA10_DIST_MAX_PCT = 6;
export const DAY_GAIN_MAX_PCT = 8;
export const TRAIL_PCT = 2;                   // post-entry high -2%
export const HARD_STOP_PCT = -5;
export const DAILY_BRAKE_PCT = -2;            // realized+unrealized vs assets
export const FEE_RATE = 0.001425, FEE_MIN = 20;
export const TAX_DAY = 0.0015, TAX_OVERNIGHT = 0.003;

export const fee = amount => Math.max(FEE_MIN, amount * FEE_RATE);
export const sellTax = (amount, dayTrade) => amount * (dayTrade ? TAX_DAY : TAX_OVERNIGHT);
export const tickSize = p => p < 10 ? 0.01 : p < 50 ? 0.05 : p < 100 ? 0.1 : p < 500 ? 0.5 : p < 1000 ? 1 : 5;
export function limitUpPrice(prevClose) {
  if (!(prevClose > 0)) return null;
  const raw = prevClose * 1.1;
  return Math.round(Math.floor((raw + 1e-9) / tickSize(raw)) * tickSize(raw) * 100) / 100;
}
export function isLimitUp(price, prevClose, limitUp) {
  const lim = limitUp > 0 ? limitUp : limitUpPrice(prevClose);
  return lim != null && price > 0 && price >= lim - 1e-6;
}
const r2 = v => v == null || !isFinite(v) ? null : Math.round(v * 100) / 100;
const r3 = v => v == null || !isFinite(v) ? null : Math.round(v * 1000) / 1000;
const validPrice = (price, prevClose) =>
  isFinite(price) && price > 0 &&
  !(prevClose > 0 && Math.abs(price / prevClose - 1) > 0.11); // abnormal vs prev close

// 線型 OK checklist (recorded per buy, never a black box). Score and
// R:R are recorded/labelled only — 突破買 exception, they do not gate.
export function lineCheck({ signalPrice, price, entry, candidate }) {
  const c = candidate || {};
  const e = entry || {};
  const ma10Price = c.ma10Price != null ? c.ma10Price : (e.ma10Price != null ? e.ma10Price : null);
  const ma10DistPct = c.ma10DistPct != null ? c.ma10DistPct
    : (ma10Price > 0 && price > 0 ? (price / ma10Price - 1) * 100 : null);
  const trend = c.trend != null ? c.trend : (e.trend != null ? e.trend : null);
  const prevClose = c.prevClose > 0 ? c.prevClose : (e.prevClose > 0 ? e.prevClose : null);
  const changePct = c.changePctToday != null ? c.changePctToday
    : (prevClose > 0 && price > 0 ? (price / prevClose - 1) * 100 : null);
  const slipPct = signalPrice > 0 && price > 0 ? (price / signalPrice - 1) * 100 : null;
  const checks = {
    aboveMa10: { ok: ma10DistPct != null && ma10DistPct >= 0, value: r3(ma10DistPct) },
    ma10DistMax: { ok: ma10DistPct != null && ma10DistPct <= MA10_DIST_MAX_PCT, value: r3(ma10DistPct) },
    trendNotBear: { ok: trend != null && trend !== 'BEAR', value: trend },
    slippageCap: { ok: slipPct != null && slipPct <= SLIPPAGE_CAP_PCT, value: r3(slipPct) },
    dayGainMax: { ok: changePct != null && changePct <= DAY_GAIN_MAX_PCT, value: r3(changePct) },
  };
  const fails = Object.entries(checks).filter(([, v]) => !v.ok).map(([k]) => k);
  return {
    ok: fails.length === 0, checks, fails,
    ma10Price: r2(ma10Price), ma10DistPct: r3(ma10DistPct), trend,
    changePct: r3(changePct), slippagePct: r3(slipPct),
    score: c.score != null ? c.score : (e.score != null ? e.score : null),
    rr: c.riskRewardRatio != null ? r3(c.riskRewardRatio) : null,
  };
}

// Odd-lot sizing: as many shares as fit the per-name budget (fee
// included), never more than cash allows. High-priced names included.
export function sharesForBudget(price, budget, cash) {
  if (!(price > 0) || !(budget > 0) || !(cash > 0)) return 0;
  let shares = Math.floor(Math.min(budget, cash) / price);
  while (shares >= 1 && shares * price + fee(shares * price) > Math.min(budget, cash)) shares--;
  return Math.max(0, shares);
}

// Tag pre-rule holdings as legacy; start trailing-high tracking from
// the first seen price after activation. History/cash untouched.
export function migratePenguin(penguin, today) {
  const p = JSON.parse(JSON.stringify(penguin || {}));
  p.cash = p.cash || 0;
  p.holdings = p.holdings || [];
  p.trades = p.trades || [];
  p.weeklyReports = p.weeklyReports || [];
  if (p.ruleVersion !== PENGUIN_RULE_VERSION) {
    p.ruleVersion = PENGUIN_RULE_VERSION;
    p.ruleSince = today;
    for (const h of p.holdings) {
      if (!h.rule) {
        h.rule = 'legacy';
        h.legacyRule = true;
        h.trailHigh = null;            // set on first seen price, never backfilled
        h.trailSinceEpochSec = null;
        h.exitWatchSinceEpochSec = null;
      }
    }
  }
  return p;
}

export function trailingLevelOf(h) {
  return h && h.trailHigh > 0 ? r2(h.trailHigh * (1 - TRAIL_PCT / 100)) : null;
}

// One decision tick. Pure w.r.t. inputs: returns a new penguin state.
// feed must be today's live feed (carry/replay never trades).
export function decidePenguinBreakout({ penguin, feed, candidates, today, nowSec, nowHm }) {
  const skipped = [];
  if (!feed || feed.date !== today || feed.prevSessionCarry) {
    return { penguin, actions: [], skipped: [{ code: null, reason: 'feed-not-today' }], brake: false };
  }
  const p = migratePenguin(penguin, today);
  const cand = candidates || {};
  const entryOf = code => (feed.signalsByCode && feed.signalsByCode[code]) || null;
  const priceOf = code => {
    const e = entryOf(code), c = cand[code];
    const price = c && c.price != null ? c.price : (e ? e.price : null);
    const prevClose = c && c.prevClose > 0 ? c.prevClose : (e ? e.prevClose : null);
    return validPrice(price, prevClose) ? price : null;
  };
  const assetsNow = () => p.cash + p.holdings.reduce((s, h) => {
    const pr = priceOf(h.code);
    return s + (pr != null ? pr : h.avgCost) * h.shares;
  }, 0);
  const actions = [];

  // --- update trailing highs from prices actually seen this tick ---
  for (const h of p.holdings) {
    const price = priceOf(h.code);
    if (price == null) { skipped.push({ code: h.code, reason: 'price-missing' }); continue; }
    if (h.trailHigh == null) {
      h.trailHigh = price;
      h.trailSinceEpochSec = nowSec;
      if (h.exitWatchSinceEpochSec == null) h.exitWatchSinceEpochSec = nowSec;
    } else if (price > h.trailHigh) {
      h.trailHigh = price;
    }
  }

  // --- sells first (only the penguin's own positions) ---
  const soldToday = new Set(p.trades.filter(t => t.date === today && t.side === 'SELL' && !t.cancelled).map(t => t.code));
  for (const h of [...p.holdings]) {
    const price = priceOf(h.code);
    if (price == null) continue; // exit deferred, never fake-filled on stale price
    const e = entryOf(h.code), c = cand[h.code] || {};
    const triggers = [];
    const pnlPct = h.avgCost > 0 ? (price / h.avgCost - 1) * 100 : 0;
    if (pnlPct <= HARD_STOP_PCT) triggers.push({ kind: 'hardStop', label: '硬停損-5%', level: r2(h.avgCost * 0.95) });
    const trail = trailingLevelOf(h);
    if (trail != null && h.trailHigh > price && price <= trail) {
      triggers.push({ kind: 'trailing', label: '移動停利', level: trail, postEntryHigh: h.trailHigh });
    }
    const watchSince = h.entryEpochSec != null ? h.entryEpochSec
      : (h.exitWatchSinceEpochSec != null ? h.exitWatchSinceEpochSec : Infinity);
    const gap = ((e && e.signals) || []).filter(s => s.gapExit && s.epochSec > watchSince)
      .sort((a, b) => a.epochSec - b.epochSec)[0];
    if (gap) triggers.push({ kind: 'gapExit', label: '縮口賣', level: gap.price, signalTime: gap.time, signalEpochSec: gap.epochSec });
    const ma10Price = c.ma10Price != null ? c.ma10Price : (e ? e.ma10Price : null);
    if (h.entryDate < today && ma10Price > 0 && price < ma10Price) {
      triggers.push({ kind: 'ma10Break', label: '跌破十日線', level: r2(ma10Price) });
    }
    if (!triggers.length) continue;
    const primary = triggers[0];
    const amount = price * h.shares;
    const f = fee(amount);
    const dayTrade = h.entryDate === today;
    const tax = sellTax(amount, dayTrade);
    const proceeds = amount - f - tax;
    const pnl = proceeds - h.avgCost * h.shares;
    p.cash += proceeds;
    p.holdings = p.holdings.filter(x => x.code !== h.code);
    soldToday.add(h.code);
    const trade = {
      date: today, time: nowHm, code: h.code, name: h.name, side: 'SELL',
      shares: h.shares, price, fee: f, tax, pnl, cancelled: false,
      rule: h.rule || PENGUIN_RULE_VERSION, legacyRule: !!h.legacyRule,
      exitKind: primary.kind, exitLabel: primary.label, triggers,
      triggerLevel: primary.level,
      slippagePct: primary.level > 0 ? r3((price / primary.level - 1) * 100) : null,
      postEntryHigh: h.trailHigh != null ? h.trailHigh : null,
      trailingLevel: trail, entryDate: h.entryDate,
      reason: primary.label + ' @' + price + (dayTrade ? '（當沖）' : ''),
    };
    p.trades.push(trade);
    actions.push(trade);
  }

  // --- daily loss brake (realized today + unrealized, vs assets) ---
  const realizedToday = p.trades.filter(t => t.date === today && t.side === 'SELL' && t.pnl != null)
    .reduce((s, t) => s + t.pnl, 0);
  const unrealized = p.holdings.reduce((s, h) => {
    const pr = priceOf(h.code);
    return s + ((pr != null ? pr : h.avgCost) - h.avgCost) * h.shares;
  }, 0);
  const assets = assetsNow();
  const brake = assets > 0 && (realizedToday + unrealized) / assets * 100 <= DAILY_BRAKE_PCT;
  if (brake) skipped.push({ code: null, reason: 'daily-brake' });

  // --- buys: heavy-eligible breakout + line check, first-triggered first ---
  const boughtToday = new Set(p.trades.filter(t => t.date === today && t.side === 'BUY' && !t.cancelled).map(t => t.code));
  let buysToday = boughtToday.size;
  const seenKeys = new Set(p.trades.filter(t => t.idempotencyKey).map(t => t.idempotencyKey));
  const seenCode = new Set();
  if (!brake) {
    for (const hvy of extractHeavy(feed, { techOnly: true, requireStreak: true })) { // penguin tech-only (LINE lifted 2026-12-28, penguin not)
      if (seenCode.has(hvy.code)) continue; // earliest trigger per stock wins
      seenCode.add(hvy.code);
      const code = hvy.code;
      const skip = reason => skipped.push({ code, reason });
      if (p.holdings.some(h => h.code === code)) { skip('already-held'); continue; }
      if (boughtToday.has(code)) { skip('bought-today'); continue; }
      if (soldToday.has(code)) { skip('sold-today-no-rebuy'); continue; }
      if (buysToday >= MAX_BUYS_PER_DAY) { skip('daily-buy-cap'); continue; }
      if (p.holdings.length >= MAX_HOLDINGS) { skip('max-holdings'); continue; }
      const age = nowSec - hvy.triggerEpoch;
      if (age < 0) { skip('trigger-in-future'); continue; }
      if (age > FRESH_WINDOW_SEC) { skip('stale'); continue; }
      const signalId = hvy.id || (code + '|' + hvy.time + '|' + hvy.price);
      const key = today + '|' + code + '|' + signalId;
      if (seenKeys.has(key)) { skip('idempotent-duplicate'); continue; }
      const e = entryOf(code), c = cand[code];
      const price = priceOf(code);
      if (price == null) { skip('price-missing'); continue; }
      const prevClose = c && c.prevClose > 0 ? c.prevClose : (e ? e.prevClose : null);
      if (isLimitUp(price, prevClose, c ? c.limitUp : null)) { skip('limit-up'); continue; }
      const lc = lineCheck({ signalPrice: hvy.price, price, entry: e, candidate: c });
      if (!lc.ok) { skip('line-check:' + lc.fails.join('+')); continue; }
      const budget = assetsNow() / MAX_HOLDINGS;
      const shares = sharesForBudget(price, budget, p.cash);
      if (shares < 1) { skip('insufficient-cash'); continue; }
      const amount = price * shares;
      const f = fee(amount);
      p.cash -= amount + f;
      const avgCost = (amount + f) / shares;
      const holding = {
        code, name: hvy.name, shares, avgCost, entryDate: today, entryTime: nowHm,
        entryEpochSec: nowSec, entryScore: lc.score != null ? lc.score : 0,
        rule: PENGUIN_RULE_VERSION, legacyRule: false,
        signalId, signalTime: hvy.time, signalPrice: hvy.price,
        triggerEpochSec: hvy.triggerEpoch, slippagePct: lc.slippagePct,
        lineCheck: lc.checks, score: lc.score, rr: lc.rr,
        heavyVolRatio: hvy.heavyVolRatio, gapPct: r3(hvy.gapPct),
        trailHigh: price, trailSinceEpochSec: nowSec, exitWatchSinceEpochSec: nowSec,
        entryReason: '突破買 ' + hvy.time + ' @' + hvy.price + '・成交 ' + price +
          '・滑價 ' + (lc.slippagePct >= 0 ? '+' : '') + lc.slippagePct + '%・線型OK',
      };
      p.holdings.push(holding);
      const trade = {
        date: today, time: nowHm, code, name: hvy.name, side: 'BUY',
        shares, price, fee: f, tax: 0, pnl: null, cancelled: false,
        rule: PENGUIN_RULE_VERSION, idempotencyKey: key,
        signalId, signalTime: hvy.time, signalPrice: hvy.price,
        triggerEpochSec: hvy.triggerEpoch, slippagePct: lc.slippagePct,
        lineCheck: lc.checks, score: lc.score, rr: lc.rr,
        heavyVolRatio: hvy.heavyVolRatio, gapPct: r3(hvy.gapPct),
        reason: holding.entryReason,
      };
      p.trades.push(trade);
      actions.push(trade);
      boughtToday.add(code);
      seenKeys.add(key);
      buysToday++;
    }
  }
  p.lastDecisionDate = today;
  return { penguin: p, actions, skipped, brake, realizedToday, unrealized, assets: assetsNow() };
}

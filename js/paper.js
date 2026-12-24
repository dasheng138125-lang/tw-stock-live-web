// Faithful JS port of PaperTrade.kt PaperEngine (v1.5.6.37 rules: 老王 exits + R:R gate)
// + PaperTech + candidate building (PaperCache.candidateFromBars) + Trend states.
// Web adaptation: state lives in localStorage; scans run only while the page is
// open (5-min timer); missed slots are recorded 未執行 and never backfilled.
(function (global) {
  'use strict';
  const fmtPrice = v => v == null ? '--' : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const f1 = v => v.toFixed(1), f2 = v => v.toFixed(2);
  const sf1 = v => (v >= 0 ? '+' : '') + v.toFixed(1);

  // ---- Trend (TrendState.kt) ----
  function trendRawStates(bars) {
    if (!bars.length) return [];
    const closes = bars.map(b => b.close);
    const ma20 = global.Indicators.sma(closes, 20);
    const hist = global.Indicators.macd(closes).hist;
    const out = [];
    for (let i = 0; i < bars.length; i++) {
      const ma = ma20[i], maPrev = i > 0 ? ma20[i - 1] : null, h = hist[i];
      if (ma == null || maPrev == null || h == null) out.push('SIDE');
      else if (bars[i].close > ma && ma > maPrev && h >= 0) out.push('BULL');
      else if (bars[i].close < ma && ma < maPrev && h <= 0) out.push('BEAR');
      else out.push('SIDE');
    }
    return out;
  }
  function trendConfirm(raw) {
    const out = [];
    let state = 'SIDE', pending = null, pendingCount = 0;
    for (const r of raw) {
      if (r === state) { pending = null; pendingCount = 0; }
      else {
        if (pending === r) pendingCount++; else { pending = r; pendingCount = 1; }
        if (pendingCount >= 2) { state = r; pending = null; pendingCount = 0; }
      }
      out.push(state);
    }
    return out;
  }
  function trendCurrent(bars) {
    const conf = trendConfirm(trendRawStates(bars));
    return conf.length ? conf[conf.length - 1] : 'SIDE';
  }

  // ---- PaperTech ----
  const TECH_GROUPS = new Set(['電子上游', '電子中游', '電子下游']);
  const TECH_INDUSTRIES = new Set(['數位雲端']);
  function isTechSector(industry, group) { return TECH_GROUPS.has(group) || TECH_INDUSTRIES.has(industry); }
  function techIndex(sectorDefs) {
    const out = {};
    for (const def of sectorDefs) {
      const info = { industry: def.name, isTech: isTechSector(def.name, def.group) };
      for (const s of def.stocks) if (s.code) out[s.code] = info;
    }
    return out;
  }
  function techTag(sector, isTech) {
    return isTech ? '科技股・' + (sector || '電子') : '非科技股・高分例外';
  }

  // ---- PaperEngine ----
  const E = {
    START_CASH: 1500000.0, MAX_HOLDINGS: 5, MAX_TRADES_PER_DAY: 10,
    BUY_SCORE_MIN: 54, BUY_SCORE_MAX: 67,
    MA20_DIST_MIN: -3.0, MA20_DIST_MAX: 4.0,
    RSI_MIN: 45.0, RSI_MAX: 65.0,
    MAX_INTRADAY_CHASE_PCT: 4.0, MIN_VOL_RATIO: 0.85,
    INTRADAY_WEAK_PCT: -0.5, SELL_SCORE: 40, STOP_LOSS_PCT: -6.0,
    TRAIL_BIAS_PCT: 18.0, TRAIL_VOL_RATIO_MAX: 0.8, BLOWOFF_VOL_RATIO: 2.5,
    QUALITY_SCORE_MIN: 50, QUALITY_SCORE_MAX: 70,
    QUALITY_MA10_MIN: -2.0, QUALITY_MA10_MAX: 6.0,
    FEE_RATE: 0.001425, FEE_MIN: 20.0, TAX_RATE: 0.003, DAY_TRADE_TAX_RATE: 0.0015,
    PRICE_CAP: 1000.0, SLOT_PRICE_LIMIT: 300.0,
    NON_TECH_MIN_SCORE: 61, TECH_MIN_CANDIDATES: 2
  };
  E.fee = amount => Math.max(E.FEE_MIN, amount * E.FEE_RATE);
  E.sellTax = (amount, dayTrade) => amount * (dayTrade ? E.DAY_TRADE_TAX_RATE : E.TAX_RATE);
  E.tickSize = price => price < 10 ? 0.01 : price < 50 ? 0.05 : price < 100 ? 0.1 : price < 500 ? 0.5 : price < 1000 ? 1.0 : 5.0;
  E.limitUpPrice = prevClose => {
    if (prevClose <= 0) return 0.0;
    const raw = prevClose * 1.10;
    const tick = E.tickSize(raw);
    const floored = Math.floor((raw + 1e-9) / tick) * tick;
    return Math.round(floored * 100.0) / 100.0;
  };
  E.isLimitUp = c => {
    let limit;
    if (c.limitUp > 0) limit = c.limitUp;
    else if (c.prevClose > 0) limit = E.limitUpPrice(c.prevClose);
    else return false;
    return c.price > 0 && c.price >= limit - 1e-6;
  };
  E.momentumTurning = c => (c.macdHist != null && c.prevMacdHist != null && c.macdHist > c.prevMacdHist) ||
    c.kdCross === '黃金交叉' || c.macdCross === '黃金交叉';
  E.momentumLabel = c => c.kdCross === '黃金交叉' ? 'KD黃金交叉' : c.macdCross === '黃金交叉' ? 'MACD黃金交叉' : 'MACD轉強';

  // Tick-floored (APK v1.5.6.42 audit J2), same as PaperTrade.riskRewardStop/Target.
  E.riskRewardStop = c => {
    const raw = (c.ma10Price != null && c.ma10Price > 0) ? c.ma10Price
      : (c.ma10DistPct != null && c.ma10DistPct > -100.0 && c.price > 0) ? c.price / (1.0 + c.ma10DistPct / 100.0) : null;
    return raw == null ? null : global.TickSize.floor(raw);
  };
  E.riskRewardTarget = c => {
    const raw = (c.rrTargetPrice != null && c.rrTargetPrice > c.price) ? c.rrTargetPrice
      : (c.alertTargetPrice != null && c.alertTargetPrice > c.price) ? c.alertTargetPrice
      : c.price > 0 ? c.price * 1.15 : null;
    return raw == null ? null : global.TickSize.floor(raw);
  };
  E.riskRewardRatio = c => global.RiskReward.ratio(c.price, E.riskRewardStop(c), E.riskRewardTarget(c));
  E.riskRewardOk = c => global.RiskReward.passes(E.riskRewardRatio(c));
  E.riskRewardEntry = c => global.RiskReward.entryFor2To1(E.riskRewardStop(c), E.riskRewardTarget(c));
  E.riskRewardReason = c => {
    const rr = E.riskRewardRatio(c), entry = E.riskRewardEntry(c);
    return rr == null ? '風險報酬比資料不足（十日線不明），不進場'
      : '不進場（風險報酬比不足）：風險報酬比約 ' + global.RiskReward.format(rr) +
        (entry != null ? '，等回檔至約 ' + fmtPrice(entry) + ' 以下再評估' : '');
  };

  E.qualityDailyQualifies = c => {
    if (c.price <= 0 || c.price > E.PRICE_CAP) return false;
    if (E.isLimitUp(c)) return false;
    if (c.trend === 'BEAR') return false;
    if (c.chipsTier !== 'STRONG') return false;
    if (c.verdictPattern !== '站回轉強（卡位）' && c.verdictPattern !== '強勢啟動') return false;
    if (c.score < E.QUALITY_SCORE_MIN || c.score > E.QUALITY_SCORE_MAX) return false;
    const d10 = c.ma10DistPct;
    if (d10 == null || d10 < E.QUALITY_MA10_MIN || d10 > E.QUALITY_MA10_MAX) return false;
    return true;
  };
  E.ma10Broken = c => c.ma10DistPct != null && c.ma10DistPct < 0.0;
  E.blowoffDown = c => c.volRatioToday != null && c.volRatioToday >= E.BLOWOFF_VOL_RATIO &&
    c.changePctToday != null && c.changePctToday < 0.0;
  E.trailDivergence = c => c.ma10DistPct != null && c.ma10DistPct > E.TRAIL_BIAS_PCT &&
    c.changePctToday != null && c.changePctToday > 0.0 &&
    c.volRatioToday != null && c.volRatioToday < E.TRAIL_VOL_RATIO_MAX;

  E.dailyQualifies = c => {
    if (c.price <= 0 || c.price > E.PRICE_CAP) return false;
    if (E.isLimitUp(c)) return false;
    if (c.trend === 'BEAR') return false;
    if (c.score < E.BUY_SCORE_MIN || c.score > E.BUY_SCORE_MAX) return false;
    const dist = c.ma20DistPct;
    if (dist == null || dist < E.MA20_DIST_MIN || dist > E.MA20_DIST_MAX) return false;
    if (!E.momentumTurning(c)) return false;
    if (c.rsi14 != null && (c.rsi14 < E.RSI_MIN || c.rsi14 > E.RSI_MAX)) return false;
    if (c.changePctToday != null && c.changePctToday > E.MAX_INTRADAY_CHASE_PCT) return false;
    if (c.volRatio5v20 != null && c.volRatio5v20 < E.MIN_VOL_RATIO) return false;
    return true;
  };

  E.chaseReason = c => {
    if (E.isLimitUp(c)) return '漲停不追（漲停鎖住根本買不到）';
    if (c.price > E.PRICE_CAP) return '超過 1,000 上限（高價股不買）';
    if ((E.dailyQualifies(c) || E.qualityDailyQualifies(c)) && !E.riskRewardOk(c)) return E.riskRewardReason(c);
    if (E.qualityDailyQualifies(c)) return null;
    if (c.score > E.BUY_SCORE_MAX) return '評分 ' + c.score + ' 已過熱，等回檔';
    const dist = c.ma20DistPct;
    if (dist != null && dist > E.MA20_DIST_MAX) return '高出月線 ' + f1(dist) + '% 不追高';
    if (c.changePctToday != null && c.changePctToday > E.MAX_INTRADAY_CHASE_PCT) return '當天已漲 ' + f1(c.changePctToday) + '% 不追';
    if (c.rsi14 != null && c.rsi14 > E.RSI_MAX) return 'RSI ' + Math.round(c.rsi14) + ' 過熱';
    if (dist != null && dist < E.MA20_DIST_MIN) return '距月線太遠還沒轉強（低於月線 ' + f1(-dist) + '%）';
    if (c.score < E.BUY_SCORE_MIN) return '評分 ' + c.score + ' 還沒轉強（卡位需 54–67）';
    if (c.trend === 'BEAR') return '趨勢空方，不卡位';
    if (dist == null) return '月線資料不足，位置不明';
    if (!E.momentumTurning(c)) return 'MACD/KD 還沒轉強';
    if (c.rsi14 != null && c.rsi14 < E.RSI_MIN) return 'RSI ' + Math.round(c.rsi14) + ' 偏弱，還沒轉強';
    if (c.volRatio5v20 != null && c.volRatio5v20 < E.MIN_VOL_RATIO) return '量能萎縮（5日量低於20日量 85%）';
    return null;
  };

  E.intradayStrengthening = c => {
    if (!c.intradayReady) return false;
    const vd = c.vwapDistPct;
    if (vd == null || vd <= 0.0) return false;
    const slope = c.vwapSlope30;
    if (slope == null || slope < 0.0) return false;
    const breakout = c.openingRangeHigh != null && c.price >= c.openingRangeHigh;
    return c.higherLows || breakout;
  };
  E.intradayLabel = c => (c.openingRangeHigh != null && c.price >= c.openingRangeHigh) ? '盤中轉強（突破開盤區間）' : '盤中轉強（站上均價線）';
  E.intradayWeakening = c => {
    if (!c.intradayReady) return false;
    const vd = c.vwapDistPct;
    if (vd == null) return false;
    return vd < E.INTRADAY_WEAK_PCT && c.intradayLowBreak;
  };

  E.lotsFor = (price, slotBudget, cash) => {
    if (price <= 0 || price > E.PRICE_CAP) return 0;
    let lots = price <= E.SLOT_PRICE_LIMIT ? Math.floor(slotBudget / (price * 1000.0)) : 1;
    while (lots >= 1 && price * lots * 1000.0 + E.fee(price * lots * 1000.0) > cash) lots--;
    return Math.max(0, lots);
  };

  E.shiftDate = (iso, days) => {
    const p = iso.split('-').map(Number);
    const d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    d.setUTCDate(d.getUTCDate() + days);
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  };
  E.lastFridayOnOrBefore = (todayIso, dayOfWeek) => {
    const back = { 6: 0, 7: 1, 1: 2, 2: 3, 3: 4, 4: 5 }[dayOfWeek] ?? 6;
    return E.shiftDate(todayIso, -back);
  };
  E.settlementDue = (todayIso, dayOfWeek, nowMinutesTaipei, lastSettlementFriday) => {
    const friday = E.lastFridayOnOrBefore(todayIso, dayOfWeek);
    if (friday === todayIso && nowMinutesTaipei < 14 * 60) return null;
    if (lastSettlementFriday >= friday) return null;
    return friday;
  };

  E.holdingPnlPct = (h, price) => h.avgCost > 0 ? (price / h.avgCost - 1.0) * 100.0 : 0.0;
  E.holdingsValue = (holdings, prices) => holdings.reduce((a, h) => a + (prices[h.code] ?? h.avgCost) * h.shares, 0);
  E.totalAssets = (state, prices) => state.cash + E.holdingsValue(state.holdings, prices);
  E.tradesDoneToday = (state, todayIso) => state.trades.filter(t => t.date === todayIso && !t.cancelled && (t.side === 'BUY' || t.side === 'SELL')).length;
  E.tradeBudget = (state, todayIso) => Math.max(0, E.MAX_TRADES_PER_DAY - E.tradesDoneToday(state, todayIso));

  // opts.techOnly8 (server penguin, user 2026-12-22 07:18 「企鵝一樣改成
  // 都是買科技股」): buys restricted to the official 電子八大類 via
  // c.industry (data/industry_map.json, PositionAlerts.TECH8) — the
  // 非科技股・高分例外 lane and the quality-lane tech bypass are both
  // disabled, missing-industry codes never buy. Default off: web local
  // penguin and APK behavior unchanged. Sells/exits unaffected.
  E.decide = (state, candidates, todayIso, requireIntraday, opts) => {
    requireIntraday = requireIntraday !== false;
    const techOnly8 = !!(opts && opts.techOnly8);
    const budget = E.tradeBudget(state, todayIso);
    if (budget <= 0) return [];
    const actions = [];
    let cash = state.cash;
    const held = new Map(state.holdings.map(h => [h.code, h]));
    const soldThisScan = new Set();
    for (const h of state.holdings) {
      if (actions.length >= budget) break;
      const c = candidates[h.code];
      if (!c) continue;
      const pnlPct = E.holdingPnlPct(h, c.price);
      const stopLoss = pnlPct <= E.STOP_LOSS_PCT;
      const ma10Break = E.ma10Broken(c);
      const blowoff = E.blowoffDown(c);
      const trailExit = E.trailDivergence(c);
      const intradayExit = h.entryDate === todayIso && E.intradayWeakening(c);
      let baseReason = null;
      if (stopLoss) baseReason = '停損出場：虧損 ' + f1(pnlPct) + '% 觸及 -6% 停損線';
      else if (ma10Break) baseReason = '跌破十日線出場（老王一條線）：現價 ' + f2(c.price) + ' 低於十日線 ' + (c.ma10Price != null ? f2(c.ma10Price) : '--');
      else if (blowoff) baseReason = '爆量下殺出場：量比 ' + f1(c.volRatioToday ?? 0.0) + '，當天轉跌';
      else if (trailExit) baseReason = '漲多量縮，獲利了結：距十日線 +' + f1(c.ma10DistPct ?? 0.0) + '%，量價背離（量比 ' + f2(c.volRatioToday ?? 0.0) + '）';
      else if (intradayExit) baseReason = '盤中轉弱（跌破均價線），當沖出場';
      else if (c.score < E.SELL_SCORE) baseReason = '評分降到 ' + c.score + '（低於 40），先賣出避險';
      else if (c.trend === 'BEAR') baseReason = '趨勢轉為空方趨勢，先賣出避險';
      if (!baseReason) continue;
      const dayTrade = h.entryDate === todayIso;
      const reason = dayTrade ? baseReason + '（當沖）' : baseReason;
      const amount = c.price * h.shares;
      cash += amount - E.fee(amount) - E.sellTax(amount, dayTrade);
      held.delete(h.code);
      soldThisScan.add(h.code);
      actions.push({ side: 'SELL', code: h.code, name: h.name, shares: h.shares, price: c.price, reason });
    }
    const qualifying = Object.values(candidates)
      .filter(c => !held.has(c.code) && !soldThisScan.has(c.code))
      .filter(c => E.dailyQualifies(c) || E.qualityDailyQualifies(c))
      .filter(c => E.riskRewardOk(c))
      .filter(c => !requireIntraday || E.intradayStrengthening(c));
    const techQualifying = qualifying.filter(c => c.isTech).length;
    const buyable = qualifying
      .filter(c => techOnly8 ? Alerts.isTech8(c)
        : (E.qualityDailyQualifies(c) || c.isTech || (techQualifying < E.TECH_MIN_CANDIDATES && c.score >= E.NON_TECH_MIN_SCORE)))
      .sort((a, b) => {
        const qa = E.qualityDailyQualifies(a), qb = E.qualityDailyQualifies(b);
        if (qa !== qb) return qa ? -1 : 1;
        if (a.isTech !== b.isTech) return a.isTech ? -1 : 1;
        const da = qa ? (a.ma10DistPct ?? Infinity) : (a.ma20DistPct ?? Infinity);
        const db = qb ? (b.ma10DistPct ?? Infinity) : (b.ma20DistPct ?? Infinity);
        if (da !== db) return da - db;
        const va = (a.vwapDistPct != null && a.vwapDistPct >= 0.3 && a.vwapDistPct <= 2.0) ? 0 : 1;
        const vb = (b.vwapDistPct != null && b.vwapDistPct >= 0.3 && b.vwapDistPct <= 2.0) ? 0 : 1;
        if (va !== vb) return va - vb;
        if (a.score !== b.score) return b.score - a.score;
        return a.code < b.code ? -1 : 1;
      });
    for (const c of buyable) {
      if (actions.length >= budget) break;
      const slots = E.MAX_HOLDINGS - held.size;
      if (slots <= 0) break;
      let assetsNow = cash;
      for (const h of held.values()) assetsNow += ((candidates[h.code] ? candidates[h.code].price : h.avgCost)) * h.shares;
      const slotBudget = assetsNow / E.MAX_HOLDINGS;
      const lots = E.lotsFor(c.price, slotBudget, cash);
      if (lots < 1) continue;
      const shares = lots * 1000;
      const amount = c.price * shares;
      cash -= amount + E.fee(amount);
      const sizeNote = c.price > E.SLOT_PRICE_LIMIT ? '・高價股買 1 張' : '';
      const sectorTag = techOnly8
        ? '・科技股・' + (c.industry || c.sector || '電子')
        : '・' + techTag(c.sector, c.isTech);
      const distText = c.ma20DistPct != null ? sf1(c.ma20DistPct) : '?';
      const intradayNote = requireIntraday ? '・' + E.intradayLabel(c) : '・等盤中轉強（站上均價線）才進場';
      held.set(c.code, { code: c.code, name: c.name, shares, avgCost: c.price, entryDate: todayIso, entryScore: c.score, entryReason: '' });
      const rr = E.riskRewardRatio(c);
      const rrNote = rr != null ? '・風險報酬比 ' + global.RiskReward.format(rr) : '';
      let buyReason;
      if (E.qualityDailyQualifies(c)) {
        const d10Text = c.ma10DistPct != null ? sf1(c.ma10DistPct) : '?';
        buyReason = '優質股搶先卡位（法人認養）：' + (c.chipsPhrase || '法人認養') + '・' + c.verdictPattern + '・距十日線 ' + d10Text + '%・評分 ' + c.score + rrNote + intradayNote + sizeNote + sectorTag;
      } else {
        buyReason = '卡位買進：整理轉強・距月線 ' + distText + '%・' + E.momentumLabel(c) + '・評分 ' + c.score + rrNote + intradayNote + sizeNote + sectorTag;
      }
      actions.push({ side: 'BUY', code: c.code, name: c.name, shares, price: c.price, reason: buyReason });
    }
    return actions;
  };

  E.applyActions = (state, actions, todayIso, timeHhMm, scores) => {
    let cash = state.cash;
    const held = new Map(state.holdings.map(h => [h.code, h]));
    const newTrades = state.trades.slice();
    for (const a of actions) {
      const amount = a.price * a.shares;
      const f = E.fee(amount);
      if (a.side === 'BUY') {
        cash -= amount + f;
        const avgCost = (amount + f) / a.shares;
        held.set(a.code, { code: a.code, name: a.name, shares: a.shares, avgCost, entryDate: todayIso, entryScore: scores[a.code] || 0, entryReason: a.reason });
        newTrades.push({ date: todayIso, time: timeHhMm, code: a.code, name: a.name, side: 'BUY', shares: a.shares, price: a.price, fee: f, tax: 0.0, reason: a.reason, pnl: null, cancelled: false });
      } else {
        const h = held.get(a.code);
        if (!h) continue;
        held.delete(a.code);
        const tax = E.sellTax(amount, h.entryDate === todayIso);
        const proceeds = amount - f - tax;
        cash += proceeds;
        const pnl = proceeds - h.avgCost * h.shares;
        newTrades.push({ date: todayIso, time: timeHhMm, code: a.code, name: a.name, side: 'SELL', shares: a.shares, price: a.price, fee: f, tax, reason: a.reason, pnl, cancelled: false });
      }
    }
    return Object.assign({}, state, { cash, holdings: [...held.values()], trades: newTrades,
      lastDecisionDate: todayIso, startedDate: state.startedDate || todayIso });
  };

  E.commentary = (weekPnlPct, cumPnlPct, tradeCount) => {
    const base = tradeCount === 0 ? '這週沒有出手，企鵝在旁邊看戲，現金抱好抱滿。'
      : weekPnlPct >= 3.0 ? '這週手氣不錯！企鵝挑的股票有跟上漲勢，繼續保持紀律。'
      : weekPnlPct >= 0.5 ? '小賺一點，企鵝表示：穩穩來，不貪心。'
      : weekPnlPct > -0.5 ? '這週幾乎打平，企鵝說：沒賠就是賺，等待下一個機會。'
      : weekPnlPct > -3.0 ? '小賠一點，企鵝檢討中：下週挑股會更嚴格。'
      : '這週被市場教訓了，企鵝先縮手，停損紀律有守住，下週再戰。';
    const cum = cumPnlPct >= 0 ? '累計目前是正的，離目標又近一步。' : '累計還在水面下，企鵝會慢慢把虧損賺回來。';
    return base + ' ' + cum;
  };

  E.settle = (state, fridayIso, prices) => {
    const hv = E.holdingsValue(state.holdings, prices);
    const total = state.cash + hv;
    const weekPnl = total - state.weekStartAssets;
    const weekPct = state.weekStartAssets > 0 ? weekPnl / state.weekStartAssets * 100.0 : 0.0;
    const cumPnl = total - E.START_CASH;
    const cumPct = cumPnl / E.START_CASH * 100.0;
    const monday = E.shiftDate(fridayIso, -4);
    const weekTrades = state.trades.filter(t => t.date >= monday && t.date <= fridayIso);
    const sells = weekTrades.filter(t => t.side === 'SELL' && t.pnl != null);
    const winRate = sells.length ? sells.filter(t => t.pnl > 0).length * 100.0 / sells.length : null;
    const labelOf = (code, name, pct) => name + '（' + code + '）' + (pct >= 0 ? '+' : '') + f1(pct) + '%';
    const holdingPcts = state.holdings.map(h => [h, E.holdingPnlPct(h, prices[h.code] ?? h.avgCost)]);
    let best = null, worst = null;
    for (const hp of holdingPcts) {
      if (!best || hp[1] > best[1]) best = hp;
      if (!worst || hp[1] < worst[1]) worst = hp;
    }
    return { fridayDate: fridayIso, totalAssets: total, cash: state.cash, holdingsValue: hv,
      weekPnl, weekPnlPct: weekPct, cumPnl, cumPnlPct: cumPct, tradeCount: weekTrades.length,
      bestLabel: best ? labelOf(best[0].code, best[0].name, best[1]) : '本週無持股',
      worstLabel: worst ? labelOf(worst[0].code, worst[0].name, worst[1]) : '本週無持股',
      winRatePct: winRate, commentary: E.commentary(weekPct, cumPct, weekTrades.length) };
  };

  E.applySettlement = (state, report) => Object.assign({}, state, {
    weeklyReports: state.weeklyReports.concat([report]),
    lastSettlementFriday: report.fridayDate, weekStartAssets: report.totalAssets });

  // ---- candidate building (PaperCache.candidateFromBars) ----
  function candidateFromBars(code, name, price, bars, quote, sectorInfo, chipsAssess, chipsSeries) {
    if (bars.length < 30) return null;
    // Paced live-bar volume for scoring (APK PaperCache uses withLiveBarPaced).
    const withLive = global.LiveJudge.withLiveBarPaced(bars, quote);
    const ind = global.Indicators.compute(withLive);
    const score = global.BullBear.score(withLive, ind, chipsAssess || null);
    const trend = trendCurrent(withLive);
    const aboveMa20 = ind.ma20 != null && ind.ma20 > 0 && price > ind.ma20;
    let prevClose = (quote && quote.prevClose > 0) ? quote.prevClose : 0;
    if (!prevClose && withLive.length >= 2) prevClose = withLive[withLive.length - 2].close > 0 ? withLive[withLive.length - 2].close : 0;
    const ma20DistPct = (ind.ma20 != null && ind.ma20 > 0) ? (price / ind.ma20 - 1.0) * 100.0 : null;
    const changePctToday = prevClose > 0 ? (price / prevClose - 1.0) * 100.0 : null;
    const volBars = withLive.filter(b => !b.isLive);
    let volRatio5v20 = null;
    if (volBars.length >= 20) {
      const avg5 = volBars.slice(-5).reduce((a, b) => a + b.volumeShares, 0) / 5.0;
      const avg20 = volBars.slice(-20).reduce((a, b) => a + b.volumeShares, 0) / 20.0;
      volRatio5v20 = avg20 > 0 ? avg5 / avg20 : null;
    }
    let volRatioToday = null;
    if (withLive.length >= 21) {
      const prior = withLive.slice(0, -1).slice(-20);
      const avg = prior.reduce((a, b) => a + b.volumeShares, 0) / prior.length;
      volRatioToday = avg > 0 ? withLive[withLive.length - 1].volumeShares / avg : null;
    }
    let verdict = null;
    try { verdict = global.PatternVerdict.analyze(withLive, ind, score, chipsSeries || null, false, false); } catch (e) { verdict = null; }
    const advice = verdict ? verdict.priceAdvice : null;
    const rrPrior = withLive.slice(0, -1).slice(-20);
    const rrPriorHigh = rrPrior.length ? Math.max(...rrPrior.map(b => b.high)) : null;
    const rrCands = [];
    if (rrPriorHigh != null && rrPriorHigh > price) rrCands.push([rrPriorHigh, '前高']);
    if (ind.ma60 != null && ind.ma60 > price) rrCands.push([ind.ma60, '季線壓力']);
    const rrNear = rrCands.length ? rrCands.reduce((a, b) => b[0] < a[0] ? b : a) : null;
    const rrNearDist = rrNear ? (rrNear[0] / price - 1.0) * 100.0 : null;
    let rrTargetPrice, rrTargetKind;
    if (rrNear && rrNearDist != null && rrNearDist <= 20.0) { rrTargetPrice = rrNear[0]; rrTargetKind = rrNear[1]; }
    else { rrTargetPrice = price * 1.15; rrTargetKind = '+15%'; }
    // R:R inputs floored to tradable ticks (APK v1.5.6.42 audit J2).
    const rrStop = (ind.ma10 != null && ind.ma10 > 0) ? global.TickSize.floor(ind.ma10) : null;
    const rrTargetFloored = global.TickSize.floor(rrTargetPrice);
    const rrRatio = global.RiskReward.ratio(price, rrStop, rrTargetFloored);
    const rrEntryRaw = global.RiskReward.entryFor2To1(rrStop, rrTargetFloored);
    const rrEntry = rrEntryRaw == null ? null : global.TickSize.floor(rrEntryRaw);
    return {
      code, name, price, score: score.total, trend, priceAboveMa20: aboveMa20,
      sector: sectorInfo ? sectorInfo.industry : '', isTech: sectorInfo ? sectorInfo.isTech : false,
      prevClose, limitUp: (quote && quote.limitUp > 0) ? quote.limitUp : 0,
      ma20DistPct, rsi14: ind.rsi14, macdHist: ind.macdHist, prevMacdHist: ind.prevHist,
      kdCross: ind.kdCross, macdCross: ind.macdCross, changePctToday, volRatio5v20,
      intradayReady: false, vwapDistPct: null, vwapSlope30: null, openingRangeHigh: null,
      higherLows: false, intradayLowBreak: false,
      verdictPattern: verdict && verdict.sufficient ? verdict.pattern : '',
      adviceCategory: advice ? advice.category : '',
      ma10DistPct: (ind.ma10 != null && ind.ma10 > 0) ? (price / ind.ma10 - 1.0) * 100.0 : null,
      alertStopPrice: advice ? advice.stopPrice : null,
      alertTargetPrice: advice ? (advice.targetPrice ?? null) : null,
      alertTargetKind: advice ? (advice.targetKind ?? advice.riskRewardTargetKind) : null,
      chipsTier: chipsAssess ? chipsAssess.tier : '',
      chipsPhrase: chipsAssess ? chipsAssess.phrase : '',
      ma10Price: (ind.ma10 != null && ind.ma10 > 0) ? ind.ma10 : null,
      volRatioToday,
      adviceRiskRewardRatio: advice ? advice.riskRewardRatio : null,
      rrTargetPrice, rrTargetKind, riskRewardRatio: rrRatio, rrEntryPrice: rrEntry,
      _ind: ind, _score: score, _verdict: verdict
    };
  }

  function attachIntraday(candidate, signal) {
    return Object.assign({}, candidate, { intradayReady: signal.ready, vwapDistPct: signal.vwapDistPct,
      vwapSlope30: signal.vwapSlope30, openingRangeHigh: signal.openingRangeHigh,
      higherLows: signal.higherLows, intradayLowBreak: signal.intradayLowBreak });
  }

  // ---- scan slots (PaperScan) ----
  const SLOTS_MIN = [];
  for (let m = 9 * 60 + 30; m <= 13 * 60; m += 5) SLOTS_MIN.push(m);
  const TRADE_START_MIN = 9 * 60 + 25, TRADE_END_MIN = 13 * 60 + 35;
  function slotLabel(min) { return String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0'); }
  function slotDeadline(min) { return min + 4; } // slot + 4 min window (Job backup deadline)
  function inTradeWindow(mins) { return mins >= TRADE_START_MIN && mins <= TRADE_END_MIN; }

  // ---- 卡位提醒 scan slots (AlertScan, v1.5.6.50) ----
  // Alert scans start 09:15: three early alert-only slots
  // (09:15/09:20/09:25, never trade), then shared slots to
  // 13:30 (user 2026-12-24 「掃描到13:30」; was 13:00/46).
  // 52 slots total, bookkeeping separate from the local
  // penguin's 43. Extension applies from 2026-12-28 (12/25
  // market closed, 12/26-27 weekend): earlier dates keep the
  // 46-slot grid so today/holiday never gain false 未執行
  // and nothing is backfilled. Missed slots are 未執行，
  // never backfilled; epoch-suppressed slots are not marked.
  const ALERT_SLOTS_MIN = [];
  for (let m = 9 * 60 + 15; m <= 13 * 60 + 30; m += 5) ALERT_SLOTS_MIN.push(m);
  const AlertScan = {
    SLOTS_MIN: ALERT_SLOTS_MIN,
    SLOT_COUNT: 52,
    EXTENDED_FROM: '2026-12-28',
    slotsForDate(dateIso) {
      return dateIso && dateIso < this.EXTENDED_FROM
        ? this.SLOTS_MIN.filter(s => s <= 780) : this.SLOTS_MIN;
    },
    EARLY_SLOTS: [555, 560, 565],
    FIRST_SHARED_SLOT: 570,
    ALERT_START_MIN: 555,
    ALERT_END_MIN: 814,
    GRID_VERSION: 51,
    slotLabel,
    slotDeadline(min) { return min + 4; },
    inAlertWindow(mins) { return mins >= this.ALERT_START_MIN && mins <= this.ALERT_END_MIN; },
    currentSlot(nowMin) {
      if (!this.inAlertWindow(nowMin)) return null;
      let cur = null;
      for (const s of this.SLOTS_MIN) {
        if (s <= nowMin && nowMin <= this.slotDeadline(s)) cur = s;
      }
      return cur;
    },
    epochSuppressed(slotMin, epochMin) {
      return epochMin > 0 && this.slotDeadline(slotMin) < epochMin;
    },
    missedSlots(nowMin, executedSet, epochMin) {
      return this.SLOTS_MIN.filter(s =>
        nowMin > this.slotDeadline(s) && !executedSet.has(slotLabel(s)) &&
        !this.epochSuppressed(s, epochMin || 0));
    },
    nextDue(nowMin, executedSet, epochMin) {
      const slot = this.currentSlot(nowMin);
      if (slot == null || executedSet.has(slotLabel(slot))) return null;
      const missedBefore = this.missedSlots(nowMin, executedSet, epochMin)
        .filter(s => s < slot).map(slotLabel);
      return { slotMin: slot, slot: slotLabel(slot), missedBefore };
    },
    nextSlotToday(nowMin, executedSet) {
      for (const s of this.SLOTS_MIN) {
        if (s > nowMin && !executedSet.has(slotLabel(s))) return slotLabel(s);
      }
      return null;
    },
    doneCount(executedSet) {
      return this.SLOTS_MIN.filter(s => executedSet.has(slotLabel(s))).length;
    },
    statusText(executedSet, nowMin, epochMin) {
      const next = this.nextDue(nowMin, executedSet, epochMin)
        ? '下次卡位掃描 現在'
        : (this.nextSlotToday(nowMin, executedSet)
          ? '下次卡位掃描 ' + this.nextSlotToday(nowMin, executedSet)
          : '下次卡位掃描 次一交易日 09:15');
      return next + '・今日卡位已掃描 ' + this.doneCount(executedSet) + '/' + this.SLOT_COUNT +
        '・錯過 ' + this.missedSlots(nowMin, executedSet, epochMin).length + ' 次';
    }
  };

  // ---- PositionAlerts （卡位提醒） ----
  const Alerts = {
    SCORE_MIN: 54, SCORE_MAX: 67, LAUNCH_SCORE_MAX: 70,
    MA10_DIST_MIN: -3.0, MA10_DIST_MAX: 5.0, MAX_GAIN_PCT: 5.0,
    PATTERN_POSITION: '站回轉強（卡位）', PATTERN_LAUNCH: '強勢啟動',
    // 卡位提醒僅科技股 (user 2026-12-21): official TWSE/TPEx 產業別
    // 電子八大類 only. c.industry comes from data/industry_map.json;
    // a missing industry excludes the stock (counted in the UI footer),
    // never guessed. 盤中訊號通知 shares this TECH8 gate (IntradaySignals
    // .techGate in app.js scanIntradaySignals); 緊盯 notifications are
    // NOT gated. Server penguin buys joined the gate 2026-12-22
    // (E.decide opts.techOnly8); local/APK penguin buys are not gated.
    TECH8: new Set(['半導體業', '電腦及週邊設備業', '光電業', '通信網路業',
      '電子零組件業', '電子通路業', '資訊服務業', '其他電子業']),
    isTech8(c) { return c.industry != null && this.TECH8.has(c.industry); },
    industryMissing(c) { return c.industry == null; },
    dailyPrefilter(c) {
      if (c.price <= 0) return false;
      if (!this.isTech8(c)) return false;
      if (c.verdictPattern !== this.PATTERN_POSITION && c.verdictPattern !== this.PATTERN_LAUNCH) return false;
      if (c.adviceCategory !== 'POSITION' && c.adviceCategory !== 'BUY') return false;
      const rr = c.adviceRiskRewardRatio ?? global.RiskReward.ratio(c.price, c.alertStopPrice, c.alertTargetPrice);
      if (!global.RiskReward.passes(rr)) return false;
      const scoreMax = c.verdictPattern === this.PATTERN_LAUNCH ? this.LAUNCH_SCORE_MAX : this.SCORE_MAX;
      if (c.score < this.SCORE_MIN || c.score > scoreMax) return false;
      const dist = c.ma10DistPct;
      if (dist == null || dist < this.MA10_DIST_MIN || dist > this.MA10_DIST_MAX) return false;
      if (E.isLimitUp(c)) return false;
      const chg = c.changePctToday;
      if (chg == null || chg > this.MAX_GAIN_PCT) return false;
      return true;
    },
    qualifies(c) { return this.dailyPrefilter(c) && E.intradayStrengthening(c); },
    evaluate(candidates, existing, heldCodes, dateIso, slotLabelStr, timeHhMm, exOf) {
      const today = existing.filter(r => r.dateIso === dateIso);
      const byCode = new Map(today.map(r => [r.code, r]));
      const fresh = [];
      for (const c of candidates) {
        if (!this.qualifies(c)) continue;
        const prev = byCode.get(c.code);
        const isUpgrade = !!prev && prev.pattern === this.PATTERN_POSITION && c.verdictPattern === this.PATTERN_LAUNCH;
        if (prev && !isUpgrade) continue;
        const rec = { code: c.code, name: c.name || c.code, ex: exOf[c.code] || 'tse', industry: c.industry || null, dateIso,
          slotLabel: slotLabelStr, timeHhMm, priceSeen: c.price, changePct: c.changePctToday,
          score: c.score, pattern: c.verdictPattern, category: c.adviceCategory,
          stopPrice: c.alertStopPrice, targetPrice: c.alertTargetPrice, targetKind: c.alertTargetKind,
          heldByPenguin: heldCodes.has(c.code), upgraded: isUpgrade,
          riskRewardRatio: c.adviceRiskRewardRatio ?? global.RiskReward.ratio(c.price, c.alertStopPrice, c.alertTargetPrice) };
        byCode.set(c.code, rec);
        fresh.push(rec);
      }
      return [[...byCode.values()], fresh];
    }
  };

  global.Trend = { current: trendCurrent, rawStates: trendRawStates };
  global.PaperTech = { index: techIndex, tag: techTag, isTechSector };
  global.PaperEngine = E;
  global.PaperCandidate = { fromBars: candidateFromBars, attachIntraday };
  global.PaperScan = { SLOTS_MIN, TRADE_START_MIN, TRADE_END_MIN, slotLabel, slotDeadline, inTradeWindow };
  global.AlertScan = AlertScan;
  global.PositionAlerts = Alerts;
})(window);

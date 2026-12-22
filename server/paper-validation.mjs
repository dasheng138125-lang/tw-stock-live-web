// Forward paper validation （紙上驗證） for the intraday signal strategies.
// User decision 2026-12-22 07:05: 「先紙上驗證一陣子」 — paper only, NO real
// orders. Two strategies run in parallel on the same live-seen server data:
//   A = original engine signals (price×VWAP crosses etc., MA crosses off)
//   C = combined (price-cross entries confirmed by an MA5×VWAP cross
//       within 30 min; entry at the MA-confirmation bar) — the behavior
//       web v1.1.33 ships.
// Rules mirror server/backtest-ma5-vwap.mjs exactly: entry at the
// actionable bar close; exit on the first of opposite notify-eligible
// signal / −3% stop / +6% take-profit / 13:25 close; fees 0.1425%×2 +
// 0.15% day-trade tax; buy signals with verdict R:R < 1 skipped; range-
// bound （盤整洗盤） markers never enter or exit; one open position per
// stock per strategy. Universe = every stock the server signal engine
// covers (turnover Top200 pool ∪ picks ∪ penguin holdings). No tech-only
// gate (the backtest had none; tech gating applies to notifications only).
//
// Fairness: entries act only on signals that became actionable after the
// previous processed tick and within ENTRY_FRESH_SEC of now — a missed
// tick's entries are skipped and counted, never backfilled. Exits are
// standing rules evaluated on completed bars (stop/take/opposite/13:25),
// identical for A and C. Processing is idempotent per tick: re-running
// the same tick opens/closes nothing twice (seen-entry keys + per-
// position bar watermarks). State lives in state/paper-validation.json,
// fully separate from the server penguin ledger. Runs 10 trading days
// from 2026-12-22, then freezes with a final comparison vs the backtest.
import fs from 'node:fs';
import path from 'node:path';

export const PV_START_DATE = '2026-12-22';
export const PV_TOTAL_DAYS = 10;
const FEE = 0.001425, TAX = 0.0015;
const STOP_PCT = 0.03, TP_PCT = 0.06;
const ENTRY_FRESH_SEC = 600;   // entry must have become actionable ≤10 min ago
const GAP_SEC = 720;           // >12 min between in-session ticks = missed window
const FINALIZE_MIN = 810;      // 13:30 — first tick that sees the 13:25 exit bar
const PRICE_CROSS_TYPES = ['站上均價線', '跌破均價線', '回測均價線守住'];
// 2026-12-21 backtest (21 days, Top50, 976 stock-days) headline numbers.
export const BACKTEST = {
  A: { trades: 840, winRate: 0.339, avg: -0.0021, compoundedDailyEq: -0.1008, maxDDDailyEq: 0.1332, avgHoldMin: 95 },
  C: { trades: 828, winRate: 0.332, avg: -0.0014, compoundedDailyEq: -0.0933, maxDDDailyEq: 0.1269, avgHoldMin: 86 }
};

const r4 = v => v == null ? null : Math.round(v * 10000) / 10000;
const pct = (x, d = 2) => x == null ? '—' : (x * 100).toFixed(d) + '%';
function hmOf(epochSec, sessionStartEpoch) {
  const mins = 540 + Math.round((epochSec - sessionStartEpoch) / 60);
  return String(Math.floor(mins / 60)).padStart(2, '0') + ':' + String(mins % 60).padStart(2, '0');
}

// Actionable-bar conventions copied from backtest-ma5-vwap.mjs entryOf():
// C price-cross entries fill at the MA-confirmation bar; follow-through
// upgrades fill at the upgrade bar; everything else at the signal bar.
function actionableOf(m, strategy) {
  if (strategy === 'C' && m.maConfirmedEpochSec != null) {
    return { epochSec: m.maConfirmedEpochSec, price: m.maConfirmedPrice, via: 'MA確認' };
  }
  if (m.upgradedEpochSec != null) return { epochSec: m.upgradedEpochSec, price: m.upgradedPrice, via: '後續突破確認' };
  if (m.confirmedEpochSec != null) return { epochSec: m.confirmedEpochSec, price: m.maConfirmedPrice != null ? m.maConfirmedPrice : m.price, via: 'MA確認' };
  return { epochSec: m.epochSec, price: m.price, via: '訊號K棒' };
}
function entriesFor(markers, strategy, rr) {
  const out = [];
  for (const m of markers || []) {
    if (!m.buy || m.rangeBound) continue;
    if (rr != null && rr < 1) continue; // buy R:R<1 list-only gate
    if (strategy === 'C' && PRICE_CROSS_TYPES.includes(m.type) &&
        m.maConfirmedEpochSec == null && m.quality !== 'breakout-confirmed') continue;
    const e = actionableOf(m, strategy);
    out.push({ epochSec: e.epochSec, price: e.price, type: m.type, via: e.via,
      signalEpochSec: m.epochSec, signalPrice: m.price });
  }
  return out.sort((a, b) => a.epochSec - b.epochSec);
}
function exitsFor(markers, strategy) {
  return (markers || []).filter(m => !m.buy && !m.rangeBound)
    .map(m => { const e = actionableOf(m, strategy); return { epochSec: e.epochSec, price: e.price, type: m.type }; })
    .sort((a, b) => a.epochSec - b.epochSec);
}

export function metricsOf(trades) {
  const sorted = (trades || []).slice().sort((a, b) =>
    (a.exitEpochSec - b.exitEpochSec) || (a.entryEpochSec - b.entryEpochSec));
  const n = sorted.length;
  if (!n) return { trades: 0, wins: 0, winRate: null, avg: null, compoundedDailyEq: null,
    maxDDDailyEq: null, avgHoldMin: null, best: null, worst: null, equityCurve: [] };
  const wins = sorted.filter(t => t.net > 0).length;
  const avg = sorted.reduce((s, t) => s + t.net, 0) / n;
  const byDay = new Map();
  for (const t of sorted) {
    if (!byDay.has(t.date)) byDay.set(t.date, []);
    byDay.get(t.date).push(t.net);
  }
  let eq = 1, peak = 1, maxDD = 0;
  const equityCurve = [];
  for (const d of [...byDay.keys()].sort()) {
    const nets = byDay.get(d);
    const dayRet = nets.reduce((s, x) => s + x, 0) / nets.length;
    eq *= (1 + dayRet);
    if (eq > peak) peak = eq;
    const dd = 1 - eq / peak;
    if (dd > maxDD) maxDD = dd;
    equityCurve.push({ date: d, trades: nets.length, dayReturn: r4(dayRet), equity: r4(eq) });
  }
  const byNet = sorted.slice().sort((a, b) => b.net - a.net);
  const slim = t => ({ code: t.code, name: t.name, date: t.date, net: r4(t.net) });
  return { trades: n, wins, winRate: r4(wins / n), avg: r4(avg),
    compoundedDailyEq: r4(eq - 1), maxDDDailyEq: r4(maxDD),
    avgHoldMin: Math.round(sorted.reduce((s, t) => s + t.holdMin, 0) / n),
    best: slim(byNet[0]), worst: slim(byNet[byNet.length - 1]), equityCurve };
}

function freshStrategy() {
  return { positions: {}, trades: [], seenEntries: {}, skippedStale: 0, skippedBusy: 0 };
}
export function freshState() {
  return { version: 1, startDate: PV_START_DATE, totalTradingDays: PV_TOTAL_DAYS,
    status: 'running', completed: false, completedDate: null,
    tradingDays: [], days: {}, lastTickEpoch: 0, lastTickDate: '', lastTickHm: '',
    strategies: { A: freshStrategy(), C: freshStrategy() },
    finalComparison: null, updatedAt: 0 };
}

export function createPaperValidation(opts) {
  const statePath = opts.statePath;
  const reportsDir = opts.reportsDir;
  const summaryPath = opts.summaryPath;
  const log = opts.log || (() => {});
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.mkdirSync(reportsDir, { recursive: true });
  fs.mkdirSync(path.dirname(summaryPath), { recursive: true });

  function loadState() {
    try {
      const st = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (st && st.version === 1 && st.strategies && st.strategies.A && st.strategies.C) return st;
    } catch (e) { /* fresh */ }
    return freshState();
  }
  function saveState(st) {
    const tmp = statePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(st));
    fs.renameSync(tmp, statePath);
  }
  function dayRec(st, today) {
    if (!st.days[today]) st.days[today] = { dayIndex: null, ticks: [], missedWindows: [],
      finalized: false, reportWrittenAt: 0, entries: 0, exits: 0, skippedStale: 0 };
    return st.days[today];
  }
  function dayIndexOf(st, today) {
    const i = st.tradingDays.indexOf(today);
    return i >= 0 ? i + 1 : null;
  }

  function closePosition(st, skey, pos, exitEpochSec, exitPrice, exitReason, sessionStartEpoch) {
    const net = (exitPrice * (1 - FEE - TAX)) / (pos.entryPrice * (1 + FEE)) - 1;
    const trade = Object.assign({}, pos, {
      exitEpochSec, exitTime: hmOf(exitEpochSec, sessionStartEpoch),
      exitPrice: r4(exitPrice), exitReason,
      holdMin: Math.round((exitEpochSec - pos.entryEpochSec) / 60), net: r4(net)
    });
    delete trade.stopPrice; delete trade.tpPrice; delete trade.lastCheckedBarEnd;
    st.strategies[skey].trades.push(trade);
    delete st.strategies[skey].positions[pos.code];
    return trade;
  }

  // ctx: { today, nowSec, nowMin, sessionStartEpoch, cache: Map(code ->
  // {name, rr, bars5, markersA, markersC}), prices: {code: price} }
  function processTick(ctx) {
    const st = loadState();
    const { today, nowSec, nowMin, sessionStartEpoch, cache } = ctx;
    const prices = ctx.prices || {};
    const inSession = nowMin >= 540 && nowMin <= 820;
    let changed = false;

    if (today >= PV_START_DATE && st.status === 'running') {
      const day = dayRec(st, today);
      // Count a trading day only when real market data flowed (a weekday
      // holiday or a fully-down server day never consumes a slot).
      if (inSession && cache && cache.size >= 20 && !st.tradingDays.includes(today) &&
          st.tradingDays.length < PV_TOTAL_DAYS) {
        st.tradingDays.push(today);
        day.dayIndex = st.tradingDays.length;
        log('paper-validation: trading day ' + day.dayIndex + '/' + PV_TOTAL_DAYS + ' = ' + today);
        changed = true;
      }
      const entryBase = st.lastTickDate === today && st.lastTickEpoch > 0 ? st.lastTickEpoch : sessionStartEpoch;
      if (inSession && cache && cache.size > 0) {
        if (st.lastTickDate === today && st.lastTickEpoch > 0 && nowSec - st.lastTickEpoch > GAP_SEC) {
          day.missedWindows.push({ from: hmOf(st.lastTickEpoch, sessionStartEpoch),
            to: hmOf(nowSec, sessionStartEpoch), gapMin: Math.round((nowSec - st.lastTickEpoch) / 60) });
          log('paper-validation: missed window ' + Math.round((nowSec - st.lastTickEpoch) / 60) + 'min (entries in gap skipped)');
        }
        const tickRec = { at: nowSec, hm: hmOf(nowSec, sessionStartEpoch), codes: cache.size, entries: 0, exits: 0, skippedStale: 0 };
        const exitBarEpoch = sessionStartEpoch + 265 * 60; // 13:25 close bar
        for (const skey of ['A', 'C']) {
          const S = st.strategies[skey];
          const markersOf = c => skey === 'A' ? c.markersA : c.markersC;
          // --- exits (standing rules on completed bars) ---
          for (const pos of Object.values(S.positions)) {
            const c = cache.get(pos.code);
            if (!c || !c.bars5) continue;
            const opp = exitsFor(markersOf(c), skey);
            const oppByEpoch = new Map(opp.map(x => [x.epochSec, x]));
            for (const b of c.bars5) {
              if (b.endEpoch <= pos.entryEpochSec || b.endEpoch <= pos.lastCheckedBarEnd || b.endEpoch > nowSec) continue;
              pos.lastCheckedBarEnd = b.endEpoch;
              let exit = null;
              if (b.low <= pos.stopPrice) exit = { price: pos.stopPrice, reason: '停損-3%' };
              else if (b.high >= pos.tpPrice) exit = { price: pos.tpPrice, reason: '停利+6%' };
              else if (oppByEpoch.has(b.endEpoch)) exit = { price: b.close, reason: '反向訊號・' + oppByEpoch.get(b.endEpoch).type };
              else if (b.endEpoch === exitBarEpoch) exit = { price: b.close, reason: '13:25收盤' };
              if (exit) {
                closePosition(st, skey, pos, b.endEpoch, exit.price, exit.reason, sessionStartEpoch);
                tickRec.exits++; day.exits++; changed = true;
                log('paper-validation ' + skey + ' exit ' + pos.code + ' ' + exit.reason + ' @' + exit.price);
                break;
              }
            }
          }
          // --- entries (fresh only; missed ticks never backfilled) ---
          for (const [code, c] of cache.entries()) {
            if (!c.bars5 || !c.bars5.length) continue;
            const busyUntil = S.trades.filter(t => t.code === code && t.date === today)
              .reduce((mx, t) => Math.max(mx, t.exitEpochSec), -Infinity);
            for (const en of entriesFor(markersOf(c), skey, c.rr)) {
              if (en.epochSec > nowSec) continue; // actionable bar not closed yet — reconsider next tick
              const key = today + '|' + code + '|' + en.epochSec + '|' + en.type + '|' + en.signalEpochSec;
              if (S.seenEntries[key]) continue;
              S.seenEntries[key] = 1; changed = true;
              if (S.positions[code] || en.epochSec <= busyUntil) { S.skippedBusy++; continue; }
              if (!(en.epochSec > entryBase && en.epochSec >= nowSec - ENTRY_FRESH_SEC && en.epochSec < exitBarEpoch)) {
                S.skippedStale++; tickRec.skippedStale++; day.skippedStale++;
                continue;
              }
              if (!c.bars5.some(b => b.endEpoch === en.epochSec)) { S.skippedStale++; continue; }
              S.positions[code] = { code, name: c.name || code, date: today,
                entryEpochSec: en.epochSec, entryTime: hmOf(en.epochSec, sessionStartEpoch),
                entryPrice: r4(en.price), entryType: en.type, entryVia: en.via,
                signalEpochSec: en.signalEpochSec, signalTime: hmOf(en.signalEpochSec, sessionStartEpoch),
                signalPrice: r4(en.signalPrice),
                stopPrice: en.price * (1 - STOP_PCT), tpPrice: en.price * (1 + TP_PCT),
                lastCheckedBarEnd: en.epochSec };
              tickRec.entries++; day.entries++; changed = true;
              log('paper-validation ' + skey + ' entry ' + code + ' @' + en.price + ' ' + en.type + ' via ' + en.via);
            }
          }
        }
        day.ticks.push(tickRec);
        st.lastTickEpoch = nowSec; st.lastTickDate = today; st.lastTickHm = tickRec.hm;
        changed = true;
      }
      // --- finalize after 13:25 exits settle (report by the 15:05 tick) ---
      if (nowMin >= FINALIZE_MIN && day.dayIndex != null && !day.finalized) {
        for (const skey of ['A', 'C']) {
          const S = st.strategies[skey];
          for (const pos of Object.values(S.positions)) {
            const c = cache && cache.get(pos.code);
            const bar1325 = c && c.bars5 ? c.bars5.find(b => b.endEpoch === sessionStartEpoch + 265 * 60) : null;
            if (bar1325) closePosition(st, skey, pos, bar1325.endEpoch, bar1325.close, '13:25收盤', sessionStartEpoch);
            else {
              const px = prices[pos.code] != null ? prices[pos.code] : pos.entryPrice;
              closePosition(st, skey, pos, sessionStartEpoch + 265 * 60, px, '13:25收盤（分線缺失・以現價結算）', sessionStartEpoch);
            }
            day.exits++; changed = true;
          }
        }
        day.finalized = true; changed = true;
        log('paper-validation: day ' + day.dayIndex + '/' + PV_TOTAL_DAYS + ' finalized ' + today);
        if (day.dayIndex >= PV_TOTAL_DAYS) {
          st.status = 'completed'; st.completed = true; st.completedDate = today;
          st.finalComparison = buildFinalComparison(st);
          writeFinalComparison(st);
          log('paper-validation: 10 trading days complete — frozen');
        }
      }
      if (day.finalized) writeDailyReport(st, today);
    }
    st.updatedAt = nowSec;
    saveState(st);
    const summary = buildSummary(st, today, nowSec);
    const prevJson = (() => { try { return fs.readFileSync(summaryPath, 'utf8'); } catch (e) { return ''; } })();
    const json = JSON.stringify(summary);
    fs.writeFileSync(summaryPath, json);
    const strip = s => { try { const o = JSON.parse(s); delete o.generatedAt; return JSON.stringify(o); } catch (e) { return s; } };
    return { state: st, summary, summaryChanged: strip(prevJson) !== strip(json), changed };
  }

  function strategySummary(st, skey, today) {
    const S = st.strategies[skey];
    const m = metricsOf(S.trades);
    const todayTrades = S.trades.filter(t => t.date === today);
    return { metrics: m, todayMetrics: metricsOf(todayTrades),
      openPositions: Object.values(S.positions).map(p => ({ code: p.code, name: p.name,
        entryTime: p.entryTime, entryPrice: p.entryPrice, entryType: p.entryType, entryVia: p.entryVia })),
      todayTrades: todayTrades.map(t => ({ code: t.code, name: t.name, entryTime: t.entryTime,
        entryPrice: t.entryPrice, entryType: t.entryType, entryVia: t.entryVia,
        exitTime: t.exitTime, exitPrice: t.exitPrice, exitReason: t.exitReason,
        holdMin: t.holdMin, net: t.net })),
      skippedStale: S.skippedStale, skippedBusy: S.skippedBusy };
  }
  function buildSummary(st, today, nowSec) {
    const idx = dayIndexOf(st, today);
    return { version: 1, generatedAt: nowSec, date: today,
      label: '策略紙上驗證（虛擬・非投資建議）',
      startDate: PV_START_DATE, status: st.status, completed: st.completed,
      completedDate: st.completedDate,
      dayIndex: idx, tradingDaysDone: st.tradingDays.length, totalTradingDays: PV_TOTAL_DAYS,
      tradingDays: st.tradingDays.slice(),
      rules: '訊號K棒收盤進場；出場：反向訊號／停損-3%／停利+6%／13:25收盤；手續費0.1425%×2+當沖稅0.15%；買訊風報比<1不進場；盤整洗盤訊號不進出場；同股同時一筆；錯過的班次不補單。',
      strategies: { A: Object.assign({ label: 'A 原策略（價格×均價線）' }, strategySummary(st, 'A', today)),
        C: Object.assign({ label: 'C 合併策略（價格穿越＋MA確認）' }, strategySummary(st, 'C', today)) },
      backtest: BACKTEST,
      finalComparison: st.finalComparison };
  }
  function buildFinalComparison(st) {
    const out = { completedDate: st.completedDate, tradingDays: st.tradingDays.slice(), strategies: {} };
    for (const skey of ['A', 'C']) {
      const m = metricsOf(st.strategies[skey].trades);
      const b = BACKTEST[skey];
      out.strategies[skey] = { forward: m, backtest: b,
        avgDelta: m.avg != null ? r4(m.avg - b.avg) : null,
        winRateDelta: m.winRate != null ? r4(m.winRate - b.winRate) : null };
    }
    const a = out.strategies.A.forward, c = out.strategies.C.forward;
    out.verdict = (a.avg == null || c.avg == null) ? '樣本不足（無交易）'
      : c.avg > a.avg ? 'C 合併策略前向平均報酬較優' : a.avg > c.avg ? 'A 原策略前向平均報酬較優' : '兩者相同';
    return out;
  }
  function metricsLine(m) {
    if (!m.trades) return '尚無已結算交易';
    return '交易 ' + m.trades + ' 筆｜勝率 ' + pct(m.winRate, 1) + '｜平均報酬 ' + pct(m.avg) +
      '｜日等權複利 ' + pct(m.compoundedDailyEq) + '｜最大回撤 ' + pct(m.maxDDDailyEq) +
      '｜平均持有 ' + m.avgHoldMin + ' 分｜最佳 ' + pct(m.best.net) + '（' + m.best.code + ' ' + m.best.date +
      '）｜最差 ' + pct(m.worst.net) + '（' + m.worst.code + ' ' + m.worst.date + '）';
  }
  function writeDailyReport(st, today) {
    const day = st.days[today];
    const idx = day ? day.dayIndex : dayIndexOf(st, today);
    const lines = [];
    lines.push('# 策略紙上驗證日報 ' + today + '（第 ' + idx + ' / ' + PV_TOTAL_DAYS + ' 個交易日）');
    lines.push('');
    lines.push('- 狀態：' + (st.completed ? '已完成 10 個交易日（' + st.completedDate + ' 結案）' : '驗證進行中') +
      '｜紙上驗證・虛擬・非投資建議・無真實下單');
    lines.push('- 規則：訊號K棒收盤進場；出場：反向訊號／停損-3%／停利+6%／13:25收盤；手續費 0.1425%×2＋當沖稅 0.15%；買訊風報比 <1 不進場；盤整洗盤訊號不進出場；同股同時一筆；錯過的班次不補單（進場訊號過期即跳過並計數）。');
    lines.push('- 今日班次：處理 tick ' + (day ? day.ticks.length : 0) + ' 次｜進場 ' + (day ? day.entries : 0) +
      '｜出場 ' + (day ? day.exits : 0) + '｜過期跳過進場 ' + (day ? day.skippedStale : 0) +
      '｜錯過時段 ' + (day && day.missedWindows.length ? day.missedWindows.map(w => w.from + '–' + w.to + '（' + w.gapMin + '分）').join('、') : '無'));
    lines.push('');
    for (const skey of ['A', 'C']) {
      const label = skey === 'A' ? 'A 原策略（價格×均價線）' : 'C 合併策略（價格穿越＋MA確認）';
      const S = st.strategies[skey];
      const todayTrades = S.trades.filter(t => t.date === today);
      lines.push('## ' + label);
      lines.push('');
      lines.push('- 今日：' + metricsLine(metricsOf(todayTrades)));
      lines.push('- 累計（' + st.tradingDays.length + ' 個交易日）：' + metricsLine(metricsOf(S.trades)));
      lines.push('- 累計過期跳過進場 ' + S.skippedStale + ' 筆｜忙碌跳過 ' + S.skippedBusy + ' 筆｜未結算持倉 ' + Object.keys(S.positions).length + ' 筆');
      lines.push('');
      lines.push('| 股票 | 進場 | 進場價 | 訊號 | 出場 | 出場價 | 出場原因 | 持有 | 淨報酬 |');
      lines.push('|---|---|---|---|---|---|---|---|---|');
      if (!todayTrades.length) lines.push('| （今日無交易） | | | | | | | | |');
      for (const t of todayTrades) {
        lines.push('| ' + t.name + ' ' + t.code + ' | ' + t.entryTime + ' | ' + t.entryPrice + ' | ' +
          t.entryType + '・' + t.entryVia + ' | ' + t.exitTime + ' | ' + t.exitPrice + ' | ' + t.exitReason +
          ' | ' + t.holdMin + ' 分 | ' + pct(t.net) + ' |');
      }
      lines.push('');
      const m = metricsOf(S.trades);
      if (m.equityCurve.length) {
        lines.push('權益曲線（日等權）：' + m.equityCurve.map(p => p.date + ' ' + pct(p.dayReturn) + ' → ' + p.equity.toFixed(4)).join('；'));
        lines.push('');
      }
    }
    lines.push('## 回測基準（2026-12-21，21 天 Top50）');
    lines.push('');
    lines.push('- A：交易 840 筆｜勝率 33.9%｜平均 -0.21%｜日等權複利 -10.08%｜最大回撤 13.32%');
    lines.push('- C：交易 828 筆｜勝率 33.2%｜平均 -0.14%｜日等權複利 -9.33%｜最大回撤 12.69%');
    if (st.completed) {
      lines.push('');
      lines.push('## 結案');
      lines.push('');
      lines.push('10 個交易日完成。最終比較見 final-comparison.md。判定：' + (st.finalComparison ? st.finalComparison.verdict : '—'));
    }
    const file = path.join(reportsDir, today + '.md');
    fs.writeFileSync(file, lines.join('\n') + '\n');
    if (day) day.reportWrittenAt = Math.floor(Date.now() / 1000);
    return file;
  }
  function writeFinalComparison(st) {
    const fc = st.finalComparison || buildFinalComparison(st);
    const lines = [];
    lines.push('# 策略紙上驗證最終比較（' + PV_START_DATE + ' 起 ' + PV_TOTAL_DAYS + ' 個交易日）');
    lines.push('');
    lines.push('- 結案日：' + fc.completedDate + '｜交易日：' + fc.tradingDays.join('、'));
    lines.push('- 判定：' + fc.verdict);
    lines.push('');
    lines.push('| 策略 | 期間 | 交易 | 勝率 | 平均報酬 | 日等權複利 | 最大回撤 | 平均持有 |');
    lines.push('|---|---|---|---|---|---|---|---|');
    for (const skey of ['A', 'C']) {
      const f = fc.strategies[skey].forward, b = fc.strategies[skey].backtest;
      const label = skey === 'A' ? 'A 原策略' : 'C 合併策略';
      lines.push('| ' + label + ' | 前向紙上 | ' + f.trades + ' | ' + pct(f.winRate, 1) + ' | ' + pct(f.avg) + ' | ' + pct(f.compoundedDailyEq) + ' | ' + pct(f.maxDDDailyEq) + ' | ' + (f.avgHoldMin == null ? '—' : f.avgHoldMin + ' 分') + ' |');
      lines.push('| ' + label + ' | 回測（21天） | ' + b.trades + ' | ' + pct(b.winRate, 1) + ' | ' + pct(b.avg) + ' | ' + pct(b.compoundedDailyEq) + ' | ' + pct(b.maxDDDailyEq) + ' | ' + b.avgHoldMin + ' 分 |');
    }
    lines.push('');
    lines.push('前向 vs 回測平均報酬差：A ' + pct(fc.strategies.A.avgDelta) + '｜C ' + pct(fc.strategies.C.avgDelta) +
      '（正值＝前向優於回測）。紙上驗證・虛擬・非投資建議；前向樣本僅 10 個交易日，結論須保留樣本限制。');
    fs.writeFileSync(path.join(reportsDir, 'final-comparison.md'), lines.join('\n') + '\n');
  }
  return { processTick, loadState, buildSummary, writeDailyReport, _test: { entriesFor, exitsFor, actionableOf } };
}

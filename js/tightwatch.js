// 緊盯 (close-watch) event engine (user 2026-12-21): the user picks
// watchlist stocks to watch closely; 轉強/轉弱 events notify. Pure:
// snapshot in, events out. Snapshot fields:
//   {code, price, prevClose, score, pattern, ma10Price,
//    bars5: [{close, vwap, endEpoch}] (closed 5-min bars, IntradaySignals.aggregate),
//    signals: [{buy, type, epochSec, price, reason}] (IntradaySignals.compute)}
// prev = last evaluation's {score, pattern} (persisted across days by the
// caller so overnight score/verdict changes surface as crossings at the
// first scan of the day; score/verdict basis is the last completed close).
// fired = keys already notified today (dedupe: once per stock per event
// type per day). Intraday signals arrive pre-confirmed by
// IntradaySignals.compute (5-min closes + hysteresis strengthening), so a
// reversal signal here already carries the strengthened confirmation.
(function (global) {
  'use strict';
  const STRONG_PATTERNS = ['站回轉強（卡位）', '強勢啟動'];
  const SCORE_UP = 60;
  const SCORE_DOWN = 40;

  function fmtPrice(v) {
    if (v == null || !isFinite(v)) return '--';
    return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function evaluate(snap, prev, firedArr) {
    const fired = new Set(firedArr || []);
    const events = [];
    const push = (side, kind, type, desc, price, epochSec) => {
      const key = snap.code + '|' + side + '|' + kind + '|' + type;
      if (fired.has(key)) return;
      fired.add(key);
      events.push({ code: snap.code, side, kind, type, desc,
        price: price != null ? price : snap.price, epochSec: epochSec || null, key });
    };

    // 盤中訊號 (confirmed 5-min signals; reversal strengthening is inside
    // IntradaySignals.compute, mirrored by the existing 盤中訊號通知 dedupe).
    // Range-bound （盤整洗盤） signals are chart-only: they never become
    // 緊盯 events (same quality gate as 盤中訊號通知）.
    for (const s of (snap.signals || [])) {
      if (s.rangeBound || s.notifyEligible === false) continue;
      if (s.buy) push('UP', 'signal', s.type,
        '盤中買訊・' + s.type + '・價 ' + fmtPrice(s.price) + '・' + s.reason, s.price, s.epochSec);
      else push('DOWN', 'signal', s.type,
        '盤中賣訊・' + s.type + '・價 ' + fmtPrice(s.price) + '・' + s.reason, s.price, s.epochSec);
    }

    // 型態轉強: verdict upgrade into 站回轉強（卡位）/強勢啟動 (transition
    // only — a stock already strong at first observation sets the baseline
    // silently, the transition was not observed).
    if (prev && prev.pattern && !STRONG_PATTERNS.includes(prev.pattern) &&
        STRONG_PATTERNS.includes(snap.pattern)) {
      push('UP', 'verdict', snap.pattern,
        '型態轉強：' + prev.pattern + ' → ' + snap.pattern + '（以最後完成收盤計算）', snap.price, null);
    }

    // 評分穿越: 站上 60 (up) / 跌破 40 (down), once per stock per day each.
    if (prev && prev.score != null && snap.score != null) {
      if (prev.score < SCORE_UP && snap.score >= SCORE_UP) {
        push('UP', 'score', '站上60',
          '評分站上 60（' + prev.score + ' → ' + snap.score + '，以最後完成收盤計算）', snap.price, null);
      }
      if (prev.score >= SCORE_DOWN && snap.score < SCORE_DOWN) {
        push('DOWN', 'score', '跌破40',
          '評分跌破 40（' + prev.score + ' → ' + snap.score + '，以最後完成收盤計算）', snap.price, null);
      }
    }

    // 跌破十日線: intraday price below MA10 with 5-min confirmation — two
    // consecutive closed 5-min bars under MA10 after having been at/above
    // it (earlier bar today, or yesterday's close at/above). A stock that
    // starts the day already below MA10 does not fire (no intraday break).
    // Replay-based (2026-12-21): the FIRST qualifying bar pair of the day
    // is the event, found by scanning all bars — a device opening after
    // the price recovered above MA10 reconstructs the same event instead
    // of missing it (cross-device convergence, like signal replay).
    const bars = snap.bars5 || [];
    if (snap.ma10Price != null && bars.length >= 3) {
      for (let i = 2; i < bars.length; i++) {
        if (bars[i].close >= snap.ma10Price || bars[i - 1].close >= snap.ma10Price) continue;
        const wasAbove = bars.slice(0, i - 1).some(b => b.close >= snap.ma10Price) ||
          (snap.prevClose != null && snap.prevClose >= snap.ma10Price);
        if (!wasAbove) continue;
        push('DOWN', 'ma10', '跌破十日線',
          '跌破十日線 ' + fmtPrice(snap.ma10Price) + '（連續兩根4分K收在十日線下，價 ' + fmtPrice(bars[i].close) + '）',
          bars[i].close, bars[i].endEpoch);
        break;
      }
    }

    // Preserve the baseline when this snapshot lacks score/pattern (data
    // not loaded yet) so a partial scan never erases a crossing baseline.
    const next = {
      score: snap.score != null ? snap.score : (prev ? prev.score : null),
      pattern: snap.pattern || (prev ? prev.pattern : '')
    };
    return { events, fired: [...fired], next };
  }

  // One-line intraday status for the 緊盯 card rows.
  function statusLine(snap) {
    const bits = [];
    const bars = snap.bars5 || [];
    const last = bars[bars.length - 1];
    if (last && last.vwap != null) {
      bits.push(last.close > last.vwap ? '站上均價線' : last.close < last.vwap ? '跌破均價線' : '均價線附近');
    }
    if (snap.ma10Price != null && snap.price != null) {
      bits.push(snap.price >= snap.ma10Price ? '十日線之上' : '跌破十日線');
    }
    if (snap.pattern) bits.push(snap.pattern);
    return bits.length ? bits.join('・') : '資料載入中';
  }

  function latestSignal(signals) {
    if (!signals || !signals.length) return null;
    const usable = signals.filter(s => !s.rangeBound && s.notifyEligible !== false);
    return usable.length ? usable[usable.length - 1] : null;
  }

  const api = { evaluate, statusLine, latestSignal, STRONG_PATTERNS, SCORE_UP, SCORE_DOWN, fmtPrice };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.TightWatch = api;
})(typeof window !== 'undefined' ? window : globalThis);

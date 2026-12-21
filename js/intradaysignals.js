// Intraday buy/sell markers — faithful JS port of APK IntradaySignals.kt
// (v1.5.6.42 + v1.5.6.43 hysteresis/opening guard + v1.5.6.51 early-cross
// fix). Pure: points in, markers out. Points: {epochSec, open, high, low,
// close, volume} ascending, one trading day. Signals confirm only on
// CLOSED 5-min bars, so markers never repaint.
//
// v51 fix (2026-12-21, 2301 crossed VWAP ~09:10 but no signal all morning):
// (a) volMult baseline excludes bar0 (opening auction volume dwarfed every
//     early bar, so the ≥1.2× gate was unreachable in the first ~30 min)
//     and needs only ≥1 prior bar (was ≥3, making first-15-min crosses
//     mathematically impossible — the cross event was missed forever);
// (b) 站上/跌破均價線 gain a hold-confirmation path: cross 1 bar ago +
//     second consecutive bar on the new side + VWAP slope turned + volume
//     ≥0.8× (not collapsing) confirms at the second bar — a cross whose
//     VWAP was still falling at the cross bar no longer vanishes;
// (c) 高檔量縮背離 push-volume tracking skips bar0 (2454 fired a false
//     divergence sell at 09:25 purely against opening volume);
// (d) hold-confirmed candidates pass the opening guard (two-bar
//     confirmation already serves the anti-whipsaw purpose).
//
// Quality gate (2026-12-21, 2412 whipsawed around VWAP all day with 9
// alternating signals in a 1.16% range — acting on them wastes time):
// (e) whipsaw guard: an opposite-direction signal <30 min after the
//     previous accepted signal needs volMult ≥2.5× AND the 5-min close
//     ≥0.3% beyond VWAP on the new side (replaces the old 20-min /
//     two-bar + ≥1.5× reversal rule);
// (f) range-bound suppression: while the day range so far is <1.5% of
//     prevClose AND price sits within ±0.3% of VWAP, VWAP-cross signals
//     （站上/跌破均價線、回測均價線守住） are 盤整洗盤 — still drawn
//     (dimmed) but notifyEligible=false, so they never enter 盤中訊號通知
//     or 緊盯通知. Breakout types notify in that context only when the
//     close is ≥0.3% beyond the prior day high/low (genuine range break).
// prevClose arrives via compute/replay opts ({prevClose}); without it
// the range gate stays inert (legacy callers/tests unchanged).
//
// Breakout upgrade (2026-12-21, 2317: the 09:45 站上均價線 cross at
// 222.50 was the real 卡位 entry but the range gate buried it — judged
// at candidate time the early day range is naturally small):
// (g) the range threshold is time-scaled by expected range so far:
//     <10:00 → 1.0%, 10:00–11:00 → 1.2%, ≥11:00 → 1.5% of prevClose
//     (1.0 not 0.8: on 2026-12-21 both 2317 and 2412 printed a natural
//     ~0.9% opening range by 09:20 — a 0.8 gate classified 2317's 09:20
//     washout sell as normal and skipped the upgrade path entirely);
// (h) follow-through upgrade: a range-classified VWAP-cross signal is
//     re-evaluated against later bars — if within 60 min a 5-min close
//     moves ≥1.0% in the signal direction from the signal price without
//     any intervening close back across VWAP, it upgrades to
//     quality='breakout-confirmed' (notifyEligible=true, normal marker);
//     the notification freshness window runs from the upgrade bar, the
//     original signal time/price stay on the marker. Non-upgraded range
//     signals stay dimmed/silent (2317's 09:20 sell had no follow-through).
(function (global) {
  'use strict';
  const BUCKET_SEC = 300;
  const MAX_PER_SIDE = 6;
  const DEDUPE_SEC = 900;
  const HYSTERESIS_SEC = 1200;
  const OPENING_GUARD_SEC = 900;
  const CONFIRM_VOL_MULT = 1.5;
  const PENDING_MAX_BARS = 6;
  const WHIPSAW_SEC = 1800;
  const WHIPSAW_VOL_MULT = 2.5;
  const WHIPSAW_VWAP_DIST = 0.003;
  const RANGE_PCT_MAX = 1.5;
  const RANGE_VWAP_DIST = 0.003;
  const BREAKOUT_BEYOND = 0.003;
  const UPGRADE_WINDOW_SEC = 3600;
  const UPGRADE_MOVE = 0.01;
  // Expected-range-by-time thresholds (g): the day range grows through
  // the session, so a fixed 1.5% gate over-suppresses morning crosses.
  function rangeThresholdPct(elapsedSec) {
    if (elapsedSec < 3600) return 1.0;
    if (elapsedSec < 7200) return 1.2;
    return RANGE_PCT_MAX;
  }
  function hmOf(epochSec, sessionStartEpoch) {
    const mins = 540 + Math.round((epochSec - sessionStartEpoch) / 60);
    const h = Math.floor(mins / 60), m = mins % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }
  const VWAP_CROSS_TYPES = ['站上均價線', '跌破均價線', '回測均價線守住'];
  const BREAKOUT_TYPES = ['開盤區間突破', '爆量突破', '跌破開盤低點'];

  function fmtPrice(v) {
    if (v == null || !isFinite(v)) return '—';
    const a = Math.abs(v);
    const d = a >= 1000 ? 2 : a >= 100 ? 2 : a >= 10 ? 2 : 2;
    return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function fmtMult(m) { return m == null ? '量比—' : '量比 ' + m.toFixed(1) + '×'; }

  function aggregate(points, sessionStartEpoch) {
    const pts = (points || []).filter(p => p.close > 0 && p.epochSec >= sessionStartEpoch)
      .slice().sort((a, b) => a.epochSec - b.epochSec);
    if (!pts.length) return [];
    const lastEpoch = pts[pts.length - 1].epochSec;
    const buckets = new Map();
    for (const p of pts) {
      const idx = Math.floor((p.epochSec - sessionStartEpoch) / BUCKET_SEC);
      if (!buckets.has(idx)) buckets.set(idx, []);
      buckets.get(idx).push(p);
    }
    const hasVolume = pts.some(p => p.volume > 0);
    const raw = [];
    let pv = 0, vv = 0, closeSum = 0, closeN = 0;
    const idxs = [...buckets.keys()].sort((a, b) => a - b);
    for (const idx of idxs) {
      const members = buckets.get(idx);
      const start = sessionStartEpoch + idx * BUCKET_SEC;
      const end = start + BUCKET_SEC;
      for (const m of members) {
        if (hasVolume) {
          if (m.volume > 0) { pv += ((m.high + m.low + m.close) / 3) * m.volume; vv += m.volume; }
        } else { closeSum += m.close; closeN++; }
      }
      if (end > lastEpoch + 1) continue; // bucket not closed yet
      const vwap = hasVolume && vv > 0 ? pv / vv : (!hasVolume && closeN > 0 ? closeSum / closeN : null);
      raw.push({
        startEpoch: start, endEpoch: end,
        open: members[0].close,
        high: Math.max(...members.map(m => m.high)),
        low: Math.min(...members.map(m => m.low)),
        close: members[members.length - 1].close,
        volume: members.reduce((s, m) => s + (m.volume || 0), 0),
        vwap, volMult: null
      });
    }
    return raw.map((b, i) => {
      // Baseline excludes bar0: opening-auction volume dwarfs later bars
      // and made early multiples systematically tiny (v51).
      const prior = raw.slice(Math.max(1, i - 12), i);
      let mult = null;
      if (prior.length >= 1) {
        const avg = prior.reduce((s, x) => s + x.volume, 0) / prior.length;
        if (avg > 0 && b.volume > 0) mult = b.volume / avg;
      }
      return Object.assign({}, b, { volMult: mult });
    });
  }

  function strongConfirmed(bars, i, buy) {
    if (i < 1) return false;
    const b = bars[i], p = bars[i - 1];
    if (b.vwap == null || p.vwap == null) return false;
    const sideOk = buy ? (p.close > p.vwap && b.close > b.vwap) : (p.close < p.vwap && b.close < b.vwap);
    // Volume ≥1.5× on either confirmation bar (v51): a volume-led
    // reversal whose second bar fades still counts.
    return sideOk && Math.max(b.volMult || 0, p.volMult || 0) >= CONFIRM_VOL_MULT;
  }
  function reversalFailed(bars, i, pendingBuy) {
    if (i < 1) return false;
    const b = bars[i], p = bars[i - 1];
    if (b.vwap == null || p.vwap == null) return false;
    return pendingBuy ? (p.close < p.vwap && b.close < b.vwap) : (p.close > p.vwap && b.close > b.vwap);
  }
  function confirmNote(buy, mult) {
    return buy ? '；加強確認：連續兩根5分K站上均價線，' + fmtMult(mult)
               : '；加強確認：連續兩根5分K跌破均價線，' + fmtMult(mult);
  }
  // Directional distance beyond VWAP (fraction): positive = close is on
  // the signal's side of VWAP by that much.
  function vwapDist(b, buy) {
    if (!b || b.vwap == null || !(b.vwap > 0)) return null;
    return buy ? b.close / b.vwap - 1 : 1 - b.close / b.vwap;
  }
  // Whipsaw guard confirmation: heavy volume AND a close decisively
  // beyond VWAP (not a one-tick poke across the line).
  function whipsawConfirmed(bars, i, buy) {
    const b = bars[i];
    if (!b) return false;
    const d = vwapDist(b, buy);
    return (b.volMult || 0) >= WHIPSAW_VOL_MULT && d != null && d >= WHIPSAW_VWAP_DIST;
  }
  function whipsawNote(bars, i, buy) {
    const b = bars[i];
    const d = vwapDist(b, buy);
    return '；反轉加強確認：' + fmtMult(b.volMult) + '、收盤離均價線 ' +
      (d == null ? '—' : (d * 100).toFixed(2) + '%');
  }
  // Range-bound quality annotation, computed on the candidate's own bar:
  // day range so far (through bar i) vs prevClose, VWAP distance, and for
  // breakout types how far the close is beyond the prior day extreme.
  function annotateQuality(cand, bars, i, prevClose) {
    const b = bars[i];
    cand.notifyEligible = true;
    cand.quality = 'normal';
    if (prevClose == null || !(prevClose > 0) || !b) return cand;
    let hi = -Infinity, lo = Infinity, priorHigh = -Infinity, priorLow = Infinity;
    for (let j = 0; j <= i; j++) {
      if (bars[j].high > hi) hi = bars[j].high;
      if (bars[j].low < lo) lo = bars[j].low;
      if (j < i) {
        if (bars[j].high > priorHigh) priorHigh = bars[j].high;
        if (bars[j].low < priorLow) priorLow = bars[j].low;
      }
    }
    cand.rangePct = (hi - lo) / prevClose * 100;
    cand.dayHigh = hi;
    cand.dayLow = lo;
    cand.rangeThresholdPct = rangeThresholdPct(b.endEpoch - bars[0].startEpoch);
    const d = vwapDist(b, cand.buy);
    cand.vwapDistPct = d == null ? null : d * 100;
    const rangeContext = cand.rangePct < cand.rangeThresholdPct && d != null && Math.abs(d) <= RANGE_VWAP_DIST;
    if (BREAKOUT_TYPES.includes(cand.type)) {
      const beyond = cand.buy
        ? (priorHigh > 0 && isFinite(priorHigh) ? b.close / priorHigh - 1 : null)
        : (priorLow > 0 && isFinite(priorLow) ? 1 - b.close / priorLow : null);
      cand.breakoutBeyondPct = beyond == null ? null : beyond * 100;
      cand.genuineBreakout = beyond != null && beyond >= BREAKOUT_BEYOND;
      cand.quality = 'breakout';
      if (rangeContext && !cand.genuineBreakout) {
        cand.rangeBound = true;
        cand.quality = 'range';
        cand.notifyEligible = false;
      }
    } else if (VWAP_CROSS_TYPES.includes(cand.type) && rangeContext) {
      cand.rangeBound = true;
      cand.quality = 'range';
      cand.notifyEligible = false;
    }
    return cand;
  }
  function finalizeReason(cand, extraNote) {
    return cand.reason + (extraNote || '') + (cand.rangeBound ? '；盤整區間・參考性低' : '');
  }

  // Follow-through upgrade (h): a range-classified VWAP-cross signal
  // that develops into a real move becomes the 卡位 point it always was.
  // Scan bars after the signal bar (≤60 min): the first close ≥1.0% in
  // the signal direction upgrades it, provided no intervening close fell
  // back across VWAP. Runs on every compute/replay, so a signal upgrades
  // the moment its confirming bar closes — never retroactively repainted
  // beyond that bar (the upgrade bar is part of the closed-bar record).
  function applyUpgrades(markers, bars, sessionStartEpoch) {
    for (const m of markers) {
      if (!m.rangeBound || !VWAP_CROSS_TYPES.includes(m.type)) continue;
      const sigIdx = bars.findIndex(b => b.endEpoch === m.epochSec);
      if (sigIdx < 0) continue;
      for (let j = sigIdx + 1; j < bars.length; j++) {
        const b = bars[j];
        if (b.endEpoch - m.epochSec > UPGRADE_WINDOW_SEC) break;
        if (b.vwap == null) continue;
        const wrongSide = m.buy ? b.close < b.vwap : b.close > b.vwap;
        if (wrongSide) break;
        const move = m.buy ? b.close / m.price - 1 : 1 - b.close / m.price;
        if (move >= UPGRADE_MOVE) {
          m.rangeBound = false;
          m.quality = 'breakout-confirmed';
          m.notifyEligible = true;
          m.upgradedEpochSec = b.endEpoch;
          m.upgradedPrice = b.close;
          m.reason = m.reason.replace(/；盤整區間・參考性低$/, '') +
            '；後續突破確認（卡位點 ' + hmOf(m.epochSec, sessionStartEpoch) + ' 價 ' + fmtPrice(m.price) + '）';
          break;
        }
      }
    }
    return markers;
  }

  function dedupeAndCap(markers) {
    const byKey = new Map();
    for (const m of markers) {
      const k = (m.buy ? 'B' : 'S') + '@' + m.epochSec;
      if (!byKey.has(k) || m.strength > byKey.get(k).strength) byKey.set(k, m);
    }
    const sorted = [...byKey.values()].sort((a, b) => a.epochSec - b.epochSec);
    const kept = [];
    for (const m of sorted) {
      const lastSame = [...kept].reverse().find(x => x.buy === m.buy);
      // Opening-range breaks are once-a-day structural events: never
      // merged away by an earlier same-side marker (v51).
      const structural = m.type === '開盤區間突破' || m.type === '跌破開盤低點';
      if (!structural && lastSame && m.epochSec - lastSame.epochSec < DEDUPE_SEC) continue;
      kept.push(m);
    }
    // Cap keeps notify-eligible markers ahead of range-bound ones so a
    // washout day cannot crowd a genuine breakout out of the chart.
    const capScore = m => (m.notifyEligible === false ? 0 : 1000) + (m.strength || 0);
    const cap = list => list.length <= MAX_PER_SIDE ? list
      : list.slice().sort((a, b) => capScore(b) - capScore(a)).slice(0, MAX_PER_SIDE);
    return cap(kept.filter(m => m.buy)).concat(cap(kept.filter(m => !m.buy)))
      .sort((a, b) => a.epochSec - b.epochSec);
  }

  function compute(points, sessionStartEpoch, opts) {
    const prevClose = opts == null ? null
      : (typeof opts === 'number' ? opts : (opts.prevClose != null ? opts.prevClose : null));
    const bars = aggregate(points, sessionStartEpoch);
    if (bars.length < 4) return [];
    const accepted = [];
    let pending = null;
    const orBars = bars.slice(0, 3);
    const orHigh = Math.max(...orBars.map(b => b.high));
    const orLow = Math.min(...orBars.map(b => b.low));
    let orBreakDone = false, orLowBreakDone = false;
    let pushHigh = -Infinity, pushVol = 0;

    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const prev = i > 0 ? bars[i - 1] : null;
      const vwap = b.vwap, prevVwap = prev ? prev.vwap : null;
      const priorHigh = i === 0 ? -Infinity : Math.max(...bars.slice(0, i).map(x => x.high));
      const priorLow = i === 0 ? Infinity : Math.min(...bars.slice(0, i).map(x => x.low));
      const mult = b.volMult;
      const cands = [];
      const M = (buy, type, reason, strength, confirmed2) =>
        ({ epochSec: b.endEpoch, buy, type, reason, price: b.close, volMult: mult, strength, confirmed2: !!confirmed2 });

      // ---- 買點 ----
      if (i >= 3 && !orBreakDone && b.close > orHigh && (mult || 0) >= 1.5) {
        orBreakDone = true;
        cands.push(M(true, '開盤區間突破', '突破開盤區間高點 ' + fmtPrice(orHigh) + '，' + fmtMult(mult), (mult || 1.5) + 1.0));
      }
      if (i >= 3 && (mult || 0) >= 3.0 && b.high > priorHigh && prev && b.close > prev.close) {
        cands.push(M(true, '爆量突破', '爆量創盤中新高，' + fmtMult(mult), (mult || 3.0) + 1.5));
      }
      if (prev && vwap != null && prevVwap != null && prev.close <= prevVwap && b.close > vwap && vwap > prevVwap && (mult || 0) >= 1.2) {
        cands.push(M(true, '站上均價線', '站上均價線 ' + fmtPrice(vwap) + ' 且均價線上揚，' + fmtMult(mult), (mult || 1.2) + 0.5));
      }
      // 站上均價線 hold-confirmation (v51): crossed on the previous bar
      // but slope/volume failed there; a second consecutive bar above
      // VWAP with the slope now up and volume not collapsing confirms.
      if (i >= 2 && vwap != null && prevVwap != null) {
        const b2 = bars[i - 2];
        const prevPathA = b2.vwap != null && b2.close <= b2.vwap && prev.close > prevVwap &&
          prevVwap > b2.vwap && (prev.volMult || 0) >= 1.2;
        if (!prevPathA && b2.vwap != null && b2.close <= b2.vwap &&
            prev.close > prevVwap && b.close > vwap && vwap > prevVwap && (mult || 0) >= 0.8) {
          cands.push(M(true, '站上均價線',
            '站上均價線 ' + fmtPrice(vwap) + ' 後連續兩根5分K守住且均價線上揚，' + fmtMult(mult),
            (mult || 0.8) + 0.5, true));
        }
      }
      if (prev && vwap != null && prevVwap != null && b.close > vwap && prev.close <= prevVwap) {
        let touchIdx = null;
        for (let j = Math.max(1, i - 3); j < i; j++) {
          const bj = bars[j];
          if (bj.vwap != null && bj.low <= bj.vwap * 1.002 && bj.close <= bj.vwap * 1.001) { touchIdx = j; break; }
        }
        if (touchIdx != null) {
          const before = touchIdx > 0 ? bars[touchIdx - 1] : null;
          const wasAbove = before && before.vwap != null && before.close > before.vwap;
          const pullLow = Math.min(...bars.slice(touchIdx, i).map(x => x.low));
          const swingFrom = Math.max(0, touchIdx - 7);
          const swingLow = touchIdx > swingFrom ? Math.min(...bars.slice(swingFrom, touchIdx).map(x => x.low)) : -Infinity;
          if (wasAbove && pullLow > swingLow) {
            cands.push(M(true, '回測均價線守住', '回測均價線守住（低點墊高）後收回均價線 ' + fmtPrice(vwap) + ' 上方', 1.0 + (mult || 0) * 0.2));
          }
        }
      }
      // ---- 賣點 ----
      if (i >= 3 && !orLowBreakDone && b.close < orLow) {
        orLowBreakDone = true;
        cands.push(M(false, '跌破開盤低點', '跌破開盤區間低點 ' + fmtPrice(orLow) + '，' + fmtMult(mult), (mult || 1.0) + 1.0));
      }
      if (i >= 3 && (mult || 0) >= 3.0 && b.low < priorLow && prev && b.close < prev.close) {
        cands.push(M(false, '爆量下殺', '爆量創盤中新低，' + fmtMult(mult), (mult || 3.0) + 1.5));
      }
      if (prev && vwap != null && prevVwap != null && prev.close >= prevVwap && b.close < vwap && (mult || 0) >= 1.2) {
        cands.push(M(false, '跌破均價線', '跌破均價線 ' + fmtPrice(vwap) + '，' + fmtMult(mult), (mult || 1.2) + 0.5));
      }
      // 跌破均價線 hold-confirmation (v51, mirror of the buy path).
      if (i >= 2 && vwap != null && prevVwap != null) {
        const b2 = bars[i - 2];
        const prevPathA = b2.vwap != null && b2.close >= b2.vwap && prev.close < prevVwap &&
          (prev.volMult || 0) >= 1.2;
        if (!prevPathA && b2.vwap != null && b2.close >= b2.vwap &&
            prev.close < prevVwap && b.close < vwap && (mult || 0) >= 0.8) {
          cands.push(M(false, '跌破均價線',
            '跌破均價線 ' + fmtPrice(vwap) + ' 後連續兩根5分K未收回，' + fmtMult(mult),
            (mult || 0.8) + 0.5, true));
        }
      }
      if (i >= 3 && b.high > priorHigh && pushVol > 0 && b.volume > 0 && b.volume < 0.5 * pushVol) {
        cands.push(M(false, '高檔量縮背離', '創盤中新高但量縮（' + fmtMult(mult) + '，不及前波推升量一半）', 1.2));
      }

      // Opening guard: single-bar events in the first 15 min need ≥1.5×
      // volume; hold-confirmed (two-bar) candidates already carry the
      // anti-whipsaw confirmation and pass (v51).
      const guarded = b.endEpoch <= sessionStartEpoch + OPENING_GUARD_SEC
        ? cands.filter(c => (c.volMult || 0) >= CONFIRM_VOL_MULT || c.confirmed2) : cands;

      for (const c of guarded) annotateQuality(c, bars, i, prevClose);
      const bySide = new Map();
      for (const c of guarded) {
        if (!bySide.has(c.buy) || c.strength > bySide.get(c.buy).strength) bySide.set(c.buy, c);
      }
      const collapsed = [...bySide.values()].sort((a, b2) => b2.strength - a.strength);
      let acceptedBuyThisBar = null;
      for (const cand of collapsed) {
        const opp = [...accepted].reverse().find(x => x.buy !== cand.buy);
        // Whipsaw guard: an opposite signal <30 min after the previous
        // accepted signal must clear volMult ≥2.5× AND ≥0.3% beyond VWAP;
        // otherwise it waits as pending instead of flipping the marker.
        const within = opp && (cand.epochSec - opp.epochSec < WHIPSAW_SEC);
        if (!within) {
          accepted.push(Object.assign({}, cand, { reason: finalizeReason(cand) }));
          acceptedBuyThisBar = cand.buy; pending = null;
        } else if (whipsawConfirmed(bars, i, cand.buy)) {
          accepted.push(Object.assign({}, cand, { reason: finalizeReason(cand, whipsawNote(bars, i, cand.buy)) }));
          acceptedBuyThisBar = cand.buy;
          if (pending && pending.buy === cand.buy) pending = null;
        } else {
          pending = { buy: cand.buy, cand, sinceBarIdx: i };
        }
      }
      const p = pending;
      if (p && acceptedBuyThisBar !== p.buy) {
        const opp = [...accepted].reverse().find(x => x.buy !== p.buy);
        const dist = vwapDist(b, p.buy);
        const windowPassed = opp && (b.endEpoch - opp.epochSec >= WHIPSAW_SEC) && dist != null && dist > 0;
        if (whipsawConfirmed(bars, i, p.buy) || windowPassed) {
          accepted.push(Object.assign({}, p.cand, {
            epochSec: b.endEpoch, price: b.close, volMult: b.volMult,
            reason: finalizeReason(p.cand, whipsawConfirmed(bars, i, p.buy) ? whipsawNote(bars, i, p.buy) : '')
          }));
          pending = null;
        } else if (i - p.sinceBarIdx > PENDING_MAX_BARS || reversalFailed(bars, i, p.buy)) {
          pending = null;
        }
      }
      // Push tracking skips bar0: opening-auction volume is not a
      // "push" any later bar can match (v51 false-divergence fix).
      if (i >= 1 && b.high > pushHigh) { pushHigh = b.high; pushVol = b.volume; }
    }
    return dedupeAndCap(applyUpgrades(accepted, bars, sessionStartEpoch));
  }

  // Marker chip layout — port of MinuteMath.layoutMarkerChips (v43):
  // buy chips below the point, sell above; nearby chips never overlap.
  function layoutMarkerChips(anchors, plotW, priceH, anchorGap, gap) {
    const placed = [];
    const overlaps = c => placed.some(p =>
      c.left - gap < p.left + p.width && c.left + c.width + gap > p.left &&
      c.top - gap < p.top + p.height && c.top + c.height + gap > p.top);
    for (const a of anchors) {
      const maxLeft = Math.max(0, plotW - a.chipW);
      const maxTop = Math.max(0, priceH - a.chipH);
      const baseLeft = Math.min(Math.max(a.x - a.chipW / 2, 0), maxLeft);
      const baseTop = Math.min(Math.max(a.buy ? a.y + anchorGap : a.y - anchorGap - a.chipH, 0), maxTop);
      let chosen = null;
      const xShifts = [0, 0.8, -0.8, 1.6, -1.6, 2.4, -2.4];
      outer:
      for (let stack = 0; stack <= 3; stack++) {
        const dy = stack * (a.chipH + gap) * (a.buy ? 1 : -1);
        for (const xs of xShifts) {
          const cand = {
            left: Math.min(Math.max(baseLeft + xs * a.chipW, 0), maxLeft),
            top: Math.min(Math.max(baseTop + dy, 0), maxTop),
            width: a.chipW, height: a.chipH
          };
          if (!overlaps(cand)) { chosen = cand; break outer; }
        }
      }
      placed.push(chosen || { left: baseLeft, top: baseTop, width: a.chipW, height: a.chipH });
    }
    return placed;
  }

  // Full-day replay (2026-12-21 cross-device convergence): signals are a
  // deterministic function of the day's closed 5-min bars, but a device
  // that only scans while its page is open accumulates a different subset
  // than one that scanned all morning (per-scan compute + type dedupe +
  // strength cap all depend on when scans ran). Replay recomputes over
  // every bar prefix and unions the markers, so any device holding the
  // same minutes reconstructs the identical signal set regardless of
  // when it opened. Prefix k = points up to bar k's end (compute() only
  // reads closed buckets, so the first point of bar k+1 merely closes
  // bar k without leaking its prices into bar k's VWAP).
  function replay(points, sessionStartEpoch, opts) {
    const bars = aggregate(points, sessionStartEpoch);
    if (bars.length < 4) return [];
    const pts = (points || []).filter(p => p.close > 0 && p.epochSec >= sessionStartEpoch)
      .slice().sort((a, b) => a.epochSec - b.epochSec);
    const byKey = new Map();
    for (let k = 4; k <= bars.length; k++) {
      const endK = bars[k - 1].endEpoch;
      const prefix = pts.filter(p => p.epochSec <= endK);
      for (const m of compute(prefix, sessionStartEpoch, opts)) {
        const key = (m.buy ? 'B' : 'S') + '|' + m.type + '|' + m.epochSec;
        const old = byKey.get(key);
        // A later prefix may upgrade a range signal (follow-through bar
        // now closed); the upgraded version replaces the range one so
        // every device converges on the confirmed 卡位 point.
        if (!old || (old.rangeBound && !m.rangeBound) ||
            (m.quality === 'breakout-confirmed' && old.quality !== 'breakout-confirmed')) {
          byKey.set(key, m);
        }
      }
    }
    return [...byKey.values()].sort((a, b) => a.epochSec - b.epochSec);
  }

  // Merge replayed signal records into the stored list by signal id
  // (date+code+side+type+barTime). Existing records keep their ack state;
  // reference fields (stop/target/rr/desc) refresh from the replay when
  // present. Notification gating: only signals confirmed within the last
  // `notifyWindowSec` (default 10 min) notify — older reconstructed
  // signals join the list silently so opening the page late never bursts
  // stale toasts (they still count as unacknowledged in the badge).
  // 盤中訊號通知 tech gate (user 2026-12-21): notification generation is
  // limited to 電子八大類 stocks, same official-industry gate as 卡位提醒
  // (PositionAlerts.TECH8 over data/industry_map.json). industryOf(code)
  // returns the official 產業別 or null; a missing industry is excluded
  // (never guessed) and reported in `missing` so the UI can note the
  // count. Only the notification pipeline is gated: detail-page markers
  // call compute() directly, and 緊盯 events come from TightWatch — both
  // stay ungated.
  function techGate(codes, industryOf, tech8) {
    const tech = [], missing = [];
    for (const code of codes || []) {
      const ind = industryOf ? industryOf(code) : null;
      if (!ind) missing.push(code);
      if (ind && tech8 && tech8.has(ind)) tech.push(code);
    }
    return { tech, missing };
  }

  const NOTIFY_WINDOW_SEC = 600;
  // Notification quality levels (2026-12-21 whipsaw/range gate):
  //  - 'range': 盤整洗盤 signal — never enters the notification list
  //    (merge drops it and removes a same-id legacy record);
  //  - 'lowRR': buy signal with R:R < 1:1 — list-only: shown dimmed
  //    marked 風報比低， excluded from badge/title counts, never toasts;
  //  - 'normal': full notification behavior. Sell signals are never
  //    R:R-downgraded.
  function recordRR(r) {
    if (!r) return null;
    if (r.rr != null) return r.rr;
    if (r.side === 'BUY' && r.price > 0 && r.stop > 0 && r.stop < r.price && r.target > r.price) {
      return (r.target - r.price) / (r.price - r.stop);
    }
    return null;
  }
  function notificationLevel(r) {
    if (!r) return 'normal';
    if (r.rangeBound || r.quality === 'range') return 'range';
    const rr = recordRR(r);
    if (r.side === 'BUY' && rr != null && rr < 1) return 'lowRR';
    return 'normal';
  }
  function mergeSignals(existing, replayed, nowSec, notifyWindowSec) {
    const win = notifyWindowSec != null ? notifyWindowSec : NOTIFY_WINDOW_SEC;
    const byId = new Map();
    for (const r of (existing || [])) if (r && r.id) byId.set(r.id, r);
    const fresh = [], notify = [], removed = [];
    for (const r of (replayed || [])) {
      if (!r || !r.id) continue;
      const prev = byId.get(r.id);
      const level = notificationLevel(r);
      if (level === 'range') {
        // Range-bound signals stay on the detail chart only; a legacy
        // record created before this gate is cleaned out of the list.
        if (prev) { byId.delete(r.id); removed.push(prev); }
        continue;
      }
      r.lowRR = level === 'lowRR';
      r.countsUnread = level === 'normal';
      // Upgraded range signals notify from their confirmation bar, not
      // the (possibly much earlier) cross bar.
      const freshAt = r.upgradedEpochSec != null ? r.upgradedEpochSec : r.epochSec;
      if (!prev) {
        byId.set(r.id, r);
        fresh.push(r);
        if (level === 'normal' && freshAt != null && nowSec - freshAt <= win) notify.push(r);
      } else {
        if (r.desc) prev.desc = r.desc;
        if (r.price != null) prev.price = r.price;
        if (r.stop != null) prev.stop = r.stop;
        if (r.target != null) prev.target = r.target;
        if (r.rr != null) prev.rr = r.rr;
        if (r.industry) prev.industry = r.industry;
        prev.rangeBound = false;
        prev.quality = r.quality || prev.quality || 'normal';
        prev.lowRR = level === 'lowRR';
        prev.countsUnread = level === 'normal';
        if (prev.epochSec == null && r.epochSec != null) prev.epochSec = r.epochSec;
        const newlyUpgraded = r.upgradedEpochSec != null && prev.upgradedEpochSec == null;
        if (r.upgradedEpochSec != null) prev.upgradedEpochSec = r.upgradedEpochSec;
        if (r.upgradedPrice != null) prev.upgradedPrice = r.upgradedPrice;
        if (newlyUpgraded && level === 'normal' && nowSec - r.upgradedEpochSec <= win) {
          fresh.push(prev);
          notify.push(prev);
        }
      }
    }
    const list = [...byId.values()].sort((a, b) =>
      ((a.epochSec || 0) - (b.epochSec || 0)) || String(a.id).localeCompare(String(b.id)));
    return { list, fresh, notify, removed };
  }

  function describe(m, indexMode, hm) {
    const side = indexMode ? (m.buy ? '轉強' : '轉弱') : (m.buy ? '買點' : '賣點');
    return hm + ' ' + side + '・' + m.type + '・價 ' + fmtPrice(m.price) + '・' + m.reason;
  }

  const api = { compute, replay, mergeSignals, techGate, notificationLevel, recordRR, NOTIFY_WINDOW_SEC, aggregate, dedupeAndCap, layoutMarkerChips, describe, fmtPrice, fmtMult,
    WHIPSAW_SEC, WHIPSAW_VOL_MULT, WHIPSAW_VWAP_DIST, RANGE_PCT_MAX, RANGE_VWAP_DIST, BREAKOUT_BEYOND, UPGRADE_WINDOW_SEC, UPGRADE_MOVE, rangeThresholdPct, VWAP_CROSS_TYPES, BREAKOUT_TYPES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.IntradaySignals = api;
})(typeof window !== 'undefined' ? window : globalThis);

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
(function (global) {
  'use strict';
  const BUCKET_SEC = 300;
  const MAX_PER_SIDE = 6;
  const DEDUPE_SEC = 900;
  const HYSTERESIS_SEC = 1200;
  const OPENING_GUARD_SEC = 900;
  const CONFIRM_VOL_MULT = 1.5;
  const PENDING_MAX_BARS = 6;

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
    const cap = list => list.length <= MAX_PER_SIDE ? list
      : list.slice().sort((a, b) => b.strength - a.strength).slice(0, MAX_PER_SIDE);
    return cap(kept.filter(m => m.buy)).concat(cap(kept.filter(m => !m.buy)))
      .sort((a, b) => a.epochSec - b.epochSec);
  }

  function compute(points, sessionStartEpoch) {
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

      const bySide = new Map();
      for (const c of guarded) {
        if (!bySide.has(c.buy) || c.strength > bySide.get(c.buy).strength) bySide.set(c.buy, c);
      }
      const collapsed = [...bySide.values()].sort((a, b2) => b2.strength - a.strength);
      let acceptedBuyThisBar = null;
      for (const cand of collapsed) {
        const opp = [...accepted].reverse().find(x => x.buy !== cand.buy);
        const within = opp && (cand.epochSec - opp.epochSec <= HYSTERESIS_SEC);
        if (!within) {
          accepted.push(cand); acceptedBuyThisBar = cand.buy; pending = null;
        } else if (strongConfirmed(bars, i, cand.buy)) {
          accepted.push(Object.assign({}, cand, { reason: cand.reason + confirmNote(cand.buy, cand.volMult) }));
          acceptedBuyThisBar = cand.buy;
          if (pending && pending.buy === cand.buy) pending = null;
        } else {
          pending = { buy: cand.buy, type: cand.type, reason: cand.reason, strength: cand.strength, sinceBarIdx: i };
        }
      }
      const p = pending;
      if (p && acceptedBuyThisBar !== p.buy) {
        if (strongConfirmed(bars, i, p.buy)) {
          accepted.push({ epochSec: b.endEpoch, buy: p.buy, type: p.type, reason: p.reason + confirmNote(p.buy, b.volMult), price: b.close, volMult: b.volMult, strength: p.strength });
          pending = null;
        } else if (i - p.sinceBarIdx > PENDING_MAX_BARS || reversalFailed(bars, i, p.buy)) {
          pending = null;
        }
      }
      // Push tracking skips bar0: opening-auction volume is not a
      // "push" any later bar can match (v51 false-divergence fix).
      if (i >= 1 && b.high > pushHigh) { pushHigh = b.high; pushVol = b.volume; }
    }
    return dedupeAndCap(accepted);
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
  function replay(points, sessionStartEpoch) {
    const bars = aggregate(points, sessionStartEpoch);
    if (bars.length < 4) return [];
    const pts = (points || []).filter(p => p.close > 0 && p.epochSec >= sessionStartEpoch)
      .slice().sort((a, b) => a.epochSec - b.epochSec);
    const byKey = new Map();
    for (let k = 4; k <= bars.length; k++) {
      const endK = bars[k - 1].endEpoch;
      const prefix = pts.filter(p => p.epochSec <= endK);
      for (const m of compute(prefix, sessionStartEpoch)) {
        const key = (m.buy ? 'B' : 'S') + '|' + m.type + '|' + m.epochSec;
        if (!byKey.has(key)) byKey.set(key, m);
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
  function mergeSignals(existing, replayed, nowSec, notifyWindowSec) {
    const win = notifyWindowSec != null ? notifyWindowSec : NOTIFY_WINDOW_SEC;
    const byId = new Map();
    for (const r of (existing || [])) if (r && r.id) byId.set(r.id, r);
    const fresh = [], notify = [];
    for (const r of (replayed || [])) {
      if (!r || !r.id) continue;
      const prev = byId.get(r.id);
      if (!prev) {
        byId.set(r.id, r);
        fresh.push(r);
        if (r.epochSec != null && nowSec - r.epochSec <= win) notify.push(r);
      } else {
        if (r.desc) prev.desc = r.desc;
        if (r.price != null) prev.price = r.price;
        if (r.stop != null) prev.stop = r.stop;
        if (r.target != null) prev.target = r.target;
        if (r.rr != null) prev.rr = r.rr;
        if (r.industry) prev.industry = r.industry;
        if (prev.epochSec == null && r.epochSec != null) prev.epochSec = r.epochSec;
      }
    }
    const list = [...byId.values()].sort((a, b) =>
      ((a.epochSec || 0) - (b.epochSec || 0)) || String(a.id).localeCompare(String(b.id)));
    return { list, fresh, notify };
  }

  function describe(m, indexMode, hm) {
    const side = indexMode ? (m.buy ? '轉強' : '轉弱') : (m.buy ? '買點' : '賣點');
    return hm + ' ' + side + '・' + m.type + '・價 ' + fmtPrice(m.price) + '・' + m.reason;
  }

  const api = { compute, replay, mergeSignals, techGate, NOTIFY_WINDOW_SEC, aggregate, dedupeAndCap, layoutMarkerChips, describe, fmtPrice, fmtMult };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.IntradaySignals = api;
})(typeof window !== 'undefined' ? window : globalThis);

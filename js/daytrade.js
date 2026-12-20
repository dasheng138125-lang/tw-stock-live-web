// 當沖精選五檔（虛擬） engine: the dls_1212 day-trade selection method adopted
// by the user 2026-12-20, parity with the APK design. Pure functions only —
// data fetching lives in data.js/app.js so this file is unit-testable.
//
// Nightly stage (basis = last completed trading day):
//   universe (built in data.js): prior-day gainers with volume >= 1,000 lots
//   or turnover rank <= 150 (listed+OTC).
//   filters (here): 5-day gain +2%~+15% （緩漲）, last-5-day avg volume >
//   prior-5-day avg volume （小放量）, basis-day volume ratio < 2.0 vs the
//   prior-20-day average （前一天沒有爆量）, MA5 > MA10 > MA20 with all
//   three rising （齊頭並進）. Bonus flag: 縮量漲停 (limit-up close on
//   shrinking volume vs the previous day).
// Intraday stages (evaluated live while the page is open, never backfilled):
//   trial high-open (web has no MIS trial feed -> honestly marked
//   試撮資料未開放； high-open is judged from the 09:00 open price),
//   09:00 gain within +2%~+4%, and by 09:04 an outer-share estimate from
//   minute direction （外盤估算（分鐘方向）) >= 60% with volume pace
//   >= 5% of the prior day's volume. All-pass -> 完整符合.
(function (global) {
  'use strict';

  const MAX_CANDIDATES = 5; // 當沖精選五檔： only the top 5 are shown/staged
  const GAIN5_MIN = 2.0, GAIN5_MAX = 15.0;
  const VOL_RATIO_MAX = 2.0;          // basis-day volume vs prior-20d avg must stay below this
  const OPEN_GAIN_MIN = 2.0, OPEN_GAIN_MAX = 4.0;  // 09:00 gain window (%)
  const OUTER_MIN_PCT = 60.0;         // outer-share estimate threshold (%)
  const PACE_MIN = 0.05;              // cumulative lots by 09:04 / prior-day lots
  const DISCLAIMER = '虛擬篩選・非投資建議，買不買自己判斷';
  const METHOD_NOTE = '方法：前一日漲幅排行挑量大股 → 5 日緩漲小放量、均線齊頭向上 → 次日高開、09:00 漲幅 +2~4%、09:04 前外盤估算佔優才算完整符合';

  function avg(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null; }
  function maAt(closes, endIdx, n) {
    if (endIdx - n + 1 < 0) return null;
    return avg(closes.slice(endIdx - n + 1, endIdx + 1));
  }
  function mmDd(iso) { return iso && iso.length === 10 ? iso.substring(5, 7) + '/' + iso.substring(8, 10) : iso; }

  // Nightly statistics for one stock from daily bars (ascending, fields
  // {date, open, high, low, close, volumeShares}). Bars after basisDate are
  // ignored. Returns null when history is too short (< 26 bars up to basis).
  function screenStats(code, name, ex, bars, basisDate) {
    const upto = (bars || []).filter(b => b && b.date <= basisDate && b.close > 0);
    if (upto.length < 26) return null;
    const n = upto.length;
    const last = upto[n - 1];
    if (last.date !== basisDate) return null; // basis bar must exist (no stale stand-in)
    const prev = upto[n - 2];
    const closes = upto.map(b => b.close);
    const vols = upto.map(b => b.volumeShares || 0);
    const basisClose = last.close;
    const priorGainPct = prev.close > 0 ? (basisClose / prev.close - 1) * 100 : null;
    const gain5Pct = closes[n - 6] > 0 ? (basisClose / closes[n - 6] - 1) * 100 : null;
    const volLots = Math.floor((last.volumeShares || 0) / 1000);
    const prior20Avg = avg(vols.slice(n - 21, n - 1));
    const volRatio = prior20Avg > 0 ? (last.volumeShares || 0) / prior20Avg : null;
    const avgVol5 = avg(vols.slice(n - 5, n));
    const avgVolPrior5 = avg(vols.slice(n - 10, n - 5));
    const volBuildRatio = avgVolPrior5 > 0 ? avgVol5 / avgVolPrior5 : null;
    const ma5 = maAt(closes, n - 1, 5), ma10 = maAt(closes, n - 1, 10), ma20 = maAt(closes, n - 1, 20);
    const ma5p = maAt(closes, n - 2, 5), ma10p = maAt(closes, n - 2, 10), ma20p = maAt(closes, n - 2, 20);
    const maAligned = ma5 != null && ma10 != null && ma20 != null &&
      ma5 > ma10 && ma10 > ma20 && ma5 > ma5p && ma10 > ma10p && ma20 > ma20p;
    const ma10DistPct = ma10 > 0 ? (basisClose / ma10 - 1) * 100 : null;
    const limitUp = priorGainPct != null && priorGainPct >= 9.5;
    const shrinkLimitUp = limitUp && (last.volumeShares || 0) < (prev.volumeShares || 0);
    return {
      code, name, ex, basisDate, basisClose, priorGainPct, gain5Pct,
      volLots, volRatio, volBuildRatio, ma5, ma10, ma20, maAligned,
      ma10DistPct, limitUp, shrinkLimitUp,
      priorDayVolShares: last.volumeShares || 0
    };
  }

  // Nightly filters (method steps 5 + 6a + 6b). Liquidity/gainer universe
  // filtering happens before this (data.js fetchDayGainers).
  function nightFilter(stats) {
    const fails = [];
    if (!stats) return { pass: false, fails: ['資料不足'] };
    if (stats.gain5Pct == null || stats.gain5Pct < GAIN5_MIN || stats.gain5Pct > GAIN5_MAX) fails.push('5日漲幅不在+2~15%');
    if (stats.volBuildRatio == null || stats.volBuildRatio <= 1.0) fails.push('近5日量能未墊高');
    if (stats.volRatio == null || stats.volRatio >= VOL_RATIO_MAX) fails.push('前一日量比≥2（爆量）');
    if (!stats.maAligned) fails.push('均線未齊頭向上');
    return { pass: fails.length === 0, fails };
  }

  // Rank passing candidates (<= MAX_CANDIDATES). 縮量漲停 first (method's
  // best case), then a transparent composite: volume ratio near the
  // "small expansion" band, 5-day gain mid-band, smaller MA10 distance.
  function rankScore(s) {
    let pts = 0;
    if (s.shrinkLimitUp) pts += 40;
    if (s.limitUp) pts += 8;
    const vr = s.volRatio != null ? s.volRatio : 2;
    pts += Math.max(0, 20 - Math.abs(vr - 1.4) * 14);          // 1.4x expansion sweet spot
    const g5 = s.gain5Pct != null ? s.gain5Pct : 0;
    pts += Math.max(0, 16 - Math.abs(g5 - 9) * 1.1);           // mid-band gentle rise
    const d10 = s.ma10DistPct != null ? s.ma10DistPct : 20;
    pts += Math.max(0, 16 - Math.max(0, d10 - 3) * 1.2);       // not too extended above MA10
    pts += Math.min(10, (s.volLots || 0) / 4000);              // liquidity tilt
    pts += Math.min(10, Math.max(0, (s.priorGainPct || 0)) * 1.2); // basis-day momentum (method step 2)
    return Math.round(pts * 10) / 10;
  }
  function rankCandidates(statsList) {
    return (statsList || [])
      .map(s => Object.assign({}, s, { rankScore: rankScore(s) }))
      .sort((a, b) => b.rankScore - a.rankScore || (b.volLots || 0) - (a.volLots || 0))
      .slice(0, MAX_CANDIDATES)
      .map((s, i) => Object.assign({}, s, { rank: i + 1 }));
  }

  // ---------- intraday stages ----------
  // Outer-share estimate from 1-minute bars: a minute counts as outer （外盤）
  // when it closes above its open (ties broken vs the previous minute close).
  // Only minutes inside [sessionStartEpoch, uptoEpoch] are used.
  function outerShare(points, sessionStartEpoch, uptoEpoch) {
    const pts = (points || [])
      .filter(p => p && p.epochSec >= sessionStartEpoch && p.epochSec <= uptoEpoch && p.close > 0)
      .sort((a, b) => a.epochSec - b.epochSec);
    if (!pts.length) return null;
    let outerVol = 0, innerVol = 0, cumVol = 0;
    let prevClose = null;
    for (const p of pts) {
      const v = p.volume || 0;
      cumVol += v;
      const o = p.open != null ? p.open : p.close;
      let outer = null;
      if (p.close > o) outer = true;
      else if (p.close < o) outer = false;
      else if (prevClose != null) outer = p.close >= prevClose;
      if (outer === true) outerVol += v;
      else if (outer === false) innerVol += v;
      prevClose = p.close;
    }
    const classified = outerVol + innerVol;
    return {
      outerPct: classified > 0 ? outerVol / classified * 100 : null,
      cumVol, minutes: pts.length,
      firstOpen: pts[0].open != null ? pts[0].open : pts[0].close,
      lastClose: pts[pts.length - 1].close
    };
  }

  // 09:00 stage: high-open (open > prior close) and gain at the 09:00
  // checkpoint inside +2%~+4%.
  function evalOpenStage(input) {
    const { openPrice, price0900, prevClose } = input || {};
    if (!(prevClose > 0) || !(price0900 > 0)) return { status: 'nodata', label: '資料不足' };
    const gainPct = (price0900 / prevClose - 1) * 100;
    const highOpen = openPrice != null && openPrice > prevClose;
    const inWindow = gainPct >= OPEN_GAIN_MIN && gainPct <= OPEN_GAIN_MAX;
    return {
      status: highOpen && inWindow ? 'pass' : 'fail',
      highOpen, gainPct,
      label: (highOpen ? '高開' : '未高開') + '・09:00 ' + (gainPct >= 0 ? '+' : '') + gainPct.toFixed(2) + '%'
    };
  }

  // 09:04 stage: outer-share estimate >= 60% and volume pace >= 5% of the
  // prior day's lots already traded.
  function evalOuterStage(input) {
    const { outerPct, cumLots, priorDayLots } = input || {};
    if (outerPct == null || !(priorDayLots > 0) || cumLots == null) return { status: 'nodata', label: '資料不足' };
    const pace = cumLots / priorDayLots;
    const pass = outerPct >= OUTER_MIN_PCT && pace >= PACE_MIN;
    return {
      status: pass ? 'pass' : 'fail', outerPct, pace,
      label: '外盤估算 ' + outerPct.toFixed(0) + '%・量能 ' + (pace * 100).toFixed(1) + '%（昨量）'
    };
  }

  function allPass(stages) {
    return !!stages && stages.open && stages.open.status === 'pass' &&
      stages.outer && stages.outer.status === 'pass';
  }

  // Stage checkpoint windows (Taipei minutes since midnight). A stage may
  // only be evaluated live inside its window; after the window it is
  // 未執行 forever (fairness: never backfilled).
  const STAGE_WINDOWS = {
    open: { from: 9 * 60, until: 9 * 60 + 5 },
    outer: { from: 9 * 60 + 4, until: 9 * 60 + 10 }
  };
  function stageState(stageKey, stages, nowMin) {
    const rec = stages && stages[stageKey];
    if (rec && rec.status && rec.status !== 'pending') return rec.status; // pass/fail/nodata/missed
    const w = STAGE_WINDOWS[stageKey];
    if (!w) return 'pending';
    if (nowMin > w.until) return 'missed';
    if (nowMin >= w.from) return 'due';
    return 'pending';
  }

  // ---------- next-day follow-through (archival, from the next bar) ----------
  function limitUpPrice(prevClose) {
    // TWSE tick ladder (simplified): price*1.10 floored to tick.
    const raw = prevClose * 1.10;
    const tick = raw < 10 ? 0.01 : raw < 50 ? 0.05 : raw < 100 ? 0.1 : raw < 500 ? 0.5 : raw < 1000 ? 1 : 5;
    return Math.floor(raw / tick) * tick;
  }
  function followThrough(basisClose, nextBar) {
    if (!nextBar || !(basisClose > 0)) return null;
    const lu = limitUpPrice(basisClose);
    return {
      date: nextBar.date,
      limitUpHit: nextBar.high >= lu - 1e-9,
      maxGainPct: (nextBar.high / basisClose - 1) * 100,
      closeVsOpenPct: nextBar.open > 0 ? (nextBar.close / nextBar.open - 1) * 100 : null,
      closePct: (nextBar.close / basisClose - 1) * 100,
      open: nextBar.open, high: nextBar.high, low: nextBar.low, close: nextBar.close
    };
  }
  function followLine(f) {
    if (!f) return '後續：—（次一交易日起追蹤）';
    const pct = v => (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
    return '次日（' + mmDd(f.date) + '）：' + (f.limitUpHit ? '盤中觸及漲停・' : '未漲停・') +
      '最高 ' + pct(f.maxGainPct) + '・收盤 ' + pct(f.closePct) +
      (f.closeVsOpenPct != null ? '（收vs開 ' + pct(f.closeVsOpenPct) + '）' : '');
  }

  // ---------- archive (90 days, by basis date) ----------
  const ARCHIVE_KEEP_DAYS = 90;
  function addDaysIso(iso, n) {
    const p = iso.split('-').map(Number);
    const d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n));
    return d.toISOString().slice(0, 10);
  }
  function archiveMerge(existing, entry) {
    const byDate = new Map();
    for (const e of existing || []) byDate.set(e.basisDate, e);
    byDate.set(entry.basisDate, entry);
    const sorted = [...byDate.values()].sort((a, b) => a.basisDate < b.basisDate ? 1 : -1);
    if (!sorted.length) return sorted;
    const cutoff = addDaysIso(sorted[0].basisDate, -ARCHIVE_KEEP_DAYS);
    return sorted.filter(e => e.basisDate >= cutoff);
  }
  function archiveDates(archive) {
    return [...new Set((archive || []).map(e => e.basisDate))].sort().reverse();
  }
  function neighborDate(dates, current, dir) {
    const sorted = dates.slice().sort().reverse();
    const idx = sorted.indexOf(current);
    if (idx < 0) return null;
    return sorted[dir < 0 ? idx + 1 : idx - 1] ?? null;
  }

  global.DayTradeEngine = {
    MAX_CANDIDATES, GAIN5_MIN, GAIN5_MAX, VOL_RATIO_MAX,
    OPEN_GAIN_MIN, OPEN_GAIN_MAX, OUTER_MIN_PCT, PACE_MIN,
    DISCLAIMER, METHOD_NOTE, STAGE_WINDOWS,
    screenStats, nightFilter, rankScore, rankCandidates,
    outerShare, evalOpenStage, evalOuterStage, allPass, stageState,
    limitUpPrice, followThrough, followLine,
    archiveMerge, archiveDates, neighborDate, mmDd
  };
})(typeof window !== 'undefined' ? window : globalThis);

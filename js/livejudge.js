// Faithful JS port of LiveJudge.kt （即時判斷 v1.5.6.40) + MinuteMath/PaperIntraday bits it needs.
// Time helpers use Asia/Taipei via Intl (browser local TZ may differ; Taipei has no DST).
(function (global) {
  'use strict';
  const fmtPrice = v => v == null ? '--' : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const signed = v => (v >= 0 ? '+' : '') + v.toFixed(1);

  // ---- Taipei time helpers ----
  function taipeiParts(epochSec) {
    const d = new Date(epochSec * 1000);
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, weekday: 'short' }).formatToParts(d);
    const o = {};
    for (const p of parts) o[p.type] = p.value;
    const dowMap = { Sun: 7, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    return { y: +o.year, mo: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute, s: +o.second, dow: dowMap[o.weekday] };
  }
  function taipeiDateIso(epochSec) {
    const p = taipeiParts(epochSec);
    return p.y + '-' + String(p.mo).padStart(2, '0') + '-' + String(p.d).padStart(2, '0');
  }
  function sessionStartEpoch(epochSec) {
    // Taipei is UTC+8 fixed (no DST): 09:00 Taipei = 01:00 UTC on that Taipei date.
    const p = taipeiParts(epochSec);
    return Date.UTC(p.y, p.mo - 1, p.d, 1, 0, 0) / 1000;
  }
  function inTradingWindow(epochSec) {
    const p = taipeiParts(epochSec);
    if (p.dow < 1 || p.dow > 5) return false;
    const mins = p.h * 60 + p.mi;
    return mins >= 9 * 60 && mins < 13 * 60 + 30;
  }
  function hms(epochSec) {
    const p = taipeiParts(epochSec);
    return String(p.h).padStart(2, '0') + ':' + String(p.mi).padStart(2, '0') + ':' + String(p.s).padStart(2, '0');
  }

  const SESSION_MINUTES = 270.0;
  const CHASE_GAIN_PCT = 5.0;
  const STALE_SEC = 60;

  // Intraday volume pace curve (APK v1.5.6.42 audit J1): typical cumulative
  // share of the day's volume by Taipei clock time (U-shaped day). The old
  // uniform elapsed/270 over-projected the front-loaded open by up to ×20.
  const PACE_CURVE = [
    [9 * 60, 0.02], [9 * 60 + 5, 0.10], [9 * 60 + 15, 0.16], [9 * 60 + 30, 0.22],
    [10 * 60, 0.35], [10 * 60 + 30, 0.45], [11 * 60, 0.55], [11 * 60 + 30, 0.63],
    [12 * 60, 0.70], [12 * 60 + 30, 0.78], [13 * 60, 0.88], [13 * 60 + 25, 0.96],
    [13 * 60 + 30, 1.0]
  ];
  function paceFractionAtMinute(minuteOfDay) {
    if (minuteOfDay <= PACE_CURVE[0][0]) return PACE_CURVE[0][1];
    if (minuteOfDay >= PACE_CURVE[PACE_CURVE.length - 1][0]) return 1.0;
    for (let i = 1; i < PACE_CURVE.length; i++) {
      const [m1, f1] = PACE_CURVE[i];
      if (minuteOfDay <= m1) {
        const [m0, f0] = PACE_CURVE[i - 1];
        const t = (minuteOfDay - m0) / (m1 - m0);
        return f0 + (f1 - f0) * t;
      }
    }
    return 1.0;
  }
  function sessionElapsedFraction(epochSec) {
    const p = taipeiParts(epochSec);
    return paceFractionAtMinute(p.h * 60 + p.mi);
  }
  // Scoring variant of withLiveBar (APK DetailApi.withLiveBarPaced): live bar
  // volume projected to full-day pace so 量比 compares like with like.
  // No volume yet -> prior-20-day average stands in (neutral pace).
  // Display bars keep actual cumulative volume. Off-hours: fraction 1.0.
  function paceLiveBarVolume(bars, nowSec) {
    const liveIdx = bars.map((b, i) => b.isLive ? i : -1).filter(i => i >= 0).pop();
    if (liveIdx == null) return bars;
    const live = bars[liveIdx];
    if (live.date !== taipeiDateIso(nowSec)) return bars;
    const frac = sessionElapsedFraction(nowSec);
    if (frac >= 1.0) return bars;
    let pacedVol;
    if (live.volumeShares > 0) pacedVol = Math.round(live.volumeShares / frac);
    else {
      const prior = bars.slice(0, liveIdx).slice(-20);
      pacedVol = prior.length ? Math.trunc(prior.reduce((s, b) => s + b.volumeShares, 0) / prior.length) : 0;
    }
    if (pacedVol === live.volumeShares) return bars;
    return bars.map((b, i) => i === liveIdx ? Object.assign({}, b, { volumeShares: pacedVol }) : b);
  }
  function withLiveBarPaced(bars, q, nowSec) {
    return paceLiveBarVolume(withLiveBar(bars, q), nowSec == null ? Math.floor(Date.now() / 1000) : nowSec);
  }

  // ---- chart forming bar (2026-12-21 fix: 當日K棒沒出來) ----
  // Root cause: quote dates arrive as YYYYMMDD (Cnyes ymdOf) while
  // bars use ISO dates, and withLiveBar compared them raw
  // ('20261221' !== '2026-12-21'), so today's candle never appended.
  // Scoring stays on completed bars (last completed close — the
  // established web methodology); only the K chart gains today's
  // forming candle, whose close feeds the chart's MA/Bollinger.
  function quoteDateIso(q) {
    const raw = String((q && q.date) || '').replace(/[^0-9]/g, '');
    if (raw.length !== 8) return '';
    return raw.slice(0, 4) + '-' + raw.slice(4, 6) + '-' + raw.slice(6, 8);
  }
  // Bars usable for score/verdict: completed trading days only. A
  // today-dated bar fetched mid-session is still forming, so it is
  // excluded during the trading window and included once the
  // session ends (official close). Future-dated rows are dropped.
  function completedBars(bars, nowSec) {
    const now = nowSec == null ? Math.floor(Date.now() / 1000) : nowSec;
    const today = taipeiDateIso(now);
    const inWin = inTradingWindow(now);
    return (bars || []).filter(b => b && b.date && b.date <= today && !(inWin && b.date === today));
  }
  // ---- post-close bridge + close-bar cache (2026-12-21) ----
  // Bug: after 13:30 the forming candle vanished while TWSE
  // STOCK_DAY had not published today's bar yet, so the chart
  // reverted to the previous trading day （聯發科 14:15 screenshot:
  // 資料日 12/18 with today's close in the header). Fix: once the
  // session for the quote's date has ended, synthesize that day's
  // bar from the quote OHLC (close = last price) as a bridge
  // (isPostClose) and persist it as the close-bar cache; when the
  // official bar lands it replaces the bridge (deduped by date)
  // and refreshes the cache. If the quote fetch fails post-close,
  // the cached close bar fills the gap (survives reloads, so a
  // next-morning visitor still sees yesterday's bar before the
  // official publish). Score/verdict stay on completedBars.
  const CLOSE_CACHE_PREFIX = 'twstock_closebar_';
  function closeCacheGet(code) {
    if (!code) return null;
    try {
      const raw = global.localStorage && global.localStorage.getItem(CLOSE_CACHE_PREFIX + String(code).toLowerCase());
      if (!raw) return null;
      const rec = JSON.parse(raw);
      return rec && rec.date && rec.close > 0 ? rec : null;
    } catch (e) { return null; }
  }
  function closeCacheSet(code, bar, source, nowSec) {
    if (!code || !bar || !bar.date || !(bar.close > 0)) return;
    try {
      if (!global.localStorage) return;
      global.localStorage.setItem(CLOSE_CACHE_PREFIX + String(code).toLowerCase(), JSON.stringify({
        date: bar.date, open: bar.open, high: bar.high, low: bar.low, close: bar.close,
        volumeShares: bar.volumeShares || 0, savedAt: nowSec, source: source || 'quote'
      }));
    } catch (e) { /* storage full/blocked: bridge still renders */ }
  }
  // Has the 09:00–13:30 session for `dateIso` ended by `nowSec`?
  function sessionEndedFor(dateIso, nowSec) {
    const today = taipeiDateIso(nowSec);
    if (dateIso < today) return true;
    if (dateIso > today) return false;
    const p = taipeiParts(nowSec);
    return p.h * 60 + p.mi >= 13 * 60 + 30;
  }
  function synthBarFromQuote(q, dateIso, existing) {
    const price = q.livePrice != null && q.livePrice > 0 ? q.livePrice : (q.price != null && q.price > 0 ? q.price : null);
    if (price == null) return null;
    const open = q.open != null && q.open > 0 ? q.open : price;
    let high = q.high != null && q.high > 0 ? q.high : price;
    let low = q.low != null && q.low > 0 ? q.low : price;
    high = Math.max(high, open, price);
    low = Math.min(low, open, price);
    const vol = Math.max((q.volumeLots || 0) * 1000, existing ? (existing.volumeShares || 0) : 0);
    return { date: dateIso, open, high, low, close: price, volumeShares: vol };
  }
  // Chart bars: completed bars plus today's forming candle during
  // 09:00–13:30 (isLive), or the post-close bridge candle once the
  // session ended but the official bar has not landed yet
  // (isPostClose; fromCache when served from the close-bar cache).
  // Weekends/holidays produce no phantom candle: the bridge date
  // is the quote's trade date, never a non-trading "today".
  function withFormingBar(bars, q, nowSec) {
    const now = nowSec == null ? Math.floor(Date.now() / 1000) : nowSec;
    const base = completedBars(bars, now);
    const today = taipeiDateIso(now);
    const lastBaseDate = base.length ? base[base.length - 1].date : '';
    const qDate = quoteDateIso(q);
    const code = q && q.code ? String(q.code).toLowerCase() : '';
    // Official bar for the quote's date is already in: it stands
    // alone and refreshes the close-bar cache.
    if (qDate && lastBaseDate >= qDate) {
      if (code && lastBaseDate === qDate) closeCacheSet(code, base[base.length - 1], 'official', now);
      return base;
    }
    if (qDate && qDate > lastBaseDate && qDate <= today) {
      const existing = (bars || []).find(b => b && b.date === qDate);
      if (inTradingWindow(now) && qDate === today) {
        if (q.livePrice != null && q.livePrice > 0) {
          const bar = synthBarFromQuote(q, qDate, existing);
          if (bar) return base.concat([Object.assign(bar, { isLive: true })]);
        }
      } else if (sessionEndedFor(qDate, now)) {
        const bar = synthBarFromQuote(q, qDate, existing);
        if (bar) {
          closeCacheSet(code, bar, 'quote', now);
          return base.concat([Object.assign(bar, { isPostClose: true })]);
        }
      }
    }
    // Quote missing/unusable: fill from the persistent close-bar
    // cache when it holds a newer completed day than the bars do.
    const cached = closeCacheGet(code);
    if (cached && cached.date > lastBaseDate && cached.date <= today && sessionEndedFor(cached.date, now)) {
      return base.concat([{
        date: cached.date, open: cached.open, high: cached.high, low: cached.low,
        close: cached.close, volumeShares: cached.volumeShares || 0,
        isPostClose: true, fromCache: true, cacheSavedAt: cached.savedAt || null
      }]);
    }
    return base;
  }
  function paceRatio(cumVolShares, avg20PriorShares, nowSec) {
    if (cumVolShares <= 0 || avg20PriorShares <= 0) return null;
    return (cumVolShares / sessionElapsedFraction(nowSec)) / avg20PriorShares;
  }
  function projectedVolumeShares(cumVolShares, nowSec) {
    return Math.trunc(cumVolShares / sessionElapsedFraction(nowSec));
  }

  // ---- MinuteMath / PaperIntraday (subset) ----
  function vwapSeries(points) {
    // APK MinuteMath: Σ(typical×v)/Σv with typical=(h+l+c)/3.
    const out = [];
    let pv = 0, vol = 0;
    for (const p of points) {
      if (p.volume > 0) { pv += ((p.high + p.low + p.close) / 3) * p.volume; vol += p.volume; }
      out.push(vol > 0 ? pv / vol : null);
    }
    return out;
  }
  function intradayCompute(points, price, scanEpochSec) {
    const notReady = { ready: false, vwapDistPct: null, vwapSlope30: null, openingRangeHigh: null, higherLows: false, intradayLowBreak: false };
    if (price <= 0 || scanEpochSec <= 0) return notReady;
    const start = sessionStartEpoch(scanEpochSec);
    const pts = points.filter(p => p.epochSec >= start && p.epochSec <= scanEpochSec && p.close > 0)
      .sort((a, b) => a.epochSec - b.epochSec);
    if (pts.length < 10) return notReady;
    if (pts[pts.length - 1].epochSec < scanEpochSec - 900) return notReady;
    const hasVolume = pts.some(p => p.volume > 0);
    let vwap;
    if (hasVolume) vwap = vwapSeries(pts);
    else { let sum = 0; vwap = pts.map((p, i) => { sum += p.close; return sum / (i + 1); }); }
    let vwapNow = null;
    for (let i = vwap.length - 1; i >= 0; i--) if (vwap[i] != null) { vwapNow = vwap[i]; break; }
    if (vwapNow == null || vwapNow <= 0) return notReady;
    const vwapDistPct = (price / vwapNow - 1.0) * 100.0;
    let idx30 = -1;
    for (let i = pts.length - 1; i >= 0; i--) if (pts[i].epochSec <= scanEpochSec - 1800) { idx30 = i; break; }
    const vwap30 = idx30 >= 0 ? vwap[idx30] : null;
    const vwapSlope30 = vwap30 != null ? vwapNow - vwap30 : null;
    let openingRangeHigh = null;
    for (const p of pts) if (p.epochSec < start + 1800) openingRangeHigh = openingRangeHigh == null ? p.high : Math.max(openingRangeHigh, p.high);
    const bucketLows = new Map();
    for (const p of pts) {
      const idx = Math.floor((p.epochSec - start) / 900);
      const bucketEnd = start + (idx + 1) * 900;
      if (bucketEnd > scanEpochSec) continue;
      if (!bucketLows.has(idx) || p.low < bucketLows.get(idx)) bucketLows.set(idx, p.low);
    }
    const lows = [...bucketLows.keys()].sort((a, b) => a - b).map(k => bucketLows.get(k));
    const higherLows = lows.length >= 2 && lows[lows.length - 1] > lows[lows.length - 2];
    const lowBreak = lows.length >= 2 && lows[lows.length - 1] < lows[lows.length - 2];
    return { ready: true, vwapDistPct, vwapSlope30, openingRangeHigh, higherLows, intradayLowBreak: lowBreak };
  }
  // Alert-scan variant (v1.5.6.50, APK PaperIntraday.computeAlert):
  // before 09:30 the 30-minute lookbacks cannot fire, so early
  // 卡位 slots use a since-open VWAP slope + completed 5-minute
  // higher lows + first-15-minute opening range. From 09:30 it
  // delegates to intradayCompute unchanged.
  function intradayComputeAlert(points, price, scanEpochSec) {
    const start = sessionStartEpoch(scanEpochSec);
    if (scanEpochSec >= start + 1800) return intradayCompute(points, price, scanEpochSec);
    const notReady = { ready: false, vwapDistPct: null, vwapSlope30: null, openingRangeHigh: null, higherLows: false, intradayLowBreak: false };
    if (price <= 0 || scanEpochSec <= 0) return notReady;
    const pts = points.filter(p => p.epochSec >= start && p.epochSec <= scanEpochSec && p.close > 0)
      .sort((a, b) => a.epochSec - b.epochSec);
    if (pts.length < 10) return notReady;
    if (pts[pts.length - 1].epochSec < scanEpochSec - 900) return notReady;
    const hasVolume = pts.some(p => p.volume > 0);
    let vwap;
    if (hasVolume) vwap = vwapSeries(pts);
    else { let sum = 0; vwap = pts.map((p, i) => { sum += p.close; return sum / (i + 1); }); }
    let vwapNow = null;
    for (let i = vwap.length - 1; i >= 0; i--) if (vwap[i] != null) { vwapNow = vwap[i]; break; }
    if (vwapNow == null || vwapNow <= 0) return notReady;
    const vwapDistPct = (price / vwapNow - 1.0) * 100.0;
    let vwapFirst = null;
    for (let i = 0; i < vwap.length; i++) if (vwap[i] != null) { vwapFirst = vwap[i]; break; }
    const vwapSlope = vwapFirst != null ? vwapNow - vwapFirst : null;
    let openingRangeHigh = null;
    for (const p of pts) if (p.epochSec < start + 900) openingRangeHigh = openingRangeHigh == null ? p.high : Math.max(openingRangeHigh, p.high);
    const bucketLows = new Map();
    for (const p of pts) {
      const idx = Math.floor((p.epochSec - start) / 300);
      const bucketEnd = start + (idx + 1) * 300;
      if (bucketEnd > scanEpochSec) continue;
      if (!bucketLows.has(idx) || p.low < bucketLows.get(idx)) bucketLows.set(idx, p.low);
    }
    const lows = [...bucketLows.keys()].sort((a, b) => a - b).map(k => bucketLows.get(k));
    const higherLows = lows.length >= 2 && lows[lows.length - 1] > lows[lows.length - 2];
    const lowBreak = lows.length >= 2 && lows[lows.length - 1] < lows[lows.length - 2];
    return { ready: true, vwapDistPct, vwapSlope30: vwapSlope, openingRangeHigh, higherLows, intradayLowBreak: lowBreak };
  }

  function atLimitUp(price, quote) {
    if (price <= 0 || !quote) return false;
    let limit;
    if (quote.limitUp != null && quote.limitUp > 0) limit = quote.limitUp;
    else if (quote.prevClose != null && quote.prevClose > 0) limit = global.PaperEngine.limitUpPrice(quote.prevClose);
    else return false;
    return price >= limit - 1e-6;
  }

  function vwapState(minutes, price, nowSec) {
    const start = sessionStartEpoch(nowSec);
    const pts = minutes.filter(p => p.epochSec >= start && p.epochSec <= nowSec && p.close > 0)
      .sort((a, b) => a.epochSec - b.epochSec);
    if (pts.length < 5 || price <= 0) return [null, null, false];
    const hasVolume = pts.some(p => p.volume > 0);
    let series;
    if (hasVolume) series = vwapSeries(pts);
    else { let sum = 0; series = pts.map((p, i) => { sum += p.close; return sum / (i + 1); }); }
    let vwap = null;
    for (let i = series.length - 1; i >= 0; i--) if (series[i] != null) { vwap = series[i]; break; }
    if (vwap == null || vwap <= 0) return [null, null, false];
    const distPct = (price / vwap - 1.0) * 100.0;
    const sig = intradayCompute(pts, price, nowSec);
    let weakening;
    if (sig.ready) {
      weakening = (sig.vwapDistPct ?? 0) < 0 && ((sig.vwapSlope30 ?? 0) < 0 || sig.intradayLowBreak);
    } else {
      let idx30 = -1;
      for (let i = pts.length - 1; i >= 0; i--) if (pts[i].epochSec <= nowSec - 1800) { idx30 = i; break; }
      const v30 = idx30 >= 0 ? series[idx30] : null;
      weakening = price < vwap && v30 != null && vwap < v30;
    }
    return [vwap, distPct, weakening];
  }

  function withLiveBar(bars, q) {
    if (!q || q.livePrice == null) return bars;
    const qDate = (q.date || '').replace(/\//g, '-');
    if (!qDate) return bars;
    const today = taipeiDateIso(Math.floor(Date.now() / 1000));
    if (qDate !== today) return bars;
    const live = q.livePrice;
    const open = q.open ?? live, high = q.high ?? live, low = q.low ?? live;
    const quoteVol = (q.volumeLots || 0) * 1000;
    const existing = bars.find(b => b.date === today);
    const existingVol = existing ? existing.volumeShares : 0;
    const liveBar = { date: today, open, high, low, close: live, volumeShares: Math.max(quoteVol, existingVol), isLive: true };
    const out = [];
    let replaced = false;
    for (const b of bars) {
      if (b.date === today) { out.push(liveBar); replaced = true; }
      else if (b.date < today) out.push(b);
    }
    if (!replaced) out.push(liveBar);
    return out;
  }

  function judge(bars, quote, minutes, chips, nowSec, sourceLabel) {
    const todayIso = taipeiDateIso(nowSec);
    const todayYmd = todayIso.replace(/-/g, '');
    const quoteToday = !!quote && quote.date === todayYmd;
    const liveMode = inTradingWindow(nowSec) && quoteToday && quote.livePrice != null;
    const completed = bars.filter(b => b.date < todayIso);
    const last20 = completed.slice(-20);
    const avg20PriorRaw = last20.length ? last20.reduce((a, b) => a + b.volumeShares, 0) / last20.length : 0;
    const avg20Prior = avg20PriorRaw > 0 ? avg20PriorRaw : 0;
    let liveBars, price, basisDate, pace;
    if (liveMode) {
      price = quote.livePrice;
      const cumShares = (quote.volumeLots || 0) * 1000;
      pace = paceRatio(cumShares, avg20Prior, nowSec);
      const projShares = cumShares > 0 ? projectedVolumeShares(cumShares, nowSec)
        : avg20Prior > 0 ? Math.trunc(avg20Prior) : 0;
      const liveBar = { date: todayIso, open: quote.open ?? price,
        high: Math.max(quote.high ?? price, price), low: Math.min(quote.low ?? price, price),
        close: price, volumeShares: projShares, isLive: true };
      liveBars = completed.concat([liveBar]);
      basisDate = todayIso;
    } else {
      liveBars = withLiveBar(bars, quote);
      price = liveBars.length ? liveBars[liveBars.length - 1].close : (quote ? quote.price || 0 : 0);
      basisDate = liveBars.length ? liveBars[liveBars.length - 1].date : todayIso;
      pace = null;
    }
    const quoteEpoch = quote ? quote.epochSec ?? null : null;
    const stale = liveMode && quoteEpoch != null && nowSec - quoteEpoch > STALE_SEC;
    const srcLabel = liveMode ? sourceLabel : '收盤';
    if (price <= 0 || liveBars.length < 25) {
      return { judgeEpochSec: nowSec, price, priceSourceLabel: srcLabel, quoteEpochSec: quoteEpoch,
        quoteStale: stale, offHours: !liveMode, basisDateIso: basisDate, pattern: '資料不足', rating: '中性',
        ratingLevel: 0, scoreTotal: 0, conclusionCategory: 'NODATA', conclusionText: '資料不足，先看價格就好',
        stopPrice: null, stopLabel: null, stopDistPct: null, hardStopPrice: price * 0.94,
        target1Price: null, target1Kind: null, target1Pct: null, target2Price: null, rrRatio: null,
        entryE: null, gainPct: null, dist10Pct: null, ma10: null, vwap: null, vwapDistPct: null,
        vwapWeakening: false, paceRatio: pace, atLimitUp: false, guardrailNotes: [], sufficient: false };
    }
    const ind = global.Indicators.compute(liveBars);
    let chipsAssess = null;
    if (chips) {
      const volLotsByDate = {};
      for (const b of liveBars) volLotsByDate[b.date] = Math.floor(b.volumeShares / 1000);
      chipsAssess = global.ChipsVerdict.assess(chips, volLotsByDate);
    }
    const score = global.BullBear.score(liveBars, ind, chipsAssess);
    const verdict = global.PatternVerdict.analyze(liveBars, ind, score, chips, false, false);
    const advice = verdict.priceAdvice;
    const ma10 = ind.ma10;
    const dist10 = (ma10 != null && ma10 > 0) ? (price / ma10 - 1.0) * 100.0 : null;
    let gainPct = null;
    if (quote && quote.changePct != null && quoteToday) gainPct = quote.changePct;
    else if (liveBars.length >= 2 && liveBars[liveBars.length - 2].close > 0) gainPct = (price / liveBars[liveBars.length - 2].close - 1.0) * 100.0;
    const [vwap, vwapDist, weakening] = liveMode ? vwapState(minutes || [], price, nowSec) : [null, null, false];
    const limitUpNow = liveMode && atLimitUp(price, quote);

    let category = advice ? advice.category : 'WAIT';
    const notes = [];
    if (limitUpNow) { category = 'LIMITUP'; notes.push('漲停鎖住，買不到'); }
    else if ((category === 'BUY' || category === 'POSITION') && gainPct != null && gainPct > CHASE_GAIN_PCT) {
      category = 'WAIT'; notes.push('盤中漲幅已逾 +5%，不追價');
    } else if ((category === 'BUY' || category === 'POSITION') && weakening) {
      category = 'WAIT'; notes.push('現價在均價線下且走弱，先降一級觀察');
    }
    if (category === 'WAIT' && weakening && !notes.some(t => t.includes('均價線')) &&
        verdict.pattern !== '破線轉弱' && verdict.pattern !== '空方破線') {
      notes.push('現價在均價線下且走弱');
    }
    const rr = advice ? advice.riskRewardRatio : null;
    const entryE = advice ? advice.entryPrice2To1 : null;
    let conclusionText;
    if (category === 'LIMITUP') conclusionText = '漲停鎖住，買不到；等打開或回檔再評估';
    else if (category === 'BUY') conclusionText = '可留意買進（虛擬）';
    else if (category === 'POSITION') conclusionText = '可留意卡位（虛擬）';
    else if (category === 'NOCHASE') conclusionText = '不建議追價';
    else if (category === 'NOBUY') conclusionText = '不建議買';
    else {
      conclusionText = '先觀察';
      if (notes.length) conclusionText += '：' + notes.join('；');
      else if (rr != null && !global.RiskReward.passes(rr)) conclusionText += '：風險報酬比不足（約 ' + global.RiskReward.format(rr) + '）';
      else conclusionText += '：等十日線轉上再評估';
      if (rr != null && !global.RiskReward.passes(rr) && entryE != null && !notes.some(t => t.includes('風險報酬比'))) {
        conclusionText += '；風險報酬比不足（約 ' + global.RiskReward.format(rr) + '）';
      }
    }
    const t1 = advice ? advice.riskRewardTargetPrice : null;
    const t2raw = advice ? advice.breakoutTargetPrice : null;
    const t2 = (t2raw != null && (t1 == null || t2raw > t1)) ? t2raw : null;
    return { judgeEpochSec: nowSec, price, priceSourceLabel: srcLabel, quoteEpochSec: quoteEpoch,
      quoteStale: stale, offHours: !liveMode, basisDateIso: basisDate, pattern: verdict.pattern,
      rating: verdict.rating, ratingLevel: verdict.ratingLevel, scoreTotal: score.total,
      conclusionCategory: category, conclusionText,
      stopPrice: advice ? advice.stopPrice : null, stopLabel: advice ? advice.stopLabel : null,
      stopDistPct: advice ? advice.stopDistPct : null, hardStopPrice: price * 0.94,
      target1Price: t1, target1Kind: advice ? advice.riskRewardTargetKind : null,
      target1Pct: t1 != null ? (t1 / price - 1.0) * 100.0 : null,
      target2Price: t2, rrRatio: rr, entryE, gainPct, dist10Pct: dist10, ma10,
      vwap, vwapDistPct: vwapDist, vwapWeakening: weakening, paceRatio: pace,
      atLimitUp: limitUpNow, guardrailNotes: notes, sufficient: verdict.sufficient && advice != null };
  }

  function lines(r) {
    const out = [];
    if (r.offHours) {
      out.push({ text: '非盤中・以 ' + r.basisDateIso.replace(/-/g, '/') + ' 收盤價判斷・現價 ' + fmtPrice(r.price), kind: 'header' });
    } else {
      out.push({ text: '判斷時間 ' + hms(r.judgeEpochSec) + '・現價 ' + fmtPrice(r.price) + '（' + r.priceSourceLabel + '）' +
        (r.quoteStale && r.quoteEpochSec != null ? '・報價可能延遲（報價時間 ' + hms(r.quoteEpochSec) + '）' : ''), kind: 'header' });
    }
    if (!r.sufficient) {
      out.push({ text: '結論：' + r.conclusionText, kind: 'conclusion' });
      out.push({ text: '虛擬建議・非投資建議，買不買自己判斷', kind: 'disclaimer' });
      return out;
    }
    out.push({ text: '線型：' + r.pattern + '・評比 ' + r.rating + '・評分 ' + r.scoreTotal + (r.offHours ? '（收盤重算）' : '（盤中即時重算）'), kind: 'info' });
    out.push({ text: '結論：' + r.conclusionText, kind: 'conclusion' });
    if (r.conclusionCategory === 'NOBUY') {
      out.push({ text: '等站回十日線 ' + fmtPrice(r.ma10) + ' 再評估（跌破十日線不接）', kind: 'stop' });
    } else {
      if (r.stopPrice != null) {
        const label = r.stopLabel === '月線-3%' ? '月線-3%（卡位失敗線）' : '十日線';
        out.push({ text: '若以現價進場：止損 ' + fmtPrice(r.stopPrice) + '（收盤跌破' + label + '，距 ' + (r.stopDistPct != null ? signed(r.stopDistPct) : '--') + '%）；硬止損參考 -6% ' + fmtPrice(r.hardStopPrice), kind: 'stop' });
      }
      if (r.target1Price != null) {
        out.push({ text: '停利：第一 ' + fmtPrice(r.target1Price) + '（' + (r.target1Kind || '目標') + '，' + (r.target1Pct != null ? signed(r.target1Pct) : '--') + '%）' +
          (r.target2Price != null ? '；帶量突破第二 ' + fmtPrice(r.target2Price) : '') + '；沿十日線抱，破線再走', kind: 'target' });
      }
      if (r.rrRatio != null) {
        out.push({ text: '風險報酬比：約 ' + global.RiskReward.format(r.rrRatio) +
          (global.RiskReward.passes(r.rrRatio) ? '（報酬是二、風險是一，已達 2:1 門檻）' : '（未達 2:1 門檻）'), kind: 'rr' });
      }
      if (r.rrRatio != null && !global.RiskReward.passes(r.rrRatio) && r.entryE != null) {
        out.push({ text: '卡位價：回檔至 ' + fmtPrice(r.entryE) + ' 以下（十日線附近），風險報酬比才達 2:1', kind: 'note' });
      }
    }
    const stateParts = [];
    if (r.offHours) stateParts.push('非盤中，不計均價線與量比');
    else {
      if (r.vwap != null && r.vwapDistPct != null) stateParts.push('均價線 ' + fmtPrice(r.vwap) + '（現價在均價線' + (r.vwapDistPct >= 0 ? '上' : '下') + ' ' + signed(r.vwapDistPct) + '%）');
      else stateParts.push('均價線資料不足');
      stateParts.push('量比推估 ' + (r.paceRatio != null ? r.paceRatio.toFixed(2) : '--'));
    }
    if (r.dist10Pct != null) stateParts.push('距十日線 ' + signed(r.dist10Pct) + '%');
    if (r.gainPct != null) stateParts.push((r.offHours ? '漲跌' : '盤中漲幅') + ' ' + signed(r.gainPct) + '%');
    out.push({ text: '盤中狀態：' + stateParts.join('・'), kind: 'info' });
    out.push({ text: '虛擬建議・非投資建議，買不買自己判斷', kind: 'disclaimer' });
    return out;
  }

  global.TaipeiTime = { taipeiParts, taipeiDateIso, sessionStartEpoch, inTradingWindow, hms };
  global.PaperIntraday = { compute: intradayCompute, computeAlert: intradayComputeAlert, sessionStartEpoch };
  global.LiveJudge = { judge, lines, inTradingWindow, taipeiDateIso, hms, withLiveBar, withLiveBarPaced, paceLiveBarVolume, paceFractionAtMinute, sessionStartEpoch, quoteDateIso, completedBars, withFormingBar, closeCacheGet, closeCacheSet, sessionEndedFor };
})(window);

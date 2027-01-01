// 台股即時看盤 web app. Mirrors the APK's tabs and logic (老王 score/verdict,
// R:R gate, 精選， penguin paper trading, 卡位提醒） with browser-honest limits:
// penguin scans only while the page is open; missed slots are 未執行， never backfilled.
(function () {
  'use strict';
  const D = window.TwData, TT = window.TaipeiTime;
  const LS = D.LS;
  // Scan pool = previous-day turnover Top200 (user 2026-12-21 12:42);
  // single source of truth lives in data.js.
  const POOL_SIZE = D.POOL_SIZE || 150;
  const dtYield = () => new Promise(r => setTimeout(r, 0));
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- formatting (Fmt.kt port) ----------
  const Fmt = {
    price(v) { return v == null || isNaN(v) ? '--' : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); },
    pct(v) { return v == null || isNaN(v) ? '--' : (v > 0 ? '+' : '') + v.toFixed(2) + '%'; },
    pct1(v) { return v == null || isNaN(v) ? '--' : (v > 0 ? '+' : '') + v.toFixed(1) + '%'; },
    signedInt(v) { return v == null ? '--' : (v > 0 ? '+' : '') + Math.round(v).toLocaleString('en-US'); },
    lots(v) {
      if (v == null) return '--';
      // Fmt.kt parity: only non-negative values convert to 萬張.
      return v >= 10000 ? (v / 10000).toFixed(1) + ' 萬張' : Math.round(v).toLocaleString('en-US') + ' 張';
    },
    money(v) {
      if (v == null) return '--';
      const a = Math.abs(v);
      const r0 = x => (x < 0 ? -1 : 1) * Math.round(Math.abs(x)); // DecimalFormat half-up
      if (a >= 1e8) return (r0(v / 1e6) / 100).toFixed(2) + ' 億';
      if (a >= 1e4) return r0(v / 1e4).toLocaleString('en-US') + ' 萬';
      return r0(v).toLocaleString('en-US') + ' 元';
    },
    int(v) { return v == null ? '--' : Math.round(v).toLocaleString('en-US'); },
    dateSlash(iso) { return iso ? iso.replace(/-/g, '/') : '--'; },
    mmdd(iso) { return iso ? iso.slice(5).replace('-', '/') : '--'; }
  };
  function chgClass(v) { return v == null ? 'flat' : v > 0 ? 'up' : v < 0 ? 'down' : 'flat'; }
  // Institutional cell with ▲▼ glyph (APK: buy red ▲ / sell green ▼, zero plain).
  function instiCell(v) {
    if (v == null) return '<span class="flat">--</span>';
    const arrow = v > 0 ? '▲' : v < 0 ? '▼' : '';
    return '<span class="' + chgClass(v) + '">' + arrow + Fmt.signedInt(v) + '</span>';
  }
  function scoreBadgeClass(total) { return total >= 55 ? 'bull' : total < 45 ? 'bear' : 'neutral'; }

  // ---------- state ----------
  const S = {
    nameIndex: new Map(),      // code -> {code,name,ex}
    sectorInfo: new Map(),     // code -> {industry, group, isTech}
    industryMap: {},           // code -> official 產業別 (industry_map.json)
    quotes: {},                // codeLower -> quote
    quoteSource: '',
    pool: [],                  // [{code,name,ex,prevValue}]
    ranking: [],               // published Top200 [{code,name,ex}] in order
    // Ranking display mode (user 2026-12-21): 成交值｜分數｜漲幅 toggle;
    // the chosen mode persists as the remembered default （預設排行）.
    rankMode: (m => (m === 'gap' || m === 'gapShort') ? 'gapLong' : ['score', 'change', 'gapLong', 'strong'].includes(m) ? m : 'turnover')(LS.get('rank_mode', 'turnover')), // short ranking removed (user 2026-12-30: 不做空)
    rankingComplete: false,
    gapShowAll: false,         // 開口排行 expand beyond top 50 （更多）
    rankingNote: '',
    computed: new Map(),       // code -> {bars, ind, score, verdict, chips, series, quote}
    computing: new Set(),
    scoreFailed: new Set(),    // codes whose score timed out/failed (show 資料不足）
    scoreCached: new Set(),    // codes resolved from the persistent score cache
    indexBars: [],
    indexBarsStale: false,     // true when showing cache/snapshot after a failed refresh
    marketScore: null,
    marketScoreFromCache: false,
    marketScoreFailed: false,  // no score computable and load finished -> show retry, not 計算中
    breadthPct: null,          // % of pool quotes up (APK market-score blend)
    txf: null,
    holder: null,              // fetchHolderChanges result
    picksArchive: LS.get('picks_archive', []),
    picksDate: null,
    watchlist: LS.get('watchlist', null) || ['2330', '2308', '2317', '2454', '0050', '00878', '2412', '2881', '2603', '3008'],
    usWatchlist: LS.get('us_watchlist', null) || null,
    usQuotes: {},
    usComputed: new Map(),
    detail: null,              // {code, ex, list, index, kind: 'tw'|'index'|'txf'|'us'}
    chart: null,
    judge: null,               // {result, price}
    paper: null,
    alertsToday: [],
    feed: null,
    booted: false
  };
  // Trimmed 2026-12-23 (user: 「美股自選抓太多，留跟台灣供應鏈比較相關的十隻就好」):
  // 10 Taiwan-supply-chain core stocks + SOXX/QQQ indices kept separately.
  const US_DEFAULTS = [
    ['NVDA', '英偉達', 'STOCK'], ['AMD', '美國超微公司', 'STOCK'], ['AVGO', '博通', 'STOCK'],
    ['MRVL', '邁威爾科技', 'STOCK'], ['QCOM', '高通', 'STOCK'], ['MU', '美光科技', 'STOCK'],
    ['ASML', '阿斯麥', 'STOCK'], ['AMAT', '應用材料', 'STOCK'], ['TSM', '台積電', 'STOCK'],
    ['SMCI', '超微電腦', 'STOCK'],
    ['SOXX', '費城半導體（SOXX）', 'INDEX'], ['QQQ', '那斯達克100（QQQ）', 'INDEX']
  ].map(a => ({ symbol: a[0], name: a[1], kind: a[2], yahooSymbol: a[3] || a[0] }));
  if (!S.usWatchlist) S.usWatchlist = US_DEFAULTS.slice();
  // One-time trim of the stored 31-symbol list to the core above; the flag
  // keeps later manual re-adds from being trimmed again.
  if (!LS.get('us_watchlist_trim20261223', false)) {
    const keep = new Set(US_DEFAULTS.map(x => x.symbol));
    const trimmed = S.usWatchlist.filter(x => keep.has(x.symbol));
    S.usWatchlist = trimmed.length ? trimmed : US_DEFAULTS.slice();
    // Add newly-included core names (QCOM/AMAT) missing from the old list.
    for (const d of US_DEFAULTS) if (!S.usWatchlist.some(x => x.symbol === d.symbol)) S.usWatchlist.push({ ...d });
    S.usWatchlist.sort((a, b) => US_DEFAULTS.findIndex(d => d.symbol === a.symbol) - US_DEFAULTS.findIndex(d => d.symbol === b.symbol));
    LS.set('us_watchlist', S.usWatchlist);
    LS.set('us_watchlist_trim20261223', true);
  }
  // Index/futures entries use liquid US ETFs via Cnyes (SOX→SOXX, NQ→QQQ,
  // MGC→GLD, CL→USO): fetchUsQuote treats them as STOCK symbols.
  for (const x of S.usWatchlist) if (x.kind !== 'STOCK') x.fetchSymbol = x.symbol;

  function metaOf(code) {
    const m = S.nameIndex.get(code) || S.nameIndex.get(String(code).toUpperCase());
    if (m) return m;
    const sec = S.sectorInfo.get(code);
    return { code, name: sec ? sec.name || code : code, ex: sec ? sec.ex : 'tse' };
  }
  function quoteOf(code) { return S.quotes[String(code).toLowerCase()] || null; }
  // Yesterday's actual total lots (攻擊量 gate denominator): last
  // completed bar strictly before the DISPLAYED session date.
  // Cutoff must be the session date, not today: next morning the
  // chart still shows yesterday's session, and b.date < today then
  // picks yesterday's own full-day bar as denominator, compressing
  // 預估量倍數 below 1.5× and eating the 搶買 marker (4979 12/22
  // 09:19 @304.5 vanished on 12/23 morning; same bug as APK v56).
  function prevDayVolumeLotsOf(code, beforeIso) {
    const cutoff = beforeIso || D.todayIso();
    const c = S.computed.get(String(code).toUpperCase());
    if (c && c.liveBars) {
      const y = [...c.liveBars].reverse().find(b => b.date < cutoff);
      if (y && y.volumeShares > 0) return y.volumeShares / 1000;
    }
    // Feed fallback (server publishes prevDayVolumeLots): post-close
    // the score-cache shortcut never loads computed, so 量增% cells
    // stayed empty all evening (2026-12-23 23:03).
    if (S.feed && S.feed.date === cutoff && S.feed.signalsByCode) {
      const e = S.feed.signalsByCode[String(code).toUpperCase()];
      if (e && e.prevDayVolumeLots > 0) return e.prevDayVolumeLots;
    }
    return null;
  }

  // ---------- minute store (APK MinuteStore parity: last 3 trading days) ----------
  // v2 format stores full OHLCV per point: [epoch, open, high, low, close, volume].
  // (v1 stored p.price/cumVolumeShares which fetch points never carry, so every
  // round-tripped series rendered blank — new key drops the corrupt entries.)
  const MinuteStore = {
    key(code) { return 'minutes_v2_' + String(code).toLowerCase(); },
    load(code) { return LS.get(this.key(code), null); }, // {days: {iso: [[epoch,o,h,l,c,v],...]}}
    save(code, points) {
      if (!points || !points.length) return;
      const byDay = {};
      for (const p of points) {
        if (!(p.close > 0) || !isFinite(p.epochSec)) continue;
        const iso = TT.taipeiDateIso(p.epochSec);
        (byDay[iso] = byDay[iso] || []).push([p.epochSec, p.open ?? p.close, p.high ?? p.close, p.low ?? p.close, p.close, p.volume || 0]);
      }
      const prev = this.load(code);
      const days = prev && prev.days ? prev.days : {};
      for (const [iso, arr] of Object.entries(byDay)) {
        // Merge by epoch, never overwrite: a shorter/truncated fetch
        // (e.g. a 12:30 snapshot re-saved after close) must not erase
        // later points already stored for that day (user 2026-12-29:
        // index 分時 stuck at 12:30 after close, repeatedly).
        const merged = new Map((days[iso] || []).map(a => [a[0], a]));
        for (const a of arr) merged.set(a[0], a);
        const out = [...merged.values()].sort((x, y) => x[0] - y[0]);
        // Today is kept from the first forming bar (arr.length 1–4 at
        // the open); past days still need >=5 to count as a session.
        if (out.length >= 5 || iso === D.todayIso()) days[iso] = out;
      }
      const keys = Object.keys(days).sort();
      while (keys.length > 3) delete days[keys.shift()];
      LS.set(this.key(code), { days });
    },
    latest(code) {
      const st = this.load(code);
      if (!st || !st.days) return null;
      const keys = Object.keys(st.days).sort().reverse();
      for (const iso of keys) {
        const points = (st.days[iso] || [])
          .filter(a => Array.isArray(a) && a.length >= 6 && a[4] > 0 && isFinite(a[0]))
          .map(a => ({ epochSec: a[0], open: a[1], high: a[2], low: a[3], close: a[4], volume: a[5] || 0 }))
          .sort((x, y) => x.epochSec - y.epochSec);
        if (points.length >= 5 || (iso === D.todayIso() && points.length >= 1)) return { points, dateIso: iso };
      }
      return null;
    },
    // Cross-midnight sessions (TXF night 15:00–05:00): calendar-day
    // buckets split one session in two, and latest() returning only
    // the newest bucket dropped the previous evening 15:00–23:59
    // (user 2026-12-24 07:52: chart showed only 00:30–05:00).
    // Merge every stored bucket; sessionWindow cuts the session.
    latestMerged(code) {
      const st = this.load(code);
      if (!st || !st.days) return null;
      const points = [];
      for (const iso of Object.keys(st.days).sort()) {
        for (const a of (st.days[iso] || [])) {
          if (Array.isArray(a) && a.length >= 6 && a[4] > 0 && isFinite(a[0])) {
            points.push({ epochSec: a[0], open: a[1], high: a[2], low: a[3], close: a[4], volume: a[5] || 0 });
          }
        }
      }
      points.sort((x, y) => x.epochSec - y.epochSec);
      if (!points.length) return null;
      return { points, dateIso: TT.taipeiDateIso(points[points.length - 1].epochSec) };
    }
  };

  // Latest-session window for a (possibly multi-day) minute series.
  // TW day session: 09:00–13:30 of the last point's Taipei date. TXF night
  // session points after midnight belong to the previous 15:00 start.
  function sessionWindow(points, opts) {
    const pts = (points || []).filter(p => p && p.close > 0 && isFinite(p.epochSec))
      .slice().sort((a, b) => a.epochSec - b.epochSec);
    if (!pts.length) return { points: [], start: null, dateIso: null };
    const last = pts[pts.length - 1];
    const dayStart = TT.sessionStartEpoch(last.epochSec);
    let start, end, sessionMinutes = 270, night = false;
    const lastHour = +TT.hms(last.epochSec).slice(0, 2);
    const lastMin = lastHour * 60 + (+TT.hms(last.epochSec).slice(3, 5));
    // Night session also covers the post-close morning: last point
    // 05:00 (or just before) viewed at 07:51 is still last night's
    // session, until the day session opens 08:45.
    if (opts && opts.txf && (lastMin >= 15 * 60 || lastMin < 8 * 60 + 45)) {
      // 電子盤 (user 2026-12-23 15:45): night axis 15:00–05:00
      // (840 min), not the 09:00 day axis squeezing data right.
      night = true; sessionMinutes = 840;
      start = lastHour >= 15 ? dayStart + 6 * 3600 : dayStart - 18 * 3600;
      end = start + 840 * 60 + 180;
    }
    else if (last.epochSec >= dayStart) { start = dayStart; end = dayStart + 270 * 60 + 180; }
    else { start = dayStart - 18 * 3600; end = last.epochSec; } // TXF night session
    let sess = pts.filter(p => p.epochSec >= start && p.epochSec <= end);
    if (sess.length < 5 && !night) { // fallback: last Taipei date present
      const iso = TT.taipeiDateIso(last.epochSec);
      sess = pts.filter(p => TT.taipeiDateIso(p.epochSec) === iso);
      start = sess.length ? TT.sessionStartEpoch(sess[0].epochSec) : dayStart;
    }
    return { points: sess, start, dateIso: TT.taipeiDateIso(last.epochSec), sessionMinutes, night };
  }
  function hmOf(epochSec) { return TT.hms(epochSec).slice(0, 5); }
  // Merge fetched + stored minute points by epoch. Rendering must use
  // this, NOT MinuteStore.latest() alone: if the LS save silently
  // fails (quota full of other stocks' minutes), latest() returns the
  // old truncated series forever and the chart stays stuck at e.g.
  // 12:33 after close even though the fetch returned 13:30
  // (user 2026-12-29, t00 + o00 both stuck).
  function mergeMinutePoints(a, b) {
    const m = new Map();
    for (const p of (a || [])) if (p && isFinite(p.epochSec)) m.set(p.epochSec, p);
    for (const p of (b || [])) if (p && isFinite(p.epochSec)) m.set(p.epochSec, p);
    return [...m.values()].sort((x, y) => x.epochSec - y.epochSec);
  }
  // Is today's day-session minute series complete (reached 13:30)?
  // Used to keep refreshing an open detail chart after close until
  // the closing points land, instead of freezing at whatever time
  // the page was opened (index detail had NO refresh at all and
  // tickTimers stops at 13:30 — user 2026-12-29 stuck at 12:30).
  function minutesDayComplete(points) {
    if (!points || !points.length) return false;
    const sess = sessionWindow(points);
    if (!sess.points.length || sess.dateIso !== D.todayIso()) return false;
    const last = sess.points[sess.points.length - 1];
    return hmOf(last.epochSec) >= '13:30';
  }
  // Arm the 45s detail-minutes refresh shared by stock/index/TXF
  // detail. tickTimers calls S.detailMinutesRefresh() every 5s
  // (in AND out of session); this closure throttles and decides:
  // refresh while in session, or after close until today's series
  // is complete (post-close catch-up), then stop.
  function armDetailMinutesRefresh(code, loadFn, getStored, opts) {
    let lastAt = Date.now() - 40000; // first tick force-refreshes soon after open
    S.detailMinutesRefresh = () => {
      if (!S.detail || S.detail.code !== code) return;
      if (Date.now() - lastAt < 45000) return;
      const stored = getStored();
      const complete = opts && opts.txf
        ? false // TXF night session: keep refreshing while open
        : minutesDayComplete(stored && stored.points);
      if (!inSession() && complete) return;
      if (!inSession() && !(opts && opts.txf) &&
          taipeiNowMinutes() < 9 * 60 && stored && stored.dateIso === D.todayIso()) return;
      lastAt = Date.now();
      loadFn(true); // force: bypass the 60s minutes cache
    };
  }
  function showSignalsPref() { return LS.get('show_signals', true) !== false; }
  // 灰色買點開關 (user 2026-12-24 21:49): gray buy markers
  // (rangeBound/gapFlat/notifyEligible=false) can be hidden for a
  // cleaner read; 觀察 (gapWatch) markers always stay.
  function showGrayBuyPref() { return LS.get('show_gray_buy', true) !== false; }
  // 日K買賣點開關 (user 2026-12-25 試做): daily-K buy/sell markers
  // on the detail day chart only; persisted, default on.
  function showDailySignalsPref() { return LS.get('show_daily_signals', true) !== false; }
  // 型態開關 (user 2026-12-27): pattern drawing/projection/future zone
  // on daily-K charts (detail + home/index share the pref); the text
  // 形態 line stays for reference. Persisted, default on.
  function showPatternsPref() { return LS.get('show_patterns', true) !== false; }
  // 兩分K開關 (user 2026-12-30): 兩分MA5 line (like 四分MA5, one
  // line, not candles) alongside VWAP + 四分MA5; persisted, default OFF
  // (new key so the old 三分K-on choice does not carry over).
  function show2MinKPref() { return LS.get('show_2min_k', false) === true; }
  function isGrayBuyMarker(m) {
    return !!(m && m.buy && !m.attackBreakout && !m.gapWatch && (m.rangeBound || m.gapFlat || m.notifyEligible === false));
  }

  // Honest failure state for minute charts: never a silent blank canvas.
  function minutesFail(el, retryFn) {
    if (!el) return;
    el.textContent = '分時資料暫時無法取得（點此重試）';
    el.style.cursor = 'pointer';
    el.onclick = () => { el.onclick = null; el.style.cursor = ''; el.textContent = '分時資料載入中…'; retryFn(); };
  }
  function minutesRetry(listEl, retryFn) {
    if (!listEl) return;
    listEl.innerHTML = '<div class="note">分時資料暫時無法取得 <button class="mini-btn" id="min-retry">重試</button></div>';
    const b = listEl.querySelector('#min-retry');
    if (b) b.addEventListener('click', () => { listEl.innerHTML = '<div class="note">分時資料載入中…</div>'; retryFn(); });
  }

  // 盤中訊號清單收合 (user 2026-12-25): detail signal list is sorted
  // newest -> oldest （由新至舊） and shows only the latest 3 rows by
  // default (newest on top, near the close — not the morning rows) so
  // the 技術線型/K線 below is one short scroll away; 展開全部 in the
  // header reveals the rest, still newest -> oldest. Expanded state
  // is kept per list key (stock code) across repaints of the same stock,
  // and resets to collapsed when switching stocks.
  let sigListExpandedKey = null;
  // 移動停利標注範圍 (user 2026-12-26): only stocks with a 突破買.
  // Penguin breakout-rule holdings carry the ledger level overnight;
  // legacy holdings (e.g. 亞翔 卡位買進） never get a penguin trailing
  // annotation. General stocks: today's 突破買 -> post-breakout high
  // -2% from the feed (bars5 closes); 開口翻多 merged is not 突破買.
  function penguinTrailingFor(code) {
    if (!code || !feedDisplay() || !S.feed.penguin || !S.feed.penguin.holdings) return null;
    const h = S.feed.penguin.holdings.find(x => String(x.code) === String(code));
    if (!h || h.rule !== 'breakout-v1' || h.trailingLevel == null) return null;
    return { level: h.trailingLevel, label: '企鵝移動停利', holding: h };
  }
  // Latest true 突破買 (開口翻多 merged excluded, same predicate as
  // detail ▲ markers / breakout ranking) + its trailing level and the
  // stop references available for the daily-K stop line.
  function breakoutInfoFor(code) {
    if (!code || !feedDisplay() || !S.feed.signalsByCode) return null;
    const e = S.feed.signalsByCode[code];
    if (!e || !e.signals) return null;
    const bk = e.signals.filter(x => window.IntradaySignals.isStrictBreakoutBuy(x));
    if (!bk.length) return null;
    const last = bk.reduce((a, b) => (b.epochSec > a.epochSec ? b : a));
    let hi = isFinite(last.price) ? last.price : -Infinity;
    let vwap = isFinite(last.vwap) ? last.vwap : null;
    for (const b of e.bars5 || []) {
      const close = Array.isArray(b) ? b[0] : b.close;
      const epoch = Array.isArray(b) ? b[3] : b.endEpoch;
      if (epoch >= last.epochSec && isFinite(close)) hi = Math.max(hi, close);
      const bv = Array.isArray(b) ? b[1] : b.vwap;
      if (isFinite(bv)) vwap = bv;
    }
    if (!isFinite(hi)) return null;
    return { level: Math.round(hi * 0.98 * 100) / 100, sig: last, vwap,
      ma10Price: e.ma10Price != null ? e.ma10Price : null, price: e.price };
  }
  function breakoutTrailingFor(code) {
    const info = breakoutInfoFor(code);
    return info ? info.level : null;
  }
  // 留單判斷 (user 2026-12-26): ONLY for 突破買 / 開口多 stocks —
  // detail header badge + compact badge on those two ranking modes;
  // every other surface (other rankings, watchlist, penguin) is clean.
  function holdEligible(code) {
    if (!code || !feedDisplay()) return false;
    if (breakoutInfoFor(code)) return true;
    const rows = S.ranking.length ? S.ranking : (S.feed.pool || []);
    if (feedEarlyBuyOf(code)) return true;
    const gr = D.gapRankings(rows, feedGapPctOf, feedProjectedVolumeRatioOf, feedIndustryOf, feedGapSlopeOf, feedGapMinVolumeOf);
    return gr.long.some(x => String(x.r.code) === String(code));
  }
  function holdJudgeFor(code, q, c, eligibleKnown) {
    if (!window.HoldJudge || !(eligibleKnown || holdEligible(code))) return null;
    const e = S.feed && S.feed.signalsByCode ? S.feed.signalsByCode[String(code).toUpperCase()] : null;
    const price = q && q.price != null ? q.price : (e ? e.price : null);
    // Bars: computed first, else the mini-chart's already-fetched
    // daily bars (score-cache shortcut can skip computed entirely,
    // leaving 光寶科 stuck at △上影線資料不足 while its mini K was
    // already drawn — user check 2026-12-26).
    let bars = c && c.liveBars && c.liveBars.length ? c.liveBars : null;
    if (!bars && typeof MiniDaily !== 'undefined' && MiniDaily.barsSync) {
      const raw = MiniDaily.barsSync(code);
      if (raw && raw.length) bars = window.LiveJudge.completedBars(raw);
    }
    return window.HoldJudge.judge({
      price,
      ma10: c && c.ind && c.ind.ma10 ? c.ind.ma10 : (e ? e.ma10Price : null),
      pattern: c && c.verdict ? c.verdict.pattern : (e ? e.pattern : null),
      volRatio: detailVolumeRatio({ code }, q, c),
      changePct: q ? D.quoteChangePct(q) : (e && e.prevClose ? (e.price / e.prevClose - 1) * 100 : null),
      upperShadow10: bars ? window.HoldJudge.upperShadowCount(bars, 10) : null,
      trend20Pct: bars ? window.HoldJudge.trend20Pct(bars) : null
    });
  }
  // Hold symbols as SVG in one 16x16 box so ○/△/✕ are truly the
  // same visual size (glyph fonts rendered △ wider/taller, ○ smaller
  // — user 2026-12-26). Stroke currentColor from hold-* class.
  function holdSymSvg(level) {
    const inner = level === 'yes'
      ? '<circle cx="8" cy="8" r="6.2" fill="none"/>'
      : level === 'no'
        ? '<path d="M3 3 L13 13 M13 3 L3 13" fill="none"/>'
        : '<path d="M8 2.2 L14.6 13.4 L1.4 13.4 Z" fill="none" stroke-linejoin="round"/>';
    return '<svg class="hold-sym-svg" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" stroke="currentColor" stroke-width="2.3" stroke-linecap="round">' + inner + '</svg>';
  }
  function holdBadgeHtml(code, compact) {
    // Ranking slots only exist on 突破買/開口多 rows (eligible by
    // construction). Judge from feed inputs immediately so every row
    // shows a symbol on first paint — never wait for the score
    // pipeline (user 2026-12-26: badges missing until page switch;
    // 晶心科 6533 blank). fillHoldBadges re-judges with computed
    // daily bars (upper shadows) as they land, no page switch needed.
    const c = S.computed.get(String(code).toUpperCase()) || null;
    const r = holdJudgeFor(code, quoteOf(code), c, true);
    if (!r) return '';
    const cls = r.level === 'yes' ? 'hold-yes' : r.level === 'no' ? 'hold-no' : 'hold-caution';
    const title = '留單判斷（近3月走勢）・' + r.label + '・' + r.reason + '・虛擬判斷・非投資建議';
    if (compact) {
      // Ranking rows: single symbol right after the 突破買 label
      // (user 2026-12-26: text badge truncated, 一看就知道) —
      // 紅○可留 / 黃△謹慎 / 綠✕不留; full text stays in title/aria.
      const sym = holdSymSvg(r.level);
      return '<span class="hold-badge hold-sym ' + cls + '" role="img" aria-label="' + esc(r.label + '・' + r.reason) +
        '" title="' + esc(title) + '">' + sym + '</span>';
    }
    return '<span class="hold-badge ' + cls + '" title="' + esc(title) + '">' + esc(r.label + '・' + r.reason) + '</span>';
  }
  // 突破買排行標籤 (user 2026-12-26): text pill （🔥連續突破買）
  // truncated stock names （晶心科->晶…); pink solid circle instead —
  // 🔥 inside = 連續突破買, plain pink circle = 突破買. Distinct from
  // the hollow red ○ hold symbol right after it. Full text in
  // title/aria; detail page keeps its text badge.
  function breakoutBadgeHtml(streak) {
    const label = streak ? '連續突破買' : '突破買';
    return '<span class="bk-badge' + (streak ? ' streak' : '') + '" role="img" aria-label="' + label +
      '" title="' + label + '">' + (streak ? '🔥' : '') + '</span>';
  }
  // Latest true 突破買 streak flag for 開口多 rows (null = no 突破買).
  function breakoutStreakFor(code) {
    if (!code || !feedDisplay() || !S.feed.signalsByCode) return null;
    const e = S.feed.signalsByCode[code];
    if (!e || !e.signals) return null;
    const bk = e.signals.filter(x => window.IntradaySignals.isStrictBreakoutBuy(x));
    if (!bk.length) return null;
    return !!bk.reduce((a, b) => (b.epochSec > a.epochSec ? b : a)).attackStreak;
  }
  // 大盤留單 (user 2026-12-26): badge right of the home chart period
  // buttons, same ○/△/✕ language as stock hold. Judged from TAIEX
  // daily bars + forming bar; re-rendered whenever index bars land.
  // 今日大盤量增/量縮 (user 2026-12-29): intraday projected full-day
  // volume (pace curve) vs yesterday; post-close actual vs yesterday.
  function homeVolPillHtml(live) {
    if (!live || live.length < 2) return '';
    const last = live[live.length - 1], prev = live[live.length - 2];
    if (!(last.volumeShares > 0) || !(prev.volumeShares > 0)) return '';
    const today = D.todayIso();
    if (last.date !== today && !marketClosedToday() && D.dowMon1(today) < 6 && taipeiNowMinutes() < 9 * 60) return '';
    let vol = last.volumeShares, proj = false;
    if (inSession() && last.date === today && window.LiveJudge && window.LiveJudge.paceFractionAtMinute) {
      const frac = window.LiveJudge.paceFractionAtMinute(taipeiNowMinutes());
      if (frac > 0 && frac < 1) { vol = vol / frac; proj = true; }
    }
    const pct = (vol / prev.volumeShares - 1) * 100;
    const up = pct >= 0;
    return '<span class="home-vol-pill ' + (up ? 'up' : 'down') + '" title="大盤成交量較昨日' + (proj ? '（盤中預估全日）' : '') + '">' +
      (proj ? '今日預估' : '今日') + (up ? '量增 +' : '量縮 ') + pct.toFixed(0) + '%</span>';
  }
  function renderHomeHold() {
    const el = $('home-hold-badge');
    if (!el || !window.HoldJudge) return;
    if (!S.indexBars.length) { el.innerHTML = ''; return; }
    const live = window.LiveJudge.withFormingBar(S.indexBars, quoteOf('t00'));
    const r = window.HoldJudge.judgeIndex(window.HoldJudge.indexInputsFromBars(live));
    const cls = r.level === 'yes' ? 'hold-yes' : r.level === 'no' ? 'hold-no' : 'hold-caution';
    const title = '大盤留單判斷（近3月走勢）・' + r.label + '・' + r.reason +
      (r.score != null ? '・' + r.score + '分' : '') + '・虛擬判斷・非投資建議';
    el.innerHTML = '<span class="hold-badge home-hold-badge ' + cls + '" title="' + esc(title) + '">' +
      '大盤留單 ' + holdSymSvg(r.level) +
      (r.score != null ? '<span class="home-hold-score">' + r.score + '分</span>' : '') +
      '<span class="hold-reason">' + esc(r.reason) + '</span></span>' +
      homeVolPillHtml(live) + patternLineHtml(live, 1).replace('pattern-line', 'pattern-line home-pattern');
  }
  const HOLD_LEGEND_HTML = '<span class="hold-legend"><span class="bk-badge bk-legend" aria-hidden="true"></span>突破買 <span class="bk-badge streak bk-legend" aria-hidden="true">🔥</span>連續突破買｜留單 <span class="hl-yes">' + holdSymSvg('yes') + '</span>可留 <span class="hl-caution">' + holdSymSvg('caution') + '</span>謹慎 <span class="hl-no">' + holdSymSvg('no') + '</span>不留</span>';
  const holdComputeTried = new Set();
  function fillHoldBadges() {
    document.querySelectorAll('.s-hold-slot[data-hold-code]').forEach(el => {
      el.innerHTML = holdBadgeHtml(el.getAttribute('data-hold-code'), true);
    });
    // Computed-late guarantee: a hold row whose code has no computed
    // yet (score-cache shortcut / pipeline not reached it) kicks off
    // ensureComputed once and re-judges in place when it lands — no
    // page switch needed for △上影線資料不足 to become ○/✕.
    document.querySelectorAll('.s-hold-slot[data-hold-code]').forEach(el => {
      const code = el.getAttribute('data-hold-code');
      const key = String(code).toUpperCase();
      if (S.computed.has(key) || holdComputeTried.has(key)) return;
      holdComputeTried.add(key);
      ensureComputed(code, metaOf(code).ex)
        .then(() => fillHoldBadges())
        .catch(() => { /* mini-bars fallback may still re-judge */ });
    });
  }
  // Render a minute chart with 買/賣 (or 轉強/轉弱） markers + signal list.
  function renderMinutesWithSignals(canvas, points, prevClose, opts) {
    opts = opts || {};
    const show = showSignalsPref();
    const sess = sessionWindow(points, opts);
    // Replay cutoff (user 2026-12-31 回放回測): only points/signals up
    // to untilEpoch exist — chart, markers and list grow together,
    // no future data leaks into the backtest view.
    const sessPts = opts.untilEpoch != null
      ? sess.points.filter(p => p.epochSec <= opts.untilEpoch) : sess.points;
    let signals = [];
    if (show && sessPts.length >= 10 && window.IntradaySignals) {
      // One stock, one truth (user 2026-12-26 南電 8046: ranking row
      // 突破買 10:48@442.5 but detail chart showed ~11:52): when the
      // server feed is displayed and this stock/session is in it,
      // detail markers, the signal list and the trailing-stop anchor
      // all use the feed signals — identical time/price to the
      // ranking row, 突破買排行 and 加重提醒. Local full-day
      // recompute (hindsight; later bars rewrite earlier signals)
      // is only the fallback when there is no matching feed entry.
      const feedSigs = (!opts.indexMode && opts.detailCode && feedDisplay())
        ? window.IntradaySignals.detailFeedSignals(S.feed, opts.detailCode, sess.dateIso)
        : null;
      if (feedSigs) {
        signals = feedSigs;
      } else {
        // Denominator resolved against the displayed session date so a
        // previous-day chart keeps its 搶買 marker (see prevDayVolumeLotsOf).
        const pdv = typeof opts.prevDayVolumeLotsOf === 'function'
          ? opts.prevDayVolumeLotsOf(sess.dateIso) : opts.prevDayVolumeLots;
        signals = window.IntradaySignals.compute(sessPts, sess.start, { prevClose, earlyLane: true, gapLane: true, prevDayVolumeLots: pdv });
      }
    }
    if (opts.untilEpoch != null) signals = signals.filter(m => m.epochSec <= opts.untilEpoch);
    const chartMarkers = (!opts.indexMode && !showGrayBuyPref())
      ? signals.filter(m => !isGrayBuyMarker(m)) : signals;
    // Replay: fix price axis (and volume scale) to the full-day
    // range so right-hand prices don't jump as replay progresses
    // (user 2026-12-31). Signals/points still cut at untilEpoch.
    let fixedRange = null, fixedVolMax = 0;
    if (opts.untilEpoch != null && sess.points.length) {
      let fhi = -Infinity, flo = Infinity;
      for (const p of sess.points) {
        const ph = isFinite(p.high) ? p.high : p.close, pl = isFinite(p.low) ? p.low : p.close;
        if (ph > fhi) fhi = ph; if (pl < flo) flo = pl;
      }
      if (prevClose > 0) { fhi = Math.max(fhi, prevClose); flo = Math.min(flo, prevClose); }
      if (isFinite(fhi) && isFinite(flo) && fhi > flo) fixedRange = { hi: fhi, lo: flo };
      const vols = sess.points.map(p => p.volume || 0).filter(v => v > 0).sort((a, b) => a - b);
      if (vols.length) fixedVolMax = vols[Math.min(vols.length - 1, Math.floor(vols.length * 0.98))] || 0;
    }
    window.KChart.drawMinutes(canvas, sessPts, prevClose, {
      fixedRange, fixedVolMax,
      markers: chartMarkers, indexMode: !!opts.indexMode, showMarkers: show, showMa5: show, show2MinK: show2MinKPref(), sessionStart: sess.start, sessionMinutes: sess.sessionMinutes,
      penguinTrailing: opts.indexMode ? null : penguinTrailingFor(opts.listKey),
      volUnit: opts.indexMode ? '' : '張',
      onMarkerTap: s => toast(window.IntradaySignals.describe(s, !!opts.indexMode, hmOf(s.epochSec)))
    });
    if (opts.listEl) {
      if (!show) {
        opts.listEl.innerHTML = '<div class="note">盤中訊號標記已關閉（虛擬參考・非投資建議）</div>';
      } else if (!signals.length) {
        opts.listEl.innerHTML = '<div class="note">今日盤中訊號：尚無確認訊號（09:00–09:25 一分K開盤搶先、09:25後四分K確認、不重繪・虛擬參考）</div>';
      } else {
        // Range-bound washout summary: ≥4 direction alternations inside a
        // <1.5% day range means the crosses are noise, not setups — say so
        // once at the top instead of letting each flip look actionable.
        let alternations = 0;
        for (let i = 1; i < signals.length; i++) if (signals[i].buy !== signals[i - 1].buy) alternations++;
        let rangePct = null;
        if (prevClose > 0 && sessPts.length) {
          let hi = -Infinity, lo = Infinity;
          for (const p of sessPts) { if (p.high > hi) hi = p.high; if (p.low < lo) lo = p.low; }
          if (isFinite(hi) && isFinite(lo)) rangePct = (hi - lo) / prevClose * 100;
        }
        const rangeSummary = (alternations >= 4 && rangePct != null && rangePct < 1.5)
          ? '<div class="sig-range-summary">盤整洗盤：今日 ' + alternations + ' 次交替訊號，區間 ' + rangePct.toFixed(1) + '%</div>' : '';
        const listKey = opts.listKey || (opts.indexMode ? 'index' : 'detail');
        const sigExpanded = sigListExpandedKey === listKey;
        const sigToggle = signals.length > 3
          ? '<button type="button" class="mini-btn sig-toggle" aria-expanded="' + sigExpanded + '">' + (sigExpanded ? '收合▴' : '展開全部（' + signals.length + '）▾') + '</button>' : '';
        const sigRows = signals.slice().reverse().map(s => { // 由新至舊： latest first
            const flat = s.rangeBound || s.gapFlat;
            const isBk = !!(s.attackBreakout && !s.gapFlip && s.type !== '開口翻多');
            const chipCls = isBk ? 'up' : flat ? 'range' : s.gapFlip ? 'gap-flip' : s.gapExpand ? 'gap-up' : s.gapExit ? 'gap-down' : s.gapWatch ? 'range' : s.early ? (s.buy ? 'early-up' : 'early-down') : (s.buy ? 'up' : 'down');
            const chipTxt = opts.indexMode ? (s.buy ? '轉強' : '轉弱') : isBk ? (window.IntradaySignals.isHeavyEligible(s, s.industry || (opts.detailCode ? feedIndustryOf(opts.detailCode) : null)) ? '🔔突破買・加重提醒' : (window.IntradaySignals.isStrictBreakoutBuy(s) ? '突破買' : (s.attackNearHigh ? '逼近整理高' : '突破買・未達嚴格條件')))  : s.gapFlip ? '翻多' : s.gapExpand ? '加碼買' : s.gapExit ? '賣出提醒' : s.pullback ? '回檔觀察' : s.gapWatch ? '觀察' : s.early ? '搶先買' : (s.buy ? '買點' : '賣點');
            return '<div class="sig-row' + (flat ? ' range' : '') + '"><span class="sig-chip ' + chipCls + '">' + chipTxt + '</span>' +
              '<span class="sig-desc">' + esc(window.IntradaySignals.describe(s, !!opts.indexMode, hmOf(s.epochSec))) + '</span></div>';
          });
        opts.listEl.innerHTML = '<div class="sig-head"><span>' + (sess.dateIso && sess.dateIso !== D.todayIso() ? Fmt.mmdd(sess.dateIso) + ' ' : '今日') + (opts.indexMode ? '轉強/轉弱訊號' : '盤中訊號') + '（' + signals.length + '）</span>' + sigToggle + '</div>' +
          rangeSummary +
          sigRows.slice(0, 3).join('') +
          (sigRows.length > 3 ? '<div class="sig-extra"' + (sigExpanded ? '' : ' hidden') + '>' + sigRows.slice(3).join('') + '</div>' : '') +
          '<div class="note">盤中訊號標記・虛擬參考・非投資建議</div>';
        const sigBtn = opts.listEl.querySelector('.sig-toggle');
        if (sigBtn) sigBtn.addEventListener('click', () => {
          const extra = opts.listEl.querySelector('.sig-extra');
          const nowExpanded = !!(extra && extra.hidden);
          if (extra) extra.hidden = !nowExpanded;
          sigListExpandedKey = nowExpanded ? listKey : null;
          sigBtn.textContent = nowExpanded ? '收合▴' : '展開全部（' + signals.length + '）▾';
          sigBtn.setAttribute('aria-expanded', String(nowExpanded));
        });
      }
    }
    return signals;
  }

  // ---------- mini daily K-bars in list rows （近三個月日K) ----------
  // Each ranking row / watch tile carries a small canvas in its middle
  // slot showing the last ~60 daily candles + amber MA10 (user
  // 2026-12-21: the old 15-min mini showed only 2–3 candles at 09:32).
  // Bars come from the score pipeline's S.computed when present, else
  // the cache-only D.cachedBars (IDB/LS, no network); today's forming
  // candle is added via LiveJudge.withFormingBar at paint time so it
  // moves with quote refreshes. Rows with no bars anywhere enqueue a
  // paced D.fetchBars (max 6 concurrent, visible rows only, deduped,
  // 120s failure backoff) — this also warms the score cache. The
  // detail 即時 chart keeps its own minute path (MinuteStore).
  const MiniDaily = (() => {
    const MAX_CONCURRENT = 6;
    const queue = [], queued = new Set(), inflight = new Set();
    const failedAt = new Map();
    const barsCache = new Map(); // code -> {bars|null, at} raw bars (pre-forming)
    let running = 0, observer = null;

    // Raw daily bars for a code: computed first, then the local cache
    // map, then a cache-only IDB/LS read. Null = nothing anywhere yet.
    async function rawBarsFor(code) {
      const c = S.computed.get(String(code).toUpperCase());
      if (c && c.bars && c.bars.length) return c.bars;
      const hit = barsCache.get(code);
      if (hit && Date.now() - hit.at < 30000) return hit.bars;
      let bars = null;
      try { bars = await D.cachedBars(code); } catch (e) { bars = null; }
      barsCache.set(code, { bars, at: Date.now() });
      return bars;
    }
    function captionFor(n) {
      if (n >= 20) return '近3月';
      if (n >= 1) return n + '日';
      return '資料不足';
    }
    function setCaption(cv, text) {
      const cap = cv.parentElement && cv.parentElement.querySelector('.mini-cap');
      if (cap) cap.textContent = text;
    }
    async function paintCanvas(cv) {
      const code = cv.getAttribute('data-mini-code');
      if (!code || !cv.clientWidth) return false;
      const raw = await rawBarsFor(code);
      if (!cv.isConnected) return false; // row re-rendered mid-await
      if (!raw || !raw.length) return false;
      const chartBars = window.LiveJudge.withFormingBar(raw, quoteOf(code));
      const drawn = window.KChart.drawMiniDaily(cv, chartBars);
      if (drawn > 0) {
        cv.classList.add('drawn');
        setCaption(cv, captionFor(chartBars.length));
        return true;
      }
      return false;
    }
    function paintCode(code) {
      document.querySelectorAll('canvas.mini-kbars[data-mini-code="' + code + '"]').forEach(cv => { paintCanvas(cv); });
    }
    // Repaint already-handled minis in/near the viewport (quote-refresh
    // cycle: the forming candle moves). Cheap canvas redraws only.
    function repaintVisible() {
      const vh = window.innerHeight || 800;
      document.querySelectorAll('canvas.mini-kbars[data-mini-done]').forEach(cv => {
        const r = cv.getBoundingClientRect();
        if (r.width > 0 && r.bottom > -240 && r.top < vh + 240) paintCanvas(cv);
      });
    }
    function pump() {
      while (running < MAX_CONCURRENT && queue.length) {
        const job = queue.shift(); queued.delete(job.code);
        running++;
        run(job).finally(() => { running--; setTimeout(pump, 40); });
      }
    }
    async function run(job) {
      inflight.add(job.code);
      try {
        // The score pipeline may already be fetching this code's bars;
        // wait for it instead of double-fetching the same months.
        const key = String(job.code).toUpperCase();
        let waited = 0;
        while (S.computing.has(key) && waited < 20000) {
          await new Promise(r => setTimeout(r, 250));
          waited += 250;
        }
        let bars = null;
        const c = S.computed.get(key);
        if (c && c.bars && c.bars.length) bars = c.bars;
        else bars = await D.fetchBars(job.code, job.ex, { monthsBack: 6 });
        if (bars && bars.length) {
          barsCache.set(job.code, { bars, at: Date.now() });
          paintCode(job.code);
          fillHoldBadges(); // upper-shadow input landed: re-judge in place
        } else {
          failedAt.set(job.code, Date.now());
          document.querySelectorAll('canvas.mini-kbars[data-mini-code="' + job.code + '"]').forEach(cv => {
            cv.setAttribute('data-mini-bars', '0');
            setCaption(cv, '資料不足');
          });
        }
      } catch (e) { failedAt.set(job.code, Date.now()); }
      inflight.delete(job.code);
    }
    function enqueue(code, ex) {
      code = String(code);
      if (queued.has(code) || inflight.has(code)) return;
      if (Date.now() - (failedAt.get(code) || 0) < 120000) return;
      queued.add(code); queue.push({ code, ex: ex || 'tse' }); pump();
    }
    async function handleVisible(cv) {
      if (cv.getAttribute('data-mini-done')) return;
      if (!cv.clientWidth) return; // hidden view (display:none): retry when shown
      cv.setAttribute('data-mini-done', '1');
      const painted = await paintCanvas(cv); // cache-first instant paint
      if (!painted && cv.isConnected) {
        const code = cv.getAttribute('data-mini-code');
        const raw = await rawBarsFor(code);
        // No bars anywhere, or a stale/short cache the score pipeline
        // has not topped up yet: fetch (fetchBars is cache-first, so a
        // fresh cache resolves without network).
        const stale = !raw || !raw.length || raw.length < 60 ||
          raw[raw.length - 1].date < D.expectedLastBarDate();
        if (stale && !S.computed.has(String(code).toUpperCase())) {
          enqueue(code, cv.getAttribute('data-mini-ex'));
        }
      }
    }
    // Visibility via IO where available, plus a rect scan on refresh/scroll
    // (IO delivery can stall in backgrounded/headless rendering; the scan
    // guarantees near-viewport rows always load).
    function scanVisible() {
      const vh = window.innerHeight || 800;
      document.querySelectorAll('canvas.mini-kbars[data-mini-seen]:not([data-mini-done])').forEach(cv => {
        const r = cv.getBoundingClientRect();
        if (r.width > 0 && r.bottom > -240 && r.top < vh + 240) handleVisible(cv);
      });
    }
    let scrollTimer = null;
    window.addEventListener('scroll', () => {
      if (scrollTimer) return;
      scrollTimer = setTimeout(() => { scrollTimer = null; scanVisible(); }, 150);
    }, { passive: true });
    function observe(root) {
      const cvs = (root || document).querySelectorAll('canvas.mini-kbars:not([data-mini-seen])');
      if (cvs.length && 'IntersectionObserver' in window) {
        if (!observer) observer = new IntersectionObserver(entries => {
          for (const en of entries) if (en.isIntersecting) { observer.unobserve(en.target); handleVisible(en.target); }
        }, { rootMargin: '240px 0px' });
        cvs.forEach(cv => { cv.setAttribute('data-mini-seen', '1'); observer.observe(cv); });
      } else cvs.forEach(cv => cv.setAttribute('data-mini-seen', '1'));
      scanVisible();
    }
    function refresh(root) {
      requestAnimationFrame(() => observe(root));
      setTimeout(() => observe(root), 350);
    }
    return { observe, refresh, paintCode, repaintVisible,
      barsSync: code => { const h = barsCache.get(String(code)); return h ? h.bars : null; } };
  })();
  function miniCanvasHtml(code, ex) {
    return '<canvas class="mini-kbars" data-mini-code="' + esc(code) + '" data-mini-ex="' + esc(ex || 'tse') + '" aria-hidden="true"></canvas>' +
      '<span class="mini-cap" aria-hidden="true"></span>';
  }

  // Single daily candle (當日K棒) beside the mini chart: drawn immediately
  // from the already-loaded quote OHLC (weekend/off-hours quotes carry the
  // last trading day), no extra fetch.
  function dayCandleHtml(code) {
    return '<canvas class="day-candle" data-day-code="' + esc(code) + '" aria-hidden="true"></canvas>';
  }
  function paintDayCandles(root) {
    (root || document).querySelectorAll('canvas.day-candle').forEach(cv => {
      const q = quoteOf(cv.getAttribute('data-day-code'));
      if (!q) return;
      const pp = prevDayPctOf(cv.getAttribute('data-day-code'));
      const ok = window.KChart.drawDayCandle(cv,
        { o: q.open, h: q.high, l: q.low, c: q.price },
        q.prevClose > 0 ? q.prevClose : null,
        { prevLimit: pp != null && pp <= -9.5 ? 'down' : pp != null && pp >= 9.5 ? 'up' : null });
      if (ok) cv.classList.add('drawn');
    });
  }

  // ---------- persistent score cache (code + data date) ----------
  // Lets revisits paint ranking scores instantly; background recompute
  // (stale-while-revalidate) refreshes them with the identical score logic.
  const ScoreCache = {
    _map: null, _timer: null,
    load() { if (!this._map) this._map = LS.get('score_cache_v1', {}) || {}; return this._map; },
    get(code, dataDate) {
      const e = this.load()[String(code).toUpperCase()];
      return (e && e.dataDate === dataDate && e.score && typeof e.score.total === 'number') ? e : null;
    },
    set(code, dataDate, price, score, rr) {
      if (!dataDate || !score) return;
      const m = this.load();
      const key = String(code).toUpperCase();
      const old = m[key];
      if (old && old.dataDate && old.dataDate < dataDate && old.score) {
        const prev = LS.get('score_prev', {});
        prev[key] = { date: old.dataDate, score: old.score.total };
        LS.set('score_prev', prev);
      }
      // rr rides along so ranking low-R:R tags paint instantly on
      // revisits (same completed-bar basis as the cached score).
      m[key] = { dataDate, price, score, rr: rr != null ? rr : null, savedAt: Date.now() };
      const keys = Object.keys(m);
      if (keys.length > 320) {
        keys.sort((a, b) => (m[a].savedAt || 0) - (m[b].savedAt || 0));
        keys.slice(0, keys.length - 300).forEach(k => delete m[k]);
      }
      clearTimeout(this._timer);
      this._timer = setTimeout(() => LS.set('score_cache_v1', this._map), 800);
    }
  };
  function expectedDataDate(code) {
    const q = quoteOf(code);
    if (q && /^\d{8}$/.test(String(q.date || ''))) return D.rocToIso(q.date);
    if (S.indexBars.length) return S.indexBars[S.indexBars.length - 1].date;
    return D.todayIso();
  }
  function feedScoreOf(code) {
    if (!S.feed || !Array.isArray(S.feed.pool)) return null;
    const hit = S.feed.pool.find(x => String(x.code).toUpperCase() === String(code).toUpperCase());
    return hit && isFinite(hit.score) ? hit.score : null;
  }
  function scoreBadgeHtml(code) {
    const key = String(code).toUpperCase();
    const c = S.computed.get(key);
    if (c && c.liveBars.length >= 25) return '<span class="score-badge ' + scoreBadgeClass(c.score.total) + '">' + c.score.total + '</span>';
    if (c) return '<span class="score-badge na">資料不足</span>';
    if (S.scoreFailed.has(key)) return '<span class="score-badge na">資料不足</span>';
    const ch = ScoreCache.get(code, expectedDataDate(code));
    if (ch) return '<span class="score-badge ' + scoreBadgeClass(ch.score.total) + '">' + ch.score.total + '</span>';
    const fs = feedScoreOf(code);
    if (fs != null) return '<span class="score-badge ' + scoreBadgeClass(fs) + '">' + fs + '</span>';
    return '<span class="score-badge pending">…</span>';
  }
  // Numeric score for ranking order: computed (needs >=25 bars, same bar
  // as the badge) or persistent score cache; null = 資料不足/pending.
  function scoreValueOf(code) {
    const c = S.computed.get(String(code).toUpperCase());
    if (c && c.liveBars.length >= 25) return c.score.total;
    if (c) return null;
    const ch = ScoreCache.get(code, expectedDataDate(code));
    return ch ? ch.score.total : feedScoreOf(code);
  }
  // Low-R:R marker (user 2026-12-21 17:14 ranking; 17:27 watchlist):
  // ranking rows and watchlist tiles flag stocks whose current
  // price-advice R:R is below the standing 2:1 gate with a compact
  // 「低」 tag before the name. Source = the same verdict PriceAdvice
  // the detail page shows, memoized in S.computed by the score
  // pipelines (zero extra fetches); the score cache carries the
  // ratio for instant revisits. No advice / 資料不足 (NOBUY or
  // <25 bars) -> no tag, never guessed.
  // Server-published R:R (feed rrByCode, v1.1.32): paints 「低」 tags
  // on first load before local scoring lands. Same verdict module +
  // completed-bar basis server-side; local computed/cache values
  // override it whenever they exist.
  function feedRRValueOf(code) {
    if (!feedDisplay() || !S.feed.rrByCode) return null;
    const v = S.feed.rrByCode[String(code).toUpperCase()];
    return v != null ? v : null;
  }
  function adviceRRValueOf(code) {
    const c = S.computed.get(String(code).toUpperCase());
    if (c) {
      if (!c.liveBars || c.liveBars.length < 25) return null;
      return window.RiskReward.adviceRatio(c.verdict ? c.verdict.priceAdvice : null);
    }
    const ch = ScoreCache.get(code, expectedDataDate(code));
    if (ch && ch.rr != null) return ch.rr;
    // Legacy cache entries (pre-v1.1.30) carry no rr field at all and
    // explicit-null entries mean local advice was NOBUY on this basis;
    // only the legacy/unknown case may consult the feed.
    if (ch && ch.rr === null) return null;
    return feedRRValueOf(code);
  }
  function lowRRTagHtml(code) {
    const rr = adviceRRValueOf(code);
    if (!window.RiskReward.isLow(rr)) return '';
    const label = '風報比 ' + window.RiskReward.format(rr) + '（低於 2:1）';
    return '<span class="lowrr-mark" title="' + label + '" aria-label="' + label + '">低</span>';
  }
  // Prev-day limit marker (user 2026-12-24 13:22: bought a stock that
  // was limit-down yesterday without noticing): deep red 「昨漲停」 /
  // deep green 「昨跌停」 badge when yesterday's close moved ~±10%
  // (tick rounding -> 9.5% threshold). Source: computed daily bars,
  // else server feed prevDayPct (paints on first load).
  function prevDayPctOf(code) {
    const q = quoteOf(code);
    const qIso = q && q.date && q.date.length === 8
      ? q.date.slice(0, 4) + '-' + q.date.slice(4, 6) + '-' + q.date.slice(6, 8) : D.todayIso();
    const c = S.computed.get(String(code).toUpperCase());
    if (c && c.liveBars && c.liveBars.length >= 2) {
      const done = c.liveBars.filter(b => b.date < qIso && b.close > 0);
      if (done.length >= 2) {
        const y = done[done.length - 1], py = done[done.length - 2];
        if (py.close > 0) return (y.close / py.close - 1) * 100;
      }
    }
    if (feedDisplay() && S.feed.signalsByCode) {
      const e = S.feed.signalsByCode[String(code).toUpperCase()];
      if (e && e.prevDayPct != null && isFinite(e.prevDayPct)) return e.prevDayPct;
    }
    return null;
  }
  function prevLimitBadgeHtml(code) {
    const pct = prevDayPctOf(code);
    if (pct == null) return '';
    if (pct >= 9.5) return '<span class="prev-limit-badge up" title="昨日漲停 ' + pct.toFixed(1) + '%">昨漲停</span>';
    if (pct <= -9.5) return '<span class="prev-limit-badge down" title="昨日跌停 ' + pct.toFixed(1) + '%">昨跌停</span>';
    return '';
  }
  function rankingOrdered() {
    return D.sortRanking(S.ranking, S.rankMode, scoreValueOf,
      code => { const q = quoteOf(code); return q ? D.quoteChangePct(q) : null; });
  }
  const RANK_MODE_LABEL = { turnover: '成交值排行', score: '分數排行', change: '漲幅排行', gapLong: '開口多排行', strong: '突破買' };
  function setRankMode(mode) {
    if (!RANK_MODE_LABEL[mode]) return;
    S.rankMode = mode;
    S.gapShowAll = false;
    LS.set('rank_mode', mode);
    renderRanking();
  }
  function scoreResolved(code) {
    const key = String(code).toUpperCase();
    if (S.computed.has(key)) return true;
    if (S.scoreFailed.has(key)) return true;
    if (S.scoreCached.has(key)) return true;
    return !!ScoreCache.get(code, expectedDataDate(code)) || feedScoreOf(code) != null;
  }
  function updateRankingProgress() {
    if (!S.ranking.length) return 0;
    const done = S.ranking.filter(r => scoreResolved(r.code)).length;
    const el = $('ranking-status');
    if (el) el.textContent = done >= S.ranking.length ? '' : '評分 ' + done + '/' + S.ranking.length + '・' + S.quoteSource;
    return done;
  }
  // Repaint every visible low-R:R slot (ranking rows + watch tiles)
  // in one pass — used when the server feed's rrByCode arrives, so
  // tags appear on first load without waiting for local scoring.
  function refreshLowRRSlots() {
    document.querySelectorAll('.stock-row[data-code] .s-lowrr-slot').forEach(el => {
      const row = el.closest('.stock-row');
      if (row) el.innerHTML = lowRRTagHtml(row.getAttribute('data-code'));
    });
    document.querySelectorAll('.watch-tile[data-code] .wt-lowrr-slot').forEach(el => {
      const tile = el.closest('.watch-tile');
      if (tile) el.innerHTML = lowRRTagHtml(tile.getAttribute('data-code'));
    });
    document.querySelectorAll('.stock-row[data-code] .s-prevlimit-slot').forEach(el => {
      const row = el.closest('.stock-row');
      if (row) el.innerHTML = prevLimitBadgeHtml(row.getAttribute('data-code'));
    });
    document.querySelectorAll('.watch-tile[data-code] .wt-prevlimit-slot').forEach(el => {
      const tile = el.closest('.watch-tile');
      if (tile) el.innerHTML = prevLimitBadgeHtml(tile.getAttribute('data-code'));
    });
  }
  let rankResortTimer = null;
  function updateScoreCell(code) {
    const html = scoreBadgeHtml(code);
    document.querySelectorAll('.stock-row[data-code="' + code + '"] .s-score')
      .forEach(el => { el.innerHTML = html; });
    // Advice lands with the score: refresh the low-R:R tag slots too
    // (ranking rows and watchlist tiles share the same source).
    document.querySelectorAll('.stock-row[data-code="' + code + '"] .s-lowrr-slot')
      .forEach(el => { el.innerHTML = lowRRTagHtml(code); });
    document.querySelectorAll('.watch-tile[data-code="' + code + '"] .wt-lowrr-slot')
      .forEach(el => { el.innerHTML = lowRRTagHtml(code); });
    document.querySelectorAll('.stock-row[data-code="' + code + '"] .s-prevlimit-slot')
      .forEach(el => { el.innerHTML = prevLimitBadgeHtml(code); });
    document.querySelectorAll('.watch-tile[data-code="' + code + '"] .wt-prevlimit-slot')
      .forEach(el => { el.innerHTML = prevLimitBadgeHtml(code); });
    fillHoldBadges();
    updateRankingProgress();
    // Score mode: newly resolved scores change the order — re-sort
    // debounced so progressive scoring doesn't thrash the list.
    if (S.rankMode === 'score' && S.ranking.length) {
      clearTimeout(rankResortTimer);
      rankResortTimer = setTimeout(() => { if (activeView === 'home') renderRanking(); }, 800);
    }
  }
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.add('hidden'), 2600);
  }
  // 連續攻擊量加重提醒 (user 2026-12-25 01:28): distinct sound +
  // vibration + red banner, repeated once after 3 min if unacked.
  function heavyAlert(a, repeat) {
    try { if (navigator.vibrate) navigator.vibrate([220, 90, 220, 90, 420]); } catch (e) {}
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        const ctx = heavyAlert._ctx || (heavyAlert._ctx = new AC());
        if (ctx.state === 'suspended') ctx.resume();
        [880, 1174, 1568].forEach((f, i) => {
          const o = ctx.createOscillator(), g = ctx.createGain();
          o.type = 'square'; o.frequency.value = f;
          g.gain.setValueAtTime(0.12, ctx.currentTime + i * 0.16);
          g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.16 + 0.15);
          o.connect(g).connect(ctx.destination);
          o.start(ctx.currentTime + i * 0.16); o.stop(ctx.currentTime + i * 0.16 + 0.16);
        });
      }
    } catch (e) {}
    let banner = $('heavy-banner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'heavy-banner'; banner.className = 'heavy-banner hidden';
      document.body.appendChild(banner);
      banner.addEventListener('click', () => {
        const code = banner.getAttribute('data-code');
        ackNotif(banner.getAttribute('data-nid'));
        banner.classList.add('hidden');
        if (code) openDetail(code, metaOf(code).ex);
      });
    }
    banner.setAttribute('data-code', a.code);
    banner.setAttribute('data-nid', sigNotifId(a));
    banner.textContent = '🔥 攻擊量連續突破：' + a.name + '（' + a.code + '）' +
      (a.price != null ? ' 價 ' + Fmt.price(a.price) : '') + (repeat ? '（再次提醒）' : '') + '・點我看圖';
    banner.classList.remove('hidden');
    clearTimeout(banner._timer);
    banner._timer = setTimeout(() => banner.classList.add('hidden'), 20000);
    if (!repeat) {
      setTimeout(() => { if (!sigAcked(a)) heavyAlert(a, true); }, 180000);
    }
  }
  function showProgress(text, frac) {
    const bar = $('progress-bar');
    bar.classList.remove('hidden');
    $('progress-text').textContent = text;
    $('progress-fill').style.width = Math.round((frac || 0) * 100) + '%';
  }
  function hideProgress() { $('progress-bar').classList.add('hidden'); }

  function taipeiNowMinutes() {
    const p = TT.taipeiParts(D.nowSec());
    return p.h * 60 + p.mi;
  }
  const MARKET_CLOSED_DATES = new Set(['2026-12-25','2027-01-01','2027-02-02','2027-02-03','2027-02-04','2027-02-05','2027-02-08','2027-02-09','2027-02-10','2027-03-01','2027-04-05','2027-04-06','2027-04-30','2027-06-09','2027-09-15','2027-09-28','2027-10-11','2027-10-25','2027-12-24','2027-12-31']); // TWSE 2027 holidays, mirror server/scan.mjs
  function marketClosedToday() { return MARKET_CLOSED_DATES.has(D.todayIso()); }
  function inSession() { return !marketClosedToday() && TT.inTradingWindow(D.nowSec()); }
  function sessionLabel() {
    const mins = taipeiNowMinutes();
    const dow = D.dowMon1(D.todayIso());
    if (marketClosedToday()) return '休市・顯示最後交易日收盤';
    if (dow >= 6) return '週末休市・顯示最後交易日收盤';
    if (mins >= 9 * 60 && mins < 13 * 60 + 30) return '盤中';
    if (mins >= 8 * 60 + 30 && mins < 9 * 60) return '盤前試撮時段';
    if (mins >= 13 * 60 + 30 && mins < 14 * 60 + 30) return '盤後定價時段';
    return '非盤中・顯示收盤資料';
  }

  // ---------- stock computation (one score per stock everywhere) ----------
  async function ensureComputed(code, ex, opts) {
    opts = opts || {};
    const key = code.toUpperCase();
    if (S.computed.has(key) && !opts.force) return S.computed.get(key);
    if (S.computing.has(key)) {
      while (S.computing.has(key)) await new Promise(r => setTimeout(r, 120));
      return S.computed.get(key);
    }
    S.computing.add(key);
    try {
      const bars = await D.fetchBars(code, ex, { monthsBack: opts.full ? 13 : 6 });
      const quote = quoteOf(code);
      // Score/verdict basis = last completed close; today's forming
      // candle is chart-only (chartBars, 2026-12-21 fix).
      const liveBars = window.LiveJudge.completedBars(bars);
      const chartBars = window.LiveJudge.withFormingBar(bars, quote);
      const ind = window.Indicators.compute(liveBars);
      let series = D.cachedInstiSeries(code);
      const needChips = !series || series.length < 10 || (series.length && series[series.length - 1].date < (liveBars.length ? liveBars[liveBars.length - 1].date : ''));
      if (needChips && liveBars.length >= 25) {
        const dates = D.tradingDatesFromBars(liveBars, 20);
        // Time-boxed: chips must never stall the detail page
        // (2026-12-25); on timeout keep the cached series.
        try {
          series = await Promise.race([D.fetchInstiSeries(code, ex, dates, { alsoCodes: opts.alsoCodes || [] }),
            new Promise((_, rej) => setTimeout(() => rej(new Error('insti timeout')), 6000))]);
        } catch (e) { /* keep cached series */ }
      }
      let chips = null;
      if (series && series.length) {
        const volLotsByDate = {};
        for (const b of liveBars) volLotsByDate[b.date] = Math.floor(b.volumeShares / 1000);
        chips = window.ChipsVerdict.assess(series, volLotsByDate);
      }
      const score = window.BullBear.score(liveBars, ind, chips);
      const verdict = window.PatternVerdict.analyze(liveBars, ind, score, series, false, false);
      const out = { code, ex, bars, liveBars, chartBars, ind, score, verdict, chips, series, quote,
        barsStaleFallback: !!(bars && bars._staleFallback), barsFallbackDate: bars && bars._fallbackDate,
        dataDate: liveBars.length ? liveBars[liveBars.length - 1].date : null,
        _liveKey: liveMemoKey(liveBars, series, bars) };
      S.computed.set(key, out);
      ScoreCache.set(code, out.dataDate, quote ? quote.price : null, score,
        window.RiskReward.adviceRatio(verdict.priceAdvice));
      MiniDaily.paintCode(code); // bars landed: mini daily chart can draw now
      return out;
    } finally { S.computing.delete(key); }
  }
  // Score/verdict basis = completed bars + chips series, neither of
  // which can change intraday; the memo key captures exactly those
  // inputs so a quote cycle can skip the full pipeline (~200 codes x
  // Indicators/Chips/Score/Verdict every 30s) and only move the
  // forming candle. A new completed bar (post-close official bar via
  // ensureComputed refetch) or a fresher chips series changes the key
  // and the full pipeline runs again — scores stay correct by basis.
  function liveMemoKey(liveBars, series, bars) {
    return (liveBars.length ? liveBars[liveBars.length - 1].date : '') + '|' + liveBars.length + '|' +
      (series && series.length ? series.length + '@' + series[series.length - 1].date : '0') + '|' +
      (bars ? bars.length : 0);
  }
  function recomputeWithLive(code) {
    const c = S.computed.get(code.toUpperCase());
    if (!c) return null;
    const quote = quoteOf(code);
    const liveBars = window.LiveJudge.completedBars(c.bars);
    const chartBars = window.LiveJudge.withFormingBar(c.bars, quote);
    const key = liveMemoKey(liveBars, c.series, c.bars);
    if (c._liveKey === key) {
      // Basis unchanged: refresh only the forming-bar paint data and
      // the live quote. Callers repaint visible minis once per cycle
      // (MiniDaily.repaintVisible) instead of 200 paintCode scans.
      const out = Object.assign({}, c, { liveBars, chartBars, quote });
      S.computed.set(code.toUpperCase(), out);
      return out;
    }
    const ind = window.Indicators.compute(liveBars);
    let chips = null;
    if (c.series && c.series.length) {
      const volLotsByDate = {};
      for (const b of liveBars) volLotsByDate[b.date] = Math.floor(b.volumeShares / 1000);
      chips = window.ChipsVerdict.assess(c.series, volLotsByDate);
    }
    const score = window.BullBear.score(liveBars, ind, chips);
    const verdict = window.PatternVerdict.analyze(liveBars, ind, score, c.series, false, false);
    const out = Object.assign({}, c, { liveBars, chartBars, ind, score, verdict, chips, quote,
      dataDate: liveBars.length ? liveBars[liveBars.length - 1].date : null, _liveKey: key });
    S.computed.set(code.toUpperCase(), out);
    // Basis rolled (e.g. official close landed): persist score + rr
    // so revisits paint badges and 「低」 tags from cache instantly.
    ScoreCache.set(code, out.dataDate, quote ? quote.price : null, score,
      window.RiskReward.adviceRatio(verdict.priceAdvice));
    return out;
  }

  // ---------- quotes / ranking ----------
  // In-flight dedupe: tick, scans, settlement and detail nav all call
  // refreshQuotes; overlapping calls share one promise instead of
  // double-fetching ~210 quotes. The shared scope already includes
  // S.detail's code, so a detail nav joining an in-flight refresh
  // still gets its symbol.
  let quotesInFlight = null;
  let lastFullQuoteAt = 0;
  function refreshQuotes(extraPairs) {
    if (quotesInFlight) return quotesInFlight;
    quotesInFlight = refreshQuotesInner(extraPairs).finally(() => {
      quotesInFlight = null;
      lastFullQuoteAt = Date.now();
    });
    return quotesInFlight;
  }
  async function refreshQuotesInner(extraPairs) {
    const pairs = [];
    const seen = new Set();
    const add = (code, ex) => {
      const k = code.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      pairs.push({ code, ex });
    };
    add('t00', 'tse'); add('o00', 'otc');
    for (const p of S.pool) add(p.code, p.ex);
    for (const code of S.watchlist) add(code, metaOf(code).ex);
    if (S.paper) for (const h of S.paper.holdings) add(h.code, metaOf(h.code).ex);
    if (S.detail && S.detail.kind === 'tw') add(S.detail.code, S.detail.ex);
    for (const p of extraPairs || []) add(p.code, p.ex);
    let quotes, source;
    try { ({ quotes, source } = await D.fetchQuotes(pairs)); }
    catch (e) { return S.quotes; } // offline: keep cached quotes
    Object.assign(S.quotes, quotes);
    // Turnover completeness gate (APK v1.5.6.29): refetch missing pool batches
    // up to 2 rounds before publishing a new order.
    for (let round = 0; round < 2; round++) {
      const missing = S.pool.filter(p => !quoteUsable(quoteOf(p.code)));
      if (!missing.length) break;
      try {
        const r = await D.fetchQuotes(missing.map(p => ({ code: p.code, ex: p.ex })));
        Object.assign(S.quotes, r.quotes);
      } catch (e) { break; }
    }
    S.quoteSource = source;
    LS.set('quotes_cache_v1', { savedAt: Date.now(), quotes: S.quotes, source });
    updateRanking();
    return quotes;
  }
  // Detail nav quote: opening a stock must not refetch all ~210 pool
  // quotes. If the last full refresh is <30s old the on-screen quote
  // is already current; otherwise fetch just this symbol (the 30s
  // tick keeps the pool fresh behind the detail view).
  async function refreshDetailQuote(code, ex) {
    if (Date.now() - lastFullQuoteAt < 30000 && quoteOf(code)) return;
    try {
      const r = await D.fetchQuotes([{ code, ex }]);
      Object.assign(S.quotes, r.quotes);
    } catch (e) { /* keep cached quote; detail labels its date */ }
  }

  // A pool quote is usable when it carries a price and (in session) volume/turnover.
  function quoteUsable(q) {
    if (!q || q.price == null) return false;
    if (!inSession()) return true;
    return (q.volumeShares > 0) || (q.turnoverYuan > 0);
  }
  function updateRanking() {
    if (!S.pool.length) return;
    const withQ = S.pool.map(p => ({ p, q: quoteOf(p.code) })).filter(x => quoteUsable(x.q));
    const sorted = withQ.slice().sort((a, b) => D.turnoverKey(b.q) - D.turnoverKey(a.q)).slice(0, POOL_SIZE)
      .map(x => ({ code: x.p.code, name: x.q.name || x.p.name, ex: x.p.ex }));
    const prev = LS.get('ranking_order', null);
    // APK gate: publish a new order only at 100% usable; never a partial batch.
    // A pre-expansion Top100 order is not a valid Top200 fallback.
    const prevUsable = prev && prev.codes && prev.codes.length >= Math.floor(POOL_SIZE * 0.9);
    if (withQ.length >= S.pool.length && sorted.length >= Math.floor(S.pool.length * 0.9)) {
      S.ranking = sorted;
      S.rankingComplete = true;
      S.rankingNote = '';
      LS.set('ranking_order', { date: D.todayIso(), codes: sorted });
    } else if (prevUsable) {
      S.ranking = prev.codes;
      S.rankingComplete = false;
      const missing = S.pool.length - withQ.length;
      S.rankingNote = '部分資料（缺 ' + missing + ' 檔）・排行沿用前次完整資料（' + Fmt.dateSlash(prev.date) + '）';
    } else {
      S.ranking = sorted;
      S.rankingComplete = false;
      S.rankingNote = (S.booted ? '部分資料 ' : '載入中 ') + withQ.length + '/' + S.pool.length + '（資料齊全後發布完整排行）';
    }
  }

  // ---------- rendering: home ----------
  // Placeholder text for data-less tiles: 載入中 only during boot; once boot
  // finished, a still-missing quote is 暫無資料 (background ticks keep
  // retrying), never an indefinite 載入中.
  function tilePlaceholder() { return S.booted ? '暫無資料' : '載入中'; }
  function tileHtml(code, name, q, sub) {
    if (!q || q.price == null) {
      return '<div class="tile" data-open="' + code + '"><div class="t-name">' + esc(name) + '</div><div class="t-price">--</div><div class="t-chg muted">' + tilePlaceholder() + '</div></div>';
    }
    const chg = q.price - (q.prevClose || q.price);
    const pct = D.quoteChangePct(q);
    return '<div class="tile" data-open="' + code + '"><div class="t-name">' + esc(name) + '</div>' +
      '<div class="t-price ' + chgClass(chg) + '">' + Fmt.price(q.price) + '</div>' +
      '<div class="t-chg ' + chgClass(chg) + '">' + (chg >= 0 ? '▲' : '▼') + ' ' + Fmt.price(Math.abs(chg)) + '（' + Fmt.pct(pct) + '）</div>' +
      (sub ? '<div class="t-sub">' + esc(sub) + '</div>' : '') + '</div>';
  }
  function txfSession() {
    const mins = taipeiNowMinutes();
    if (mins >= 8 * 60 + 45 && mins < 13 * 60 + 45) return '日盤';
    if (mins >= 15 * 60 || mins < 5 * 60) return '電子盤（夜盤）';
    return '休市';
  }
  // Cache last live TXF quote per session so the off-session tile
  // keeps its own session price (day tile never shows night price).
  function setTxf(q) {
    S.txf = q;
    if (!q || q.price == null) return;
    // Cache by the quote's own session (trade time), so opening the
    // page at 07:00 still records the night close for the day-session
    // tile instead of keeping an older cached night price.
    const sess = D.txfQuoteSession(q, txfSession(), taipeiNowMinutes());
    if (sess === '休市') return;
    const cache = D.LS.get('txf_sessions_v1', {}) || {};
    const key = sess === '日盤' ? 'day' : 'night';
    cache[key] = { date: D.todayIso(), price: q.price, change: q.change, changePct: q.changePct };
    D.LS.set('txf_sessions_v1', cache);
  }
  // Night-close tile must not depend on the page having been open
  // during the night session: cache.night otherwise stays at whatever
  // old price was last seen (user 2026-12-29: 37,694 shown, actual
  // night close 38,627). Derive it from TXF minute points instead.
  let txfNightFetchAt = 0;
  function refreshTxfNightFromMinutes() {
    if (txfSession() === '電子盤（夜盤）') return; // live quote covers it
    if (Date.now() - txfNightFetchAt < 5 * 60 * 1000) return;
    txfNightFetchAt = Date.now();
    D.fetchTxfMinutes(S.txf ? S.txf.prevSettlement : null).then(m => {
      if (!m || !m.points.length) return;
      const nightPts = m.points.filter(p => { const hm = hmOf(p.epochSec); return hm >= '15:00' || hm <= '05:00'; });
      if (!nightPts.length) return;
      const last = nightPts[nightPts.length - 1];
      const cache = D.LS.get('txf_sessions_v1', {}) || {};
      if (cache.night && cache.night.epochSec && cache.night.epochSec >= last.epochSec) return;
      const prev = S.txf && S.txf.prevSettlement;
      cache.night = { date: TT.taipeiDateIso(last.epochSec), epochSec: last.epochSec, price: last.close,
        change: prev != null ? last.close - prev : null,
        changePct: prev ? (last.close - prev) / prev * 100 : null };
      D.LS.set('txf_sessions_v1', cache);
      renderTiles();
    }).catch(() => {});
  }
  function renderTiles() {
    refreshTxfNightFromMinutes();
    const t00 = quoteOf('t00'), o00 = quoteOf('o00');
    const nowT = TT.hms(D.nowSec());
    const sess = txfSession();
    const tq = D.txfTileQuotes(S.txf, sess, D.LS.get('txf_sessions_v1', {}), D.todayIso(), taipeiNowMinutes());
    const basis = (tq.day && t00 && t00.price != null) ? tq.day.price - t00.price : null;
    const nightBasis = (sess !== '日盤' && tq.night && t00 && t00.price != null) ? tq.night.price - t00.price : null;
    const txfTile = (name, q, sub) => q && q.price != null
      ? '<div class="tile" data-open="txf"><div class="t-name">' + name + '</div>' +
        '<div class="t-price ' + chgClass(q.change) + '">' + Fmt.price(q.price) + '</div>' +
        (q.change != null
          ? '<div class="t-chg ' + chgClass(q.change) + '">' + (q.change >= 0 ? '▲' : '▼') + ' ' + Fmt.price(Math.abs(q.change)) + '（' + Fmt.pct(q.changePct) + '）</div>'
          : '<div class="t-chg muted">日盤收盤</div>') +
        '<div class="t-sub">' + esc(sub) + '</div></div>'
      : '<div class="tile" data-open="txf"><div class="t-name">' + name + '</div><div class="t-price">--</div><div class="t-chg muted">' + tilePlaceholder() + '</div></div>';
    const usTile = (sym, name) => {
      const q = S.usQuotes[sym];
      if (!q) return '<div class="tile" data-open-us="' + sym + '"><div class="t-name">' + name + '</div><div class="t-price">--</div><div class="t-chg muted">' + tilePlaceholder() + '</div></div>';
      return '<div class="tile" data-open-us="' + sym + '"><div class="t-name">' + name + '</div>' +
        '<div class="t-price ' + chgClass(q.change) + '">' + Fmt.price(q.price) + '</div>' +
        '<div class="t-chg ' + chgClass(q.change) + '">' + (q.change >= 0 ? '▲' : '▼') + ' ' + Fmt.price(Math.abs(q.change)) + '（' + Fmt.pct(q.changePct) + '）</div>' +
        '<div class="t-sub">美股ETF・' + esc(usSessionInfo().label.replace('美股', '')) + '</div></div>';
    };
    // 日韓合併一格（user 2026-12-20）：只看漲跌幅參考，兩列各自可點進詳情。
    const jkRow = (sym, label) => {
      const q = S.usQuotes[sym];
      if (!q) return '<div class="jk-row" data-open-us="' + sym + '"><span class="jk-name">' + label + '</span><span class="jk-pct muted">' + tilePlaceholder() + '</span></div>';
      return '<div class="jk-row" data-open-us="' + sym + '"><span class="jk-name">' + label + '</span>' +
        '<span class="jk-pct ' + chgClass(q.change) + '">' + (q.change >= 0 ? '▲' : '▼') + ' ' + Fmt.pct(q.changePct) + '</span></div>';
    };
    const jpkrTile = () =>
      '<div class="tile"><div class="t-name">日韓股市</div>' +
      jkRow('EWJ', '日本') + jkRow('EWY', '韓國') +
      '<div class="t-sub">美股ETF・' + esc(usSessionInfo().label.replace('美股', '')) + '</div></div>';
    $('index-tiles').innerHTML =
      tileHtml('t00', '台灣加權指數', t00, (t00 && t00.date ? '資料日 ' + Fmt.mmdd(D.rocToIso(t00.date)) + '・' : '') + sessionLabel() + ' ' + nowT) +
      tileHtml('o00', '櫃買指數', o00, sessionLabel() + ' ' + nowT) +
      txfTile('台指期近月', tq.day, (basis != null ? '基差（期貨−現貨） ' + (basis >= 0 ? '+' : '') + basis.toFixed(1) + '・' : '') + (tq.day && tq.day.live ? '日盤 ' + nowT : '日盤收盤')) +
      txfTile('電子盤台指期', tq.night, (nightBasis != null ? '基差（期貨−現貨） ' + (nightBasis >= 0 ? '+' : '') + nightBasis.toFixed(1) + '・' : '') + (tq.night && tq.night.live ? '夜盤交易中・' + nowT : '夜盤 15:00–05:00' + (tq.night ? '・夜盤收盤' : '・目前' + sess))) +
      usTile('QQQ', '美國那斯達克100') +
      jpkrTile();
    document.querySelectorAll('#index-tiles .tile').forEach(el => {
      el.addEventListener('click', () => {
        const us = el.getAttribute('data-open-us');
        if (us) {
          const t = INTL_TILES.find(x => x.symbol === us);
          openUsDetail({ symbol: us, name: t ? t.name : us, kind: 'INDEX', fetchSymbol: us, yahooSymbol: us });
          return;
        }
        const c = el.getAttribute('data-open');
        if (c === 'txf') openTxfDetail();
        else if (c) openIndexDetail(c);
      });
    });
    document.querySelectorAll('#index-tiles .jk-row').forEach(el => {
      el.addEventListener('click', ev => {
        ev.stopPropagation();
        const us = el.getAttribute('data-open-us');
        const t = INTL_TILES.find(x => x.symbol === us);
        openUsDetail({ symbol: us, name: t ? t.name : us, kind: 'INDEX', fetchSymbol: us, yahooSymbol: us });
      });
    });
    // US tile quotes (QQQ/EWJ/EWY) load lazily in ONE batched request,
    // then re-render once. The 60s memo in data.js dedupes these with
    // the intl tiles/watchlist; the in-flight flag stops repeated
    // renderTiles calls from firing duplicates before it resolves.
    const usMissing = ['QQQ', 'EWJ', 'EWY'].filter(sym => !S.usQuotes[sym]);
    if (usMissing.length && !renderTiles._usInFlight) {
      renderTiles._usInFlight = true;
      D.fetchUsQuotes(usMissing.map(sym => ({ symbol: sym, kind: 'INDEX', fetchSymbol: sym })))
        .then(quotes => {
          let changed = false;
          for (const sym of usMissing) if (quotes[sym]) { S.usQuotes[sym] = quotes[sym]; changed = true; }
          if (changed && !$('view-home').classList.contains('hidden')) renderTiles();
        })
        .catch(() => {})
        .finally(() => { renderTiles._usInFlight = false; });
    }
  }
  // opts.collapsible (home 大盤卡, user 2026-12-24): breakdown rows +
  // 評分依據 + opts.extraHtml hidden by default behind a top-right
  // 「詳細」toggle; score number/label/bar stay visible. Other score
  // cards (detail pages) keep the full breakdown inline.
  function scoreCardHtml(title, score, dataDate, opts) {
    if (!score) return '<div class="loading">評分計算中…</div>';
    const comps = score.components.map(c =>
      '<div class="comp-row"><span>' + esc(c.name) + '</span><span class="pts">' + c.earned.toFixed(1) + ' / ' + c.max.toFixed(0) + '</span></div>').join('');
    const reasons = score.components.map(c =>
      '<div class="comp-reason"><b>' + esc(c.name) + '</b>：' + esc(c.reason) + '</div>').join('');
    const detail = comps +
      '<details class="comp-detail"><summary>評分依據（白話版）</summary>' + reasons + '</details>' +
      ((opts && opts.extraHtml) || '');
    const collapsible = !!(opts && opts.collapsible);
    const open = collapsible && !!opts.open;
    const headRight = '<span class="card-head-right"><span class="muted">資料日 ' + Fmt.dateSlash(dataDate) + '</span>' +
      (collapsible
        ? '<button type="button" class="mini-btn score-detail-toggle" aria-expanded="' + open + '">' + (open ? '收起' : '詳細') + '</button>'
        : '') + '</span>';
    return '<div class="card-head"><h2>' + esc(title) + '</h2>' + headRight + '</div>' +
      '<div class="score-row"><div class="score-big ' + (score.total >= 55 ? 'up' : score.total < 45 ? 'down' : '') + '">' + score.total + '</div>' +
      '<div><div class="score-label">' + esc(score.label) + '</div><div class="muted">' + esc(score.verdict) + '</div></div></div>' +
      '<div class="score-bar"><div class="marker" style="left:' + score.total + '%"></div></div>' +
      (collapsible
        ? '<div class="score-detail' + (open ? '' : ' hidden') + '">' + detail + '</div>'
        : detail);
  }
  // ---------- market score (cache-first, APK 80/20 breadth blend) ----------
  function breadthPctFromQuotes() {
    const pcts = [];
    for (const p of S.pool) {
      const q = quoteOf(p.code);
      if (!q) continue;
      const pct = D.quoteChangePct(q);
      if (pct != null) pcts.push(pct);
    }
    if (pcts.length < 20) return null;
    return pcts.filter(x => x > 0).length * 100 / pcts.length;
  }
  function marketScoreFromBars(bars) {
    if (!bars || !bars.length) return null;
    const liveBars = window.LiveJudge.completedBars(bars);
    const ind = window.Indicators.compute(liveBars);
    const base = window.BullBear.scoreIndex(liveBars, ind);
    const breadth = S.breadthPct;
    let score;
    if (breadth != null) {
      const total = Math.max(0, Math.min(100, Math.trunc(0.8 * base.total + 0.2 * breadth)));
      const comps = base.components.map(c => ({ name: c.name, earned: c.earned * 0.8, max: c.max * 0.8, reason: c.reason }));
      comps.push({ name: '市場廣度', earned: 0.2 * breadth, max: 20,
        reason: '成交值排行股上漲家數占比 ' + breadth.toFixed(0) + '%。大盤評分＝技術分 ×80% ＋ 市場廣度 ×20%（與 App 版相同）。' });
      score = { total, label: window.BullBear.labelOf(total),
        verdict: base.verdict + '（大盤評分＝技術 ' + base.total + ' 分 ×80% ＋ 市場廣度 ' + breadth.toFixed(0) + '% ×20%）',
        components: comps, simplified: false };
    } else {
      score = base;
    }
    return { score, dataDate: liveBars[liveBars.length - 1].date, baseTotal: base.total,
      breadthPct: breadth, savedAt: Date.now() };
  }
  function computeMarketScore() {
    const out = marketScoreFromBars(S.indexBars);
    if (!out) return null;
    S.marketScore = out;
    S.marketScoreFromCache = false;
    LS.set('market_score_cache_v1', out);
    renderMarketScore();
    return out;
  }
  function withTimeout(promise, ms) {
    return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
  }
  // Paint market score + home chart from cache/snapshot bars (instant,
  // time-boxed in data.js), then refresh from TWSE in the background and
  // update both in place. A failed refresh keeps the painted data and
  // flags it 更新失敗・顯示快取 — never an indefinite 計算中/載入中.
  let indexRefreshInFlight = null;
  function applyIndexBars(bars, stale) {
    if (!bars || !bars.length) return false;
    S.indexBars = bars;
    S.indexBarsStale = !!stale;
    computeMarketScore();
    renderHomeHold();
    if (homePeriod !== 'min' && !$('view-home').classList.contains('hidden')) renderHomeChart().catch(() => {});
    return true;
  }
  async function refreshMarketScore() {
    // 1) Instant paint: cache/snapshot bars -> score + chart now.
    if (!S.indexBars.length) {
      try {
        const cached = await D.cachedIndexBars();
        if (cached && cached.length) applyIndexBars(cached, true);
      } catch (e) { /* fall through to fetch */ }
    }
    // 2) Background refresh (fetchIndexBars is internally deadline-bounded
    //    and always returns paintable bars when cache/snapshot exists).
    if (!indexRefreshInFlight) {
      indexRefreshInFlight = (async () => {
        try {
          const bars = await D.fetchIndexBars();
          if (bars && bars.length) {
            const fresh = bars[bars.length - 1].date >= D.expectedLastBarDate();
            applyIndexBars(bars, !fresh);
          } else if (!S.indexBars.length) {
            S.marketScoreFailed = true; renderMarketScore(); renderHomeChart().catch(() => {});
          }
        } catch (e) {
          if (S.indexBars.length) { S.indexBarsStale = true; renderMarketScore(); renderHomeChart().catch(() => {}); }
          else { S.marketScoreFailed = true; renderMarketScore(); renderHomeChart().catch(() => {}); }
        } finally { indexRefreshInFlight = null; }
      })();
    }
    await indexRefreshInFlight;
    // 3) Breadth from quotes -> blend update.
    const b = breadthPctFromQuotes();
    if (b != null) { S.breadthPct = b; computeMarketScore(); }
  }
  // Watchdog: whatever happens upstream (wedged IDB, stalled fetch), the
  // homepage must show chart + score within 10s of boot.
  function armIndexWatchdog() {
    setTimeout(async () => {
      if (S.indexBars.length) return;
      try {
        const snap = await D.snapshotIndexBars();
        if (snap && snap.length) { applyIndexBars(snap, true); return; }
      } catch (e) { /* fall through */ }
      if (!S.indexBars.length) {
        S.marketScoreFailed = true;
        renderMarketScore();
        renderHomeChart().catch(() => {});
      }
    }, 10000);
  }
  function marketOneLiner() {
    // APK compact one-liner: 月線位置・漲跌家數傾向.
    const bars = S.indexBars;
    if (!bars || bars.length < 20) return '';
    const live = window.LiveJudge.completedBars(bars);
    const ma20 = live.slice(-20).reduce((s, b) => s + b.close, 0) / 20;
    const last = live[live.length - 1].close;
    const pos = last >= ma20 ? '站上月線' : '跌破月線';
    const b = S.breadthPct;
    const breadthTxt = b == null ? '' : b >= 55 ? '・多數股票上漲' : b <= 45 ? '・多數股票下跌' : '・漲跌互見';
    return pos + breadthTxt;
  }
  let marketScoreDetailOpen = false;
  function renderMarketScore() {
    const el = $('market-score-card');
    if (!S.marketScore) {
      // 計算中 only while a load is genuinely in flight; a finished-but-
      // failed load shows a retry instead of spinning forever.
      if (S.marketScoreFailed) {
        el.innerHTML = '<div class="loading">大盤評分暫時無法取得 <button class="mini-btn" id="ms-retry">重試</button></div>';
        const b = $('ms-retry');
        if (b) b.addEventListener('click', () => { S.marketScoreFailed = false; renderMarketScore(); refreshMarketScore().catch(() => {}); });
      } else {
        el.innerHTML = '<div class="loading">大盤評分計算中…</div>';
      }
      return;
    }
    const ms = S.marketScore;
    const blendNote = ms.breadthPct != null
      ? '技術分 ' + ms.baseTotal + ' ×80% ＋ 市場廣度 ' + ms.breadthPct.toFixed(0) + '% ×20%（與 App 版相同）。'
      : (S.booted ? '市場廣度暫無資料，先以技術分顯示。' : '市場廣度計算中，先以技術分顯示。');
    el.innerHTML = scoreCardHtml('大盤多空評分（0–100）', ms.score, ms.dataDate, {
      collapsible: true, open: marketScoreDetailOpen,
      extraHtml: '<div class="market-oneliner">' + esc(marketOneLiner()) + '</div>' +
        '<div class="note">' + (S.marketScoreFromCache ? '快取・背景更新中・' : '') +
        (S.indexBarsStale ? '更新失敗・顯示快取・' : '') + '虛擬參考・非投資建議</div>'
    });
    el.onclick = e => {
      const toggle = e.target.closest('.score-detail-toggle');
      if (toggle) {
        marketScoreDetailOpen = !marketScoreDetailOpen;
        const box = el.querySelector('.score-detail');
        if (box) box.classList.toggle('hidden', !marketScoreDetailOpen);
        toggle.textContent = marketScoreDetailOpen ? '收起' : '詳細';
        toggle.setAttribute('aria-expanded', String(marketScoreDetailOpen));
        return;
      }
      if (!e.target.closest('details') && !e.target.closest('#ms-retry')) openIndexDetail('t00');
    };
  }
  // ---------- home market chart （即時/日/週/月 + breadth) ----------
  let homePeriod = 'day';
  let homeChart = null;
  let homeAgg = [];
  function aggregateBars(bars, period) {
    return window.KChart.aggregateBars(bars, period);
  }
  // Chart 資料日 label: forming candle -> （盤中）; post-close bridge
  // candle -> （盤後・官方資料待更新）; close-bar cache -> （盤後快取）.
  function chartDataLabel(chartBars) {
    if (!chartBars || !chartBars.length) return '資料日 --';
    const last = chartBars[chartBars.length - 1];
    const tag = last.isLive ? '（盤中）'
      : last.fromCache ? '（盤後快取）'
      : last.isPostClose ? '（盤後・官方資料待更新）' : '';
    return '資料日 ' + Fmt.dateSlash(last.date) + tag;
  }
  // OHLC readout suffix for the selected bar's provenance.
  function barStateSuffix(bar) {
    if (!bar) return '';
    if (bar.isLive) return '・盤中即時';
    if (bar.fromCache) return '・盤後快取' + (bar.cacheSavedAt ? ' ' + TT.hms(bar.cacheSavedAt).slice(0, 5) : '');
    if (bar.isPostClose) return '・盤後（官方資料待更新）';
    return '';
  }

  // 明日預測 removed (user 2026-12-26: 用處不大，全部拿掉；帳本歷史保留、排程停用).

  // 明日重點摘要 (user 2026-12-23; card renamed 2026-12-29, 花枝丸 name removed): nightly YouTube summary card +
  // key levels on index day-K. Data: data/huazhiwan.json (cron-updated).
  let _hzw = null, _hzwTried = false;
  function hzwLevels() { return (_hzw && _hzw.levels) || []; }
  async function loadHuazhiwan() {
    if (_hzwTried) return;
    _hzwTried = true;
    try {
      const r = await fetch('data/huazhiwan.json?t=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) return;
      _hzw = await r.json();
    } catch (e) { return; }
    const el = $('huazhiwan-card');
    if (!el || !_hzw) return;
    // **關鍵字** markup -> red bold (user 2026-12-23 22:41); escape first.
    const hzwRich = t => esc(t || '').replace(/\*\*([^*]+)\*\*/g, '<b class="hzw-kw">$1</b>');
    const pts = (_hzw.points || []).map(p => '<li>' + hzwRich(p) + '</li>').join('');
    const lv = (_hzw.levels || []).map(l =>
      '<div class="hzw-level"><b class="hzw-kw">關鍵價 ' + Fmt.price(l.price) + '</b> ' + hzwRich(l.label || '') +
      (l.note ? '・' + hzwRich(l.note) : '') + '</div>').join('');
    el.innerHTML = '<div class="card-head"><h2>' + esc(_hzw.scope || '明日重點') + '</h2>' +
      '<span class="muted">' + esc(_hzw.date || '') + '</span></div>' +
      '<ul class="hzw-points">' + pts + '</ul>' + lv +
      '<div class="note"><a href="' + esc(_hzw.url || '#') + '" target="_blank" rel="noopener">原影片</a>・摘要僅供參考・非投資建議</div>';
    el.classList.remove('hidden');
    renderHomeChart().catch(() => {});
  }
  // NaNa說美股摘要 (user 2026-12-24): daily ~08:00 YouTube summary card
  // pinned at top of 國際 page (above 國際指數）. Data: data/nana.json (cron 08:30).
  let _nanaTried = false;
  async function loadNana() {
    if (_nanaTried) return;
    _nanaTried = true;
    let d = null;
    try {
      const r = await fetch('data/nana.json?t=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) return;
      d = await r.json();
    } catch (e) { return; }
    const el = $('nana-card');
    if (!el || !d) return;
    const rich = t => esc(t || '').replace(/\*\*([^*]+)\*\*/g, '<b class="hzw-kw">$1</b>');
    const pts = (d.points || []).map(p => '<li>' + rich(p) + '</li>').join('');
    const fetched = d.fetchedAt ? '獲取 ' + esc(String(d.fetchedAt).slice(0, 10)) + ' ' + esc(String(d.fetchedAt).slice(11, 16)) : '';
    el.innerHTML = '<div class="card-head"><h2>NaNa說美股・' + esc(d.scope || '今日重點') + '</h2>' +
      '<span class="muted">' + esc(d.date || '') + (fetched ? '・' + fetched : '') + '</span></div>' +
      '<ul class="hzw-points">' + pts + '</ul>' +
      '<div class="note"><a href="' + esc(d.url || '#') + '" target="_blank" rel="noopener">原影片</a>・摘要僅供參考・非投資建議</div>';
    el.classList.remove('hidden');
  }
  async function renderHomeChart() {
    const status = $('home-chart-status');
    const minCanvas = $('home-minutes-canvas');
    const kCanvas = $('home-k-canvas');
    if (!minCanvas) return;
    const q = quoteOf('t00');
    renderHomeHold();
    if (homePeriod === 'min') {
      kCanvas.classList.add('hidden');
      minCanvas.classList.remove('hidden');
      $('home-ohlc').textContent = '';
      const render = (points, dateIso) => {
        const sigs = renderMinutesWithSignals(minCanvas, points, q ? q.prevClose : null, { indexMode: true });
        const lastSig = sigs.length ? sigs[sigs.length - 1] : null;
        const trend = lastSig ? (lastSig.buy ? '轉強' : '轉弱') : (q && q.prevClose && q.price >= q.prevClose ? '偏多' : '偏弱');
        status.textContent = (dateIso === D.todayIso() ? '今日盤中' : Fmt.mmdd(dateIso) + ' 盤中走勢' + (inSession() ? '（今日分時資料更新中）' : '')) +
          '・趨勢 ' + trend + '・轉強/轉弱訊號 ' + sigs.length + ' 個・更新於 ' + TT.hms(D.nowSec());
      };
      const stored = MinuteStore.latest('t00');
      if (stored) render(stored.points, stored.dateIso);
      else status.textContent = '分時資料載入中…';
      try {
        const m = await D.fetchTaiexMinutes(q ? q.prevClose : null);
        if (m && m.points.length) {
          MinuteStore.save('t00', m.points);
          const fresh = sessionWindow(m.points);
          const latest = MinuteStore.latest('t00');
          if (homePeriod === 'min' && fresh.dateIso && (!latest || fresh.dateIso >= latest.dateIso)) render(fresh.points, fresh.dateIso);
          else if (latest && homePeriod === 'min') render(latest.points, latest.dateIso);
          else if (homePeriod === 'min') render(m.points, fresh.dateIso);
        } else if (!stored) minutesFail(status, () => renderHomeChart());
      } catch (e) { if (!stored) minutesFail(status, () => renderHomeChart()); }
    } else {
      minCanvas.classList.add('hidden');
      kCanvas.classList.remove('hidden');
      // Cache-first: paint from cache/snapshot immediately; the background
      // refresh (deduped) re-renders in place when fresh bars land.
      if (!S.indexBars.length) {
        const cached = await D.cachedIndexBars().catch(() => null);
        if (cached && cached.length) { S.indexBars = cached; S.indexBarsStale = true; }
        refreshMarketScore().catch(() => {});
      }
      const bars = S.indexBars;
      if (!bars.length) {
        if (S.marketScoreFailed) {
          status.innerHTML = '日K資料暫時無法取得 <button class="mini-btn" id="hk-retry">重試</button>';
          const rb = $('hk-retry');
          if (rb) rb.addEventListener('click', () => { S.marketScoreFailed = false; renderHomeChart().catch(() => {}); });
        } else status.textContent = '日K資料載入中…';
        return;
      }
      const live = window.LiveJudge.withFormingBar(bars, q);
      const agg = aggregateBars(live, homePeriod);
      homeAgg = agg;
      if (!homeChart) {
        homeChart = window.KChart.create(kCanvas, {
          onSelect: bar => {
            const idx = homeAgg.findIndex(b => b.date === bar.date);
            const prev = idx > 0 ? homeAgg[idx - 1] : null;
            const chgPct = prev ? (bar.close / prev.close - 1) * 100 : null;
            $('home-ohlc').innerHTML = '<b>' + Fmt.dateSlash(bar.date) + '</b> 開 <b>' + Fmt.price(bar.open) + '</b> 高 <b>' + Fmt.price(bar.high) + '</b> 低 <b>' + Fmt.price(bar.low) + '</b> 收 <b class="' + chgClass(chgPct) + '">' + Fmt.price(bar.close) + '（' + Fmt.pct(chgPct) + '）</b>' + barStateSuffix(bar);
          }
        });
        homeChart.setData(agg, { keyLevels: homePeriod === 'day' ? hzwLevels() : [],
          patterns: homePeriod === 'day' ? patternOverlayFor(live, 1) : [] });
      } else {
        homeChart.updateBars(agg, { keyLevels: homePeriod === 'day' ? hzwLevels() : [],
          patterns: homePeriod === 'day' ? patternOverlayFor(live, 1) : [] });
      }
      status.textContent = '加權指數' + (homePeriod === 'day' ? '日K' : homePeriod === 'week' ? '週K' : '月K') +
        '・' + chartDataLabel(live) +
        (S.indexBarsStale ? '・顯示快取（背景更新中）' : '・更新於 ' + TT.hms(D.nowSec()));
    }
    renderHomeBreadth();
  }
  async function renderHomeBreadth() {
    const box = $('home-breadth');
    if (!box) return;
    try {
      const b = await D.fetchBreadth();
      if (!b) { box.innerHTML = ''; return; }
      const total = (b.up || 0) + (b.down || 0) + (b.flat || 0);
      const upPct = total ? (b.up / total * 100) : 0;
      const bars = S.indexBars;
      let volNote = '';
      if (b.turnoverYuan) volNote = '・成交金額 ' + Fmt.money(b.turnoverYuan);
      box.innerHTML = '<div class="breadth-row"><span class="up">上漲 ' + Fmt.int(b.up) + '（漲停 ' + Fmt.int(b.limitUp) + '）</span>' +
        '<span class="flat">平盤 ' + Fmt.int(b.flat) + '</span>' +
        '<span class="down">下跌 ' + Fmt.int(b.down) + '（跌停 ' + Fmt.int(b.limitDown) + '）</span></div>' +
        '<div class="breadth-bar"><div class="breadth-up" style="width:' + upPct.toFixed(1) + '%"></div></div>' +
        '<div class="note">市場廣度' + volNote + '・資料日 ' + Fmt.dateSlash(b.date) + '・證交所</div>';
    } catch (e) { box.innerHTML = ''; }
  }
  // 量增/量減 % vs yesterday (user 2026-12-23 22:54, space left of
  // today candle): intraday uses projected full-day volume (same
  // pace curve as detail 預估量), post-close actual total.
  function volChgInfo(code, q) {
    if (!q || !(q.volumeLots > 0)) return null;
    const qIso = q.date && q.date.length === 8
      ? q.date.slice(0, 4) + '-' + q.date.slice(4, 6) + '-' + q.date.slice(6, 8) : D.todayIso();
    const yLots = prevDayVolumeLotsOf(code, qIso) || q._prevDayVolumeLots || prevVolCacheGet(code, qIso) || null;
    if (!(yLots > 0)) return null;
    let lots = q.volumeLots, proj = false;
    if (inSession() && window.LiveJudge && window.LiveJudge.paceFractionAtMinute) {
      const frac = window.LiveJudge.paceFractionAtMinute(taipeiNowMinutes());
      if (frac > 0 && frac < 1) { lots = q.volumeLots / frac; proj = true; }
    }
    return { pct: (lots - yLots) / yLots * 100, proj };
  }
  function volChgHtml(code, q) {
    const info = volChgInfo(code, q);
    if (!info) return '<div class="s-volchg"></div>';
    const { pct, proj } = info;
    const up = pct >= 0;
    // Intraday label says 預估 (projected), post-close plain 量增/量減
    // vs yesterday total (user 2026-12-23 23:03).
    const label = (proj ? '預估' : '') + (up ? '量增 +' : '量減 ');
    return '<div class="s-volchg ' + (up ? 'up' : 'down') + '" title="' +
      (proj ? '預估量較昨日' : '今日量較昨日') + '">' +
      label + pct.toFixed(0) + '%</div>';
  }
  // Mobile ranking (user 2026-12-24 12:27): rows are too tight for the
  // desktop 量增 column, so a small 量增/量縮 % sits right of the code
  // (e.g. 2466 量增10% red / 量縮10% green). Intraday value is the
  // projected full-day volume vs yesterday (title says 預估), post-close
  // the actual total. Shown on mobile only; desktop keeps its column.
  function volChgInlineHtml(code, q) {
    const info = volChgInfo(code, q);
    if (!info) return '<span class="s-volchg-inline"></span>';
    const up = info.pct >= 0;
    return '<span class="s-volchg-inline ' + (up ? 'up' : 'down') + '" title="' +
      (info.proj ? '預估量較昨日' : '今日量較昨日') + '">' +
      (up ? '量增' : '量縮') + Math.abs(info.pct).toFixed(0) + '%</span>';
  }
  // Async fill for empty 量增 cells: yesterday volume from cached
  // daily bars (no network normally; bars were cached by scoring),
  // else one fetchBars. Desktop only (cell hidden on mobile).
  // Yesterday-volume LS cache (per session date): once filled, every
  // ranking mode paints 量增% synchronously, zero refetch.
  function prevVolCacheGet(code, qIso) {
    const c = LS.get('prevvol_v1', null);
    return c && c.date === qIso && c.map ? c.map[String(code).toUpperCase()] || null : null;
  }
  function prevVolCacheSet(code, qIso, lots) {
    let c = LS.get('prevvol_v1', null);
    if (!c || c.date !== qIso) c = { date: qIso, map: {} };
    c.map[String(code).toUpperCase()] = lots;
    LS.set('prevvol_v1', c);
  }
  // Async fill for empty 量增 cells. Retryable: only in-flight codes
  // are skipped (the old seen-forever set meant a code first rendered
  // before its quote/bars were ready stayed empty in that mode all
  // evening — 開口多/分數 missing while 開口空 showed, 2026-12-23
  // 23:07). Visible rows first, 4 workers, one light request max per
  // code (fetchPrevDayVolumeLots), failures throttled 60s.
  const volChgInFlight = new Set();
  const volChgFailAt = new Map();
  function paintVolChgCell(code) {
    const q = quoteOf(code);
    const html = volChgHtml(code, q);
    document.querySelectorAll('.stock-row[data-code="' + code + '"] .s-volchg')
      .forEach(el => { el.outerHTML = html; });
    const inline = volChgInlineHtml(code, q);
    document.querySelectorAll('.stock-row[data-code="' + code + '"] .s-volchg-inline')
      .forEach(el => { el.outerHTML = inline; });
  }
  function fillVolChgCells() {
    // Mobile too since 2026-12-24: the inline 量增/量縮 label next to
    // the code needs the same denominator fill as the desktop column.
    const now = Date.now();
    const items = [];
    document.querySelectorAll('#ranking-list .stock-row[data-code] .s-volchg').forEach(el => {
      if (el.textContent.trim()) return;
      const row = el.closest('.stock-row');
      const code = row && row.getAttribute('data-code');
      if (!code || volChgInFlight.has(code)) return;
      if (now - (volChgFailAt.get(code) || 0) < 60000) return;
      const r = row.getBoundingClientRect();
      const visible = r.bottom > 0 && r.top < window.innerHeight;
      items.push({ code, ex: row.getAttribute('data-ex') || 'tse', visible });
    });
    items.sort((a, b) => (b.visible - a.visible));
    let cursor = 0;
    const worker = async () => {
      while (cursor < items.length) {
        const { code, ex } = items[cursor++];
        if (volChgInFlight.has(code)) continue;
        volChgInFlight.add(code);
        try {
          const q = quoteOf(code);
          const qIso = q && q.date && q.date.length === 8
            ? q.date.slice(0, 4) + '-' + q.date.slice(4, 6) + '-' + q.date.slice(6, 8) : D.todayIso();
          let lots = prevVolCacheGet(code, qIso);
          if (!lots) lots = await D.fetchPrevDayVolumeLots(code, ex, qIso);
          if (lots > 0) {
            prevVolCacheSet(code, qIso, lots);
            if (q) q._prevDayVolumeLots = lots;
            paintVolChgCell(code);
          } else volChgFailAt.set(code, Date.now());
        } catch (e) { volChgFailAt.set(code, Date.now()); }
        finally { volChgInFlight.delete(code); }
      }
    };
    for (let i = 0; i < 4; i++) worker();
  }
  function stockRowHtml(code, name, ex, rank, opts) {
    opts = opts || {};
    const q = quoteOf(code);
    const c = S.computed.get(code.toUpperCase());
    const price = q && q.price != null ? q.price : null;
    const pct = q ? D.quoteChangePct(q) : null;
    const chg = q && q.prevClose ? q.price - q.prevClose : null;
    const scoreHtml = scoreBadgeHtml(code);
    const trial = q && q.trialPrice != null && inTrialWindow(q) ? '<div class="s-code">試撮 ' + Fmt.price(q.trialPrice) + '</div>' : '';
    // Ranking name (user 2026-12-26): desktop full name up to 5 chars;
    // mobile (<=1023px) first 3 only (5-char names squeezed the day
    // candle). Chars 4-5 ride in .s-name-rest, hidden by CSS on mobile
    // so resize switches instantly. -KY/-DR suffix stripped first.
    const nameChars = rank != null ? [...String(name || '').replace(/-(KY|DR)$/i, '').replace(/-+$/, '')].slice(0, 5) : null;
    const dispNameHtml = nameChars ? esc(nameChars.slice(0, 3).join('')) + (nameChars.length > 3 ? '<span class="s-name-rest">' + esc(nameChars.slice(3).join('')) + '</span>' : '') : esc(name);
    return '<div class="stock-row" data-code="' + esc(code) + '" data-ex="' + esc(ex) + '">' +
      (rank != null ? '<div class="s-rank">' + rank + '</div>' : '') +
      // Low-R:R 「低」 tag: ranking rows only (rank != null); detail
      // peer rows reuse stockRowHtml without a rank and stay clean.
      '<div class="s-main"><div class="s-name">' + (rank != null ? '<span class="s-lowrr-slot">' + lowRRTagHtml(code) + '</span>' : '') + '<span class="s-name-text" title="' + esc(name) + '">' + dispNameHtml + '</span>' + (opts.badgeHtml || '') + (opts.hold ? '<span class="s-hold-slot" data-hold-code="' + esc(code) + '">' + holdBadgeHtml(code, true) + '</span>' : '') + '</div><div class="s-code">' + esc(code) + (ex === 'otc' ? '・上櫃' : '') + (rank != null ? ' ' + volChgInlineHtml(code, q) : '') + '</div>' + (opts.subHtml || '') + trial + '</div>' +
      (rank != null ? volChgHtml(code, q) : '') +
      '<div class="s-day">' + dayCandleHtml(code) + '</div>' +
      '<div class="s-mini">' + miniCanvasHtml(code, ex) + '</div>' +
      (opts.gapPct != null ? gapCellHtml(opts.gapPct) : '') +
      '<div class="s-price"><div class="p ' + chgClass(chg) + '">' + Fmt.price(price) + '</div><div class="c ' + chgClass(chg) + '">' + Fmt.pct(pct) + '</div></div>' +
      '<div class="s-score">' + scoreHtml + '</div>' +
      (opts.deletable ? '<button class="s-del" data-del="' + esc(code) + '" aria-label="移除">✕</button>' : '') +
      '</div>';
  }
  function inTrialWindow(q) {
    if (!q || q.date !== D.ymdOf(D.todayIso())) return false;
    const mins = taipeiNowMinutes();
    return (mins >= 8 * 60 + 30 && mins < 9 * 60) || (mins >= 13 * 60 + 25 && mins < 13 * 60 + 30);
  }
  function bindStockRows(container, listCtx) {
    container.querySelectorAll('.stock-row').forEach(row => {
      row.addEventListener('click', e => {
        if (e.target.classList.contains('s-del')) return;
        const code = row.getAttribute('data-code');
        const ex = row.getAttribute('data-ex');
        openDetail(code, ex, listCtx);
      });
    });
    container.querySelectorAll('[data-del]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const code = btn.getAttribute('data-del');
        S.watchlist = S.watchlist.filter(c => c !== code);
        LS.set('watchlist', S.watchlist);
        renderWatch();
        toast('已移除 ' + code);
      });
    });
  }
  // 開口排行 (user 2026-12-23): gap% from server feed bars5 (last
  // completed 5-min bar, same MA5/VWAP as gap lane). Ascending |gap|:
  // just-opening gaps first — a huge gap already ran, can't buy it.
  // 1-min gap substitute (user 2026-12-29): before 09:24, until the
  // first 4-min MA5 exists, 開口多 uses server 1-min MA5xVWAP
  // (earlyGap). Once bars5 has an MA5 gap, 4-min takes over.
  function feedEarlyGapOf(code) {
    if (!feedDisplay() || !S.feed.signalsByCode) return null;
    if (S.feed.date !== D.todayIso() || taipeiNowMinutes() >= 9 * 60 + 24) return null;
    const e = S.feed.signalsByCode[String(code).toUpperCase()];
    if (!e || !e.earlyGap || e.earlyGap.gapPct == null) return null;
    if (D.gapPctOfBars(e.bars5, D.nowSec()) != null) return null; // 4-min ready
    return e.earlyGap;
  }
  function feedGapPctOf(code) {
    if (!feedDisplay() || !S.feed.signalsByCode) return null;
    const e = S.feed.signalsByCode[String(code).toUpperCase()];
    if (!e) return null;
    const g4 = D.gapPctOfBars(e.bars5, D.nowSec());
    if (g4 != null) return g4;
    const eg = feedEarlyGapOf(code);
    return eg ? eg.gapPct : null;
  }
  // 搶買一律掛開口多 (user 2026-12-29): early buy + attack >=1.5x +
  // tech lists in 開口多 even if gap/slope/volume gates would drop it.
  function feedEarlyBuyOf(code) {
    if (!feedDisplay() || !S.feed.signalsByCode) return null;
    if (S.feed.date !== D.todayIso()) return null;
    const e = S.feed.signalsByCode[String(code).toUpperCase()];
    if (!e) return null;
    const sig = (e.signals || []).find(x => x.early && (x.buy || x.side === 'BUY') &&
      x.projVolRatio != null && x.projVolRatio >= 1.5);
    if (!sig) return null;
    if (!window.IntradaySignals.isHeavyTech(feedIndustryOf(code), code)) return null;
    return sig;
  }
  // 2-min early-layout warning (user 2026-12-30, was 3-min):
  // default OFF (new key, so prior 3-min opt-in does not auto-enable
  // the noisier 2-min signal), user toggles. When on, stocks whose
  // 2-min MA5 gap qualifies but 4-min not yet list in 開口多 marked
  // 兩分預警 — observation only; breakout/heavy/LINE stay 4-min.
  function gap2WarnOn() { return false; }
  function mainBuyOn() { return LS.get('gap_main_buy', false) === true; }
  function volUpOn() { return LS.get('gap_vol_up', false) === true; } // 今日預估量增>昨日
  // 主力買 (user 2026-12-30): 近兩日三大法人合計買超 > 0. Server feed
  // carries insti2dByCode (client T86 fetches time out on slow TWSE);
  // cached per-stock series is the fallback (OTC / old feed).
  function effectiveInstiDate(){let d=D.expectedInstiDate?D.expectedInstiDate():null;if(!d)return null;while((D.dowMon1&&D.dowMon1(d)>=6)||MARKET_CLOSED_DATES.has(d))d=D.addDaysIso(d,-1);return d;}
  function insti2dNet(code){const exp=effectiveInstiDate();if(S.feed&&S.feed.insti2dByCode&&S.feed.insti2dDate&&(!exp||S.feed.insti2dDate>=exp)){const v=S.feed.insti2dByCode[String(code).toUpperCase()];if(v!=null)return v;}const ser=D.cachedInstiSeries(code);if(!ser||ser.length<2)return null;if(exp&&ser[ser.length-1].date<exp)return null;return ser.slice(-2).reduce((a,x)=>a+(x.totalLots||0),0);}
  let mainBuyLoading=false; const mainBuyNegCleared=new Set(); const mainBuyAttempted=new Set();
  async function ensureMainBuyData(rows){if(mainBuyLoading)return;const missing=rows.filter(x=>insti2dNet(x.r.code)==null&&!mainBuyAttempted.has(String(x.r.code)));if(!missing.length)return;missing.forEach(x=>mainBuyAttempted.add(String(x.r.code)));mainBuyLoading=true;try{const dates=(S.indexBars||[]).slice(-3).map(b=>b.date);const toClear=dates.filter(d=>!mainBuyNegCleared.has(d));toClear.forEach(d=>mainBuyNegCleared.add(d));if(toClear.length&&D.clearT86Negative)D.clearT86Negative(toClear);for(let pass=0;pass<2;pass++){const todo=pass?missing.filter(x=>x.r.ex!=='otc'&&insti2dNet(x.r.code)==null):missing;if(!todo.length)break;if(pass){await new Promise(r=>setTimeout(r,3000));if(D.clearT86Negative)D.clearT86Negative(dates);}for(let i=0;i<todo.length;i+=3){await Promise.all(todo.slice(i,i+3).map(x=>D.fetchInstiSeries(x.r.code,x.r.ex,dates).catch(()=>null)));}}}finally{mainBuyLoading=false;if(mainBuyOn()&&(S.rankMode==='gapLong'||S.rankMode==='strong'))renderRanking();}}
  function feedGap2Of(code) {
    if (!feedDisplay() || !S.feed.signalsByCode) return null;
    const e = S.feed.signalsByCode[String(code).toUpperCase()];
    if (!e || !e.gap2 || e.gap2.gapPct == null) return null;
    return e.gap2;
  }
  function isGap2Warn(code) {
    if (!gap2WarnOn()) return false;
    const g2 = feedGap2Of(code);
    if (!g2 || g2.gapPct < 0.2 || !g2.rising) return false;
    if (/^00/.test(String(code))) return false;
    if (feedIndustryOf(code) === '金融保險') return false;
    const vr = feedProjectedVolumeRatioOf(code);
    if (vr != null && vr < 0.7) return false;
    return true;
  }
  // 1-min gap needs projected volume increase (user 2026-12-29):
  // before 09:24 量縮不掛 — min projected ratio 1.0x (vs 0.7x 4-min).
  function feedGapMinVolumeOf(code) { return feedEarlyGapOf(code) ? 1.0 : 0.7; }
  // Projected volume vs yesterday from the same feed snapshot as the
  // gap: intraday pace-projected at the feed's generated time (not the
  // viewer's clock, so a minutes-old feed is not under-projected),
  // post-close / previous-session actual total. Null = unknown.
  // 開口多兩線往上 (2026-12-28): same feed bars5, same definition as
  // server gapLongEntryInfo — ranking/留單/heavy agree.
  function feedGapSlopeOf(code) {
    if (!feedDisplay() || !S.feed.signalsByCode) return false;
    const e = S.feed.signalsByCode[String(code).toUpperCase()];
    if (!e) return false;
    if (D.gapPctOfBars(e.bars5, D.nowSec()) != null) {
      return D.gapSlopeRisingOfBars(e.bars5, D.nowSec());
    }
    const eg = feedEarlyGapOf(code);
    return eg ? !!eg.rising : false;
  }
  function feedProjectedVolumeRatioOf(code) {
    if (!feedDisplay() || !S.feed.signalsByCode) return null;
    const e = S.feed.signalsByCode[String(code).toUpperCase()];
    if (!e || !(e.todayVolumeLots > 0) || !(e.prevDayVolumeLots > 0)) return null;
    let lots = e.todayVolumeLots;
    if (S.feed.date === D.todayIso() && inSession() &&
        window.LiveJudge && window.LiveJudge.paceFractionAtMinute) {
      const hm = /^(\d{1,2}):(\d{2})$/.exec(S.feed.generatedAtHm || '');
      const feedMin = hm ? Number(hm[1]) * 60 + Number(hm[2]) : taipeiNowMinutes();
      if (feedMin < 9 * 60 || feedMin > 13 * 60 + 30) return null;
      const frac = window.LiveJudge.paceFractionAtMinute(feedMin);
      if (!(frac > 0)) return null;
      if (frac < 1) lots = lots / frac;
    }
    return lots / e.prevDayVolumeLots;
  }
  function feedIndustryOf(code) {
    const e = feedDisplay() && S.feed.signalsByCode
      ? S.feed.signalsByCode[String(code).toUpperCase()] : null;
    return (e && e.industry) || S.industryMap[code] || null;
  }
  // 開口翻多 / 強勢延續 (user 2026-12-24 11:28): flip signal from feed;
  // strong = flipped + gap>=1% + score>=70 + price>VWAP + 量增 (proj>=昨日,
  // stricter than the 開口多 0.7× floor, so the lists stay consistent).
  function feedFlipOf(code) {
    if (!feedDisplay() || !S.feed.signalsByCode) return null;
    const e = S.feed.signalsByCode[String(code).toUpperCase()];
    return e ? (e.signals || []).find(x => x.gapFlip) || null : null;
  }
  // 突破買欄 (user 2026-12-25 08:44): replaces 強勢 — stocks with an
  // attack-breakout （突破買） signal today, latest first, one row per
  // stock (its latest breakout). Mini charts ride stockRowHtml as usual.
  // Exclusions (user 2026-12-25 09:47 「突破買有排除成交量萎縮十趴以上、
  // 金融股ETF也都排除」): projected volume <0.9× yesterday （量縮逾10%),
  // 金融保險， ETF (00xxxx) leave this ranking — same gates as 加重提醒.
  // Volume ratio = feed projected ratio (intraday pace-projected,
  // post-close actual today/yesterday — the same basis as the row's
  // 量增/量縮 label, e.g. 中磊 5388 -23% both ways); the row label's
  // own ratio also gates when known, so a row can never display
  // 量縮逾10% while listed. Unknown volume stays (never exclude on
  // missing data, same as 開口多）. Detail-page ▲ markers stay as the
  // signal record (ungated, like other detail markers); only this
  // ranking is filtered. 加重提醒 scope unchanged.
  const BREAKOUT_MIN_VOLUME_RATIO = 0.9;
  function breakoutList() {
    const empty = { list: [], excludedVolume: 0, excludedFinancialEtf: 0, excludedFlip: 0, excludedStrict: 0, total: 0 };
    if (!S.feed || !S.feed.signalsByCode || !(feedDisplay() || S.feed.date === D.todayIso())) return empty;
    const out = [];
    let excludedVolume = 0, excludedFinancialEtf = 0, excludedFlip = 0, excludedStrict = 0, total = 0;
    // Scope = the feed scan pool (signals source), not the live
    // S.ranking: on weekends/holidays live quotes are partial/stale
    // and the ranking subset arbitrarily shrank this list (18 shown
    // vs 44 verified on the same 12/24 feed). Feed pool is the
    // deterministic Top200 the signals were computed on.
    const scope = (S.feed.pool && S.feed.pool.length)
      ? S.feed.pool.map(p => ({ code: p.code, name: p.name, ex: p.ex }))
      : S.ranking;
    for (const r of scope) {
      const e = S.feed.signalsByCode[String(r.code).toUpperCase()];
      if (!e) continue;
      // True 突破買 only: 開口翻多 merged records carry attackBreakout
      // but render as 翻多 (no ▲) on detail — they must not enter
      // this ranking either (矽力 6415 inconsistency, 2026-12-26).
      const allBk = (e.signals || []).filter(x => x.attackBreakout);
      const nonFlip = allBk.filter(x => !x.gapFlip && x.type !== '開口翻多');
      // STRICT list (user 2026-12-28 台積電）: true break + attack
      // proof + 兩線往上 (gapLong). 逼近/無攻擊量證據/兩線未往上
      // leave this ranking (they may remain in 開口多 ranking).
      const sigs = nonFlip.filter(x => window.IntradaySignals.isStrictBreakoutBuy(x));
      if (!sigs.length) { if (nonFlip.length) excludedStrict++; else if (allBk.length) excludedFlip++; continue; }
      total++;
      const isEtf = window.IntradaySignals && window.IntradaySignals.isEtfCode
        ? window.IntradaySignals.isEtfCode(r.code) : /^00/.test(String(r.code));
      if (isEtf || feedIndustryOf(r.code) === '金融保險') { excludedFinancialEtf++; continue; }
      const feedRatio = feedProjectedVolumeRatioOf(r.code);
      // Row-label ratio only gates when the quote is from the feed
      // session; a weekend/stale quote has a different volume basis
      // and must not drag feed-session stocks out of the list.
      const q = quoteOf(r.code);
      const qIso = q && q.date && q.date.length === 8
        ? q.date.slice(0, 4) + '-' + q.date.slice(4, 6) + '-' + q.date.slice(6, 8) : null;
      const labelInfo = qIso === S.feed.date ? volChgInfo(r.code, q) : null;
      const labelRatio = labelInfo ? 1 + labelInfo.pct / 100 : null;
      const ratio = feedRatio != null && labelRatio != null
        ? Math.min(feedRatio, labelRatio)
        : (feedRatio != null ? feedRatio : labelRatio);
      if (ratio != null && isFinite(ratio) && ratio < BREAKOUT_MIN_VOLUME_RATIO) {
        excludedVolume++; continue;
      }
      const sig = sigs.reduce((a, b) => ((b.epochSec || 0) > (a.epochSec || 0) ? b : a));
      out.push({ r, sig, gap: feedGapPctOf(r.code), price: e.price, volumeRatio: ratio });
    }
    out.sort((a, b) => (b.sig.epochSec || 0) - (a.sig.epochSec || 0));
    return { list: out, excludedVolume, excludedFinancialEtf, excludedFlip, excludedStrict, total };
  }
  function gapCellHtml(gap) {
    const sweet = Math.abs(gap) >= D.GAP_SWEET_MIN_PCT && Math.abs(gap) <= D.GAP_SWEET_MAX_PCT;
    return '<div class="s-gap' + (sweet ? ' sweet' : '') + '" title="四分MA5與均價線開口' +
      (sweet ? '（0.4–1.5% 剛打開甜蜜帶）' : '') + '"><div class="g ' + (gap > 0 ? 'up' : 'down') + '">' +
      (gap > 0 ? '+' : '') + gap.toFixed(2) + '%</div><div class="gl">開口' + (sweet ? '<span class="gl-sweet">・甜蜜帶</span>' : '') + '</div></div>';
  }
  // In-place ranking refresh (2026-12-23 optimization): the 30s quote
  // tick used to rebuild all rows' innerHTML (day candle + 3M mini +
  // desktop intraday mini + signal list per row), causing scroll jumps
  // and dropped frames. When mode and row order are unchanged, update
  // only the volatile cells (price/pct/gap/量增/score/低 tag) in place;
  // any order/mode change falls through to the full render below.
  function updateRankingCellsInPlace(el, ordered, gapByCode) {
    const rows = el.querySelectorAll('.stock-row');
    if (rows.length !== ordered.length || el.dataset.rankMode !== S.rankMode) return false;
    for (let i = 0; i < ordered.length; i++) {
      if (rows[i].getAttribute('data-code') !== ordered[i].code) return false;
    }
    ordered.forEach((r, i) => {
      const row = rows[i], q = quoteOf(r.code);
      const price = q && q.price != null ? q.price : null;
      const pct = q ? D.quoteChangePct(q) : null;
      const chg = q && q.prevClose ? q.price - q.prevClose : null;
      const pEl = row.querySelector('.s-price .p'), cEl = row.querySelector('.s-price .c');
      if (pEl) { pEl.textContent = Fmt.price(price); pEl.className = 'p ' + chgClass(chg); }
      if (cEl) { cEl.textContent = Fmt.pct(pct); cEl.className = 'c ' + chgClass(chg); }
      const gap = gapByCode ? gapByCode[r.code] : null;
      const gapEl = row.querySelector('.s-gap');
      if (gapEl && gap != null) {
        const sweet = Math.abs(gap) >= D.GAP_SWEET_MIN_PCT && Math.abs(gap) <= D.GAP_SWEET_MAX_PCT;
        gapEl.className = 's-gap' + (sweet ? ' sweet' : '');
        const gEl = gapEl.querySelector('.g'), glEl = gapEl.querySelector('.gl');
        if (gEl) { gEl.textContent = (gap > 0 ? '+' : '') + gap.toFixed(2) + '%'; gEl.className = 'g ' + (gap > 0 ? 'up' : 'down'); }
        if (glEl) glEl.innerHTML = '開口' + (sweet ? '<span class="gl-sweet">・甜蜜帶</span>' : '');
      }
      const vc = row.querySelector('.s-volchg');
      if (vc) vc.outerHTML = volChgHtml(r.code, q);
      const vci = row.querySelector('.s-volchg-inline');
      if (vci) vci.outerHTML = volChgInlineHtml(r.code, q);
      const sc = row.querySelector('.s-score');
      if (sc) sc.innerHTML = scoreBadgeHtml(r.code);
      const low = row.querySelector('.s-lowrr-slot');
      if (low) low.innerHTML = lowRRTagHtml(r.code);
      const pl = row.querySelector('.s-prevlimit-slot');
      if (pl) pl.innerHTML = prevLimitBadgeHtml(r.code);
      const hs = row.querySelector('.s-hold-slot');
      if (hs) hs.innerHTML = holdBadgeHtml(r.code, true);
    });
    return true;
  }
  function renderRanking(opts) {
    const el = $('ranking-list');
    // Breakout ranking is feed-pool based; it must render even when
    // live quotes (S.ranking) are partial/unavailable on weekends.
    if (!S.ranking.length && !(S.rankMode === 'strong' && S.feed && (feedDisplay() || S.feed.date === D.todayIso()) && S.feed.pool && S.feed.pool.length)) {
      el.innerHTML = S.booted
        ? '<div class="loading">排行暫時無法取得（請按右上重新整理）</div>'
        : '<div class="loading">排行載入中…</div>';
      return;
    }
    let ordered, gapByCode = null, gapHeadHtml = null;
    if (S.rankMode === 'strong') {
      const bk = breakoutList();
      let list = bk.list;
      // 突破買同步主力買/量增開關 (user 2026-12-30): same toggles/state
      // as 開口多 — 主力買=近兩日三大法人合計買超, 量增=今日預估量>昨日.
      if(mainBuyOn()){ensureMainBuyData(list);list=list.filter(x=>{const n=insti2dNet(x.r.code);return n!=null&&n>0;});}
      if(volUpOn()){list=list.filter(x=>{const v=feedProjectedVolumeRatioOf(x.r.code);return v!=null&&v>1;});}
      ordered = list.map(x => x.r);
      gapByCode = {};
      list.forEach(x => { if (x.gap != null) gapByCode[x.r.code] = x.gap; });
      const bkHeadHtml = '<div class="gap-section-head up">突破買 ' + list.length + ' 檔' + (!feedFresh() && S.feed && S.feed.date === D.todayIso() ? '・伺服器資料 ' + S.feed.generatedAtHm + ' 已逾時' : '') +
        ' <button class="mini-btn" id="main-buy-toggle">主力買：' + (mainBuyOn() ? '開' : '關') + '</button> <button class="mini-btn" id="vol-up-toggle">量增：' + (volUpOn() ? '開' : '關') + '</button>' + HOLD_LEGEND_HTML + '</div>';
      if (!(opts && opts.inPlace && ordered.length && updateRankingCellsInPlace(el, ordered, gapByCode))) {
        el.innerHTML = bkHeadHtml +
          (list.length ? list.map((x, i) => {
            const since = x.sig.price > 0 && x.price > 0 ? (x.price / x.sig.price - 1) * 100 : null;
            return stockRowHtml(x.r.code, x.r.name, x.r.ex, i + 1, {
              gapPct: x.gap, hold: true, badgeHtml: breakoutBadgeHtml(x.sig.attackStreak),
              subHtml: '<div class="s-code flip-sub">' + esc(x.sig.time || '') + ' @' + Fmt.price(x.sig.price) +
                (since != null ? ' <span class="' + chgClass(since) + '">' + Fmt.pct(since) + '</span>' : '') + '</div>'
            });
          }).join('') : '<div class="loading">' + (mainBuyOn() && mainBuyLoading ? '主力買資料載入中…' : '目前無符合股票') + '</div>');
        bindStockRows(el, ordered);
        paintDayCandles(el);
        MiniDaily.refresh(el);
      } else {
        const head = el.querySelector('.gap-section-head');
        if (head) head.outerHTML = bkHeadHtml;
      }
      const bkMbBtn = el.querySelector('#main-buy-toggle');
      if (bkMbBtn) bkMbBtn.onclick = () => { LS.set('gap_main_buy', !mainBuyOn()); renderRanking(); };
      const bkVuBtn = el.querySelector('#vol-up-toggle');
      if (bkVuBtn) bkVuBtn.onclick = () => { LS.set('gap_vol_up', !volUpOn()); renderRanking(); };
    } else if (S.rankMode === 'gapLong') {
      const gr = D.gapRankings(S.ranking, feedGapPctOf, feedProjectedVolumeRatioOf, feedIndustryOf, feedGapSlopeOf, feedGapMinVolumeOf);
      const isLong = true;
      let list = gr.long;
      let earlyBuyCount = 0;
      if (isLong) {
        const inList = new Set(list.map(x => String(x.r.code)));
        const extra = [];
        S.ranking.forEach((r, i) => {
          if (inList.has(String(r.code))) return;
          const sig = feedEarlyBuyOf(r.code);
          if (!sig) return;
          extra.push({ r, i, gap: feedGapPctOf(r.code), earlyBuy: sig });
        });
        S._gap2Count=0;
        if (extra.length) {
          list = list.concat(extra).sort((a, b) =>
            ((a.gap == null ? 99 : Math.abs(a.gap)) - (b.gap == null ? 99 : Math.abs(b.gap))) || (a.i - b.i));
        }
      }
      if(isLong&&mainBuyOn()){ensureMainBuyData(list);list=list.filter(x=>{const n=insti2dNet(x.r.code);return n!=null&&n>0;});}
      if(isLong&&volUpOn()){list=list.filter(x=>{const v=feedProjectedVolumeRatioOf(x.r.code);return v!=null&&v>1;});}
      // Ascending |gap| top 50 by default; the rest (already-wide gaps,
      // e.g. 信邦 +3.55% ranked last 2026-12-24) sit behind 更多 so a
      // stock the user is watching is never unreachable.
      const gapLimit = S.gapShowAll ? list.length : 50;
      ordered = list.slice(0, gapLimit).map(x => x.r);
      gapByCode = {};
      list.slice(0, gapLimit).forEach(x => { gapByCode[x.r.code] = x.gap; });
      const gapMoreHtml = list.length > 50
        ? '<button class="mini-btn gap-more-btn" id="gap-more-btn">' +
          (S.gapShowAll ? '收合（只看前 50）' : '更多（還有 ' + (list.length - 50) + ' 檔・開口較大）') + '</button>'
        : '';
      gapHeadHtml='<div class="gap-section-head up">開口多 '+list.length+' 檔 <button class="mini-btn" id="main-buy-toggle">主力買：'+(mainBuyOn()?'開':'關')+'</button> <button class="mini-btn" id="vol-up-toggle">量增：'+(volUpOn()?'開':'關')+'</button>'+HOLD_LEGEND_HTML+'</div>';
      if (!(opts && opts.inPlace && ordered.length && updateRankingCellsInPlace(el, ordered, gapByCode))) {
        el.innerHTML = gapHeadHtml +
          (list.length
            ? list.slice(0, gapLimit).map((x, i) => stockRowHtml(x.r.code, x.r.name, x.r.ex, i + 1, { gapPct: x.gap, hold: isLong, badgeHtml: isLong ? (feedEarlyBuyOf(x.r.code) ? '<span class="flip-badge">搶買・1分</span>' : breakoutStreakFor(x.r.code) != null ? breakoutBadgeHtml(breakoutStreakFor(x.r.code)) : (feedFlipOf(x.r.code) ? '<span class="flip-badge">翻多</span>' : (feedEarlyGapOf(x.r.code) ? '<span class="flip-badge">1分開口</span>' : ''))) : '' })).join('') + gapMoreHtml
            : '<div class="loading">'+(isLong&&mainBuyOn()&&mainBuyLoading?'主力買資料載入中…':'目前無符合股票')+'</div>');
        bindStockRows(el, ordered);
        paintDayCandles(el);
        MiniDaily.refresh(el);
      } else {
        const head = el.querySelector('.gap-section-head');
        if (head) head.outerHTML = gapHeadHtml;
        const moreBtn = el.querySelector('#gap-more-btn');
        if (moreBtn && gapMoreHtml) moreBtn.outerHTML = gapMoreHtml;
        else if (moreBtn) moreBtn.remove();
      }
      const gapMoreBtn = el.querySelector('#gap-more-btn');
      if (gapMoreBtn) gapMoreBtn.onclick = () => { S.gapShowAll = !S.gapShowAll; renderRanking(); };
      const mbBtn = el.querySelector('#main-buy-toggle');
      if (mbBtn) mbBtn.onclick = () => { LS.set('gap_main_buy', !mainBuyOn()); renderRanking(); };
      const vuBtn = el.querySelector('#vol-up-toggle');
      if (vuBtn) vuBtn.onclick = () => { LS.set('gap_vol_up', !volUpOn()); renderRanking(); };
    } else {
      ordered = rankingOrdered();
      if (!(opts && opts.inPlace && ordered.length && updateRankingCellsInPlace(el, ordered, null))) {
        el.innerHTML = ordered.map((r, i) => stockRowHtml(r.code, r.name, r.ex, i + 1)).join('');
        bindStockRows(el, ordered);
        paintDayCandles(el);
        MiniDaily.refresh(el);
      }
    }
    el.dataset.rankMode = S.rankMode;
    fillVolChgCells();
    fillHoldBadges();
    updateRankingProgress();
    const titleEl = $('ranking-title');
    if (titleEl) titleEl.textContent = RANK_MODE_LABEL[S.rankMode] + (S.rankMode.startsWith('gap') || S.rankMode === 'strong' ? '' : ' Top 150');
    document.querySelectorAll('[data-rank-mode]').forEach(b =>
      b.classList.toggle('active', b.getAttribute('data-rank-mode') === S.rankMode));
    const modeNote = S.rankMode === 'strong'
      ? '當日嚴格突破買（真突破整理高＋攻擊量＋MA/均價線都往上）・逼近/無攻擊量不列（留在開口多）・量縮逾10%不列・金融/ETF不列・最新在前・伺服器掃描'
      : S.rankMode.startsWith('gap')
      ? '開口由小到大・<0.2% 不列・0.4–1.5% 甜蜜帶' +
        (S.rankMode === 'gapLong' ? '・MA與均價線都往上・預估量<昨日0.7倍不列・金融股不列' : '') + '・伺服器掃描' +
        (feedPrevSession()
          ? '（' + feedDateLabel() + ' ' + S.feed.generatedAtHm + '）'
          : S.feed && S.feed.date === D.todayIso()
            ? '（' + S.feed.generatedAtHm + (feedFresh() ? '' : '・已逾時') + '）'
            : '（資料未到）')
      : '';
    const prevNote = feedPrevSession() && !S.rankMode.startsWith('gap')
      ? feedDateLabel() + '資料（今日尚無資料）・' : '';
    $('ranking-note').textContent = (S.rankingNote ? S.rankingNote + '・' : '') + prevNote + modeNote +
      (modeNote ? '・' : '') + '虛擬參考・非投資建議';
  }
  // 卡位提醒僅科技股：成交值池內無官方產業別的檔數（不提醒、不猜測）。
  function alertIndustryMissingCount() {
    if (!S.pool || !S.pool.length || !S.industryMap) return 0;
    return S.pool.filter(p => !S.industryMap[p.code]).length;
  }
  function alertIndustryMissingNote() {
    const n = alertIndustryMissingCount();
    return n > 0 ? '・產業資料不足 ' + n + ' 檔未列入' : '';
  }
  // Notification lists show the newest 10; the rest sit behind 更多 so the
  // page stays short (user 2026-12-21). Hidden unacked items still count in
  // badge/title, and the 更多 label calls out hidden unread.
  const NOTIF_SHOW_N = 10;
  // 加重提醒 shows only the newest 9 rows (user 2026-12-29: 46 則太多，
  // 顯示只有最新九則；更多可展開今日全部）.
  const HEAVY_SHOW_N = 9;
  // Record's own trading date: stamped id (sig|YYYY-MM-DD|...) wins,
  // else epochSec in Taipei. Null = undatable (never shown as 今日）.
  function sigRecordDateIso(a) {
    const m = a && typeof a.id === 'string' && a.id.match(/^sig\|(\d{4}-\d{2}-\d{2})\|/);
    if (m) return m[1];
    if (a && a.epochSec != null) return TT.taipeiDateIso(a.epochSec);
    return null;
  }
  const notifListExpanded = { sig: false, alert: false, tight: false, heavy: false };
  function notifMoreBtnHtml(kind, total, hiddenUnread, showN) {
    const n = showN || NOTIF_SHOW_N;
    if (total <= n) return '';
    if (notifListExpanded[kind]) return '<button class="mini-btn notif-more-btn" data-notif-more="' + kind + '">收起（只顯示最新 ' + n + ' 則）</button>';
    const hidden = total - n;
    return '<button class="mini-btn notif-more-btn" data-notif-more="' + kind + '">更多（還有 ' + hidden + ' 則' + (hiddenUnread > 0 ? '・未讀 ' + hiddenUnread : '') + '）</button>';
  }
  function renderAlerts() {
    // Top 卡位 banner removed (user 2026-12-24: 畫面簡潔, check penguin page);
    // 卡位 list (penguin page), notifications and unread badge unchanged.
    const today = sessionIso();
    const list = S.alertsToday.filter(a => a.dateIso === today);
    if (!list.length) return;
    const alertRows = list.slice().reverse(); // newest first, like 盤中訊號
    const alertListCtx = alertRows.map(a => ({ code: a.code, name: a.name, ex: a.ex }));
    const alertShown = notifListExpanded.alert ? alertRows : alertRows.slice(0, NOTIF_SHOW_N);
    const alertHiddenUnread = alertRows.slice(NOTIF_SHOW_N).filter(a => !isAcked(alertNotifId(a))).length;
    const rowsHtml = alertShown.map(a => {
      const q = quoteOf(a.code);
      const sincePct = q && q.price != null && a.priceSeen ? (q.price / a.priceSeen - 1) * 100 : null;
      const nid = alertNotifId(a);
      const acked = isAcked(nid);
      return '<div class="trade-row ' + (acked ? 'notif-acked' : 'notif-unread') + '" data-alert-code="' + esc(a.code) + '" data-alert-ex="' + esc(a.ex) + '" data-notif-id="' + esc(nid) + '">' +
        '<div class="t-head">' + (acked ? '' : '<span class="unread-dot"></span>') + '<b>' + esc(a.name) + '（' + esc(a.code) + '）</b><span class="muted">' + esc(a.timeHhMm) + '</span>' +
        '<span class="amber">' + esc(a.pattern) + '</span>' + ackBtnHtml(nid, acked) + '</div>' +
        '<div class="t-reason">提醒價 ' + Fmt.price(a.priceSeen) + '（' + Fmt.pct(a.changePct) + '）・評分 ' + a.score +
        '・止損 ' + Fmt.price(a.stopPrice) + '・目標 ' + Fmt.price(a.targetPrice) + (a.targetKind ? '（' + esc(a.targetKind) + '）' : '') +
        '・風險報酬比 ' + (a.riskRewardRatio != null ? window.RiskReward.format(a.riskRewardRatio) : '--') +
        (sincePct != null ? '・提醒後 <span class="' + chgClass(sincePct) + '">' + Fmt.pct(sincePct) + '</span>' : '') +
        (a.heldByPenguin ? '・企鵝已持有' : '') + (a.upgraded ? '・升級強勢啟動' : '') + (a.industry ? '・' + esc(a.industry) : '') + '</div></div>';
    }).join('') + notifMoreBtnHtml('alert', alertRows.length, alertHiddenUnread);
    const bindAlertRows = root => root.querySelectorAll('[data-alert-code]').forEach(el => {
      el.addEventListener('click', e => {
        if (e.target.closest('[data-ack-btn]')) return;
        ackNotif(el.getAttribute('data-notif-id'));
        renderAlerts();
        openDetail(el.getAttribute('data-alert-code'), el.getAttribute('data-alert-ex'), alertListCtx);
      });
    });
    const pbox = $('alerts-box');
    if (pbox) { pbox.innerHTML = rowsHtml; bindAlertRows(pbox); }
    renderSignalAlerts();
    renderTightAlerts();
    updatePenguinBadge();
    const nb = $('btn-notify');
    if (nb) nb.addEventListener('click', async () => {
      if (!('Notification' in window)) { toast('此瀏覽器不支援通知'); return; }
      const p = await Notification.requestPermission();
      toast(p === 'granted' ? '通知已開啟（頁面開啟時才會掃描提醒）' : '通知未開啟，提醒仍會顯示在頁面內');
    });
  }

  // 加重提醒 section + overview bell (user 2026-12-25): attack-
  // breakout alerts chronological on penguin page; bell badge on
  // overview shows unacked count, tap jumps to the section.
  function heavyAlerts() {
    // 今日 only, cleared every morning (user 2026-12-29): yesterday's
    // heavy alerts never carry over — not via the prev-session feed
    // display, not via a contaminated local list. Root cause of the
    // 46-則 mix: heavyAlerts had NO date filter, and signalsFromFeed
    // merged the frozen prev-day feed into today's stored list after
    // 09:00 (feed froze 09:00-09:27 on 2026-12-29), so yesterday's
    // records persisted under today's date all day.
    const today = D.todayIso();
    // 加重提醒 only inside 開口多 (user 2026-12-25): gapLong stamped
    // by feed/local scan; outside-list breakouts stay chart markers.
    // Single attack-volume 突破買 suffices (user 2026-12-28, same as
    // LINE). Source = merged local list UNION feed records:
    // a device whose stored list predates gapLong/attackStreak stamps
    // (merge updates in memory only) must still see the full replay
    // list (user 2026-12-25 02:06 section empty despite 68 in feed).
    const byId = new Map();
    const heavyOk = a => window.IntradaySignals.isHeavyEligible(a, a.industry || (((S.feed && S.feed.signalsByCode) || {})[a.code] || {}).industry || S.industryMap[a.code] || null);
    if (feedDisplay() && S.feed.date === today && S.feed.signalsByCode) {
      const replayDay = false;
      for (const code of Object.keys(S.feed.signalsByCode)) {
        const entry = S.feed.signalsByCode[code];
        for (const rec of (entry.signals || [])) {
          if (sigRecordDateIso(rec) !== today) continue;
          if (!heavyOk(rec)) continue;
          const id = rec.id || sigNotifId(rec);
          if (byId.has(id)) continue;
          byId.set(id, Object.assign({}, rec, {
            replay: replayDay || (rec.epochSec != null && D.nowSec() - rec.epochSec > window.IntradaySignals.NOTIFY_WINDOW_SEC),
          }));
        }
      }
    }
    for (const a of signalAlertsState().list) {
      if (sigRecordDateIso(a) !== today) continue;
      const id = a.id || sigNotifId(a);
      if (!byId.has(id) && heavyOk(a)) byId.set(id, a);
    }
    return [...byId.values()].sort((x, y) => (x.epochSec || 0) - (y.epochSec || 0));
  }
  function renderHeavyAlerts() {
    const list = heavyAlerts();
    const unacked = list.filter(a => !a.heavySuppress && !a.replay && !sigAcked(a)).length;
    const bell = $('heavy-bell');
    if (bell) {
      if (list.length) {
        bell.classList.remove('hidden');
        bell.innerHTML = '🔔<span class="hb-label"> 加重提醒・攻擊量突破 </span><b>' + list.length + '</b><span class="hb-unit"> 則</span>' +
          (unacked ? '<span class="hb-badge">' + unacked + '</span>' : '');
        bell.onclick = async () => {
          showView('penguin');
          // Render first: bell may be tapped before penguin tab ever
          // rendered, else blank page (caught 2026-12-26 check).
          try { await renderPenguin(); } catch (e) { /* section below still tries */ }
          renderHeavyAlerts();
          const sec = $('heavy-alerts-card');
          if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
        };
      } else bell.classList.add('hidden');
    }
    const box = $('heavy-alerts-box');
    const moreBtn = $('heavy-more-btn');
    if (moreBtn) {
      moreBtn.style.display = list.length > HEAVY_SHOW_N ? '' : 'none';
      moreBtn.textContent = notifListExpanded.heavy ? '收起（只顯示最新 ' + HEAVY_SHOW_N + ' 則）' : '更多（還有 ' + (list.length - HEAVY_SHOW_N) + ' 則）';
      moreBtn.onclick = () => { notifListExpanded.heavy = !notifListExpanded.heavy; renderHeavyAlerts(); };
    }
    if (!box) return;
    if (!list.length) { box.innerHTML = '<div class="loading">今日尚無攻擊量突破提醒。</div>'; return; }
    // Latest 9 only, newest on top, older below (user 2026-12-29
    // 12:13: 新的擺上面、舊的擺下面）; 更多 expands today's rest,
    // also newest-first. heavyAlerts() is chronological ascending.
    const newestFirst = list.slice().reverse();
    const shown = notifListExpanded.heavy ? newestFirst : newestFirst.slice(0, HEAVY_SHOW_N);
    box.innerHTML = shown.map(a => {
      const nid = sigNotifId(a);
      const acked = sigAcked(a);
      return '<div class="trade-row heavy-row ' + (acked ? 'notif-acked' : 'notif-unread') +
        '" data-heavy-code="' + esc(a.code) + '" data-notif-id="' + esc(nid) + '"><div class="t-head">' +
        (acked ? '' : '<span class="unread-dot"></span>') +
        '<span class="sig-chip up">' + (a.attackStreak ? '🔥連續突破買' : '突破買') + '</span>' +
        '<b>' + esc(a.name) + '（' + esc(a.code) + '）</b><span class="muted">' + esc(a.time || '') + '</span>' +
        (a.replay ? '<span class="lowrr-tag">回放</span>' : '') +
        (a.price != null ? '<span>價 ' + Fmt.price(a.price) + '</span>' : '') +
        ackBtnHtml(nid, acked) + '</div></div>';
    }).join('');
    box.querySelectorAll('[data-heavy-code]').forEach(el => {
      el.addEventListener('click', e => {
        if (e.target.closest('[data-ack-btn]')) return;
        ackNotif(el.getAttribute('data-notif-id'));
        renderHeavyAlerts(); renderSignalAlerts();
        openDetail(el.getAttribute('data-heavy-code'), metaOf(el.getAttribute('data-heavy-code')).ex);
      });
    });
  }
  function renderSignalAlerts() {
    renderHeavyAlerts();
    const box = $('signal-alerts-box');
    if (!box) return;
    const st = signalAlertsState();
    if (!st.list.length) { box.innerHTML = '<div class="loading">今日尚無盤中訊號。</div>'; return; }
    const ctx = st.list.map(a => ({ code: a.code, name: a.name, ex: metaOf(a.code).ex }));
    const sigRows = st.list.slice().reverse(); // newest first
    const sigShown = notifListExpanded.sig ? sigRows : sigRows.slice(0, NOTIF_SHOW_N);
    const sigHiddenUnread = sigRows.slice(NOTIF_SHOW_N).filter(a => sigCountsUnread(a)).length;
    box.innerHTML = sigShown.map(a => {
      const nid = sigNotifId(a);
      const acked = sigAcked(a);
      const lowRR = sigLowRR(a);
      return '<div class="trade-row ' + (lowRR ? 'notif-lowrr' : (acked ? 'notif-acked' : 'notif-unread')) + '" data-sig-code="' + esc(a.code) + '" data-notif-id="' + esc(nid) + '"><div class="t-head">' +
      (acked || lowRR ? '' : '<span class="unread-dot"></span>') +
      '<span class="sig-chip ' + (a.indexRR ? 'down' : a.attackBreakout ? 'up' : a.gapFlip ? 'gap-flip' : a.gapExpand ? 'gap-up' : a.gapExit ? 'gap-down' : a.gapWatch ? 'range' : a.early ? (a.side === 'BUY' ? 'early-up' : 'early-down') : (a.side === 'BUY' ? 'up' : 'down')) + '">' + (a.indexRR ? '大盤警示' : a.attackBreakout ? (a.attackStreak ? '連續突破買' : '突破買') : a.gapFlip ? '翻多' : a.gapExpand ? '加碼買' : a.gapExit ? '賣出提醒' : a.pullback ? '回檔觀察' : a.gapWatch ? '觀察' : a.early ? '搶買' : (a.side === 'BUY' ? '盤中轉強' : '盤中轉弱')) + '</span>' +
      '<b>' + esc(a.name) + '（' + esc(a.code) + '）</b><span class="muted">' + esc(a.time) + '</span>' +
      (a.replay ? '<span class="lowrr-tag">回放</span>' : '') +
      (a.early && a.side === 'BUY' && !(a.projVolRatio >= 1.5) ? '<span class="lowrr-tag">量未達攻擊量</span>' : '') +
      (a.early && a.side === 'BUY' && a.tech === false ? '<span class="lowrr-tag">非科技股・只列清單</span>' : '') +
      (a.early && a.side === 'BUY' && a.rr != null && a.rr < 2 ? '<span class="lowrr-tag">風報比低</span>' : '') +
      (a.gapFlat ? '<span class="lowrr-tag">開口未擴大・洗盤</span>' : '') +
      ((a.gapExpand || a.gapExit || a.gapFlip) && a.tech === false ? '<span class="lowrr-tag">非科技股・只列清單</span>' : '') +
      (a.gapFlip && a.tech !== false && a.rr != null && a.rr < 2 ? '<span class="lowrr-tag">風報比低</span>' : '') +
      (a.attackBreakout && a.tech === false ? '<span class="lowrr-tag">非科技股・只列清單</span>' : '') +
      (a.attackBreakout && a.tech !== false && a.rr != null && a.rr < 2 ? '<span class="lowrr-tag">風報比低</span>' : '') +
      (a.gapExit && a.tech !== false && a.exitScope !== true ? '<span class="lowrr-tag">只列清單</span>' : '') +
      (lowRR && !a.gapFlat && !a.gapExit && !((a.gapExpand || a.gapExit || a.attackBreakout) && a.tech === false) && !(a.early && a.side === 'BUY' && (!(a.projVolRatio >= 1.5) || a.tech === false)) ? '<span class="lowrr-tag">風報比低</span>' + (acked ? '<span class="ack-done">已確認</span>' : '') : (lowRR ? (acked ? '<span class="ack-done">已確認</span>' : '') : ackBtnHtml(nid, acked))) + '</div>' +
      '<div class="t-reason">' + esc(a.type || '') + (a.price != null ? '・價 ' + Fmt.price(a.price) : '') +
      (a.early && a.projVolRatio != null ? '・預估量 ' + a.projVolRatio.toFixed(1) + '×' : '') +
      ((a.gapExpand || a.gapExit || a.gapWatch || a.gapFlat || a.gapFlip) && a.gapPct != null ? '・開口 ' + a.gapPct.toFixed(2) + '%' : '') +
      (a.stop != null ? '・止損 ' + Fmt.price(a.stop) : '') + (a.target != null ? '・停利 ' + Fmt.price(a.target) : '') +
      (a.rr != null ? '・風報比 ' + a.rr.toFixed(1) + ':1' : '') + '</div></div>';
    }).join('') + notifMoreBtnHtml('sig', sigRows.length, sigHiddenUnread) +
    (S.signalScopeMissing > 0 ? '<div class="note">產業資料不足 ' + S.signalScopeMissing + ' 檔未列入。</div>' : '');
    box.querySelectorAll('[data-sig-code]').forEach(el => {
      el.addEventListener('click', e => {
        if (e.target.closest('[data-ack-btn]')) return;
        ackNotif(el.getAttribute('data-notif-id'));
        renderSignalAlerts();
        if (el.getAttribute('data-sig-code') === 't00') { openIndexDetail('t00'); return; }
        openDetail(el.getAttribute('data-sig-code'), metaOf(el.getAttribute('data-sig-code')).ex, ctx);
      });
    });
    updatePenguinBadge();
  }

  // ---------- 緊盯 (close-watch) rendering ----------
  // User-picked watchlist stocks watched for 轉強/轉弱 events. Events are
  // their own notification type （緊盯轉強/緊盯轉弱） sharing the ack flow.
  // The notification card lives back in the watch page's right-hand
  // column (original layout, restored 2026-12-29); picker chips, the
  // compact selected rows and 今日緊盯事件 (latest 5 + 更多） render here.
  function tightRowHtml(ev) {
    const nid = tightNotifId(ev);
    const acked = tightAcked(ev);
    return '<div class="trade-row ' + (acked ? 'notif-acked' : 'notif-unread') + '" data-tight-code="' + esc(ev.code) + '" data-notif-id="' + esc(nid) + '"><div class="t-head">' +
      (acked ? '' : '<span class="unread-dot"></span>') +
      '<span class="sig-chip ' + (ev.side === 'UP' ? 'up' : 'down') + '">' + (ev.side === 'UP' ? '緊盯轉強' : '緊盯轉弱') + '</span>' +
      '<b>' + esc(ev.name) + '（' + esc(ev.code) + '）</b><span class="muted">' + esc(ev.time) + '</span>' + ackBtnHtml(nid, acked) + '</div>' +
      '<div class="t-reason">' + esc(ev.desc) + '</div></div>';
  }
  function bindTightRows(root, ctx) {
    root.querySelectorAll('[data-tight-code]').forEach(el => {
      el.addEventListener('click', e => {
        if (e.target.closest('[data-ack-btn]')) return;
        ackNotif(el.getAttribute('data-notif-id'));
        renderTightCard();
        openDetail(el.getAttribute('data-tight-code'), metaOf(el.getAttribute('data-tight-code')).ex, ctx);
      });
    });
  }
  const TIGHT_CARD_SHOW_N = 5;
  function renderTightAlerts() {
    const box = $('tight-alerts-box');
    if (!box) return;
    const st = tightState();
    if (!st.events.length) {
      box.innerHTML = '<div class="loading">' + (tightCodes().length ? '今日尚無緊盯事件。' : '尚未設定緊盯股票。') + '</div>';
      updatePenguinBadge();
      return;
    }
    const ctx = st.events.map(a => ({ code: a.code, name: a.name, ex: metaOf(a.code).ex }));
    const rows = st.events.slice().reverse(); // newest first
    const shown = notifListExpanded.tight ? rows : rows.slice(0, TIGHT_CARD_SHOW_N);
    const hiddenUnread = rows.slice(TIGHT_CARD_SHOW_N).filter(a => !tightAcked(a)).length;
    box.innerHTML = shown.map(tightRowHtml).join('') +
      notifMoreBtnHtml('tight', rows.length, hiddenUnread, TIGHT_CARD_SHOW_N);
    bindTightRows(box, ctx);
    updatePenguinBadge();
  }
  function tightStatusOf(code) {
    const snap = S.tightSnaps && S.tightSnaps[code];
    if (snap) return window.TightWatch.statusLine(snap);
    const c = S.computed.get(String(code).toUpperCase());
    const q = quoteOf(code);
    if (!c) return '資料載入中';
    const ma10 = c.ind ? (Array.isArray(c.ind.ma10) ? c.ind.ma10[c.ind.ma10.length - 1] : c.ind.ma10) : null;
    return window.TightWatch.statusLine({ price: q ? (q.livePrice ?? q.price) : null, ma10Price: ma10, pattern: c.verdict ? c.verdict.pattern : '', bars5: [] });
  }
  function tightLatestOf(code) {
    const st = tightState();
    const evs = st.events.filter(e => e.code === code);
    if (evs.length) { const e = evs[evs.length - 1]; return (e.side === 'UP' ? '轉強' : '轉弱') + ' ' + e.time + '・' + e.type; }
    const snap = S.tightSnaps && S.tightSnaps[code];
    const s = snap ? window.TightWatch.latestSignal(snap.signals) : null;
    if (s) return (s.buy ? '買訊' : '賣訊') + ' ' + hmOf(s.epochSec) + '・' + s.type;
    return '今日尚無訊號';
  }
  function renderTightCard() {
    if (!$('tight-card')) return;
    const codes = tightCodes();
    $('tight-count').textContent = codes.length ? '已緊盯 ' + codes.length + ' 檔' : '';
    const list = $('tight-list');
    if (!codes.length) {
      list.innerHTML = '<div class="loading">尚未緊盯任何股票，點自選股右上角眼睛加入。</div>';
    } else {
      list.innerHTML = codes.map(code => {
        const m = metaOf(code);
        const q = quoteOf(code);
        const price = q && q.price != null ? q.price : null;
        const pct = q ? D.quoteChangePct(q) : null;
        const chg = q && q.prevClose ? q.price - q.prevClose : null;
        return '<div class="trade-row tight-row" data-tight-open="' + esc(code) + '"><div class="t-head"><b>' + esc(m.name) + '（' + esc(code) + '）</b>' +
          scoreBadgeHtml(code) +
          '<span class="t-price ' + chgClass(chg) + '">' + Fmt.price(price) + (pct != null ? '（' + Fmt.pct(pct) + '）' : '') + '</span>' +
          '<button class="tight-remove" data-tight-toggle="' + esc(code) + '">移除</button></div>' +
          '<div class="t-reason">' + esc(tightStatusOf(code)) + '・最近訊號：' + esc(tightLatestOf(code)) + '</div></div>';
      }).join('');
      const ctx = codes.map(c => ({ code: c, name: metaOf(c).name, ex: metaOf(c).ex }));
      list.querySelectorAll('[data-tight-open]').forEach(el => {
        el.addEventListener('click', e => {
          if (e.target.closest('[data-tight-toggle]')) return;
          openDetail(el.getAttribute('data-tight-open'), metaOf(el.getAttribute('data-tight-open')).ex, ctx);
        });
      });
      list.querySelectorAll('[data-tight-toggle]').forEach(btn => {
        btn.addEventListener('click', e => { e.stopPropagation(); toggleTight(btn.getAttribute('data-tight-toggle')); });
      });
    }
    renderTightAlerts();
    const st = tightState();
    const stEl = $('tight-status');
    if (stEl) stEl.textContent = (st.lastScan ? '上次檢查 ' + st.lastScan + '・' : '') + '虛擬參考・非投資建議';
  }
  // ---------- rendering: watchlist ----------
  let watchEditing = false;
  function scoreDeltaHtml(code) {
    const c = S.computed.get(String(code).toUpperCase());
    if (!c || !c.score) return '';
    const prev = LS.get('score_prev', {})[String(code).toUpperCase()];
    if (!prev || prev.date >= c.dataDate) return '';
    const d = c.score.total - prev.score;
    if (!d) return '<span class="score-delta flat">±0</span>';
    return '<span class="score-delta ' + chgClass(d) + '">' + (d > 0 ? '▲+' : '▼') + d + '</span>';
  }
  // 緊盯 eye toggle (user 2026-12-24): top-right of each watch tile;
  // filled amber eye = 緊盯 on, outline = off. Same tight_watch state.
  function tightEyeHtml(code, name) {
    const on = tightCodes().some(c => String(c).toUpperCase() === String(code).toUpperCase());
    const eye = on
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 5C6.5 5 2.7 8.6 1 12c1.7 3.4 5.5 7 11 7s9.3-3.6 11-7c-1.7-3.4-5.5-7-11-7zm0 11.5A4.5 4.5 0 1 1 12 7.5a4.5 4.5 0 0 1 0 9z"/><circle cx="12" cy="12" r="2.4" fill="#1a1405"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/></svg>';
    return '<button type="button" class="wt-eye' + (on ? ' on' : '') + '" data-tight-eye="' + esc(code) +
      '" aria-pressed="' + on + '" aria-label="緊盯' + (on ? '關閉' : '開啟') + '：' + esc(name) + '（' + esc(code) + '）"' +
      ' title="緊盯' + (on ? '中（點按關閉）' : '（點按開啟，轉強/轉弱通知）') + '">' + eye + '</button>';
  }
  function watchTileHtml(code) {
    const m = metaOf(code);
    const q = quoteOf(code);
    const c = S.computed.get(String(code).toUpperCase());
    const price = q && q.price != null ? q.price : null;
    const pct = q ? D.quoteChangePct(q) : null;
    const chg = q && q.prevClose ? q.price - q.prevClose : null;
    const turning = c && c.verdict && (c.verdict.pattern === '站回轉強（卡位）' || c.verdict.pattern === '強勢啟動');
    const metaBits = [];
    if (q && q.volumeShares) metaBits.push('量 ' + Fmt.lots(Math.round(q.volumeShares / 1000)));
    if (q && q.livePrice == null && price != null) metaBits.push('昨收 ' + Fmt.mmdd(D.rocToIso(q.date || '')));
    else if (q && q.date) metaBits.push(Fmt.mmdd(D.rocToIso(q.date)));
    return '<div class="watch-tile' + (turning ? ' turning' : '') + '" data-code="' + esc(code) + '" data-ex="' + esc(m.ex) + '">' +
      // Low-R:R 「低」 tag before the name, same rules as ranking rows.
      '<div class="wt-top"><span class="wt-lowrr-slot">' + lowRRTagHtml(code) + '</span><span class="wt-name">' + esc(m.name) + '</span>' + (turning ? '<span class="turn-badge">★轉強</span>' : '') + tightEyeHtml(code, m.name) +
      (watchEditing ? '<span class="wt-tools"><button data-move="-1" data-code="' + esc(code) + '" aria-label="上移">↑</button><button data-move="1" data-code="' + esc(code) + '" aria-label="下移">↓</button><button data-del="' + esc(code) + '" aria-label="移除">✕</button></span>' : '') + '</div>' +
      '<div class="wt-code">' + esc(code) + (m.ex === 'otc' ? '・上櫃' : '') + '</div>' +
      '<div class="wt-mid"><div class="wt-pb"><div class="wt-price ' + chgClass(chg) + '">' + Fmt.price(price) + '</div>' +
      '<div class="wt-chg ' + chgClass(chg) + '">' + (chg == null ? '' : (chg >= 0 ? '▲' : '▼') + ' ' + Fmt.price(Math.abs(chg)) + '（' + Fmt.pct(pct) + '）') + '</div></div>' +
      '<div class="wt-day">' + dayCandleHtml(code) + '</div></div>' +
      '<div class="wt-mini">' + miniCanvasHtml(code, m.ex) + '</div>' +
      '<div class="wt-meta">' + scoreBadgeHtml(code) + scoreDeltaHtml(code) + (metaBits.length ? '<span class="muted">' + esc(metaBits.join('・')) + '</span>' : '') + '</div></div>';
  }
  function renderWatch() {
    const el = $('watch-list');
    el.innerHTML = S.watchlist.map(watchTileHtml).join('') || '<div class="loading">自選清單是空的，用上方查詢加入。</div>';
    const ctx = S.watchlist.map(c => ({ code: c, name: metaOf(c).name, ex: metaOf(c).ex }));
    el.querySelectorAll('.watch-tile').forEach(tile => {
      tile.addEventListener('click', e => {
        if (e.target.closest('[data-del],[data-move],[data-tight-eye]')) return;
        openDetail(tile.getAttribute('data-code'), tile.getAttribute('data-ex'), ctx);
      });
    });
    el.querySelectorAll('[data-tight-eye]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        toggleTight(btn.getAttribute('data-tight-eye'));
      });
    });
    el.querySelectorAll('[data-del]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const code = btn.getAttribute('data-del');
        if (!confirm('從自選移除 ' + metaOf(code).name + '（' + code + '）？')) return;
        S.watchlist = S.watchlist.filter(c => c !== code);
        LS.set('watchlist', S.watchlist);
        renderWatch();
        toast('已移除 ' + code);
      });
    });
    el.querySelectorAll('[data-move]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const code = btn.getAttribute('data-code');
        const dir = +btn.getAttribute('data-move');
        const i = S.watchlist.indexOf(code);
        const j = i + dir;
        if (i < 0 || j < 0 || j >= S.watchlist.length) return;
        [S.watchlist[i], S.watchlist[j]] = [S.watchlist[j], S.watchlist[i]];
        LS.set('watchlist', S.watchlist);
        renderWatch();
      });
    });
    paintDayCandles(el);
    MiniDaily.refresh(el);
    $('watch-note').textContent = '資料來源：' + (S.quoteSource || '載入中') + '・' + sessionLabel() + '・虛擬參考';
    $('btn-watch-edit').textContent = watchEditing ? '完成' : '編輯';
    renderTightCard();
  }
  function searchHits(q, limit) {
    const ql = q.toLowerCase();
    const hits = [];
    for (const m of S.nameIndex.values()) {
      if (m.code.toLowerCase().startsWith(ql) || m.name.includes(q) || m.code.toLowerCase().includes(ql)) hits.push(m);
      if (hits.length >= limit) break;
    }
    return hits;
  }
  function searchRowHtml(m) {
    const inWatch = S.watchlist.includes(m.code);
    return '<div class="stock-row" data-code="' + esc(m.code) + '" data-ex="' + esc(m.ex) + '">' +
      '<div class="s-main"><div class="s-name">' + esc(m.name) + '</div><div class="s-code">' + esc(m.code) + (m.ex === 'otc' ? '・上櫃' : '') + '</div></div>' +
      (inWatch ? '<button class="mini-btn" disabled>已在自選</button>' : '<button class="mini-btn" data-add="' + esc(m.code) + '">＋自選</button>') +
      '</div>';
  }
  function renderSearchResults(hits, q) {
    const box = $('search-results');
    if (!hits.length) {
      box.innerHTML = '<div class="loading">找不到「' + esc(q) + '」。若是新上市/上櫃代號，稍後清單更新後再試；權證已移除不支援。</div>';
      return;
    }
    box.innerHTML = hits.map(searchRowHtml).join('');
    const ctx = hits.map(m => ({ code: m.code, name: m.name, ex: m.ex }));
    box.querySelectorAll('.stock-row').forEach(row => {
      row.addEventListener('click', e => {
        if (e.target.closest('[data-add]')) return;
        openDetail(row.getAttribute('data-code'), row.getAttribute('data-ex'), ctx);
      });
    });
    box.querySelectorAll('[data-add]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const code = btn.getAttribute('data-add');
        if (!S.watchlist.includes(code)) {
          S.watchlist.push(code);
          LS.set('watchlist', S.watchlist);
          refreshQuotes().then(() => { renderWatch(); computeWatchScores(); });
          toast('已加入自選：' + metaOf(code).name + '（' + code + '）');
        }
        renderSearchResults(searchHits($('search-input').value.trim(), 30), $('search-input').value.trim());
      });
    });
  }
  function doSearch() {
    const q = $('search-input').value.trim();
    if (!q) { $('search-results').innerHTML = ''; return; }
    renderSearchResults(searchHits(q, 30), q);
  }
  let suggestTimer = null;
  function onSearchInput() {
    clearTimeout(suggestTimer);
    suggestTimer = setTimeout(() => {
      const q = $('search-input').value.trim();
      if (!q) { $('search-results').innerHTML = ''; return; }
      renderSearchResults(searchHits(q, 8), q);
    }, 150);
  }
  async function computeWatchScores() {
    for (const code of S.watchlist) {
      if (S.computed.has(code.toUpperCase()) || S.computing.has(code.toUpperCase())) continue;
      try { await ensureComputed(code, metaOf(code).ex); } catch (e) { /* badge shows 資料不足 */ }
      renderWatch();
    }
  }

  // ---------- picks （精選） ----------
  function picksFridayFor(basisDay) {
    return window.WeeklyPicksEngine.mondayOf(basisDay) && addDays(window.WeeklyPicksEngine.mondayOf(basisDay), 4);
  }
  function addDays(iso, n) { return D.addDaysIso(iso, n); }
  async function computePicks(force) {
    const W = window.WeeklyPicksEngine;
    const basisDay = W.latestBasisDay(D.todayIso(), taipeiNowMinutes());
    // Server sync: the shared feed's picks are canonical while fresh.
    if (feedFresh() && !force) {
      const fed = S.picksArchive.find(r => W.archiveDateOf(r) === basisDay);
      if (fed) return fed;
    }
    const fridayIso = addDays(W.mondayOf(basisDay), 4);
    const existing = S.picksArchive.find(r => W.archiveDateOf(r) === basisDay);
    if (!S.holder || force) S.holder = await D.fetchHolderChanges(force);
    const holderLatestIso = S.holder ? D.rocToIso(S.holder.latestWeek) : '';
    // Past basis days are immutable; today's entry is final once computed —
    // unless Saturday brings a newer 大戶 week (APK holderStale merge).
    if (!force && existing && (existing.computedFor === D.todayIso() || basisDay < D.todayIso())) {
      const holderStale = holderLatestIso && existing.holderLatestWeekIso && holderLatestIso > existing.holderLatestWeekIso;
      const saturdayMerge = D.dowMon1(D.todayIso()) >= 6 && holderStale;
      if (!saturdayMerge) return existing;
    }
    // Pin the pool to the dated snapshot: fetchTurnoverPool is keyed by
    // the last completed day's date, so every device ranks the same
    // Top200 for this basis day (a stale first-paint pool must not leak
    // into picks — divergent pools made signal scopes differ by device).
    try { const pool = await D.fetchTurnoverPool(); if (pool && pool.length) S.pool = pool; } catch (e) { /* keep current pool */ }
    const inputs = [];
    const poolCodes = S.pool.map(p => p.code);
    let done = 0;
    const failedPool = [];
    const buildInput = async p => {
      const sec = S.sectorInfo.get(p.code);
      const c = await ensureComputed(p.code, p.ex, { alsoCodes: S.pool.filter(x => x.ex === 'tse').map(x => ({ code: x.code })) });
      if (!c || !c.bars.length) return null;
      const holder = S.holder && S.holder.changes[p.code] ? S.holder.changes[p.code] : null;
      return W.inputOf(p.code, p.name, p.ex, sec ? sec.industry : '', sec ? sec.isTech : false,
        c.bars, c.series, holder, fridayIso);
    };
    for (const p of S.pool) {
      const input = await buildInput(p);
      done++;
      if (done % 10 === 0) showProgress('精選計算中 ' + done + '/' + S.pool.length + '（掃描科技股門檻）', done / S.pool.length);
      if (done % 4 === 0) await dtYield(); // never starve input/paint
      if (input) inputs.push(input); else failedPool.push(p);
    }
    // One retry pass for codes whose data fetch failed, so a transient
    // network error on one device does not silently shrink its universe.
    for (const p of failedPool) {
      const input = await buildInput(p);
      if (input) inputs.push(input);
      await dtYield();
    }
    const holderPrevIso = S.holder ? D.rocToIso(S.holder.prevWeek) : '';
    const result = W.rank(inputs, fridayIso, basisDay, Date.now(), S.pool.length, holderLatestIso, holderPrevIso);
    result.computedFor = D.todayIso();
    result.poolBasisDate = basisDay;
    result.inputsCount = inputs.length;
    S.picksArchive = W.archiveMerge(S.picksArchive, result);
    LS.set('picks_archive', S.picksArchive);
    S.picksDate = W.archiveDateOf(result);
    hideProgress();
    return result;
  }
  function pickCardHtml(pick, idx, follow) {
    const rr = pick.rrRatio != null ? window.RiskReward.format(pick.rrRatio) : '--';
    return '<div class="pick-card"><div class="pick-head" data-pick="' + esc(pick.code) + '" data-ex="' + esc(pick.ex) + '">' +
      '<span class="pick-rank">' + pick.rank + '</span><span class="pick-name">' + esc(pick.name) + '（' + esc(pick.code) + '）</span>' +
      '<span class="pick-comp">綜合 <b>' + pick.composite.toFixed(1) + '</b></span></div>' +
      '<div class="pick-line">' + Fmt.price(pick.basisClose) + '・週 ' + Fmt.pct1(pick.weeklyChangePct) + '・' + esc(pick.verdictPattern) + '・評比 ' + esc(pick.rating) + '・評分 ' + pick.scoreTotal + '</div>' +
      '<div class="pick-line">線型 ' + pick.linePts.toFixed(1) + '・籌碼 ' + pick.chipsPts.toFixed(1) + '・大戶 ' + pick.holderPts.toFixed(1) + (pick.holderMissing ? '（大戶資料缺）' : '') + '・量能 ' + pick.volumePts.toFixed(1) + '</div>' +
      '<div class="pick-line amber">進場 ' + Fmt.price(pick.basisClose) + '・止損 ' + Fmt.price(pick.stopPrice) + '・停利 ' + Fmt.price(pick.targetPrice) + '・風報比 ' + rr + '</div>' +
      (follow ? '<div class="pick-line">' + esc(follow) + '</div>' : '') +
      '</div>';
  }
  async function renderPicks() {
    const box = $('picks-home');
    if (!box) return; // picks card lives on the penguin page
    const W = window.WeeklyPicksEngine;
    const dates = W.archiveDates(S.picksArchive);
    if (!dates.length) { box.innerHTML = '<div class="loading">精選計算中（每日盤後重算，掃描成交值前150科技股）…</div>'; return; }
    if (!S.picksDate || !dates.includes(S.picksDate)) S.picksDate = dates[0];
    const r = S.picksArchive.find(x => W.archiveDateOf(x) === S.picksDate);
    if (!r) { box.innerHTML = '<div class="loading">精選資料載入中…</div>'; return; }
    const prev = W.neighborDate(dates, S.picksDate, -1);
    const next = W.neighborDate(dates, S.picksDate, 1);
    let html = '<div class="date-nav">' +
      '<button class="nav-btn" id="pick-prev" ' + (prev ? '' : 'disabled') + '>‹ 前一天</button>' +
      '<input type="date" id="pick-date" value="' + esc(S.picksDate) + '">' +
      '<button class="nav-btn" id="pick-next" ' + (next ? '' : 'disabled') + '>後一天 ›</button>' +
      '<button class="mini-btn" id="pick-recompute">更新</button>' +
      '<button class="mini-btn" id="pick-share">分享</button></div>';
    html += '<div class="note">' + esc(W.weekLabel(r)) + '・基準日 ' + Fmt.dateSlash(r.basisDate) +
      '・掃描 ' + r.universeCount + ' 檔（科技股 ' + r.techCount + '）・通過門檻 ' + r.eligibleCount + ' 檔・取前 ' + r.picks.length + ' 檔' +
      (r.note ? '・' + esc(r.note) : '') + '・' + feedStatusText() + '</div>';
    if (!r.picks.length) {
      html += '<div class="loading">這天沒有股票通過門檻，精選從缺。</div>';
    } else {
      const follows = [];
      for (const pick of r.picks) {
        let follow = '';
        try {
          const c = await ensureComputed(pick.code, pick.ex);
          if (c && c.bars.length) {
            const after = c.bars.filter(b => b.date > r.basisDate);
            const ft = W.followThrough(pick.basisClose, pick.stopPrice, pick.targetPrice, pick.breakoutTargetPrice, after);
            follow = W.followLine(pick, ft);
          }
        } catch (e) { /* follow optional */ }
        follows.push(follow);
      }
      html += r.picks.map((p, i) => pickCardHtml(p, i, follows[i])).join('');
    }
    html += '<div class="note">虛擬精選・非投資建議</div>';
    box.innerHTML = html;
    box.querySelectorAll('[data-pick]').forEach(el => {
      el.addEventListener('click', () => openDetail(el.getAttribute('data-pick'), el.getAttribute('data-ex'), r.picks.map(p => ({ code: p.code, name: p.name, ex: p.ex }))));
    });
    const pv = $('pick-prev'), nx = $('pick-next'), dt = $('pick-date'), sh = $('pick-share');
    if (pv) pv.addEventListener('click', () => { S.picksDate = prev; renderPicks(); });
    if (nx) nx.addEventListener('click', () => { S.picksDate = next; renderPicks(); });
    if (dt) dt.addEventListener('change', () => {
      const v = dt.value;
      if (dates.includes(v)) { S.picksDate = v; renderPicks(); }
      else toast('該日期沒有精選存檔（僅交易日盤後計算）');
    });
    if (sh) sh.addEventListener('click', () => sharePicks(r));
    const rc = $('pick-recompute');
    if (rc) rc.addEventListener('click', async () => {
      rc.disabled = true; rc.textContent = '計算中…';
      try { await computePicks(true); renderPicks(); toast('精選已更新'); }
      catch (e) { toast('更新失敗：' + e.message); }
    });
  }
  async function sharePicks(r) {
    const W = window.WeeklyPicksEngine;
    const lines = [];
    for (const p of r.picks) {
      lines.push({ text: p.rank + '. ' + p.name + '（' + p.code + '）' + Fmt.price(p.basisClose) + '・綜合 ' + p.composite.toFixed(1), cls: 'head' });
      lines.push({ text: '進場 ' + Fmt.price(p.basisClose) + '・止損 ' + Fmt.price(p.stopPrice) + '・停利 ' + Fmt.price(p.targetPrice) + '・風報比 ' + (p.rrRatio != null ? window.RiskReward.format(p.rrRatio) : '--'), cls: 'amber' });
    }
    if (!lines.length) lines.push({ text: '本週符合條件 0 檔，從缺不硬湊。', cls: 'normal' });
    shareCardImage('每日精選五檔・科技股（虛擬）', W.weekLabel(r) + '・基準日 ' + Fmt.dateSlash(r.basisDate), lines,
      W.DISCIPLINE_LINE + '・虛擬精選非投資建議');
  }
  // Day-trade picks card removed 2026-12-21 (user: low reference value) —
  // nightly screen, stage checks and card deleted; stored archive untouched.
  async function shareText(title, text) {
    if (navigator.share) {
      try { await navigator.share({ title, text }); return; } catch (e) { /* fall through */ }
    }
    try { await navigator.clipboard.writeText(text); toast('已複製分享文字'); }
    catch (e) { toast('分享失敗，請手動複製'); }
  }
  // Canvas share-card image (APK ShareCard parity): 1080px wide, preview modal,
  // then system share (file) or download. lines: [{text, cls}] cls: up/down/amber/head/normal.
  function shareCardImage(title, subtitle, lines, footer) {
    const W = 1080, pad = 48, lineH = 44;
    const H = 190 + lines.length * lineH + 110;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0d1117'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#161b22'; ctx.fillRect(24, 24, W - 48, H - 48);
    ctx.strokeStyle = '#30363d'; ctx.strokeRect(24, 24, W - 48, H - 48);
    ctx.fillStyle = '#e6edf3'; ctx.font = 'bold 44px sans-serif';
    ctx.fillText('🐧 ' + title, pad, 96);
    ctx.fillStyle = '#8b949e'; ctx.font = '28px sans-serif';
    ctx.fillText(subtitle || '', pad, 140);
    let y = 205;
    for (const l of lines) {
      ctx.font = (l.cls === 'head' ? 'bold 32px' : '30px') + ' sans-serif';
      ctx.fillStyle = l.cls === 'up' ? '#f85149' : l.cls === 'down' ? '#3fb950' : l.cls === 'amber' ? '#e8c766' : l.cls === 'head' ? '#e6edf3' : '#c9d1d9';
      ctx.fillText(l.text, pad, y);
      y += lineH;
    }
    ctx.fillStyle = '#8b949e'; ctx.font = '24px sans-serif';
    ctx.fillText(footer || '虛擬參考・非投資建議', pad, H - 56);
    canvas.toBlob(blob => {
      if (!blob) { toast('產圖失敗'); return; }
      const url = URL.createObjectURL(blob);
      const modal = document.createElement('div');
      modal.className = 'share-modal';
      modal.innerHTML = '<div class="share-modal-box"><img src="' + url + '" alt="分享卡預覽">' +
        '<div class="share-modal-actions"><button class="mini-btn primary" id="sm-share">分享</button>' +
        '<a class="mini-btn" href="' + url + '" download="share-card.png">下載圖片</a>' +
        '<button class="mini-btn" id="sm-close">關閉</button></div></div>';
      document.body.appendChild(modal);
      modal.querySelector('#sm-close').addEventListener('click', () => { modal.remove(); URL.revokeObjectURL(url); });
      modal.querySelector('#sm-share').addEventListener('click', async () => {
        const file = new File([blob], 'share-card.png', { type: 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          try { await navigator.share({ files: [file], title }); } catch (e) { /* user cancelled */ }
        } else toast('此瀏覽器不支援檔案分享，請用「下載圖片」');
      });
    }, 'image/png');
  }

// ---------- penguin paper trading ----------
function freshPaper() {
return { cash: window.PaperEngine.START_CASH, holdings: [], trades: [], weeklyReports: [],
lastSettlementFriday: '', weekStartAssets: window.PaperEngine.START_CASH,
lastDecisionDate: '', startedDate: D.todayIso()};
}
function loadPaper() {
S.paper = LS.get('paper_state', null) || freshPaper();
return S.paper;
}
function savePaper() { LS.set('paper_state', S.paper);}
function paperPrices() {
const prices = {};
for (const h of S.paper.holdings) {
const q = quoteOf(h.code);
if (q && q.price!= null) prices[h.code] = q.price;
}
return prices;
}
function scanLog() { return LS.get('paper_scans', {});}
function saveScanLog(log) { LS.set('paper_scans', log);}
function markMissedSlots() {
// Fairness: slots that passed while the page was closed are 未執行， never backfilled.
const today = D.todayIso();
const dow = D.dowMon1(today);
if (dow >= 6) return;
const log = scanLog();
if (!log[today]) log[today] = {};
const nowMin = taipeiNowMinutes();
let changed = false;
for (const slot of window.PaperScan.SLOTS_MIN) {
const label = window.PaperScan.slotLabel(slot);
const st = log[today][label];
const status = typeof st === 'string' ? st : (st && st.st);
if (nowMin > window.PaperScan.slotDeadline(slot) && (!status || status === 'running')) {
log[today][label] = { st: 'missed', reason: status === 'running' ? '掃描中斷（頁面關閉）' : '頁面未開啟' };
changed = true;
}
}
if (changed) saveScanLog(log);
}
// ---------- 卡位提醒 scan bookkeeping (v1.5.6.50: 09:15 grid, 46 slots) ----------
function alertLog() { return LS.get('alert_scans', {});}
function saveAlertLog(log) { LS.set('alert_scans', log);}
function alertEpoch() {
// Stamp the 09:15 grid epoch once: today's already-executed penguin
// scans (which evaluated alerts under the old grid) seed alert-done;
// earlier slots are epoch-suppressed, never retro-marked 未執行.
let ep = LS.get('alert_epoch', null);
if (!ep || ep.v !== window.AlertScan.GRID_VERSION) {
const today = D.todayIso();
ep = { date: today, min: taipeiNowMinutes(), v: window.AlertScan.GRID_VERSION };
LS.set('alert_epoch', ep);
const log = alertLog();
if (!log[today]) log[today] = {};
const plog = (scanLog()[today]) || {};
for (const label of Object.keys(plog)) {
if (scanStatusOf(plog[label]) === 'done' && !log[today][label]) log[today][label] = { st: 'done', seeded: true };
}
saveAlertLog(log);
}
return ep;
}
function alertEpochMin() {
const today = D.todayIso();
const ep = alertEpoch();
const since = LS.get('alert_enabled_since', null);
const sinceMin = since && since.date === today ? since.min : 0;
return Math.max(ep.date === today ? ep.min : 0, sinceMin);
}
function alertExecutedSet() {
const todayLog = (alertLog()[D.todayIso()]) || {};
const set = new Set();
for (const label of Object.keys(todayLog)) {
if (scanStatusOf(todayLog[label]) === 'done') set.add(label);
}
return set;
}
function markMissedAlertSlots() {
if (LS.get('alert_notify', true) === false) return;
const today = D.todayIso();
const dow = D.dowMon1(today);
if (dow >= 6) return;
const log = alertLog();
if (!log[today]) log[today] = {};
const nowMin = taipeiNowMinutes();
const epochMin = alertEpochMin();
let changed = false;
for (const slot of window.AlertScan.SLOTS_MIN) {
const label = window.AlertScan.slotLabel(slot);
const status = scanStatusOf(log[today][label]);
if (status === 'done' || status === 'missed') continue;
if (nowMin > window.AlertScan.slotDeadline(slot) && !window.AlertScan.epochSuppressed(slot, epochMin)) {
log[today][label] = { st: 'missed', reason: status === 'running' ? '掃描中斷（頁面關閉）' : '頁面未開啟' };
changed = true;
}
}
if (changed) saveAlertLog(log);
}
function alertStatusText() {
if (LS.get('alert_notify', true) === false) return '卡位掃描暫停（提醒已關閉）';
if (feedDisplay() && S.feed.scanStatus && S.feed.scanStatus.alert) {
  const a = S.feed.scanStatus.alert;
  return (a.next ? '下次卡位掃描 ' + a.next : '下次卡位掃描 次一交易日 09:15') +
    '・今日卡位已掃描 ' + a.done + '/' + a.total + '・錯過 ' + a.missed + ' 次（伺服器同步）';
}
return window.AlertScan.statusText(alertExecutedSet(), taipeiNowMinutes(), alertEpochMin());
}
function scanStatusOf(entry) { return typeof entry === 'string' ? entry : (entry && entry.st) || ''; }
function nextScanText() {
const today = D.todayIso();
const dow = D.dowMon1(today);
if (dow >= 6) return '下次掃描：週一 09:30';
const nowMin = taipeiNowMinutes();
const log = (scanLog()[today]) || {};
for (const slot of window.PaperScan.SLOTS_MIN) {
if (nowMin <= window.PaperScan.slotDeadline(slot) && !scanStatusOf(log[window.PaperScan.slotLabel(slot)])) {
return '下次掃描：' + window.PaperScan.slotLabel(slot);
}
}
return '今日掃描已結束（下次：次一交易日 09:30）';
}
// ---------- intraday signal notifications (web in-page equivalent) ----------
function signalAlertsState() {
const st = LS.get('signal_alerts', null);
if (!st || st.date !== sessionIso()) return { date: sessionIso(), list: [] };
// Backfill id/epochSec on records stored before replay (id = sigNotifId,
// epochSec derived from the HH:MM bar-end time) so merge-by-id dedupes
// them against replayed signals instead of duplicating.
st.list = st.list.filter(a => !(a.early && a.side === 'SELL') && !a.indexRR); // 大盤風報比警示 removed 2026-12-23 // 搶賣 removed v1.1.44 (long-only)
// Cross-date purge (user 2026-12-29 每天早上清空）: records stamped
// another date (merged from a frozen prev-day feed into today's list)
// are dropped and the cleaned list persisted, so they cannot resurface.
const beforePurge = st.list.length;
st.list = st.list.filter(a => { const d = sigRecordDateIso(a); return d == null || d === st.date; });
if (st.list.length !== beforePurge) LS.set('signal_alerts', st);
for (const a of st.list) {
if (!a.id) a.id = sigNotifId(a);
if (a.epochSec == null && a.time) {
const p = a.time.split(':');
const dp = st.date.split('-').map(Number);
a.epochSec = Date.UTC(dp[0], dp[1] - 1, dp[2], 1, 0, 0) / 1000 + ((+p[0]) * 60 + (+p[1]) - 540) * 60;
}
}
return st;
}
// Picks scope pinned to the dated snapshot: the signal scope uses the
// picks entry for the CURRENT basis day (computed from basis-day bars +
// the basis-dated turnover pool), computing it first if this device has
// not yet — otherwise two devices scan different scopes and their
// signal lists diverge (e.g. 環球晶 in 精選 on one device only).
let picksScopePromise = null;
// Boot deferral: when the feed is stale at boot, local picks compute
// at idle / penguin-tab open instead of on the boot path. While
// deferred, signal scope uses the latest archived picks (full-day
// signal replay converges once picks land; trades never depend on
// this scope).
let picksDeferred = false;
async function ensurePicks() {
  picksDeferred = false;
  const W = window.WeeklyPicksEngine;
  const basisDay = W.latestBasisDay(D.todayIso(), taipeiNowMinutes());
  const entry = S.picksArchive.find(x => W.archiveDateOf(x) === basisDay);
  if (entry && feedFresh()) return entry;
  if (!picksScopePromise) picksScopePromise = computePicks(false).catch(() => null).finally(() => { picksScopePromise = null; });
  await picksScopePromise;
  return S.picksArchive.find(x => W.archiveDateOf(x) === basisDay) || entry || null;
}
async function picksScopeCodes() {
const W = window.WeeklyPicksEngine;
const basisDay = W.latestBasisDay(D.todayIso(), taipeiNowMinutes());
let entry = S.picksArchive.find(x => W.archiveDateOf(x) === basisDay);
if (!entry && !picksDeferred) {
if (!picksScopePromise) picksScopePromise = computePicks(false).catch(() => null).finally(() => { picksScopePromise = null; });
await picksScopePromise;
entry = S.picksArchive.find(x => W.archiveDateOf(x) === basisDay);
}
if (!entry) {
const dates = W.archiveDates(S.picksArchive);
entry = dates.length ? S.picksArchive.find(x => W.archiveDateOf(x) === dates[0]) : null;
}
const set = new Set();
if (entry && entry.picks) for (const p of entry.picks) set.add(String(p.code).toUpperCase());
return set;
}
function sigRefs(code, cand) {
if (cand && cand.ma10Price != null) {
return { stop: window.TickSize.floor(cand.ma10Price),
target: cand.rrTargetPrice != null ? window.TickSize.floor(cand.rrTargetPrice) : null,
rr: cand.riskRewardRatio != null ? cand.riskRewardRatio : null };
}
const c = S.computed.get(String(code).toUpperCase());
if (!c) return { stop: null, target: null, rr: null };
const ma10 = c.ind ? (Array.isArray(c.ind.ma10) ? c.ind.ma10[c.ind.ma10.length - 1] : c.ind.ma10) : null;
const adv = c.verdict ? c.verdict.priceAdvice : null;
const tgt = adv ? (adv.targetPrice ?? adv.riskRewardTargetPrice) : null;
return { stop: ma10 != null ? window.TickSize.floor(ma10) : null,
target: tgt != null ? window.TickSize.floor(tgt) : null,
rr: adv && adv.riskRewardRatio != null ? adv.riskRewardRatio : null };
}
function signalNotifyOn() { return LS.get('signal_notify', true) !== false; }
// ---------- server sync feed (2026-12-21) ----------
// A server scanner runs the same engines every 5 min and publishes
// data/live_feed.json; when the feed is fresh this device renders the
// shared picks/alerts/signals/penguin instead of computing locally, so
// every device sees the same lists regardless of whose page was open.
// Feed stale (>12 min in session) or fetch failure -> local computation
// fallback, labeled 本機計算. Notifications keep the 10-min gate; ack /
// badge / title behavior unchanged.
let lastFeedFetchAt = 0;
// Poll cadence aligned to the server's 5-min publish cycle: 120s in
// session keeps worst-case staleness ~7 min incl. CDN lag (freshness
// gate is 12 min); 300s off-session. Hidden tabs do not poll at all —
// one fetch on visibility return instead of a 1.4 MB download+parse
// every minute in the background.
const FEED_POLL_IN_SESSION_MS = 120000;
const FEED_POLL_OFF_SESSION_MS = 300000;
function feedPollIntervalMs() { if (inSession() && !feedFresh()) return 30000; return inSession() ? FEED_POLL_IN_SESSION_MS : FEED_POLL_OFF_SESSION_MS; }
function feedFresh() {
  if (!S.feed || S.feed.date !== D.todayIso()) return false;
  if (inSession()) return D.nowSec() - S.feed.generatedAt <= 720;
  return true; // after hours: same-date feed is the day's final state
}
// Previous-session display (user 2026-12-24 00:05): before 09:00 and
// on weekends the previous trading day's feed stays on screen
// (labeled 前一交易日）, flipping to today at 09:00. feedFresh stays
// the LIVE gate (notifications, local-scan pause, picks canonical);
// feedDisplay only widens what may be SHOWN.
function sessionIso() { return D.displaySessionIso(D.nowSec()); }
function feedPrevSession() {
  return !!S.feed && D.feedSessionState(S.feed.date, D.nowSec()) === 'prev';
}
function feedDisplay() { return feedFresh() || feedPrevSession(); }
function feedDateLabel() {
  if (!S.feed || !S.feed.date) return '';
  const p = S.feed.date.split('-');
  return '前一交易日 ' + (+p[1]) + '/' + (+p[2]);
}
function feedStatusText() {
  if (feedPrevSession()) return '伺服器同步・' + feedDateLabel() + ' ' + S.feed.generatedAtHm;
  if (feedFresh()) return '伺服器同步 ' + S.feed.generatedAtHm;
  if (S.feed) return '伺服器資料未到・本機模式（伺服器資料 ' + S.feed.generatedAtHm + '，已逾時）';
  return '伺服器資料未到・本機模式';
}
function serverHoldings() {
  return (feedDisplay() && S.feed.penguin && S.feed.penguin.status === 'active')
    ? S.feed.penguin.holdings : (S.paper ? S.paper.holdings : []);
}
let feedFetchInFlight = null;
function fetchFeed() {
  if (feedFetchInFlight) return feedFetchInFlight;
  lastFeedFetchAt = Date.now();
  feedFetchInFlight = (async () => {
    try {
      const r = await fetch('data/live_feed.json?t=' + Math.floor(Date.now() / 60000), { cache: 'no-store' });
      if (!r.ok) return;
      const f = D.normalizeFeed(await r.json());
      if (!f || f.version !== 1 || !f.generatedAt) return;
      const prevGen = S.feed ? S.feed.generatedAt : 0;
      S.feed = f;
      if (f.generatedAt !== prevGen) applyFeed();
    } catch (e) { /* offline: local fallback stays */ }
  })().finally(() => { feedFetchInFlight = null; });
  return feedFetchInFlight;
}
function maybeFetchFeed() {
  if (!S.booted) return;
  if (document.hidden) return; // visibility return fetches once (below)
  if (Date.now() - lastFeedFetchAt < feedPollIntervalMs()) return;
  fetchFeed().catch(() => {});
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && S.booted && Date.now() - lastFeedFetchAt >= 30000) fetchFeed().catch(() => {});
});
function applyFeed() {
  if (!feedDisplay()) { if (S.feed && S.feed.date === D.todayIso() && activeView === 'home') renderRanking(); updateRankingProgress(); return; }
  const W = window.WeeklyPicksEngine;
  // Picks: merge server archive (server entry wins per basis date).
  if (Array.isArray(S.feed.picksArchive)) {
    for (const entry of S.feed.picksArchive) S.picksArchive = W.archiveMerge(S.picksArchive, entry);
    LS.set('picks_archive', S.picksArchive);
  }
  // Alerts: shared list; ack state is by id in localStorage, preserved.
  if (S.feed.alerts && S.feed.alerts.date === sessionIso()) {
    S.alertsToday = S.feed.alerts.list || [];
    LS.set('alerts', { date: sessionIso(), list: S.alertsToday });
  }
  signalsFromFeed();
  refreshLowRRSlots(); // feed rrByCode landed: paint 「低」 tags now
  if ((S.rankMode.startsWith('gap') || S.rankMode === 'strong') && activeView === 'home') renderRanking(); // new bars5 -> new gaps
  renderPicks();
  renderAlerts();
  renderSignalAlerts();
  renderTightCard();
  updatePenguinBadge();
  if (!$('view-penguin').classList.contains('hidden')) renderPenguin();
}
// Build this device's signal notification list from the shared feed:
// scope = watchlist + server picks + server holdings + tight-watch,
// tech gate identical to local path; SELL only watch/held/tight.
// Codes in scope but absent from the feed fall back to local replay
// (scanIntradaySignals skips feed-covered codes when fresh).
function signalsFromFeed() {
  if (!feedDisplay() || !S.feed.signalsByCode || !window.IntradaySignals) return [];
  // Never merge a prev-day feed into today's stored list (2026-12-29
  // root cause): after 09:00 sessionIso flips to today while a frozen
  // feed still carries yesterday; merging stamped yesterday's signals
  // under today's date. Prev-session display (rankings/charts) is
  // unaffected — only the notification-list merge is date-gated.
  if (S.feed.date !== sessionIso()) return [];
  const watchSet = new Set(S.watchlist.map(c => String(c).toUpperCase()));
  const heldSet = new Set(serverHoldings().map(h => String(h.code).toUpperCase()));
  const tightSet = new Set(tightCodes().map(c => String(c).toUpperCase()));
  const pickSet = new Set((S.feed.picks && S.feed.picks.picks ? S.feed.picks.picks : []).map(p => String(p.code).toUpperCase()));
  const scope = [...new Set([...watchSet, ...pickSet, ...heldSet, ...tightSet])];
  const gate = window.IntradaySignals.techGate(scope,
    c => (S.feed.signalsByCode[c] && S.feed.signalsByCode[c].industry) || S.industryMap[c] || null,
    window.PositionAlerts.TECH8);
  S.signalScopeMissing = gate.missing.length;
  const replayed = [];
  const included = new Set();
  for (const code of gate.tech) {
    const entry = S.feed.signalsByCode[code];
    if (!entry) continue;
    for (const rec of (entry.signals || [])) {
      if (rec.early && rec.side === 'SELL') continue; // 搶賣 removed v1.1.44
      if (rec.side === 'SELL' && !rec.gapExit && !rec.gapWatch && !watchSet.has(code) && !heldSet.has(code) && !tightSet.has(code)) continue;
      rec.tech = true;
      if (rec.gapExit) rec.exitScope = watchSet.has(code) || heldSet.has(code) || pickSet.has(code) || tightSet.has(code);
      replayed.push(rec);
      included.add(rec.id);
    }
  }
  // 搶買 first-class (user 2026-12-22 17:36): early-lane BUY signals
  // from the whole server pool join the 盤中訊號通知 list, not just
  // watch/picks/held scope (today's 6 搶買 were invisible there).
  // Push gate in mergeSignals/notificationLevel: attack volume
  // （預估量 ≥1.5×昨日量） + tech only (R:R gate removed 2026-12-23
  // — 風報比低也推，早上機會一閃即逝）, else list-only.
  for (const code of Object.keys(S.feed.signalsByCode)) {
    const entry = S.feed.signalsByCode[code];
    for (const rec of (entry.signals || [])) {
      if (included.has(rec.id)) continue;
      // 搶買 + 開口訊號 (gapExpand/gapExit) join pool-wide; push gates
      // in notificationLevel keep non-tech / out-of-scope list-only.
      if (!((rec.early && rec.side === 'BUY') || rec.gapExpand || rec.gapExit || rec.gapFlip || rec.attackBreakout)) continue;
      rec.tech = !!(rec.industry && window.PositionAlerts.TECH8.has(rec.industry));
      if (rec.gapExit) rec.exitScope = watchSet.has(code) || heldSet.has(code) || pickSet.has(code) || tightSet.has(code);
      replayed.push(rec);
      included.add(rec.id);
    }
  }
  const st = signalAlertsState();
  const merged = window.IntradaySignals.mergeSignals(st.list, replayed, D.nowSec());
  st.list = merged.list;
  LS.set('signal_alerts', st); // field updates (gapLong/streak) persist too
  if (merged.fresh.length) {
    for (const a of merged.notify) {
      const title = (a.attackBreakout ? (a.attackStreak ? '攻擊量連續突破：' : '攻擊量突破整理：') : a.gapFlip ? '開口翻多：' : a.gapExit ? '開口縮小賣出提醒：' : a.gapExpand ? '開口擴大第二次買點：' : a.early && a.side === 'BUY' ? '搶買：' : a.side === 'BUY' ? '盤中轉強：' : '盤中轉弱：') + a.name + '（' + a.code + '）';
      toast(title + '・' + a.desc + '（虛擬參考）');
      if (window.IntradaySignals.isHeavyEligible(a, a.industry || S.industryMap[a.code] || null) && !a.heavySuppress) heavyAlert(a);
      if ('Notification' in window && Notification.permission === 'granted') {
        try { new Notification(title, { body: a.desc + (a.rr != null ? '・風險報酬比 約 ' + a.rr.toFixed(1) + ':1' : '') + '・虛擬參考，非投資建議' }); } catch (e) {}
      }
    }
    updatePenguinBadge();
  }
  return merged.notify;
}

// Signal replay (2026-12-21 cross-device convergence): signals are a
// deterministic function of the day's closed 5-min bars, so instead of
// accumulating whatever each scan happened to see, every replay
// recomputes the full-day signal set from all minutes so far and merges
// by signal id. Any device opening later reconstructs the identical
// list. Only signals confirmed within the last 10 minutes toast/notify;
// older reconstructed ones join silently (still unacknowledged).
// Penguin trades and 卡位提醒 keep scan-time fairness (missed slots
// stay 未執行） — only this observation list replays.
let signalScanning = false;
let lastSignalReplayAt = 0;
async function scanIntradaySignals(candidatesByCode) {
if (!signalNotifyOn() || !window.IntradaySignals || signalScanning) return [];
signalScanning = true;
try {
const watchSet = new Set(S.watchlist.map(c => String(c).toUpperCase()));
const heldSet = new Set(serverHoldings().map(h => String(h.code).toUpperCase()));
const tightSet = new Set(tightCodes().map(c => String(c).toUpperCase()));
let pickSet = new Set();
try { pickSet = await picksScopeCodes(); } catch (e) { /* picks optional */ }
const scope = new Map();
for (const code of [...watchSet, ...pickSet, ...heldSet, ...tightSet]) scope.set(code, metaOf(code));
// 盤中訊號通知僅科技股 (user 2026-12-21): same official 電子八大類 gate
// as 卡位提醒 — non-tech scope stocks generate no signal notifications
// (existing records stay as history via merge). 緊盯 events are a
// separate ungated pipeline; detail-page markers are unaffected.
const gate = window.IntradaySignals.techGate([...scope.keys()],
c => S.industryMap[c] || null, window.PositionAlerts.TECH8);
S.signalScopeMissing = gate.missing.length;
const st = signalAlertsState();
const now = D.nowSec();
const replayed = [];
for (const code of gate.tech) {
// Feed-covered codes are handled by signalsFromFeed (shared result);
// local replay only fills scope codes the server pool does not carry.
if (feedFresh() && S.feed.signalsByCode && S.feed.signalsByCode[code]) continue;
const meta = scope.get(code);
const q = quoteOf(code);
if (!q || q.prevClose == null) continue;
let points = null;
const stored = MinuteStore.latest(code);
try {
const m = await D.fetchTwMinutes(code, meta.ex, q.prevClose);
if (m && m.points.length) { MinuteStore.save(code, m.points); points = MinuteStore.latest(code).points; }
} catch (e) { /* use stored */ }
if (!points && stored) points = stored.points;
if (!points || points.length < 6) continue;
const sess = sessionWindow(points.filter(p => p.epochSec <= now));
if (sess.points.length < 6 || sess.dateIso !== D.todayIso()) continue;
const signals = window.IntradaySignals.replay(sess.points, sess.start, { prevClose: q.prevClose, earlyLane: true, gapLane: true, prevDayVolumeLots: prevDayVolumeLotsOf(code, sess.dateIso) });
const localBars5 = window.IntradaySignals.aggregate(sess.points, sess.start);
const cumBarVol = localBars5.reduce((sum, b) => sum + (b.volume || 0), 0);
const cumVolMissingLots = q.volumeLots > 0 ? Math.max(0, q.volumeLots - cumBarVol) : 0;
const lastLocalBar = localBars5[localBars5.length - 1];
const cumVolMissingFrac = lastLocalBar ? window.IntradaySignals.paceFractionAtMinute(Math.floor(((lastLocalBar.endEpoch + 8 * 3600) % 86400) / 60)) : 1;
for (const s of signals) {
  if (!s.attackBreakout) continue;
  const info = window.IntradaySignals.gapLongEntryInfo(localBars5, s.epochSec,
    { industry: S.industryMap[code] || null, prevDayVolumeLots: prevDayVolumeLotsOf(code, sess.dateIso), cumVolMissingLots, cumVolMissingFrac });
  s.gapLong = info != null && window.IntradaySignals.isHeavyIndustry(S.industryMap[code] || null, code);
  s.gapLongEpochSec = info ? info.epochSec : null;
  s.heavyVolRatio = info ? info.projVolRatio : null;
}
for (const s of signals) {
const side = s.buy ? 'BUY' : 'SELL';
if (s.early && side === 'SELL') continue; // 搶賣 removed v1.1.44
if (side === 'SELL' && !s.gapExit && !s.gapWatch && !watchSet.has(code) && !heldSet.has(code) && !tightSet.has(code)) continue;
const refs = sigRefs(code, candidatesByCode ? candidatesByCode[code] : null);
const rec = { code, name: meta.name || code, side, type: s.type, epochSec: s.epochSec,
time: TT.hms(s.epochSec).slice(0, 5), price: s.price, industry: S.industryMap[code] || null,
desc: window.IntradaySignals.describe(s, false, hmOf(s.epochSec)),
stop: refs.stop, target: refs.target, rr: refs.rr, seen: false,
rangeBound: !!s.rangeBound, quality: s.quality || 'normal', notifyEligible: s.notifyEligible !== false,
upgradedEpochSec: s.upgradedEpochSec != null ? s.upgradedEpochSec : null, upgradedPrice: s.upgradedPrice != null ? s.upgradedPrice : null,
maConfirmedEpochSec: s.maConfirmedEpochSec != null ? s.maConfirmedEpochSec : null, maConfirmedPrice: s.maConfirmedPrice != null ? s.maConfirmedPrice : null,
confirmedEpochSec: s.confirmedEpochSec != null ? s.confirmedEpochSec : null,
ma5: s.ma5 != null ? s.ma5 : null, vwap: s.vwap != null ? s.vwap : null, maVwapDistPct: s.maVwapDistPct != null ? s.maVwapDistPct : null,
early: !!s.early, attackBreakout: !!s.attackBreakout, attackNearHigh: s.attackNearHigh != null ? s.attackNearHigh : null, attackVolRatio: s.attackVolRatio != null ? s.attackVolRatio : null, attackStreak: !!s.attackStreak, gapLong: s.gapLong != null ? s.gapLong : null, gapLongEpochSec: s.gapLongEpochSec != null ? s.gapLongEpochSec : null, heavyVolRatio: s.heavyVolRatio != null ? s.heavyVolRatio : null, gapFlip: !!s.gapFlip, gapExpand: !!s.gapExpand, gapExit: !!s.gapExit, gapWatch: !!s.gapWatch, pullback: !!s.pullback, exitScope: !!(watchSet.has(code) || heldSet.has(code) || pickSet.has(code) || tightSet.has(code)), gapFlat: !!s.gapFlat, gapPct: s.gapPct != null ? s.gapPct : null, projVolRatio: s.projVolRatio != null ? s.projVolRatio : null, tech: true, fiveConfirmedEpochSec: s.fiveConfirmedEpochSec != null ? s.fiveConfirmedEpochSec : null, fiveConfirmedPrice: s.fiveConfirmedPrice != null ? s.fiveConfirmedPrice : null,
rangePct: s.rangePct != null ? s.rangePct : null, rangeThresholdPct: s.rangeThresholdPct != null ? s.rangeThresholdPct : null, vwapDistPct: s.vwapDistPct != null ? s.vwapDistPct : null };
rec.id = sigNotifId(rec);
replayed.push(rec);
}
await new Promise(r => setTimeout(r, 60));
}
const merged = window.IntradaySignals.mergeSignals(st.list, replayed, now);
st.list = merged.list;
lastSignalReplayAt = Date.now();
if (merged.fresh.length || (merged.removed && merged.removed.length)) {
LS.set('signal_alerts', st);
for (const a of merged.notify) {
const title = (a.attackBreakout ? (a.attackStreak ? '攻擊量連續突破：' : '攻擊量突破整理：') : a.gapFlip ? '開口翻多：' : a.gapExit ? '開口縮小賣出提醒：' : a.gapExpand ? '開口擴大第二次買點：' : a.early && a.side === 'BUY' ? '搶買：' : a.side === 'BUY' ? '盤中轉強：' : '盤中轉弱：') + a.name + '（' + a.code + '）';
toast(title + '・' + a.desc + '（虛擬參考）');
      if (window.IntradaySignals.isHeavyEligible(a, a.industry || S.industryMap[a.code] || null) && !a.heavySuppress) heavyAlert(a);
if ('Notification' in window && Notification.permission === 'granted') {
try { new Notification(title, { body: a.desc + (a.rr != null ? '・風險報酬比 約 ' + a.rr.toFixed(1) + ':1' : '') + '・虛擬參考，非投資建議' }); } catch (e) {}
}
}
updatePenguinBadge();
renderSignalAlerts();
}
return merged.notify;
} finally { signalScanning = false; }
}
// Refresh-cycle replay: at most once a minute while the page is open in
// session, so a device that missed scan slots still converges; scan
// slots call scanIntradaySignals directly.
function maybeReplaySignals() {
if (!S.booted || signalScanning || !inSession()) return;
if (Date.now() - lastSignalReplayAt < 60000) return;
if (feedFresh()) { signalsFromFeed(); scanIntradaySignals(null).catch(() => {}); return; }
scanIntradaySignals(null).catch(() => {});
}
// ---------- 緊盯 (close-watch) monitoring ----------
// Selection persists in LS 'tight_watch' (watchlist codes only). Daily
// state in LS 'tight_watch_state': prev {score, pattern} survives the date
// rollover (overnight crossings fire at the day's first evaluation);
// fired keys + events reset daily. Events are computed only from data
// seen at scan time; page-closed gaps never backfill verdict/score
// transitions (baseline moves to the first observed value).
function tightCodes() {
  const t = LS.get('tight_watch', []);
  if (!Array.isArray(t)) return [];
  const w = new Set(S.watchlist.map(c => String(c).toUpperCase()));
  return t.filter(c => w.has(String(c).toUpperCase()));
}
function tightState() {
  const st = LS.get('tight_watch_state', null);
  if (!st || st.date !== D.todayIso()) {
    return { date: D.todayIso(), prev: (st && st.prev) || {}, fired: [], events: [], lastScan: '' };
  }
  return st;
}
function toggleTight(code) {
  const cur = LS.get('tight_watch', []);
  const list = Array.isArray(cur) ? cur.slice() : [];
  const i = list.findIndex(c => String(c).toUpperCase() === String(code).toUpperCase());
  if (i >= 0) { list.splice(i, 1); toast('已移除緊盯：' + metaOf(code).name + '（' + code + '）'); }
  else { list.push(code); toast('已加入緊盯：' + metaOf(code).name + '（' + code + '），轉強/轉弱會通知你'); }
  LS.set('tight_watch', list);
  renderWatch();
  if (i < 0) scanTightWatch(true).catch(() => {});
}
async function tightSnapshot(code, withMinutes) {
  const meta = metaOf(code);
  const q = quoteOf(code);
  // Server sync: pool stocks evaluate from the shared feed snapshot
  // (same signals/bars5/score on every device); codes outside the
  // server pool fall back to the local path below.
  if (feedDisplay() && S.feed.signalsByCode && S.feed.signalsByCode[String(code).toUpperCase()]) {
    const f = S.feed.signalsByCode[String(code).toUpperCase()];
    return { code, price: f.price, prevClose: f.prevClose, score: f.score,
      pattern: f.pattern || '', ma10Price: f.ma10Price,
      // Feed `signals` spreads the raw engine signal first, so it is a
      // superset of the old `rawSignals` (dropped server-side
      // 2026-12-21 to halve signalsByCode); rawSignals fallback keeps
      // a not-yet-republished feed working.
      signals: f.signals || f.rawSignals || [], bars5: f.bars5 || [] };
  }
  let c = S.computed.get(String(code).toUpperCase());
  if (!c) { try { c = await ensureComputed(code, meta.ex); } catch (e) { /* badge shows 資料不足 */ } }
  const snap = {
    code,
    price: q ? (q.livePrice ?? q.price) : null,
    prevClose: q ? q.prevClose : null,
    score: c && c.score ? c.score.total : null,
    pattern: c && c.verdict ? c.verdict.pattern : '',
    ma10Price: c && c.ind ? (Array.isArray(c.ind.ma10) ? c.ind.ma10[c.ind.ma10.length - 1] : c.ind.ma10) : null,
    signals: [], bars5: []
  };
  if (window.IntradaySignals && q && q.prevClose != null) {
    let points = null;
    const stored = MinuteStore.latest(code);
    if (withMinutes) {
      try {
        const m = await D.fetchTwMinutes(code, meta.ex, q.prevClose);
        if (m && m.points.length) { MinuteStore.save(code, m.points); points = MinuteStore.latest(code).points; }
      } catch (e) { /* use stored */ }
    }
    if (!points && stored) points = stored.points;
    if (points && points.length >= 10) {
      const sess = sessionWindow(points.filter(p => p.epochSec <= D.nowSec()));
      if (sess.points.length >= 10) {
        // Replay (full-day prefix union) so 緊盯 signal events match the
        // 盤中訊號 list on every device, whenever the page opened.
        snap.signals = window.IntradaySignals.replay(sess.points, sess.start, { prevClose: q.prevClose });
        snap.bars5 = window.IntradaySignals.aggregate(sess.points, sess.start);
      }
    }
  }
  return snap;
}
function applyTightSnapshot(code, snap) {
  if (!window.TightWatch) return [];
  if (!S.tightSnaps) S.tightSnaps = {};
  S.tightSnaps[code] = snap;
  const st = tightState();
  const meta = metaOf(code);
  const res = window.TightWatch.evaluate(snap, st.prev[code] || null, st.fired);
  st.fired = res.fired;
  st.prev[code] = res.next;
  const fresh = [];
  for (const ev of res.events) {
    const rec = { code, name: meta.name || code, side: ev.side, kind: ev.kind, type: ev.type, epochSec: ev.epochSec || null,
      time: ev.epochSec ? TT.hms(ev.epochSec).slice(0, 5) : TT.hms(D.nowSec()).slice(0, 5),
      price: ev.price, desc: ev.desc, seen: false };
    st.events.push(rec);
    fresh.push(rec);
  }
  st.lastScan = TT.hms(D.nowSec()).slice(0, 5);
  LS.set('tight_watch_state', st);
  if (fresh.length) {
    // Notification gating (replay convergence): bar-derived events
    // (signals / MA10 break) older than 10 minutes were reconstructed
    // from the day's bars — list them silently instead of bursting
    // stale toasts on a late-opening device. Score/verdict crossings
    // (epochSec null) are observed now and always notify.
    const nowSec = D.nowSec();
    for (const a of fresh) {
      const ev = res.events.find(e => e.code === a.code && e.type === a.type && e.kind === a.kind);
      if (ev && ev.epochSec != null && nowSec - ev.epochSec > window.IntradaySignals.NOTIFY_WINDOW_SEC) continue;
      const title = (a.side === 'UP' ? '緊盯轉強：' : '緊盯轉弱：') + a.name + '（' + a.code + '）';
      toast(title + '・' + a.desc + '（虛擬參考）');
      if (window.IntradaySignals.isHeavyEligible(a, a.industry || S.industryMap[a.code] || null) && !a.heavySuppress) heavyAlert(a);
      if ('Notification' in window && Notification.permission === 'granted') {
        try { new Notification(title, { body: a.desc + '・虛擬參考，非投資建議' }); } catch (e) {}
      }
    }
    updatePenguinBadge();
  }
  renderTightCard();
  return fresh;
}
let tightScanning = false;
let lastTightFullScan = 0;
async function scanTightWatch(withMinutes) {
  const codes = tightCodes();
  if (!codes.length || tightScanning || !window.TightWatch) return [];
  tightScanning = true;
  const freshAll = [];
  try {
    for (const code of codes) {
      const snap = await tightSnapshot(code, withMinutes);
      freshAll.push(...applyTightSnapshot(code, snap));
      if (withMinutes) await new Promise(r => setTimeout(r, 100));
    }
    if (withMinutes) lastTightFullScan = Date.now();
  } finally { tightScanning = false; }
  return freshAll;
}
// Cheap pass on the 30s quote-refresh cycle: score/verdict crossings and
// status from already-computed data + stored minutes (no fetches); the
// full minutes pass runs on scan cycles and at most every ~4 minutes here.
function evaluateTightCheap() {
  if (!tightCodes().length || tightScanning) return;
  if (Date.now() - lastTightFullScan > 240000) { scanTightWatch(true).catch(() => {}); return; }
  scanTightWatch(false).catch(() => {});
}
// Browser-tab title unread prefix (user 2026-12-21): （N）達達即時看盤 when
// unread reminders exist, so a background tab still shows the count. Mirrors
// the penguin tab badge exactly (same unseen source, same clear moment).
const BASE_TITLE = '達達即時看盤';
let faviconOrigHref = null;
const faviconCache = {};
function updateTitleBadge(unseen) {
document.title = unseen > 0 ? '（' + unseen + '）' + BASE_TITLE : BASE_TITLE;
const link = document.querySelector('link[rel="icon"]');
if (!link) return;
if (faviconOrigHref == null) faviconOrigHref = link.getAttribute('href');
if (!(unseen > 0)) { if (link.getAttribute('href') !== faviconOrigHref) link.setAttribute('href', faviconOrigHref); return; }
const label = unseen > 9 ? '9+' : String(unseen);
if (faviconCache[label]) { link.setAttribute('href', faviconCache[label]); return; }
try {
const img = new Image();
img.onload = () => {
try {
const cv = document.createElement('canvas'); cv.width = 64; cv.height = 64;
const g = cv.getContext('2d');
g.drawImage(img, 0, 0, 64, 64);
g.fillStyle = '#e53935';
g.beginPath(); g.arc(46, 18, 17, 0, Math.PI * 2); g.fill();
g.fillStyle = '#fff';
g.font = 'bold ' + (label.length > 1 ? 20 : 24) + 'px sans-serif';
g.textAlign = 'center'; g.textBaseline = 'middle';
g.fillText(label, 46, 19);
faviconCache[label] = cv.toDataURL('image/png');
link.setAttribute('href', faviconCache[label]);
} catch (e) { /* title prefix still works without favicon badge */ }
};
img.src = faviconOrigHref;
} catch (e) { /* title prefix still works without favicon badge */ }
}
// Per-notification acknowledgment (user 2026-12-21): each reminder has a
// 「我知道了」 button; badge + tab-title count = unacknowledged items.
// Ack state persists in localStorage by notification id (date+code+type+time).
function notifAcks() {
const a = LS.get('notif_acks', null);
if (!a || a.date !== D.todayIso() || !Array.isArray(a.ids)) return { date: D.todayIso(), ids: [] };
return a;
}
function sigNotifId(a) { return 'sig|' + D.todayIso() + '|' + a.code + '|' + a.side + '|' + a.type + '|' + a.time; }
function alertNotifId(a, fallbackDate) {
return 'alert|' + (a.dateIso || fallbackDate || D.todayIso()) + '|' + a.code + '|' + (a.pattern || a.kind || '') + '|' + (a.timeHhMm || a.time || '');
}
function isAcked(id) { return notifAcks().ids.includes(id); }
function sigAcked(a) { return !!a.seen || isAcked(sigNotifId(a)); }
// Buy signals with R:R < 1:1 are list-only （風報比低）: shown dimmed but
// excluded from badge/title counts and never toasted (mergeSignals gates
// the toast; this helper gates the counts, incl. legacy records).
function sigLowRR(a) {
return window.IntradaySignals ? window.IntradaySignals.notificationLevel(a) === 'lowRR'
: (a.side === 'BUY' && a.rr != null && a.rr < 1);
}
function sigCountsUnread(a) { return !sigAcked(a) && !a.rangeBound && !a.replay && a.countsUnread !== false && !sigLowRR(a); }
function tightNotifId(a) { return 'tight|' + D.todayIso() + '|' + a.code + '|' + a.side + '|' + a.kind + '|' + a.type + '|' + a.time; }
function tightAcked(a) { return !!a.seen || isAcked(tightNotifId(a)); }
function ackNotif(id) {
if (!id) return;
const a = notifAcks();
if (!a.ids.includes(id)) { a.ids.push(id); LS.set('notif_acks', a); }
updatePenguinBadge();
}
function ackAllNotifs() {
const set = new Set(notifAcks().ids);
signalAlertsState().list.forEach(a => set.add(sigNotifId(a)));
// Heavy list is mostly feed records not in the local list — ack those
// too, else 加重「全部知道了」appears to do nothing (user 2026-12-29).
try { heavyAlerts().forEach(a => set.add(sigNotifId(a))); } catch (e) {}
const alerts = LS.get('alerts', { date: D.todayIso(), list: [] });
(alerts.list || []).forEach(a => set.add(alertNotifId(a, alerts.date)));
(S.alertsToday || []).forEach(a => set.add(alertNotifId(a)));
tightState().events.forEach(a => set.add(tightNotifId(a)));
LS.set('notif_acks', { date: D.todayIso(), ids: [...set] });
updatePenguinBadge();
renderAlerts();
renderSignalAlerts();
renderTightCard();
}
function unackedNotifCount() {
const st = signalAlertsState();
let n = st.list.filter(a => sigCountsUnread(a)).length;
const alerts = LS.get('alerts', { date: D.todayIso(), list: [] });
if (alerts.date === sessionIso()) n += (alerts.list || []).filter(a => !isAcked(alertNotifId(a, alerts.date))).length;
n += tightState().events.filter(a => !tightAcked(a)).length;
return n;
}
function ackBtnHtml(id, acked) {
return acked ? '<span class="ack-done">已確認</span>'
: '<button class="ack-btn" data-ack-btn="' + esc(id) + '">我知道了</button>';
}
if (!window.__ackDelegated) {
window.__ackDelegated = true;
document.addEventListener('click', e => {
const b = e.target.closest('[data-ack-btn]');
if (b) { e.stopPropagation(); ackNotif(b.getAttribute('data-ack-btn')); renderAlerts(); renderSignalAlerts(); renderTightCard(); return; }
const mb = e.target.closest('[data-notif-more]');
if (mb) { const k = mb.getAttribute('data-notif-more'); notifListExpanded[k] = !notifListExpanded[k]; if (k === 'sig') renderSignalAlerts(); else if (k === 'tight') renderTightCard(); else renderAlerts(); return; }
if (e.target.closest('.ack-all-btn')) ackAllNotifs();
});
}
function updatePenguinBadge() {
const unseen = unackedNotifCount();
try { renderHeavyAlerts(); } catch (e) {}
updateTitleBadge(unseen);
let heavyUnacked = 0;
try { heavyUnacked = heavyAlerts().filter(a => !a.heavySuppress && !a.replay && !sigAcked(a)).length; } catch (e) {}
document.querySelectorAll('.ack-all-btn').forEach(b => { b.style.display = (unseen > 0 || heavyUnacked > 0) ? '' : 'none'; });
const tab = document.querySelector('.tab-penguin');
if (!tab) return;
let badge = tab.querySelector('.tab-badge');
if (unseen > 0) {
if (!badge) { badge = document.createElement('span'); badge.className = 'tab-badge'; tab.appendChild(badge); }
badge.textContent = unseen > 9 ? '9+' : String(unseen);
} else if (badge) badge.remove();
}
window.__titleBadgeRefresh = updatePenguinBadge; // test/debug hook
window.__ackNotif = ackNotif;
window.__ackAllNotifs = ackAllNotifs;
window.__unackedNotifCount = unackedNotifCount;
window.__tightToggle = toggleTight;
window.__tightCodes = tightCodes;
window.__tightState = tightState;
window.__tightEvaluate = (code, snap) => {
  if (!tightCodes().map(c => String(c).toUpperCase()).includes(String(code).toUpperCase())) return [];
  return applyTightSnapshot(code, Object.assign({ code, price: null, prevClose: null, score: null, pattern: '', ma10Price: null, signals: [], bars5: [] }, snap));
};
window.__tightScan = scanTightWatch;
async function buildCandidates(allowClose) {
// Daily candidates from pool Top200 using cached bars + live quotes.
// Tiered: quotes come from the batched refresh; bars are cache-first via
// ensureComputed; minutes are fetched later only for prefilter passers
// (attachMinutesFor). Yield periodically so the wider pool never janks.
const candidates = {};
const list = [];
let n = 0;
for (const p of S.pool) {
n++;
if (n % 8 === 0) await dtYield();
const q = quoteOf(p.code);
if (!q) continue;
const price = allowClose ? (q.livePrice ?? q.price) : q.livePrice;
if (price == null) continue;
const c = await ensureComputed(p.code, p.ex);
if (!c ||!c.bars.length) continue;
const sec = S.sectorInfo.get(p.code);
const cand = window.PaperCandidate.fromBars(p.code, p.name, price, c.bars, q,
sec? { industry: sec.industry, isTech: sec.isTech}: null, c.chips, c.series);
if (cand) { cand.industry = S.industryMap[p.code] || null; candidates[p.code] = cand; list.push(cand);}
}
return { candidates, list};
}
async function attachMinutesFor(cands, alertSlotMin) {
// Fetch minutes only for daily-qualified / alert-prefiltered stocks (paced).
// alertSlotMin (v1.5.6.50): alert scans cut minutes at the slot minute
// and use the early trigger variant before 09:30.
const E = window.PaperEngine, A = window.PositionAlerts;
const targets = cands.filter(c => E.dailyQualifies(c) || E.qualityDailyQualifies(c) || A.dailyPrefilter(c) ||
(S.paper && S.paper.holdings.some(h => h.code === c.code)));
const now = D.nowSec();
const scanEpoch = alertSlotMin != null
? window.PaperIntraday.sessionStartEpoch(now) + (alertSlotMin - 540) * 60
: now;
for (const c of targets) {
const ex = metaOf(c.code).ex;
const mins = await D.fetchTwMinutes(c.code, ex, c.prevClose);
const signal = alertSlotMin != null
? window.PaperIntraday.computeAlert(mins? mins.points: [], c.price, scanEpoch)
: window.PaperIntraday.compute(mins? mins.points: [], c.price, scanEpoch);
const updated = window.PaperCandidate.attachIntraday(c, signal);
Object.assign(c, updated);
await new Promise(r => setTimeout(r, 120));
}
return targets.length;
}
async function runScan(slotMin) {
const today = D.todayIso();
const slotLabel = window.PaperScan.slotLabel(slotMin);
const log = scanLog();
if (!log[today]) log[today] = {};
if (log[today][slotLabel]) return;
log[today][slotLabel] = 'running';
saveScanLog(log);
try {
const scanT0 = Date.now();
await refreshQuotes();
const { candidates, list} = await buildCandidates();
await attachMinutesFor(list);
const scanMs = Date.now() - scanT0;
const E = window.PaperEngine;
const actions = E.decide(S.paper, candidates, today, true);
const timeHhMm = TT.hms(D.nowSec()).slice(0, 5);
if (actions.length) {
const scores = {};
for (const c of list) scores[c.code] = c.score;
S.paper = E.applyActions(S.paper, actions, today, timeHhMm, scores);
savePaper();
for (const a of actions) {
toast('🐧 企鵝' + (a.side === 'BUY'? '買進': '賣出') + ' ' + a.name + ' ' + (a.shares / 1000) + ' 張 @ ' + Fmt.price(a.price) + '（虛擬）');
}
}
// 卡位提醒 on the same candidates (toggle off = no alerts, APK parity)
const heldCodes = new Set(S.paper.holdings.map(h => h.code));
if (LS.get('alert_notify', true) === false) {
let sigFresh2 = [];
try { sigFresh2 = await scanIntradaySignals(candidates); } catch (e) { /* optional */ }
try { await scanTightWatch(true); } catch (e) { /* tight-watch optional */ }
const buys2 = actions.filter(a => a.side === 'BUY').length;
log[today][slotLabel] = { st: 'done', at: timeHhMm, scanned: list.length, scanMs,
summary: '買 ' + buys2 + '・賣 ' + (actions.length - buys2) + '・卡位提醒 0（已關閉）・盤中訊號 ' + sigFresh2.length };
saveScanLog(log);
if (!$('view-penguin').classList.contains('hidden')) renderPenguin();
return;
}
const exOf = {};
for (const p of S.pool) exOf[p.code] = p.ex;
const [todayAlerts, fresh] = window.PositionAlerts.evaluate(list, S.alertsToday, heldCodes, today, slotLabel, timeHhMm, exOf);
S.alertsToday = todayAlerts;
LS.set('alerts', { date: today, list: todayAlerts});
// v1.5.6.50: this penguin slot also counts as an executed alert scan (n/46).
const alog = alertLog();
if (!alog[today]) alog[today] = {};
alog[today][slotLabel] = { st: 'done', at: timeHhMm, scanned: list.length, alerts: fresh.length, scanMs };
saveAlertLog(alog);
if (fresh.length && 'Notification' in window && Notification.permission === 'granted') {
for (const a of fresh) {
try { new Notification('卡位提醒：' + a.name + '（' + a.code + '）', { body: a.pattern + '・現價 ' + Fmt.price(a.priceSeen) +
(a.stopPrice != null ? '・止損 ' + Fmt.price(a.stopPrice) : '') + (a.targetPrice != null ? '・停利 ' + Fmt.price(a.targetPrice) : '') +
(a.rr != null ? '・風險報酬比 約 ' + a.rr.toFixed(1) + ':1' : '') + '・虛擬提醒，非投資建議'});} catch (e) {}
}
}
if (fresh.length) updatePenguinBadge();
// Intraday signal notifications （自選＋精選＋持股） on the same scan pass.
let sigFresh = [];
try { sigFresh = await scanIntradaySignals(candidates); } catch (e) { /* signals optional */ }
try { await scanTightWatch(true); } catch (e) { /* tight-watch optional */ }
const buys = actions.filter(a => a.side === 'BUY').length;
const sells = actions.length - buys;
log[today][slotLabel] = { st: 'done', at: timeHhMm, scanned: list.length, scanMs,
summary: '買 ' + buys + '・賣 ' + sells + '・卡位提醒 ' + fresh.length + '・盤中訊號 ' + sigFresh.length };
saveScanLog(log);
renderAlerts();
if (!$('view-penguin').classList.contains('hidden')) renderPenguin();
} catch (e) {
log[today][slotLabel] = { st: 'missed', reason: '網路/資料失敗' };
saveScanLog(log);
}
}
async function runAlertScan(slotMin) {
// 卡位提醒-only pass (v1.5.6.50): early slots 09:15/09:20/09:25, or a
// 09:30+ slot whose penguin scan already executed while alerts were
// off. Never trades; minutes cut at the slot minute.
const today = D.todayIso();
const slotLabel = window.AlertScan.slotLabel(slotMin);
const log = alertLog();
if (!log[today]) log[today] = {};
if (scanStatusOf(log[today][slotLabel]) === 'done') return;
log[today][slotLabel] = 'running';
saveAlertLog(log);
try {
const scanT0 = Date.now();
await refreshQuotes();
const { list} = await buildCandidates();
await attachMinutesFor(list, slotMin);
const scanMs = Date.now() - scanT0;
// Re-verify the slot window: a slow pass must not alert on a later slot.
if (window.AlertScan.currentSlot(taipeiNowMinutes()) !== slotMin) {
log[today][slotLabel] = { st: 'missed', reason: '逾時未完成' };
saveAlertLog(log);
return;
}
const heldCodes = new Set((S.paper ? S.paper.holdings : []).map(h => h.code));
const exOf = {};
for (const p of S.pool) exOf[p.code] = p.ex;
const timeHhMm = TT.hms(D.nowSec()).slice(0, 5);
const [todayAlerts, fresh] = window.PositionAlerts.evaluate(list, S.alertsToday, heldCodes, today, slotLabel, timeHhMm, exOf);
S.alertsToday = todayAlerts;
LS.set('alerts', { date: today, list: todayAlerts});
if (fresh.length && 'Notification' in window && Notification.permission === 'granted') {
for (const a of fresh) {
try { new Notification('卡位提醒：' + a.name + '（' + a.code + '）', { body: a.pattern + '・現價 ' + Fmt.price(a.priceSeen) +
(a.stopPrice != null ? '・止損 ' + Fmt.price(a.stopPrice) : '') + (a.targetPrice != null ? '・停利 ' + Fmt.price(a.targetPrice) : '') +
(a.rr != null ? '・風險報酬比 約 ' + a.rr.toFixed(1) + ':1' : '') + '・虛擬提醒，非投資建議'});} catch (e) {}
}
}
if (fresh.length) updatePenguinBadge();
log[today][slotLabel] = { st: 'done', at: timeHhMm, scanned: list.length, alerts: fresh.length, scanMs };
saveAlertLog(log);
try { await scanTightWatch(true); } catch (e) { /* tight-watch optional */ }
renderAlerts();
if (!$('view-penguin').classList.contains('hidden')) renderPenguin();
} catch (e) {
log[today][slotLabel] = { st: 'missed', reason: '網路/資料失敗' };
saveAlertLog(log);
}
}
function checkAlertScans() {
if (LS.get('alert_notify', true) === false) return;
markMissedAlertSlots();
const dow = D.dowMon1(D.todayIso());
if (dow >= 6) return;
const nowMin = taipeiNowMinutes();
const due = window.AlertScan.nextDue(nowMin, alertExecutedSet(), alertEpochMin());
if (!due) return;
if (due.slotMin >= window.AlertScan.FIRST_SHARED_SLOT) {
// 09:30+ slots ride the penguin scan; only run alert-only when the
// penguin scan already executed this slot.
const plog = (scanLog()[D.todayIso()]) || {};
if (scanStatusOf(plog[due.slot]) !== 'done') return;
}
runAlertScan(due.slotMin);
}
function checkScans() {
// Server sync: while the feed is fresh the server runs the scans;
// local penguin/alert scans pause so devices cannot diverge. Local
// scan logs stay untouched; on feed staleness local scans resume and
// mark their own missed slots honestly.
if (feedFresh()) return;
markMissedSlots();
checkAlertScans();
const dow = D.dowMon1(D.todayIso());
if (dow >= 6) return;
const nowMin = taipeiNowMinutes();
if (!window.PaperScan.inTradeWindow(nowMin)) return;
const today = D.todayIso();
const log = scanLog();
const todayLog = log[today] || {};
for (const slot of window.PaperScan.SLOTS_MIN) {
if (nowMin >= slot && nowMin <= window.PaperScan.slotDeadline(slot) &&!todayLog[window.PaperScan.slotLabel(slot)]) {
runScan(slot);
break;
}
}
}
async function maybeSettle() {
const E = window.PaperEngine;
const today = D.todayIso();
const dow = D.dowMon1(today) % 7 + 1; // PaperEngine expects Calendar SUN=1..SAT=7
const due = E.settlementDue(today, dow, taipeiNowMinutes(), S.paper.lastSettlementFriday);
if (!due) return;
// Boot already refreshed quotes moments ago; a second full refresh
// here (6 batches) only re-fetches the same prices. Skip when the
// last full refresh completed <30s ago (same rule as detail nav).
if (Date.now() - lastFullQuoteAt >= 30000) await refreshQuotes();
const report = E.settle(S.paper, due, paperPrices());
S.paper = E.applySettlement(S.paper, report);
savePaper();
}
async function penguinPreview() {
// 明日策略 preview (persisted, APK PaperPreview parity): decide without the
// intraday requirement on latest data; near-miss watchlist included. Not a trade.
const { candidates, list} = await buildCandidates(true);
const E = window.PaperEngine;
// Preview mirrors the SERVER penguin rule (user 2026-12-22 07:18
// 「企鵝一樣改成都是買科技股」): 預計買進 only 電子八大類, no
// 非科技股・高分例外. Local penguin scans keep the old lanes.
const actions = E.decide(S.paper, candidates, D.todayIso(), false, { techOnly8: true });
const basisDate = S.indexBars.length ? S.indexBars[S.indexBars.length - 1].date : D.todayIso();
const buys = actions.filter(a => a.side === 'BUY').map(a => {
const c = candidates[a.code] || {};
return { code: a.code, name: a.name, lots: a.shares / 1000, price: a.price,
estCost: Math.round(a.price * a.shares * 1.001425), reason: a.reason,
rrStop: c.ma10Price != null ? window.TickSize.floor(c.ma10Price) : null,
rrTarget: c.rrTargetPrice != null ? window.TickSize.floor(c.rrTargetPrice) : null,
rr: c.riskRewardRatio != null ? c.riskRewardRatio : null };
});
const sells = actions.filter(a => a.side === 'SELL').map(a => ({ code: a.code, name: a.name, lots: a.shares / 1000, price: a.price, reason: a.reason }));
const buyCodes = new Set(buys.map(b => b.code));
const watch = list.filter(c => !buyCodes.has(c.code) && c.score >= 50 && c.score <= 72 &&
(c.verdictPattern === '站回轉強（卡位）' || c.verdictPattern === '強勢啟動' || c.verdictPattern === '強勢續抱區'))
.slice(0, 8).map(c => ({ code: c.code, name: c.name, score: c.score,
note: c.riskRewardRatio != null && c.riskRewardRatio < 2 ? '風險報酬比 ' + c.riskRewardRatio.toFixed(1) + ':1 不足，等回檔至約 ' + Fmt.price(c.rrEntryPrice) + ' 卡位'
: (E.dailyQualifies(c) || E.qualityDailyQualifies(c)) ? '日線條件已備，等盤中站上均價線確認'
: '接近門檻，條件未齊（評分 ' + c.score + '）' }));
const preview = { basisDate, computedAt: Date.now(), buys, sells, watch, ruleVersion: 'tech8-v1' };
LS.set('paper_preview', preview);
return { actions, list, preview };
}
function previewHtml(preview) {
if (!preview) return '<div class="loading">以最新收盤資料試算明日可能的動作（預覽，不成交）。</div>';
const today = D.todayIso();
const tradedToday = new Set(S.paper.trades.filter(t => t.date === today).map(t => t.code + '|' + t.side));
let html = '<div class="note">基準日 ' + Fmt.dateSlash(preview.basisDate) + '・' + new Date(preview.computedAt).toLocaleTimeString('zh-TW', { hour12: false }) + ' 計算（預覽，不成交；伺服器企鵝只買科技股・電子八大類，實際進場還要等盤中站上均價線確認）</div>';
if (!preview.buys.length && !preview.sells.length) html += '<div class="loading">明日暫無符合條件的動作（卡位條件＋風險報酬比 2:1 都要過）。</div>';
for (const b of preview.buys) {
const done = tradedToday.has(b.code + '|BUY');
html += '<div class="trade-row"><div class="t-head"><span class="side-buy">預計買進</span><b>' + esc(b.name) + '（' + esc(b.code) + '）</b><span>' + b.lots + ' 張・估計成本 ' + Fmt.money(b.estCost) + '</span>' +
(done ? '<span class="amber">今日已執行</span>' : '') + '</div><div class="t-reason">' + esc(b.reason) +
(b.rrStop != null ? '<br>止損 ' + Fmt.price(b.rrStop) + '・停利 ' + Fmt.price(b.rrTarget) + '・風險報酬比 約 ' + (b.rr != null ? b.rr.toFixed(1) : '--') + ':1' : '') + '</div></div>';
}
for (const s of preview.sells) {
const done = tradedToday.has(s.code + '|SELL');
html += '<div class="trade-row"><div class="t-head"><span class="side-sell">預計賣出</span><b>' + esc(s.name) + '（' + esc(s.code) + '）</b><span>' + s.lots + ' 張</span>' +
(done ? '<span class="amber">今日已執行</span>' : '') + '</div><div class="t-reason">' + esc(s.reason) + '</div></div>';
}
if (preview.watch && preview.watch.length) {
html += '<div class="sig-head">接近門檻觀察名單</div>' + preview.watch.map(w =>
'<div class="trade-row"><div class="t-head"><b>' + esc(w.name) + '（' + esc(w.code) + '）</b><span>評分 ' + w.score + '</span></div><div class="t-reason">' + esc(w.note) + '</div></div>').join('');
}
const executedExtra = S.paper.trades.filter(t => t.date === today &&
!preview.buys.some(b => b.code === t.code) && !preview.sells.some(s => s.code === t.code));
if (executedExtra.length) {
html += '<div class="note">與今日執行差異：今日另有 ' + executedExtra.map(t => (t.side === 'BUY' ? '買進 ' : '賣出 ') + t.name).join('、') + '（盤中條件觸發，預覽未列）。</div>';
}
return html;
}
// Local penguin scan grid: THIS device's page-open scans only. The
// server's execution state lives in serverScanHtml() below — the two
// must never be conflated (2026-12-21: server pre-start slots rendered
// as 43×未執行 in this grid and read as "nothing ran").
function scanGridHtml() {
const today = D.todayIso();
const log = (scanLog()[today]) || {};
const nowMin = taipeiNowMinutes();
return '<div class="scan-grid">' + window.PaperScan.SLOTS_MIN.map(slot => {
const label = window.PaperScan.slotLabel(slot);
const entry = log[label];
const st = scanStatusOf(entry);
const cls = st === 'done'? 'done': st === 'missed'? 'missed': (nowMin >= slot && nowMin <= window.PaperScan.slotDeadline(slot))? 'now': '';
const mark = st === 'done'? '✓': st === 'missed'? '未執行': '';
const title = entry && typeof entry === 'object'
? (entry.summary ? '看過 ' + entry.scanned + ' 檔・' + entry.summary : (entry.reason || ''))
: '';
return '<span class="scan-cell ' + cls + '"' + (title ? ' title="' + esc(title) + '"' : '') + '>' + label + (mark? ' ' + mark: '') + '</span>';
}).join('') + '</div><div class="note">' + esc(nextScanText()) + '・掃描格可點按查看摘要（看過檔數/買賣/提醒）</div>';
}
// Server scan status block: the shared scanner runs on schedule whether
// or not any page is open. Shows 卡位 (46) + penguin (43) execution from
// the feed, with last/next scan times.
function serverGridCellsHtml(grid, pendingMark) {
return '<div class="scan-grid">' + grid.map(g => {
const cls = g.status === 'done'? 'done': g.status === 'missed'? 'missed': g.status === 'running'? 'now': 'pending';
const mark = g.status === 'done'? '✓': g.status === 'missed'? '未執行': g.status === 'running'? '執行中': pendingMark;
return '<span class="scan-cell ' + cls + '">' + esc(g.slot) + (mark? ' ' + mark: '') + '</span>';
}).join('') + '</div>';
}
function serverGridOf(kind) {
const ss = S.feed && S.feed.scanStatus;
if (!ss) return null;
const grid = kind === 'paper' ? (ss.paperGrid || (S.feed.penguin && S.feed.penguin.scanGrid)) : ss.alertGrid;
if (Array.isArray(grid) && grid.length) return grid;
// Older feed shape: build from slot maps.
const map = kind === 'paper' ? ss.paperSlots : ss.alertSlots;
if (!map) return null;
const scan = window.AlertScan; // server penguin grid = 09:15–13:30 52-slot grid (2026-12-24)
return scan.SLOTS_MIN.map(s => {
const label = scan.slotLabel(s);
const v = map[label];
return { slot: label, status: v === 'done'? 'done': v === 'missed'? 'missed': 'pending' };
});
}
function gridCounts(grid) {
let done = 0, missed = 0, pending = 0, lastDone = null, next = null;
for (const g of grid) {
if (g.status === 'done') { done++; lastDone = g.slot; }
else if (g.status === 'missed') missed++;
else { pending++; if (!next) next = g.slot; }
}
return { done, missed, pending, total: grid.length, lastDone, next };
}
function serverScanHtml() {
if (!feedDisplay() || !S.feed.scanStatus) {
return '<div class="card peng-r"><div class="card-head"><h2>伺服器掃描</h2></div>' +
'<div class="note"><b>伺服器資料未到・本機模式</b></div></div>';
}
const ss = S.feed.scanStatus;
const aGrid = serverGridOf('alert');
const pGrid = serverGridOf('paper');
const penguin = S.feed.penguin || {};
const pending = penguin.status === 'pending';
let html = '<div class="card peng-r"><div class="card-head"><h2>伺服器掃描（定時執行・不需開頁面）</h2></div>' +
'<div class="note">' + (feedPrevSession() ? '伺服器同步・' + feedDateLabel() + ' ' : '伺服器同步 ') + esc(S.feed.generatedAtHm || '') +
(ss.poolSize ? '・掃描池成交值前 ' + ss.poolSize : '') + (ss.error ? '・<span class="err">上次錯誤：' + esc(ss.error) + '</span>' : '') + '</div>';
if (aGrid) {
const a = gridCounts(aGrid);
html += '<div class="sig-head">卡位提醒掃描（09:15–' + (aGrid.length ? aGrid[aGrid.length - 1].slot : '13:30') + '・共 ' + a.total + ' 次）</div>' +
'<div class="note">已執行 ' + a.done + '/' + a.total + (a.missed ? '・未執行 ' + a.missed + ' 次' : '') +
'・上次執行 ' + (a.lastDone || '—') + '・下次 ' + (a.next || '次一交易日 09:15') + '</div>' +
serverGridCellsHtml(aGrid, '');
}
if (pending) {
// Pre-start slots are 待啟動 by definition — force pending even if an
// older feed still carries pre-start 'missed' marks.
const preGrid = (pGrid || window.AlertScan.SLOTS_MIN.map(s => ({ slot: window.AlertScan.slotLabel(s) })))
.map(g => ({ slot: g.slot, status: 'pending' }));
html += '<div class="sig-head">伺服器企鵝掃描（09:15–13:30・共 ' + preGrid.length + ' 次）</div>' +
'<div class="note"><b>伺服器企鵝 ' + esc(penguin.startDate || '') + ' 09:15 啟動</b>（待啟動）</div>' +
serverGridCellsHtml(preGrid, '待啟動');
} else if (pGrid) {
const p = gridCounts(pGrid);
html += '<div class="sig-head">伺服器企鵝掃描（09:15–' + (pGrid.length ? pGrid[pGrid.length - 1].slot : '13:30') + '・共 ' + p.total + ' 次）</div>' +
'<div class="note">已執行 ' + p.done + '/' + p.total + (p.missed ? '・未執行 ' + p.missed + ' 次' : '') +
'・上次執行 ' + (p.lastDone || '—') + '・下次 ' + (p.next || '次一交易日 09:15') + '</div>' +
serverGridCellsHtml(pGrid, '');
}
html += '</div>';
return html;
}
async function renderPenguin() {
const root = $('penguin-root');
loadPaper();
const E = window.PaperEngine;
// Server sync: while the feed is fresh and the server penguin is
// active, render the shared server ledger; otherwise the local one.
const serverActive = feedDisplay() && S.feed.penguin && S.feed.penguin.status === 'active';
const serverPending = feedDisplay() && S.feed.penguin && S.feed.penguin.status === 'pending';
const paper = serverActive ? { cash: S.feed.penguin.cash, holdings: S.feed.penguin.holdings,
  trades: S.feed.penguin.trades, weeklyReports: S.feed.penguin.weeklyReports || [],
  startedDate: S.feed.penguin.startedDate } : S.paper;
const prices = {};
if (serverActive) { for (const h of paper.holdings) prices[h.code] = h.price; }
else Object.assign(prices, paperPrices());
const assets = serverActive ? S.feed.penguin.assets : E.totalAssets(paper, prices);
const cumPct = (assets / E.START_CASH - 1) * 100;
const today = D.todayIso();
const tradesToday = serverActive ? (S.feed.penguin.tradesToday || 0) : E.tradesDoneToday(S.paper, today);
const buysToday = serverActive ? (S.feed.penguin.buysToday || 0) : null;
let html = '<div class="card"><div class="penguin-hero"><img src="assets/icon-192.png" alt="企鵝">' +
'<div><div class="muted">企鵝操盤・虛擬模擬（非投資建議）</div>' +
'<div class="assets-big">' + Fmt.money(assets) + '</div>' +
'<div class="' + chgClass(cumPct) + '">累計 ' + Fmt.pct1(cumPct) + '・手上現金還有 ' + Fmt.money(paper.cash) + '</div>' +
 '<div class="muted">起始資金 NT$1,500,000・' + (serverActive ? '今日買進 ' + buysToday + '/5・今日交易 ' + tradesToday : '今日已交易 ' + tradesToday + '/10') + '・持股 ' + paper.holdings.length + '/5</div>' +
(serverActive ? '<div class="muted">突破買版：買 加重突破買＋線型OK・零股約30萬/檔・賣 移動停利-2%／縮口賣／-5%／破十日線</div>' : '') +
'<div class="muted">' + (serverActive ? '伺服器企鵝（同步版）・' : serverPending ? '本機企鵝・伺服器企鵝 ' + S.feed.penguin.startDate + ' 09:15 啟動・' : '') + feedStatusText() + '</div></div></div>' +
'</div>';
// holdings
html += '<div class="card peng-l"><div class="card-head"><h2>目前持股</h2></div>';
if (!paper.holdings.length) html += '<div class="loading">' + (serverActive ? '目前空手，等加重突破買。' : '目前空手，企鵝在等卡位機會。') + '</div>';
for (const h of paper.holdings) {
const price = prices[h.code]?? h.avgCost;
const pnlPct = E.holdingPnlPct(h, price);
const pnl = (price - h.avgCost) * h.shares;
const sharesTxt = h.shares % 1000 === 0 ? (h.shares / 1000) + ' 張' : h.shares + ' 股';
html += '<div class="trade-row" data-hold="' + esc(h.code) + '"><div class="t-head"><b>' + esc(h.name) + '（' + esc(h.code) + '）</b>' +
(serverActive && h.legacyRule ? '<span class="amber">舊規則持股</span>' : '') +
'<span>' + sharesTxt + '</span><span class="' + chgClass(pnlPct) + '">' + Fmt.pct1(pnlPct) + '（' + Fmt.money(pnl) + '）</span></div>' +
'<div class="t-reason">成本 ' + Fmt.price(h.avgCost) + '・現價 ' + Fmt.price(price) + '・進場日 ' + Fmt.dateSlash(h.entryDate) + '・進場評分 ' + h.entryScore + '<span id="hold-score-' + esc(h.code) + '"></span></div>' +
(serverActive ? '<div class="t-reason amber">' + (h.trailingLevel != null
  ? '移動停利 ' + Fmt.price(h.trailingLevel) + '（高點 ' + Fmt.price(h.postEntryHigh) + '・距現價 ' + Fmt.pct1(h.trailDistPct) + '）' + (h.legacyRule ? '・舊持股高點啟用後起算' : '')
  : '移動停利：高點追蹤中') + '・硬停損 ' + Fmt.price(h.avgCost * 0.95) + '</div>' : '') +
'<div class="t-reason amber" id="hold-ref-' + esc(h.code) + '">止損/停利參考計算中…</div></div>';
}
html += '</div>';
// 每日精選 + 卡位提醒 sections removed from penguin page (user
// 2026-12-25); engines/badge/notifications unchanged.
html += '<div class="card peng-r heavy-card" id="heavy-alerts-card"><div class="card-head"><h2>🔔 加重提醒・攻擊量突破（虛擬）</h2><span class="card-head-right"><button class="mini-btn" id="heavy-more-btn" style="display:none">更多</button><button class="mini-btn ack-all-btn">全部知道了</button></span></div><div id="heavy-alerts-box"></div>' +
'<div class="note">開口多＋攻擊量突破（一次即可）＋預估量≥昨日0.9倍（量縮逾10%不推，30分鐘內追上補推；ETF／金融股不推）才加重推播・虛擬提醒・非投資建議</div></div>';
html += '<div class="card peng-r"><div class="card-head"><h2>盤中訊號通知・僅科技股（電子八大類）（虛擬）</h2><button class="mini-btn ack-all-btn">全部知道了</button>' +
'<button class="mini-btn" id="signal-toggle">通知：' + (signalNotifyOn() ? '開' : '關') + '</button></div><div id="signal-alerts-box"></div>' +
'<div class="note">虛擬提醒・非投資建議</div></div>';
// 緊盯通知 moved back to the watch page's right-hand column
// (original layout, user 2026-12-29); penguin page keeps 加重/盤中訊號.
// scans: server execution status first (shared, scheduled), then the
// local penguin's page-open grid, clearly labeled as local-only.
html += serverScanHtml();
const localGridCard = '<div class="card-head"><h2>本機企鵝掃描（09:30–13:00・頁面開啟才執行）</h2></div>' + scanGridHtml() +
(feedFresh() ? '<div class="note">伺服器同步中，本機掃描暫停。</div>' : '')
if (serverActive) {
html += '<div class="card peng-r"><details class="local-penguin-old"><summary>本機企鵝（舊）掃描紀錄</summary>' + localGridCard +
'</details></div>';
} else {
html += '<div class="card peng-r">' + localGridCard + '</div>';
}
// preview (local penguin only; server breakout penguin waits for
// intraday heavy breakout signals — no 明日策略 preview)
if (serverActive) {
html += '<div class="card peng-l"><div class="card-head"><h2>盤中盯盤</h2></div>' +
'<div class="note">只等加重突破買（科技股・量縮≤10%）＋線型OK才買・抱過夜・移動停利/縮口賣出場</div></div>';
} else {
html += '<div class="card peng-l"><div class="card-head"><h2>明日策略預覽</h2><button class="mini-btn" id="btn-preview">計算預覽</button></div><div id="preview-box"><div class="loading">以最新收盤資料試算明日可能的動作（預覽，不成交）。</div></div></div>';
}
// trades
html += '<div class="card peng-l"><div class="card-head"><h2>交易紀錄</h2><button class="mini-btn" id="btn-paper-share">分享戰績</button></div>';
const trades = paper.trades.slice().reverse().slice(0, 30);
if (!trades.length) html += '<div class="loading">尚無交易紀錄。</div>';
for (const t of trades) {
html += '<div class="trade-row"><div class="t-head"><span class="' + (t.side === 'BUY'? 'side-buy': 'side-sell') + '">' + (t.side === 'BUY'? '買進': '賣出') + '</span>' +
'<b>' + esc(t.name) + '（' + esc(t.code) + '）</b><span>' + (t.shares % 1000 === 0 ? (t.shares / 1000) + ' 張' : t.shares + ' 股') + ' @ ' + Fmt.price(t.price) + '</span>' +
(t.pnl!= null? '<span class="' + chgClass(t.pnl) + '">' + Fmt.money(t.pnl) + '</span>': '') + '</div>' +
'<div class="t-reason">' + Fmt.dateSlash(t.date) + ' ' + esc(t.time) + '・手續費 ' + Fmt.int(t.fee) + (t.tax? '・證交稅 ' + Fmt.int(t.tax): '') +
((t.rule === 'breakout-v1' || t.exitKind) && t.reason ? '・' + esc(t.reason) : '') + '</div></div>';
}
html += '</div>';
// weekly reports
if (paper.weeklyReports.length) {
html += '<div class="card peng-l"><div class="card-head"><h2>每週結算</h2></div>';
for (const r of paper.weeklyReports.slice().reverse()) {
html += '<div class="trade-row"><div class="t-head"><b>' + Fmt.dateSlash(r.fridayDate) + ' 結算</b>' +
'<span class="' + chgClass(r.weekPnlPct) + '">本週 ' + Fmt.pct1(r.weekPnlPct) + '</span>' +
'<span class="' + chgClass(r.cumPnlPct) + '">累計 ' + Fmt.pct1(r.cumPnlPct) + '</span></div>' +
'<div class="t-reason">總資產 ' + Fmt.money(r.totalAssets) + '・交易 ' + r.tradeCount + ' 筆' +
(r.winRatePct!= null? '・勝率 ' + r.winRatePct.toFixed(0) + '%': '') +
'<br>最佳：' + esc(r.bestLabel) + '・最差：' + esc(r.worstLabel) + '</div></div>';
}
html += '</div>';
}
if (!serverActive) {
html += '<div class="card peng-r"><div class="card-head"><h2>帳戶管理</h2></div>' +
'<button class="mini-btn" id="btn-paper-reset">重置虛擬帳戶（回到 NT$1,500,000）</button>' +
'<div class="note">虛擬模擬・非投資建議</div></div>';
}
root.innerHTML = html;
const holdCtx = paper.holdings.map(h => ({ code: h.code, name: h.name, ex: metaOf(h.code).ex }));
root.querySelectorAll('[data-hold]').forEach(el => {
el.addEventListener('click', () => openDetail(el.getAttribute('data-hold'), metaOf(el.getAttribute('data-hold')).ex, holdCtx));
});
// Fill stop/take references + current score per holding (APK holding cards).
for (const h of paper.holdings) {
ensureComputed(h.code, metaOf(h.code).ex).then(c => {
const refEl = $('hold-ref-' + h.code);
const scoreEl = $('hold-score-' + h.code);
if (!c) { if (refEl) refEl.textContent = '止損/停利參考：資料不足'; return; }
const price = prices[h.code] ?? h.avgCost;
const ma10 = c.ind && c.ind.ma10 ? c.ind.ma10[c.ind.ma10.length - 1] : null;
const advice = c.verdict && c.verdict.priceAdvice ? c.verdict.priceAdvice : null;
if (scoreEl) scoreEl.textContent = '・現評分 ' + c.score.total;
if (refEl) {
refEl.innerHTML = serverActive
? '十日線 ' + (ma10 != null ? Fmt.price(ma10) : '--') + '（跌破出場）'
: '止損 ' + (ma10 != null ? Fmt.price(ma10) + '（十日線）' : '--') +
'・硬停損 ' + Fmt.price(h.avgCost * 0.94) +
'・停利 ' + (advice && advice.targetPrice != null ? Fmt.price(advice.targetPrice) + '（' + esc(advice.targetKind || '前高') + '）' : '--');
}
}).catch(() => { const r = $('hold-ref-' + h.code); if (r) r.textContent = '止損/停利參考：暫時無法計算'; });
}
renderAlerts();
renderSignalAlerts();
renderTightCard();
renderPicks();
const at = $('alert-toggle');
if (at) at.addEventListener('click', () => {
const on = LS.get('alert_notify', true) !== false;
LS.set('alert_notify', !on);
if (!on) LS.set('alert_enabled_since', { date: D.todayIso(), min: taipeiNowMinutes() });
at.textContent = '提醒：' + (!on ? '開' : '關');
toast(!on ? '卡位提醒已開啟' : '卡位提醒已關閉');
});
const stg = $('signal-toggle');
if (stg) stg.addEventListener('click', () => {
LS.set('signal_notify', !signalNotifyOn());
stg.textContent = '通知：' + (signalNotifyOn() ? '開' : '關');
toast(signalNotifyOn() ? '盤中訊號通知已開啟' : '盤中訊號通知已關閉');
});
// Per-item ack replaces bulk mark-seen: opening this page no longer clears
// unread; each notification is acked via its 「我知道了」 button (or 全部知道了）.
updatePenguinBadge();
const savedPreviewRaw = LS.get('paper_preview', null);
// Pre-tech8 previews (ruleVersion missing) may list 非科技股・高分例外
// buys （興富發/中鋼 2026-12-22) — never render them; force recompute.
const savedPreview = (savedPreviewRaw && savedPreviewRaw.ruleVersion === 'tech8-v1') ? savedPreviewRaw : null;
if (savedPreview && $('preview-box')) $('preview-box').innerHTML = previewHtml(savedPreview);
const expectedPreviewBasis = (S.indexBars && S.indexBars.length ? S.indexBars[S.indexBars.length - 1].date : D.expectedLastBarDate());
if ($('preview-box') && (!savedPreview || !savedPreview.basisDate || savedPreview.basisDate < expectedPreviewBasis)) {
  const pbox = $('preview-box');
  if (pbox) {
    pbox.innerHTML = (savedPreview ? previewHtml(savedPreview) : '') + '<div class="loading">自動重算明日策略（只買科技股）…</div>';
    penguinPreview().then(({ preview }) => {
      const liveBox = $('preview-box');
      if (liveBox) liveBox.innerHTML = previewHtml(preview);
    }).catch(e => {
      const liveBox = $('preview-box');
      if (liveBox) liveBox.innerHTML = (savedPreview ? previewHtml(savedPreview) : '') + '<div class="err">自動重算失敗：' + esc(e.message) + '</div>';
    });
  }
}
if ($('btn-preview')) $('btn-preview').addEventListener('click', async () => {
const box = $('preview-box');
box.innerHTML = '<div class="loading">計算中（掃描成交值前150日線條件）…</div>';
try {
const { preview } = await penguinPreview();
box.innerHTML = previewHtml(preview);
} catch (e) { box.innerHTML = '<div class="err">預覽計算失敗：' + esc(e.message) + '</div>';}
});
$('btn-paper-share').addEventListener('click', async () => {
const assets2 = serverActive ? assets : E.totalAssets(S.paper, paperPrices());
const pct = (assets2 / E.START_CASH - 1) * 100;
const lines = [
{ text: '總資產 ' + Fmt.money(assets2) + '（累計 ' + Fmt.pct1(pct) + '）', cls: pct >= 0 ? 'up' : 'down' },
{ text: '現金 ' + Fmt.money(paper.cash) + '・持股 ' + paper.holdings.length + '/5', cls: 'normal' },
{ text: '目前持股', cls: 'head' }
];
if (!paper.holdings.length) lines.push({ text: '空手，等待卡位機會', cls: 'normal' });
for (const h of paper.holdings) {
const price = prices[h.code] ?? h.avgCost;
lines.push({ text: h.name + '（' + h.code + '）' + (h.shares / 1000) + ' 張・' + Fmt.pct1(E.holdingPnlPct(h, price)), cls: E.holdingPnlPct(h, price) >= 0 ? 'up' : 'down' });
}
lines.push({ text: '最近交易', cls: 'head' });
for (const t of paper.trades.slice().reverse().slice(0, 5)) {
lines.push({ text: Fmt.mmdd(t.date) + ' ' + (t.side === 'BUY' ? '買進' : '賣出') + ' ' + t.name + ' ' + (t.shares / 1000) + ' 張 @ ' + Fmt.price(t.price), cls: t.side === 'BUY' ? 'up' : 'down' });
}
if (serverActive) {
lines.push({ text: '下單條件：加重突破買＋線型OK・零股約30萬/檔', cls: 'normal' });
lines.push({ text: '出場：移動停利-2%／縮口賣／-5%硬停損／跌破十日線', cls: 'normal' });
} else {
lines.push({ text: '下單條件：卡位（評分54–67）＋風險報酬比≥2:1＋站上均價線', cls: 'normal' });
lines.push({ text: '出場：跌破十日線／−6%硬停損／漲多量縮獲利了結', cls: 'normal' });
}
shareCardImage('企鵝操盤戰績（虛擬）', '起始資金 NT$1,500,000・頁面開啟時才掃描', lines, '虛擬模擬・非投資建議・達達即時看盤網頁版');
});
const resetBtn = $('btn-paper-reset');
if (resetBtn) resetBtn.addEventListener('click', () => {
if (confirm('確定要重置虛擬帳戶？持股與交易紀錄會清除，回到 NT$1,500,000。')) {
S.paper = freshPaper();
savePaper();
LS.set('paper_scans', {});
LS.set('alert_scans', {});
renderPenguin();
toast('虛擬帳戶已重置');
}
});
}

// ---------- after-hours ----------
function instiRankHtml(rows, key, title) {
const sorted = rows.slice().sort((a, b) => b[key] - a[key]);
const buys = sorted.filter(r => r[key] > 0).slice(0, 10);
const sells = sorted.filter(r => r[key] < 0).sort((a, b) => a[key] - b[key]).slice(0, 10);
const col = (list, label, cls) => '<div><h3 class="' + cls + '">' + label + '</h3>' +
list.map(r => '<div class="rank-row" data-code="' + esc(r.code) + '"><span class="r-name">' + esc(r.name) + '</span><span class="r-sub">' + esc(r.code) + '</span><span class="r-val ' + cls + '">' + Fmt.signedInt(r[key]) + ' 張</span></div>').join('') + '</div>';
return '<div class="card-head"><h2>' + esc(title) + '</h2></div><div class="two-col">' + col(buys, '買超 Top 10', 'up') + col(sells, '賣超 Top 10', 'down') + '</div>';
}
// After-hours cache with publish-time validity （盤後固定資料）: a section is
// refetched only when a newer publish boundary has passed for it.
const AFTER_PUBLISH = { trust: 14 * 60 + 50, bfi: 15 * 60, bfiSeries: 15 * 60, insti: 15 * 60, margin: 21 * 60, marginSeries: 21 * 60 };
function afterExpectedDate(publishMin) {
let d = D.todayIso();
if (D.dowMon1(d) <= 5 && taipeiNowMinutes() < publishMin) d = D.addDaysIso(d, -1);
while (D.dowMon1(d) >= 6) d = D.addDaysIso(d, -1);
return d;
}
function afterSectionDate(key, val) {
if (!val) return null;
if (Array.isArray(val)) return val.length ? val[val.length - 1].date : null;
return val.date || null;
}
function streakOf(values) {
// values: chronological numbers; returns {dir: 1|-1|0, n} consecutive same-sign run at the end.
let dir = 0, n = 0;
for (let i = values.length - 1; i >= 0; i--) {
const s = values[i] > 0 ? 1 : values[i] < 0 ? -1 : 0;
if (!s) break;
if (!dir) { dir = s; n = 1; }
else if (s === dir) n++;
else break;
}
return { dir, n };
}
function streakChip(values, buyWord, sellWord) {
const s = streakOf(values);
if (!s.dir || s.n < 2) return '';
return '<span class="streak-chip ' + (s.dir > 0 ? 'up' : 'down') + '">' + (s.dir > 0 ? buyWord : sellWord) + s.n + '天</span>';
}
function miniBars(values, labels) {
const max = Math.max(...values.map(v => Math.abs(v)), 1);
return '<div class="mini-bars">' + values.map((v, i) =>
'<div class="mb-col"><div class="mb-bar ' + chgClass(v) + '" style="height:' + Math.max(4, Math.abs(v) / max * 44) + 'px"></div><div class="mb-label">' + esc(labels[i] || '') + '</div></div>').join('') + '</div>';
}
async function loadAfterData() {
const cache = LS.get('after_cache_v1', null);
const data = cache && cache.data ? cache.data : {};
if ('futures' in data) { delete data.futures; LS.set('after_cache_v1', { savedAt: Date.now(), data }); }
const fetchers = { bfi: () => D.fetchLatestBfi82u(), bfiSeries: () => D.fetchBfiSeries(15), insti: () => D.fetchLatestInstiDay(), trust: () => D.fetchLatestTrust(),
margin: () => D.fetchMarginSnapshot(), marginSeries: () => D.fetchMarginSeries() };
const stale = Object.keys(fetchers).filter(k => {
const sd = afterSectionDate(k, data[k]);
return !sd || sd < afterExpectedDate(AFTER_PUBLISH[k]);
});
if (stale.length) {
await Promise.all(stale.map(async k => {
try { const v = await withTimeout(fetchers[k](), 10000); if (v) data[k] = v; } catch (e) { /* keep cache */ }
}));
LS.set('after_cache_v1', { savedAt: Date.now(), data });
}
return data;
}
async function renderAfter() {
const root = $('after-root');
const cache = LS.get('after_cache_v1', null);
if (cache && cache.data && Object.keys(cache.data).length) renderAfterHtml(cache.data, true);
else root.innerHTML = '<div class="card"><div class="loading">盤後資料載入中…</div></div>';
const data = await loadAfterData();
renderAfterHtml(data, false);
}
function renderAfterHtml(data, fromCache) {
const root = $('after-root');
const { bfi, bfiSeries, insti, trust } = data;
const margin = data.margin || { market: null, stocks: [], date: null };
const marginSeries = data.marginSeries || [];
let html = fromCache ? '<div class="note">盤後固定資料（快取）・背景更新中…</div>' : '';
const shareBtn = kind => '<button class="mini-btn" data-share-after="' + kind + '">分享</button>';
// ---- 三大法人買賣金額 (BFI82U series: summary + streaks + 5-day bars) ----
html += '<div class="card"><div class="card-head"><h2>三大法人買賣金額（上市）</h2><span class="muted">' + (bfi ? '資料日 ' + Fmt.dateSlash(bfi.date) : '資料未取得') + '</span>' + shareBtn('bfi') + '</div>';
if (bfi) {
const series = (bfiSeries && bfiSeries.length) ? bfiSeries : [bfi];
const fStreak = streakOf(series.map(x => x.foreign));
const tStreak = streakOf(series.map(x => x.trust));
const summary = '外資' + (bfi.foreign > 0 ? '買超 ' : bfi.foreign < 0 ? '賣超 ' : '持平 ') + Fmt.money(Math.abs(bfi.foreign)) +
(fStreak.n >= 2 ? '（連' + (fStreak.dir > 0 ? '買' : '賣') + fStreak.n + '天）' : '') +
'、投信' + (bfi.trust > 0 ? '買超 ' : bfi.trust < 0 ? '賣超 ' : '持平 ') + Fmt.money(Math.abs(bfi.trust)) +
(tStreak.n >= 2 ? '（連' + (tStreak.dir > 0 ? '買' : '賣') + tStreak.n + '天）' : '') +
'，合計' + (bfi.total >= 0 ? '買超 ' : '賣超 ') + Fmt.money(Math.abs(bfi.total)) + '。';
html += '<div class="summary-line">' + esc(summary) + '</div>';
const row = (name, v, key) => '<tr><td class="insti-name">' + name + ' ' + streakChip(series.map(x => x[key]), '連買', '連賣') + '</td>' +
'<td class="' + chgClass(v) + '">' + (v > 0 ? '買超 ' : v < 0 ? '賣超 ' : '') + Fmt.money(Math.abs(v)) + '</td>' +
'<td class="' + chgClass(v) + '">' + (v > 0 ? '▲' : v < 0 ? '▼' : '') + '</td></tr>';
html += '<table class="kv-table">' + row('外資及陸資', bfi.foreign, 'foreign') + row('投信', bfi.trust, 'trust') +
row('自營商（自行買賣）', bfi.self, 'self') + row('自營商（避險）', bfi.hedge, 'hedge') + row('合計', bfi.total, 'total') + '</table>';
if (series.length >= 3) {
const last5 = series.slice(-5);
html += '<div class="note">外資近 5 日買賣金額</div>' + miniBars(last5.map(x => x.foreign), last5.map(x => Fmt.mmdd(x.date)));
html += '<div class="note">投信近 5 日買賣金額</div>' + miniBars(last5.map(x => x.trust), last5.map(x => Fmt.mmdd(x.date)));
}
html += '<div class="note">來源：證交所 BFI82U</div>';
} else html += '<div class="err">法人金額資料暫時抓不到，稍後再試。</div>';
html += '</div>';
// ---- 融資融券 ----
html += '<div class="card"><div class="card-head"><h2>融資融券（上市）</h2><span class="muted">' + (margin.date ? '資料日 ' + Fmt.dateSlash(margin.date) : '') + '</span>' + shareBtn('margin') + '</div>';
if (margin.market) {
const m = margin.market;
const dAmt = m.marginAmountKToday - m.marginAmountKPrev;
html += '<div class="summary-line">融資餘額 ' + Fmt.money(m.marginAmountKToday * 1000) + '（' + (dAmt >= 0 ? '增加 ' : '減少 ') + Fmt.money(Math.abs(dAmt) * 1000) + '），' +
(dAmt > 0 ? '散戶融資偏積極；融資大增而指數不漲時要留意追高風險。' : '融資退場，籌碼相對乾淨。') + '</div>';
html += '<table class="kv-table">' +
'<tr><td>融資餘額</td><td>' + Fmt.lots(m.marginLotsToday) + '</td><td class="' + chgClass(m.marginLotsToday - m.marginLotsPrev) + '">' + Fmt.signedInt(m.marginLotsToday - m.marginLotsPrev) + ' 張</td></tr>' +
'<tr><td>融資金額</td><td>' + Fmt.money(m.marginAmountKToday * 1000) + '</td><td class="' + chgClass(dAmt) + '">' + Fmt.money(dAmt * 1000) + '</td></tr>' +
'<tr><td>融券餘額</td><td>' + Fmt.lots(m.shortLotsToday) + '</td><td class="' + chgClass(m.shortLotsToday - m.shortLotsPrev) + '">' + Fmt.signedInt(m.shortLotsToday - m.shortLotsPrev) + ' 張</td></tr></table>';
if (marginSeries.length >= 3) {
const last5 = marginSeries.slice(-5);
html += '<div class="note">近 5 日融資餘額（億元）</div>' + miniBars(last5.map(x => x.marginAmountKToday * 1000 / 1e8), last5.map(x => Fmt.mmdd(x.date)));
}
}
if (margin.stocks.length) {
const inc = margin.stocks.map(s => Object.assign({ d: s.marginToday - s.marginPrev }, s)).sort((a, b) => b.d - a.d).slice(0, 10);
const dec = margin.stocks.map(s => Object.assign({ d: s.marginToday - s.marginPrev }, s)).sort((a, b) => a.d - b.d).slice(0, 10);
const colM = (list, label, cls) => '<div><h3>' + label + '</h3>' + list.map(r =>
'<div class="rank-row" data-code="' + esc(r.code) + '"><span class="r-name">' + esc(r.name) + '</span><span class="r-sub">' + esc(r.code) + '・餘額 ' + Fmt.lots(r.marginToday) + (r.usagePct != null ? '・使用率 ' + r.usagePct.toFixed(1) + '%' : '') + '</span><span class="r-val ' + cls + '">' + Fmt.signedInt(r.d) + ' 張</span></div>').join('') + '</div>';
html += '<div class="two-col">' + colM(inc, '融資增加 Top 10', 'up') + colM(dec, '融資減少 Top 10', 'down') + '</div>';
const watchMargin = S.watchlist.map(code => margin.stocks.find(s => s.code === code)).filter(Boolean);
if (watchMargin.length) {
html += '<h3 class="sub-h">自選股融資</h3>' + watchMargin.map(r =>
'<div class="rank-row" data-code="' + esc(r.code) + '"><span class="r-name">' + esc(r.name) + '</span><span class="r-sub">' + esc(r.code) + '・餘額 ' + Fmt.lots(r.marginToday) + (r.usagePct != null ? '・使用率 ' + r.usagePct.toFixed(1) + '%' : '') + '</span><span class="r-val ' + chgClass(r.marginToday - r.marginPrev) + '">' + Fmt.signedInt(r.marginToday - r.marginPrev) + ' 張</span></div>').join('');
}
}
html += '<div class="note">來源：證交所 MI_MARGN（上市）</div></div>';
// ---- 投信排行 (TWT44U with buy/sell detail + streaks filled async) ----
if (trust && trust.rows.length) {
const sorted = trust.rows.slice().sort((a, b) => b.netLots - a.netLots);
const buys = sorted.filter(r => r.netLots > 0).slice(0, 10);
const sells = sorted.filter(r => r.netLots < 0).sort((a, b) => a.netLots - b.netLots).slice(0, 10);
const colT = (list, label, cls) => '<div><h3 class="' + cls + '">' + label + '</h3>' + list.map(r =>
'<div class="rank-row" data-code="' + esc(r.code) + '"><span class="r-name">' + esc(r.name) + '</span><span class="r-sub">' + esc(r.code) + '・買 ' + Fmt.int(r.buyLots) + '／賣 ' + Fmt.int(r.sellLots) + ' <span data-streak="' + esc(r.code) + '"></span></span><span class="r-val ' + cls + '">' + Fmt.signedInt(r.netLots) + ' 張</span></div>').join('') + '</div>';
html += '<div class="card"><div class="card-head"><h2>投信買賣超排行（上市）</h2>' + shareBtn('trust') + '</div><div class="two-col">' + colT(buys, '買超 Top 10', 'up') + colT(sells, '賣超 Top 10', 'down') + '</div>' +
'<div class="note">資料日 ' + Fmt.dateSlash(trust.date) + '・證交所 TWT44U</div></div>';
}
// ---- 外資排行 (T86 with trust/dealer sub-lines + streaks) ----
if (insti) {
const rows = Object.values(insti.rows);
const sorted = rows.slice().sort((a, b) => b.foreignLots - a.foreignLots);
const buys = sorted.filter(r => r.foreignLots > 0).slice(0, 10);
const sells = sorted.filter(r => r.foreignLots < 0).sort((a, b) => a.foreignLots - b.foreignLots).slice(0, 10);
const colF = (list, label, cls) => '<div><h3 class="' + cls + '">' + label + '</h3>' + list.map(r =>
'<div class="rank-row" data-code="' + esc(r.code) + '"><span class="r-name">' + esc(r.name) + '</span><span class="r-sub">' + esc(r.code) + '・投信 ' + Fmt.signedInt(r.trustLots) + '・自營 ' + Fmt.signedInt(r.dealerLots) + ' <span data-streak="' + esc(r.code) + '"></span></span><span class="r-val ' + cls + '">' + Fmt.signedInt(r.foreignLots) + ' 張</span></div>').join('') + '</div>';
html += '<div class="card"><div class="card-head"><h2>外資買賣超排行（上市）</h2>' + shareBtn('foreign') + '</div><div class="two-col">' + colF(buys, '買超 Top 10', 'up') + colF(sells, '賣超 Top 10', 'down') + '</div>' +
'<div class="note">資料日 ' + Fmt.dateSlash(insti.date) + '・證交所 T86（上市）。</div></div>';
} else {
html += '<div class="card"><div class="err">法人買賣超排行暫時抓不到。</div></div>';
}
// ---- 自選股盤後籌碼 ----
html += '<div class="card"><div class="card-head"><h2>自選股盤後籌碼</h2>' + shareBtn('chips') + '</div><div id="watch-chips"><div class="loading">自選籌碼載入中…</div></div>' +
'<div class="note">法人買賣超（張）</div></div>';
root.innerHTML = html;
root.querySelectorAll('[data-code]').forEach(el => {
el.addEventListener('click', () => {
const code = el.getAttribute('data-code');
openDetail(code, metaOf(code).ex, S.ranking);
});
});
root.querySelectorAll('[data-share-after]').forEach(btn => {
btn.addEventListener('click', () => shareAfterCard(btn.getAttribute('data-share-after'), data));
});
fillAfterStreaks(data);
renderWatchChips(data);
}
async function fillAfterStreaks(data) {
const codes = new Set();
document.querySelectorAll('[data-streak]').forEach(el => codes.add(el.getAttribute('data-streak')));
for (const code of codes) {
try {
const c = await ensureComputed(code, metaOf(code).ex);
if (!c || !c.series) continue;
document.querySelectorAll('[data-streak="' + code + '"]').forEach(el => {
const inTrustCard = el.closest('.card') && el.closest('.card').querySelector('h2') && el.closest('.card').querySelector('h2').textContent.includes('投信');
const key = inTrustCard ? 'trustLots' : 'foreignLots';
el.innerHTML = streakChip(c.series.map(s => s[key]), '連買', '連賣');
});
} catch (e) { /* streak optional */ }
}
}
async function renderWatchChips(data) {
const box = $('watch-chips');
if (!box) return;
const instiRows = data.insti ? data.insti.rows : {};
const trustRows = {};
if (data.trust) for (const r of data.trust.rows) trustRows[r.code] = r;
let html = '';
for (const code of S.watchlist) {
const m = metaOf(code);
const r = instiRows[code];
const tr = trustRows[code];
html += '<div class="trade-row" data-wchip="' + esc(code) + '"><div class="t-head"><b>' + esc(m.name) + '（' + esc(code) + '）</b>';
if (r) {
html += '<span class="insti-name">外資</span>' + instiCell(r.foreignLots) + ' <span class="insti-name">投信</span>' + instiCell(r.trustLots) + ' <span class="insti-name">自營商</span>' + instiCell(r.dealerLots) + ' <span data-wstreak="' + esc(code) + '"></span>';
} else if (tr) {
html += '<span class="muted">三大法人尚未公布，先看投信</span> <span class="insti-name">投信</span>' + instiCell(tr.netLots);
} else {
html += '<span class="muted">盤後籌碼資料未取得</span>';
}
html += '</div><div class="t-reason hidden" data-wdetail="' + esc(code) + '"></div></div>';
}
box.innerHTML = html || '<div class="loading">自選清單是空的。</div>';
box.querySelectorAll('[data-wchip]').forEach(el => {
el.addEventListener('click', async () => {
const code = el.getAttribute('data-wchip');
const detail = box.querySelector('[data-wdetail="' + code + '"]');
if (!detail.classList.contains('hidden')) { detail.classList.add('hidden'); return; }
detail.classList.remove('hidden');
detail.innerHTML = '載入中…';
try {
const c = await ensureComputed(code, metaOf(code).ex);
let inner = '';
if (c && c.series && c.series.length) {
inner += '<table class="kv-table"><tr><th>日期</th><th class="insti-name">外資</th><th class="insti-name">投信</th><th class="insti-name">自營商</th></tr>' +
c.series.slice(-5).reverse().map(s => '<tr><td>' + Fmt.mmdd(s.date) + '</td><td>' + instiCell(s.foreignLots) + '</td><td>' + instiCell(s.trustLots) + '</td><td>' + instiCell(s.dealerLots) + '</td></tr>').join('') + '</table>';
}
const mf = await D.fetchMainForce(code, metaOf(code).ex).catch(() => null);
if (mf) {
inner += '<div class="note">主力券商（' + Fmt.dateSlash(mf.date) + '）：買超 ' +
mf.buys.slice(0, 3).map(x => esc(x.broker) + ' ' + Fmt.signedInt(x.netLots)).join('、') + '；賣超 ' +
mf.sells.slice(0, 3).map(x => esc(x.broker) + ' ' + Fmt.signedInt(x.netLots)).join('、') + '（張）</div>';
}
inner += '<button class="mini-btn" data-wopen="' + esc(code) + '">看個股詳情</button>';
detail.innerHTML = inner;
const openBtn = detail.querySelector('[data-wopen]');
if (openBtn) openBtn.addEventListener('click', e => { e.stopPropagation(); openDetail(code, metaOf(code).ex, S.watchlist.map(c2 => ({ code: c2, name: metaOf(c2).name, ex: metaOf(c2).ex }))); });
} catch (e) { detail.innerHTML = '明細載入失敗'; }
});
});
// streaks per watch stock
for (const code of S.watchlist) {
try {
const c = await ensureComputed(code, metaOf(code).ex);
const el = box.querySelector('[data-wstreak="' + code + '"]');
if (el && c && c.series) {
el.innerHTML = streakChip(c.series.map(s => s.trustLots), '投信連買', '投信連賣') + streakChip(c.series.map(s => s.foreignLots), '外資連買', '外資連賣');
}
} catch (e) { /* optional */ }
}
}
function shareAfterCard(kind, data) {
const lines = [];
let title = '', subtitle = '';
if (kind === 'bfi' && data.bfi) {
title = '三大法人買賣金額'; subtitle = '資料日 ' + Fmt.dateSlash(data.bfi.date) + '・證交所 BFI82U';
const b = data.bfi;
lines.push({ text: '外資及陸資 ' + (b.foreign >= 0 ? '買超 ' : '賣超 ') + Fmt.money(Math.abs(b.foreign)), cls: b.foreign >= 0 ? 'up' : 'down' });
lines.push({ text: '投信 ' + (b.trust >= 0 ? '買超 ' : '賣超 ') + Fmt.money(Math.abs(b.trust)), cls: b.trust >= 0 ? 'up' : 'down' });
lines.push({ text: '自營商（自行）' + (b.self >= 0 ? '買超 ' : '賣超 ') + Fmt.money(Math.abs(b.self)), cls: b.self >= 0 ? 'up' : 'down' });
lines.push({ text: '自營商（避險）' + (b.hedge >= 0 ? '買超 ' : '賣超 ') + Fmt.money(Math.abs(b.hedge)), cls: b.hedge >= 0 ? 'up' : 'down' });
lines.push({ text: '合計 ' + (b.total >= 0 ? '買超 ' : '賣超 ') + Fmt.money(Math.abs(b.total)), cls: 'head' });
} else if (kind === 'margin' && data.margin && data.margin.market) {
const m = data.margin.market;
title = '融資融券'; subtitle = '資料日 ' + Fmt.dateSlash(data.margin.date) + '・證交所 MI_MARGN';
lines.push({ text: '融資餘額 ' + Fmt.lots(m.marginLotsToday) + '（' + Fmt.signedInt(m.marginLotsToday - m.marginLotsPrev) + ' 張）', cls: 'normal' });
lines.push({ text: '融資金額 ' + Fmt.money(m.marginAmountKToday * 1000), cls: 'normal' });
lines.push({ text: '融券餘額 ' + Fmt.lots(m.shortLotsToday) + '（' + Fmt.signedInt(m.shortLotsToday - m.shortLotsPrev) + ' 張）', cls: 'normal' });
const inc = data.margin.stocks.map(s => Object.assign({ d: s.marginToday - s.marginPrev }, s)).sort((a, b) => b.d - a.d).slice(0, 5);
lines.push({ text: '融資增加 Top 5', cls: 'head' });
for (const r of inc) lines.push({ text: r.name + '（' + r.code + '）' + Fmt.signedInt(r.d) + ' 張', cls: 'up' });
} else if (kind === 'trust' && data.trust) {
title = '投信買賣超排行'; subtitle = '資料日 ' + Fmt.dateSlash(data.trust.date) + '・TWT44U';
const sorted = data.trust.rows.slice().sort((a, b) => b.netLots - a.netLots);
lines.push({ text: '買超 Top 5', cls: 'head' });
for (const r of sorted.filter(x => x.netLots > 0).slice(0, 5)) lines.push({ text: r.name + '（' + r.code + '）+' + Fmt.int(r.netLots) + ' 張', cls: 'up' });
lines.push({ text: '賣超 Top 5', cls: 'head' });
for (const r of sorted.filter(x => x.netLots < 0).sort((a, b) => a.netLots - b.netLots).slice(0, 5)) lines.push({ text: r.name + '（' + r.code + '）' + Fmt.signedInt(r.netLots) + ' 張', cls: 'down' });
} else if (kind === 'foreign' && data.insti) {
title = '外資買賣超排行'; subtitle = '資料日 ' + Fmt.dateSlash(data.insti.date) + '・T86';
const sorted = Object.values(data.insti.rows).sort((a, b) => b.foreignLots - a.foreignLots);
lines.push({ text: '買超 Top 5', cls: 'head' });
for (const r of sorted.filter(x => x.foreignLots > 0).slice(0, 5)) lines.push({ text: r.name + '（' + r.code + '）+' + Fmt.int(r.foreignLots) + ' 張', cls: 'up' });
lines.push({ text: '賣超 Top 5', cls: 'head' });
for (const r of sorted.filter(x => x.foreignLots < 0).sort((a, b) => a.foreignLots - b.foreignLots).slice(0, 5)) lines.push({ text: r.name + '（' + r.code + '）' + Fmt.signedInt(r.foreignLots) + ' 張', cls: 'down' });
} else if (kind === 'chips' && data.insti) {
title = '自選股盤後籌碼'; subtitle = '資料日 ' + Fmt.dateSlash(data.insti.date) + '・單位：張';
for (const code of S.watchlist) {
const r = data.insti.rows[code];
if (!r) continue;
lines.push({ text: metaOf(code).name + '（' + code + '）外資 ' + Fmt.signedInt(r.foreignLots) + '・投信 ' + Fmt.signedInt(r.trustLots) + '・自營 ' + Fmt.signedInt(r.dealerLots), cls: r.totalLots >= 0 ? 'up' : 'down' });
}
}
if (!lines.length) { toast('此卡資料尚未取得，無法分享'); return; }
shareCardImage(title, subtitle, lines, '達達即時看盤・網頁版・虛擬參考非投資建議');
}

// ---------- international (US) ----------
let usEditing = false;
const INTL_TILES = [
{ symbol: 'QQQ', name: '那斯達克100', kind: 'INDEX', fetchSymbol: 'QQQ' },
{ symbol: 'SPY', name: '標普500', kind: 'INDEX', fetchSymbol: 'SPY' },
{ symbol: 'DIA', name: '道瓊工業', kind: 'INDEX', fetchSymbol: 'DIA' },
{ symbol: 'SOXX', name: '費城半導體', kind: 'INDEX', fetchSymbol: 'SOXX' },
{ symbol: 'EWJ', name: '日本股市', kind: 'INDEX', fetchSymbol: 'EWJ' },
{ symbol: 'EWY', name: '韓國股市', kind: 'INDEX', fetchSymbol: 'EWY' }
];
function usSessionInfo() {
const now = new Date();
const et = new Date(now.toLocaleString('en-US', { timeZone: 'America/New_York' }));
const mins = et.getHours() * 60 + et.getMinutes();
const dow = et.getDay();
const fmt = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
if (dow === 0 || dow === 6) return { label: '美股休市（週末）', next: '下一個時段：週一盤前 04:00 ET' };
if (mins < 240) return { label: '美股休市', next: '下一個時段：盤前 ' + fmt(240) + ' ET' };
if (mins < 570) return { label: '美股盤前', next: '盤中 ' + fmt(570) + ' ET 開盤' };
if (mins < 960) return { label: '美股盤中', next: '盤後 ' + fmt(960) + ' ET' };
if (mins < 1200) return { label: '美股盤後', next: '下一個時段：盤前 ' + fmt(240) + ' ET' };
return { label: '美股休市', next: '下一個時段：盤前 ' + fmt(240) + ' ET' };
}
async function renderIntl() {
const el = $('us-list');
el.innerHTML = '<div class="loading">美股報價載入中…</div>';
// One batched Cnyes request for the whole watchlist (was 31 singles);
// INDEX/FUTURES entries without a fetchSymbol keep the FinMind path.
const batched = await D.fetchUsQuotes(S.usWatchlist).catch(() => ({}));
await Promise.all(S.usWatchlist.map(async item => {
const key = (item.fetchSymbol || item.symbol).toUpperCase();
if (item.kind === 'STOCK' || item.fetchSymbol) { S.usQuotes[item.symbol] = batched[key] || null; return; }
try { S.usQuotes[item.symbol] = await D.fetchUsQuote(item);} catch (e) { S.usQuotes[item.symbol] = null;}
}));
async function renderIntlTiles() {
const sess = usSessionInfo();
$('intl-session').textContent = sess.label + '・' + sess.next;
const box = $('intl-tiles');
// Tiles share the watchlist batch via the 60s memo (QQQ/EWJ/EWY are
// fetched once across homepage tiles, intl tiles and the list).
const tileQuotes = await D.fetchUsQuotes(INTL_TILES).catch(() => ({}));
const quotes = {};
for (const t of INTL_TILES) {
const key = (t.fetchSymbol || t.symbol).toUpperCase();
quotes[t.symbol] = tileQuotes[key] || S.usQuotes[t.symbol] || null;
if (quotes[t.symbol]) S.usQuotes[t.symbol] = quotes[t.symbol];
}
box.innerHTML = INTL_TILES.map(t => {
const q = quotes[t.symbol];
if (!q) return '<div class="tile" data-intl="' + t.symbol + '"><div class="t-name">' + esc(t.name) + '（' + t.symbol + '）</div><div class="t-price">--</div><div class="t-chg muted">載入中</div></div>';
return '<div class="tile" data-intl="' + t.symbol + '"><div class="t-name">' + esc(t.name) + '（' + t.symbol + '）</div>' +
'<div class="t-price ' + chgClass(q.change) + '">' + Fmt.price(q.price) + '</div>' +
'<div class="t-chg ' + chgClass(q.change) + '">' + (q.change >= 0 ? '▲' : '▼') + ' ' + Fmt.price(Math.abs(q.change)) + '（' + Fmt.pct(q.changePct) + '）</div>' +
'<div class="t-sub">' + esc(q.source) + (q.epochSec ? '・' + TT.hms(q.epochSec).slice(0, 5) : '') + '</div></div>';
}).join('');
box.querySelectorAll('[data-intl]').forEach(el => {
el.addEventListener('click', () => {
const t = INTL_TILES.find(x => x.symbol === el.getAttribute('data-intl'));
if (t) openUsDetail({ symbol: t.symbol, name: t.name, kind: 'INDEX', fetchSymbol: t.fetchSymbol, yahooSymbol: t.symbol });
});
});
}
function usSortedList() {
const mode = ($('us-sort') && $('us-sort').value) || 'custom';
const list = S.usWatchlist.slice();
if (mode === 'change') list.sort((a, b) => ((S.usQuotes[b.symbol] || {}).changePct ?? -999) - ((S.usQuotes[a.symbol] || {}).changePct ?? -999));
else if (mode === 'volume') list.sort((a, b) => ((S.usQuotes[b.symbol] || {}).volume ?? -1) - ((S.usQuotes[a.symbol] || {}).volume ?? -1));
return list;
}
const renderRows = () => {
el.innerHTML = usSortedList().map(item => {
const q = S.usQuotes[item.symbol];
const c = S.usComputed.get(item.symbol);
const scoreHtml = c && c.bars && c.bars.length >= 25 ? '<span class="score-badge ' + scoreBadgeClass(c.score.total) + '">' + c.score.total + '</span>'
: c ? '<span class="score-badge na">資料不足</span>'
: '<span class="score-badge pending">…</span>';
const kindLabel = item.kind === 'INDEX' ? '・指數ETF' : item.kind === 'FUTURES' ? '・商品ETF' : '';
const tools = usEditing ? '<span class="wt-tools"><button data-usmove="-1" data-sym="' + esc(item.symbol) + '" aria-label="上移">↑</button><button data-usmove="1" data-sym="' + esc(item.symbol) + '" aria-label="下移">↓</button><button data-usrename="' + esc(item.symbol) + '" aria-label="改名">✎</button><button data-usdel="' + esc(item.symbol) + '" aria-label="移除">✕</button></span>' : '';
return '<div class="stock-row" data-us="' + esc(item.symbol) + '">' +
'<div class="s-main"><div class="s-name">' + esc(item.name) + '</div><div class="s-code">' + esc(item.symbol) + kindLabel + (q && q.volume ? '・量 ' + Fmt.int(q.volume) : '') + (q && q.epochSec ? '・' + TT.hms(q.epochSec).slice(0, 5) : '') + '</div></div>' +
'<div class="s-price"><div class="p ' + chgClass(q ? q.change : null) + '">' + (q ? Fmt.price(q.price) : '--') + '</div>' +
'<div class="c ' + chgClass(q ? q.change : null) + '">' + (q ? Fmt.pct(q.changePct) : '--') + '</div></div>' +
'<div class="s-score">' + scoreHtml + '</div>' + tools + '</div>';
}).join('');
el.querySelectorAll('[data-us]').forEach(row => {
row.addEventListener('click', e => {
if (e.target.closest('[data-usdel],[data-usmove],[data-usrename]')) return;
const item = S.usWatchlist.find(x => x.symbol === row.getAttribute('data-us'));
if (item) openUsDetail(item);
});
});
el.querySelectorAll('[data-usdel]').forEach(btn => {
btn.addEventListener('click', e => {
e.stopPropagation();
const sym = btn.getAttribute('data-usdel');
if (!confirm('從美股自選移除 ' + sym + '？')) return;
S.usWatchlist = S.usWatchlist.filter(x => x.symbol !== sym);
LS.set('us_watchlist', S.usWatchlist);
renderRows();
});
});
el.querySelectorAll('[data-usmove]').forEach(btn => {
btn.addEventListener('click', e => {
e.stopPropagation();
const sym = btn.getAttribute('data-sym');
const dir = +btn.getAttribute('data-usmove');
const i = S.usWatchlist.findIndex(x => x.symbol === sym);
const j = i + dir;
if (i < 0 || j < 0 || j >= S.usWatchlist.length) return;
[S.usWatchlist[i], S.usWatchlist[j]] = [S.usWatchlist[j], S.usWatchlist[i]];
LS.set('us_watchlist', S.usWatchlist);
renderRows();
});
});
el.querySelectorAll('[data-usrename]').forEach(btn => {
btn.addEventListener('click', e => {
e.stopPropagation();
const sym = btn.getAttribute('data-usrename');
const item = S.usWatchlist.find(x => x.symbol === sym);
const name = prompt('中文名稱（' + sym + '）', item ? item.name : '');
if (name && name.trim()) { item.name = name.trim(); LS.set('us_watchlist', S.usWatchlist); renderRows(); }
});
});
};
renderRows();
renderIntlTiles().catch(() => {});
$('us-note').textContent = '美股報價：鉅亨美股。評分以日K線型/量能/動能計算（美股無三大法人籌碼，籌碼以中性計）。虛擬參考，非投資建議。';
$('btn-us-edit').textContent = usEditing ? '完成' : '編輯';
// scores progressively
for (const item of S.usWatchlist) {
if (S.usComputed.has(item.symbol)) continue;
try {
const bars = await D.fetchUsBars(item.symbol, item.kind, item.yahooSymbol);
if (bars.length >= 25) {
const ind = window.Indicators.compute(bars);
const score = window.BullBear.score(bars, ind, null);
S.usComputed.set(item.symbol, { bars, ind, score });
renderRows();
}
} catch (e) { /* score unavailable */ }
}
}
let calendarWeek = 'this';
let calendarCache = null;
const CAL_WHY = {
  'CPI m/m': 'CPI 是聯準會看通膨最核心的月度指標：高於預期通常推升升息/延後降息預期，美債殖利率與美元走強、科技股承壓；低於預期則相反。',
  'Core CPI m/m': '核心 CPI 剔除食物與能源，反映 underlying 通膨趨勢，聯準會特別重視黏著的服務通膨。',
  'PPI m/m': 'PPI 是生產端價格，領先 CPI 數月：PPI 走高代表企業成本壓力上升，之後可能傳導到消費者物價與企業毛利。',
  'Non-Farm Employment Change': '非農就業是美國勞動市場最重要指標：就業太強代表經濟過熱、降息延後；太弱則衰退疑慮升溫。公布當下美股與台股夜盤波動通常最大。',
  'Unemployment Rate': '失業率上升代表勞動市場降溫，是聯準會轉向寬鬆的關鍵訊號之一。',
  'Federal Funds Rate': 'FOMC 利率決議直接決定美元資金成本，影響美股估值、美元匯率與外資對台股的資金流向；聲明與記者會的語氣同樣重要。',
  'Retail Sales m/m': '零售銷售反映美國消費者支出動能（占 GDP 約七成），太強代表需求旺盛、通膨壓力難降。',
  'GDP q/q': 'GDP 季增率是經濟成長總成績單，連續負成長即技術性衰退，會改變市場對企業獲利的預期。',
  'ISM Manufacturing PMI': 'ISM 製造業 PMI 高於 50 代表擴張，與半導體/電子供應鏈訂單高度相關。',
  'ISM Services PMI': 'ISM 服務業 PMI 反映占美國經濟大宗的服務業景氣與價格壓力。',
  'Unemployment Claims': '初領失業救濟金是每週即時的勞動市場溫度計，連續攀升常是景氣轉弱的早期訊號。',
  'PCE Price Index m/m': 'PCE 是聯準會偏好的通膨指標（2% 目標即以 PCE 衡量），核心 PCE 的黏著程度決定降息節奏。',
  'Core PCE Price Index m/m': '核心 PCE 是聯準會 2% 通膨目標的正式衡量指標，公布後常直接改變降息預期。'
};
function calNum(s) {
  if (s == null) return null;
  const m = String(s).replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : null;
}
function calWeekRange(offsetWeeks) {
  const now = D.nowSec();
  const p = TT.taipeiParts(now);
  const dowMon = (p.dow + 6) % 7; // Mon=0 .. Sun=6 (p.dow: Mon=1..Sun=7)
  const startDate = new Date(Date.UTC(p.y, p.mo - 1, p.d - dowMon + offsetWeeks * 7));
  const startIso = startDate.toISOString().slice(0, 10);
  const startEpoch = Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate(), -8) / 1000;
  return { startEpoch, endEpoch: startEpoch + 7 * 86400, startIso };
}
async function renderCalendar(force) {
  const el = $('calendar-list');
  if (!el) return;
  if (!el.innerHTML) el.innerHTML = '<div class="loading">行事曆載入中…</div>';
  if (!calendarCache || force) {
    const r = await D.fetchCalendar(!!force);
    calendarCache = r;
  }
  const { events, ffOk, checkedAt } = calendarCache;
  const now = D.nowSec();
  const range = calWeekRange(calendarWeek === 'next' ? 1 : 0);
  const inWeek = events.filter(e => e.epochSec >= range.startEpoch - 86400 && e.epochSec < range.endEpoch)
    .sort((a, b) => a.epochSec - b.epochSec);
  const nextEvent = events.filter(e => e.epochSec > now).sort((a, b) => a.epochSec - b.epochSec)[0];
  const countdown = nextEvent ? (() => {
    const diff = nextEvent.epochSec - now;
    const d = Math.floor(diff / 86400), h = Math.floor(diff % 86400 / 3600), m = Math.floor(diff % 3600 / 60);
    return '下一個大事：' + esc(nextEvent.nameZh) + '（' + (d > 0 ? d + ' 天 ' : '') + h + ' 小時 ' + m + ' 分後）';
  })() : '近期無已排定的美國大事。';
  const todayIso = D.todayIso();
  const byDay = new Map();
  for (const e of inWeek) {
    const iso = TT.taipeiDateIso(e.epochSec);
    if (!byDay.has(iso)) byDay.set(iso, []);
    byDay.get(iso).push(e);
  }
  let html = '<div class="cal-controls"><div class="period-tools">' +
    '<button data-cal-week="this" class="' + (calendarWeek === 'this' ? 'active' : '') + '">本週</button>' +
    '<button data-cal-week="next" class="' + (calendarWeek === 'next' ? 'active' : '') + '">下週</button></div>' +
    '<button class="mini-btn" id="cal-retry">更新實際值</button></div>' +
    '<div class="cal-countdown">' + countdown + '</div>';
  if (!inWeek.length) html += '<div class="loading">' + (calendarWeek === 'this' ? '本週' : '下週') + '尚無已排定的美國大事。</div>';
  for (const [iso, dayEvents] of [...byDay.entries()].sort()) {
    const isToday = iso === todayIso;
    html += '<div class="cal-day' + (isToday ? ' today' : '') + '">' + Fmt.dateSlash(iso) + (isToday ? '・今天' : '') + '</div>';
    for (const e of dayEvents) {
      const p = TT.taipeiParts(e.epochSec);
      const when = String(p.h).padStart(2, '0') + ':' + String(p.mi).padStart(2, '0');
      const past = e.epochSec < now;
      const aNum = calNum(e.actual), fNum = calNum(e.forecast);
      let beat = '';
      if (aNum != null && fNum != null) beat = aNum > fNum ? ' <span class="up">高於預期</span>' : aNum < fNum ? ' <span class="down">低於預期</span>' : ' <span class="flat">符合預期</span>';
      const why = CAL_WHY[e.ffTitle] || '美國重要經濟數據，會影響聯準會利率預期、美元與美股走勢，進而牽動台股外資動向。';
      html += '<div class="cal-item"><div class="cal-when">' + when + '<br>台北時間</div>' +
        '<div class="cal-main"><span class="cal-stars">' + '★'.repeat(e.stars || 2) + '</span> ' + esc(e.nameZh) +
        (e.actual ? ' <b class="amber">實際 ' + esc(e.actual) + '</b>' + beat : '') +
        '<div class="news-meta">' + (e.forecast ? '預估 ' + esc(e.forecast) + '・' : '') + (e.previous ? '前值 ' + esc(e.previous) : '') +
        (past && !e.actual ? '（已公布，實際值待補）' : '') +
        (e.actual ? '・實際值來源 ' + esc(e.actualSource || 'ForexFactory') + (e.actualAt ? '・取得於 ' + TT.hms(e.actualAt) : '') : '') + '</div>' +
        '<details class="cal-why"><summary>為什麼重要</summary><div class="note">' + esc(why) + '</div></details></div></div>';
    }
  }
  html += '<div class="note">來源：' + (ffOk ? 'ForexFactory＋官方排程' : '官方排程') + '</div>';
  el.innerHTML = html;
  el.querySelectorAll('[data-cal-week]').forEach(btn => {
    btn.addEventListener('click', () => { calendarWeek = btn.getAttribute('data-cal-week'); renderCalendar(); });
  });
  const retry = $('cal-retry');
  if (retry) retry.addEventListener('click', async () => {
    retry.disabled = true; retry.textContent = '更新中…';
    calendarCache = null;
    await renderCalendar(true);
  });
}

// ---------- info: calendar + holder ranking ----------
async function renderInfo() {
renderCalendar();
renderHolder();
}
let holderExpanded = false;
async function renderHolder(force) {
const el = $('holder-rank');
if (!S.holder) el.innerHTML = '<div class="loading">大戶資料載入中…</div>';
if (force ||!S.holder) S.holder = await D.fetchHolderChanges(!!force);
if (!S.holder) { el.innerHTML = '<div class="err">大戶資料暫時抓不到。</div>'; return;}
const metaByCode = {};
for (const [code, m] of S.nameIndex) metaByCode[code] = m;
const holderScope = [...new Set([...S.pool.map(x => x.code), ...S.watchlist])];
let { up, down, compared} = D.computeBigHolderRankings(S.holder.changes, metaByCode, 30, holderScope);
const scopeSet = new Set(holderScope.map(c => String(c).toUpperCase()));
const excludedInScope = (S.holder.excludedCodes || []).filter(c => scopeSet.has(String(c).toUpperCase())).length;
// Fill names for codes missing from the name index (new listings) via quotes.
const nameless = [...up, ...down].filter(r => r.name === r.code);
if (nameless.length) {
try {
const fillNames = async (rows) => {
const { quotes } = await D.fetchQuotes(rows.map(r => ({ code: r.code, ex: r.ex })));
for (const r of rows) {
const q = quotes[r.code.toLowerCase()];
if (q && q.name) { r.name = q.name; S.nameIndex.set(r.code, { code: r.code, name: q.name, ex: r.ex }); }
}
};
await fillNames(nameless);
const stillNameless = nameless.filter(r => r.name === r.code);
if (stillNameless.length) {
for (const r of stillNameless) r.ex = r.ex === 'otc' ? 'tse' : 'otc';
await fillNames(stillNameless);
}
} catch (e) { /* keep codes */ }
}
const n = holderExpanded? 30: 10;
const col = (list, label, cls) => '<div><h3 class="' + cls + '">' + label + '</h3>' +
list.slice(0, n).map(r => '<div class="rank-row" data-code="' + esc(r.code) + '" data-ex="' + esc(r.ex) + '"><span class="r-name">' + esc(r.name) + '</span><span class="r-sub">' + esc(r.code) + '・大戶比率 ' + r.pctNow.toFixed(2) + '%（上週 ' + r.pctPrev.toFixed(2) + '%）・' + Fmt.signedInt(r.dLots) + ' 張</span><span class="r-val ' + cls + '">' + (r.dPp >= 0? '+': '') + r.dPp.toFixed(2) + 'pp</span></div>').join('') + '</div>';
el.innerHTML = '<div class="two-col">' + col(up, '大戶持股增加', 'up') + col(down, '大戶持股減少', 'down') + '</div>' +
'<div class="note">大戶 400 張以上・' + Fmt.dateSlash(D.rocToIso(S.holder.prevWeek)) + ' → ' + Fmt.dateSlash(D.rocToIso(S.holder.latestWeek)) +
'・成交值前150＋自選・共比對 ' + compared + ' 檔' +
(excludedInScope? '・已排除股本異動 ' + excludedInScope + ' 檔（總股數週變動逾 20%）': '') +
'・來源：' + esc(S.holder.source) + '</div>' +
'<div style="display:flex;gap:8px;margin-top:8px"><button class="mini-btn" id="holder-more">' + (holderExpanded? '收合': '更多（Top 30）') + '</button>' +
'<button class="mini-btn" id="holder-share">分享排行</button></div>';
el.querySelectorAll('[data-code]').forEach(row => {
row.addEventListener('click', () => {
const code = row.getAttribute('data-code');
const inUp = up.some(r => r.code === code);
const ctx = (inUp ? up : down).slice(0, n).map(r => ({ code: r.code, name: r.name, ex: r.ex }));
openDetail(code, row.getAttribute('data-ex'), ctx, 'info', inUp ? '大戶增加' : '大戶減少');
});
});
$('holder-more').addEventListener('click', () => { holderExpanded =!holderExpanded; renderHolder();});
$('holder-share').addEventListener('click', async () => {
const lines = [{ text: '大戶持股增加 Top 10', cls: 'head' }];
up.slice(0, 10).forEach((r, i) => lines.push({ text: (i + 1) + '. ' + r.name + '（' + r.code + '）+' + r.dPp.toFixed(2) + 'pp・' + r.pctNow.toFixed(2) + '%', cls: 'up' }));
lines.push({ text: '大戶持股減少 Top 10', cls: 'head' });
down.slice(0, 10).forEach((r, i) => lines.push({ text: (i + 1) + '. ' + r.name + '（' + r.code + '）' + r.dPp.toFixed(2) + 'pp・' + r.pctNow.toFixed(2) + '%', cls: 'down' }));
shareCardImage('本週大戶持股增減排行', Fmt.dateSlash(D.rocToIso(S.holder.prevWeek)) + ' → ' + Fmt.dateSlash(D.rocToIso(S.holder.latestWeek)) + '・400張以上・成交值前150＋自選',
lines, '資料來源：集保結算所（TDCC）・每週六更新・虛擬參考非投資建議');
});
}

  // ---------- detail ----------
  const viewScroll = {};
  let activeView = 'home';
  // Quote-cycle renders touch only the visible view; hidden views are
  // marked dirty and re-rendered once when shown (showView flush), so
  // a 30s tick no longer rebuilds 200 ranking rows behind the detail
  // or penguin page.
  const viewDirty = { home: false, watch: false };
  function showView(name) {
    viewScroll[activeView] = window.scrollY;
    for (const v of ['home', 'watch', 'penguin', 'after', 'intl', 'info', 'detail']) {
      $('view-' + v).classList.toggle('hidden', v !== name);
    }
    document.querySelectorAll('#tabbar .tab').forEach(t => {
      t.classList.toggle('active', t.getAttribute('data-view') === name);
    });
    // Detail is its own screen (APK DetailActivity): no tab bar.
    $('tabbar').classList.toggle('hidden', name === 'detail');
    activeView = name;
    window.scrollTo(0, name === 'detail' ? 0 : (viewScroll[name] || 0));
    if (name === 'home' && viewDirty.home) {
      viewDirty.home = false;
      renderTiles(); renderRanking(); renderAlerts();
    }
    if (name === 'watch' && viewDirty.watch) {
      viewDirty.watch = false;
      renderWatch();
    }
    paintDayCandles(document);
    MiniDaily.refresh(document); // paint mini daily K-bars of the newly shown view
    MiniDaily.repaintVisible(); // already-handled minis: forming candle may have moved
  }
  function ratingClass(level) { return level >= 1 ? 'rating-good' : level <= -1 ? 'rating-bad' : 'rating-mid'; }
  function combineLineHtml(v) {
    // Colorize 籌碼/量能 segments (APK combineLine spans).
    let line = esc(v.combineLine || '');
    if (v.chipsPhrase) {
      const buy = /認養|進駐|低接/.test(v.chipsPhrase);
      const sell = /賣壓/.test(v.chipsPhrase);
      line = line.replace(esc(v.chipsPhrase), '<span class="' + (buy ? 'up' : sell ? 'down' : 'flat') + '">' + esc(v.chipsPhrase) + '</span>');
    }
    if (v.volumePhrase) {
      const good = /價漲量增|爆量上攻/.test(v.volumePhrase);
      const bad = /爆量下殺|量價背離|量能窒息/.test(v.volumePhrase);
      line = line.replace(esc(v.volumePhrase), '<span class="' + (good ? 'up' : bad ? 'down' : 'flat') + '">' + esc(v.volumePhrase) + '</span>');
    }
    return line;
  }
  // 形態學標示 (user 2026-12-27): geometric pattern fit on daily bars,
  // similarity is shape fit not win rate. Red bullish / green bearish.
  function patternOverlayFor(bars, limit) {
    if (!showPatternsPref() || !window.Patterns || !bars || bars.length < 30) return [];
    try { const l = window.Patterns.detect(bars); return limit ? l.slice(0, limit) : l; } catch (_) { return []; }
  }
  function patternLineHtml(bars, limit) {
    if (!window.Patterns || !bars || bars.length < 30) return '';
    let list = [];
    try { list = window.Patterns.detect(bars); if (limit) list = list.slice(0, limit); } catch (_) { return ''; }
    if (!list.length) return '';
    return '<div class="pattern-line" title="形態參考・相似度為幾何契合度非勝率・虛線投影為成立條件示意非預測・非投資建議">形態 ' +
      list.map(f => '<span class="pat-tag ' + (f.dir > 0 ? 'pat-bull' : 'pat-bear') + '">' +
        esc(f.name) + ' ' + f.sim + '%・' + esc(f.status) +
        '・' + (f.dir > 0 ? '突破' : '跌破') + Fmt.price(f.level) + '</span>').join(' ') + '</div>';
  }
  function verdictHtml(v, bars) {
    if (!v) return '<div class="loading">線型評比計算中…</div>';
    // APK 簡潔 default: two clean lines + advice; detail behind a tap.
    let html = '<div class="verdict-head">' + esc(v.pattern) + '<span class="rating ' + ratingClass(v.ratingLevel) + '">' + esc(v.rating) + '</span></div>';
    html += '<div class="combine-line">' + esc(v.lineOpportunity) + '</div>';
    html += '<div class="combine-line">' + combineLineHtml(v) + '</div>';
    html += patternLineHtml(bars);
    const a = v.priceAdvice;
    if (a) {
      const sugCls = (a.category === 'BUY' || a.category === 'POSITION') ? 'up' : (a.category === 'WAIT' ? 'flat' : 'down');
      const rrPass = a.riskRewardRatio != null && a.riskRewardRatio >= 2 && (a.category === 'BUY' || a.category === 'POSITION');
      html += '<div class="advice-box"><div class="a-sug ' + sugCls + '">價位建議（虛擬）：' + esc(a.suggestion) + '</div>';
      if (a.stopLine) html += '<div class="a-line amber">' + esc(a.stopLine) + '</div>';
      if (a.targetLine) html += '<div class="a-line amber">' + esc(a.targetLine) + '</div>';
      if (a.riskRewardLine) html += '<div class="a-line ' + (rrPass ? 'up' : 'down') + '">' + esc(a.riskRewardLine) + '</div>';
      html += '</div>';
    }
    html += '<details class="verdict-detail"><summary>評比依據（點開看線型/籌碼/量能細節）</summary>';
    if (a && a.basis) html += '<div class="note">' + esc(a.basis) + '</div>';
    for (const s of v.sections) {
      html += '<div class="section-block"><h3>' + esc(s.title) + '</h3><div class="section-basis">' + esc(s.basis) + '</div>' +
        s.notes.map(n => '<div class="note-item"><span class="n-name">' + esc(n.name) + '</span> <span class="n-detail">' + esc(n.detail) + '</span></div>').join('') + '</div>';
    }
    html += '</details>';
    return html;
  }
  function judgePanelHtml() {
    if (!S.judge) return '';
    if (S.judge.error) {
      return '<div class="judge-panel" id="judge-panel"><div class="judge-error">即時判斷失敗：' + esc(S.judge.error) +
        '。請確認網路後重試。</div><div class="judge-actions"><button class="mini-btn primary" id="judge-retry">重試</button><button class="mini-btn" id="judge-close">關閉</button></div></div>';
    }
    const lines = window.LiveJudge.lines(S.judge.result);
    let html = '<div class="judge-panel" id="judge-panel">' +
      lines.map(l => '<div class="judge-line ' + l.kind + '">' + esc(l.text) + '</div>').join('');
    const q = S.detail && S.detail.kind === 'tw' ? quoteOf(S.detail.code) : null;
    if (q && q.price != null && S.judge.price > 0 && Math.abs(q.price / S.judge.price - 1) * 100 > 0.5) {
      html += '<div class="judge-line note amber">價格已變動（判斷時 ' + Fmt.price(S.judge.price) + ' → 現在 ' + Fmt.price(q.price) + '），建議更新判斷。</div>';
    }
    html += '<div class="judge-actions"><button class="mini-btn primary" id="judge-rerun">更新判斷</button><button class="mini-btn" id="judge-close">關閉</button></div></div>';
    return html;
  }
  async function runJudge() {
    const d = S.detail;
    if (!d || d.kind !== 'tw') return;
    const btn = $('btn-judge');
    if (btn) { btn.disabled = true; btn.textContent = '判斷中…'; }
    try {
      const { quotes } = await D.fetchQuotes([{ code: d.code, ex: d.ex }]);
      Object.assign(S.quotes, quotes);
      const quote = quoteOf(d.code);
      const c = await ensureComputed(d.code, d.ex, { full: true, force: true });
      let minutes = [];
      try {
        const m = await D.fetchTwMinutes(d.code, d.ex, quote ? quote.prevClose : null);
        if (m && m.points && m.points.length) {
          minutes = m.points;
          MinuteStore.save(d.code, m.points);
        }
      } catch (_) {}
      if (!minutes.length) {
        const stored = MinuteStore.latest(d.code);
        if (stored && stored.points) minutes = stored.points;
      }
      const result = window.LiveJudge.judge(c.bars, quote, minutes, c.series, D.nowSec(), S.quoteSource || '即時');
      S.judge = { result, price: result.price };
      renderDetailHead();
      renderDetailBody(false);
    } catch (e) {
      S.judge = { error: e && e.message ? e.message : String(e) };
      renderDetailHead();
      toast('即時判斷失敗：' + S.judge.error);
    } finally {
      const b2 = $('btn-judge');
      if (b2) { b2.disabled = false; b2.textContent = '即時判斷'; }
    }
  }
  // Detail header volume badge (user 2026-12-24, circled empty area
  // next to score/偏多): 預估量增/預估量縮 % vs yesterday, red/green.
  // Intraday pace-projected (same curve as 預估量/開口多 filter);
  // post-close the actual total, labeled plain 量增/量縮.
  function detailVolumeRatio(d, q, c) {
    if (!q || !(q.volumeLots > 0)) return feedProjectedVolumeRatioOf(d.code);
    const qIso = q.date && q.date.length === 8
      ? q.date.slice(0, 4) + '-' + q.date.slice(4, 6) + '-' + q.date.slice(6, 8) : D.todayIso();
    let ratio = null, projected = false;
    let yLots = null;
    if (c && c.liveBars && c.liveBars.length) {
      const yBar = [...c.liveBars].reverse().find(b => b.date < qIso);
      if (yBar && yBar.volumeShares > 0) yLots = yBar.volumeShares / 1000;
    }
    if (!(yLots > 0)) {
      yLots = prevDayVolumeLotsOf(d.code, qIso) || q._prevDayVolumeLots ||
        prevVolCacheGet(d.code, qIso) || null;
    }
    if (yLots > 0) {
      let lots = q.volumeLots;
      if (inSession() && qIso === D.todayIso() &&
          window.LiveJudge && window.LiveJudge.paceFractionAtMinute) {
        const frac = window.LiveJudge.paceFractionAtMinute(taipeiNowMinutes());
        if (frac > 0 && frac < 1) { lots = lots / frac; projected = true; }
      }
      ratio = lots / yLots;
    } else if (S.feed && S.feed.date === qIso) {
      ratio = feedProjectedVolumeRatioOf(d.code);
      projected = inSession() && qIso === D.todayIso();
    }
    return ratio != null && isFinite(ratio) ? ratio : null;
  }
  function detailVolumeBadgeHtml(d, q, c) {
    const ratio = detailVolumeRatio(d, q, c);
    if (ratio == null) return '';
    const qIso = q && q.date && q.date.length === 8
      ? q.date.slice(0, 4) + '-' + q.date.slice(4, 6) + '-' + q.date.slice(6, 8) : D.todayIso();
    const projected = inSession() && qIso === D.todayIso();
    const pct = (ratio - 1) * 100;
    const up = pct >= 0;
    const label = (projected ? '預估' : '') + (up ? '量增 +' : '量縮 ');
    return '<span class="dh-vol-badge ' + (up ? 'up' : 'down') + '" title="' +
      (projected ? '預估量較昨日' : '今日量較昨日') + '">' +
      label + pct.toFixed(0) + '%</span>';
  }
  function detailHoldBadgeHtml(d, q, c) {
    if (!c) return '';
    const r = holdJudgeFor(d.code, q, c);
    if (!r) return '';
    const cls = r.level === 'yes' ? 'hold-yes' : r.level === 'no' ? 'hold-no' : 'hold-caution';
    return '<span class="hold-badge dh-hold-badge ' + cls + '" title="留單判斷（近3月走勢）・虛擬判斷・非投資建議">' +
      esc(r.label) + '<span class="hold-reason">' + esc(r.reason) + '</span></span>';
  }

  // 近十低 (user 2027-01-02): small label right after the price —
  // rolling 10-trading-day low as his stop reference. Intraday today's
  // forming bar is excluded (break below = meaningful); post-close /
  // holiday the latest day rolls into the window. chartBars carries
  // the post-close bridge bar when official bars lag the quote.
  function detailLow10Html(c, price) {
    if (!c || !window.Indicators || !window.Indicators.rollingLow) return '';
    const bars = (c.chartBars && c.chartBars.length) ? c.chartBars : c.liveBars;
    const r = window.Indicators.rollingLow(bars, 10, inSession() ? D.todayIso() : null);
    if (!r || r.count < 5) return '';
    const broken = price != null && price < r.low;
    return '<span class="dh-low10' + (broken ? ' broken' : '') + '" data-low10="' + r.low +
      '" title="近' + r.count + '個交易日最低（' + Fmt.mmdd(r.from) + '–' + Fmt.mmdd(r.to) +
      '，滾動調整）・跌破停損參考・虛擬參考・非投資建議">' +
      '<span class="dh-low10-k">近十低</span>' + Fmt.price(r.low) + '</span>';
  }
  function detailHeadHtml() {
    const d = S.detail;
    const m = metaOf(d.code);
    const q = quoteOf(d.code);
    const c = S.computed.get(d.code.toUpperCase());
    const price = q && q.price != null ? q.price : (c && c.liveBars.length ? c.liveBars[c.liveBars.length - 1].close : null);
    const chg = q && q.prevClose ? q.price - q.prevClose : null;
    const pct = q ? D.quoteChangePct(q) : null;
    const inWatch = S.watchlist.includes(d.code);
    const grid = [
      ['開盤', q ? Fmt.price(q.open) : '--'], ['最高', q ? Fmt.price(q.high) : '--'],
      ['最低', q ? Fmt.price(q.low) : '--'], ['昨收', q ? Fmt.price(q.prevClose) : '--'],
      ['成交量', q && q.volumeLots != null ? Fmt.lots(q.volumeLots) : '--'],
      ['成交值', q && q.turnoverYuan ? Fmt.money(q.turnoverYuan) : '--'],
      ['資料日', q && q.date ? Fmt.mmdd(D.rocToIso(q.date)) : (c ? Fmt.mmdd(c.dataDate) : '--')],
      ['來源', S.quoteSource || '--']
    ].map(([k, v]) => '<div><span class="k">' + k + '</span> <span class="v">' + esc(v) + '</span></div>').join('');
    const navLabel = d.list.length > 1 ? '<span class="nav-pos">' + esc(d.sourceLabel || '清單') + ' ' + (d.index + 1) + '/' + d.list.length + '</span>' : '';
    const staleWarn = c && c.dataDate && c.dataDate < D.expectedLastBarDate()
      ? '<div class="stale-warn">⚠ 非今日資料：日K最新為 ' + Fmt.dateSlash(c.dataDate) + '（資料源延遲或休市），評分以該日計算。</div>' : '';
    return '<div class="detail-nav">' +
      '<button class="nav-btn" id="d-back">‹ 返回</button>' +
      (d.list.length > 1 ? '<button class="nav-btn" id="d-prev">‹ 上一檔</button>' + navLabel + '<button class="nav-btn" id="d-next">下一檔 ›</button>' : '') +
      '<span class="spacer"></span>' +
      '<button class="mini-btn" id="d-watch">' + (inWatch ? '★ 已在自選' : '☆ 加入自選') + '</button></div>' + staleWarn +
      '<div class="detail-head"><div class="dh-top"><span class="dh-name">' + esc(m.name) + '</span><span class="muted">' + esc(d.code) + (d.ex === 'otc' ? '・上櫃' : '・上市') + '</span>' +
      '<span class="dh-price ' + chgClass(chg) + '">' + Fmt.price(price) + '</span>' + detailLow10Html(c, price) +
      '<span class="dh-chg ' + chgClass(chg) + '">' + (chg != null ? (chg >= 0 ? '▲' : '▼') + ' ' + Fmt.price(Math.abs(chg)) + '（' + Fmt.pct(pct) + '）' : '') + '</span>' +
      (c && c.liveBars.length >= 25 ? '<span class="score-badge ' + scoreBadgeClass(c.score.total) + '">' + c.score.total + '</span><span class="muted">' + esc(c.score.label) + '</span>'
        : c ? '<span class="score-badge na">資料不足</span>' : '') +
      detailVolumeBadgeHtml(d, q, c) + detailHoldBadgeHtml(d, q, c) + prevLimitBadgeHtml(d.code) +
      '<span class="spacer" style="flex:1"></span><button class="judge-btn" id="btn-judge">即時判斷</button></div>' +
      '<div class="dh-grid">' + grid + '</div>' +
      '<div class="dh-chips" id="dh-chips"></div><div class="dh-sector" id="dh-sector"></div>' + judgePanelHtml() + '</div>';
  }
  function renderDetailHead() {
    const head = $('detail-head-wrap');
    if (!head) return;
    head.innerHTML = detailHeadHtml();
    bindDetailHead();
    renderStickyBar();
  }
  function renderStickyBar() {
    const bar = $('sticky-bar');
    const d = S.detail;
    if (!bar || !d || d.kind !== 'tw') return;
    const m = metaOf(d.code);
    const q = quoteOf(d.code);
    const c = S.computed.get(d.code.toUpperCase());
    const price = q && q.price != null ? q.price : (c && c.liveBars.length ? c.liveBars[c.liveBars.length - 1].close : null);
    const pct = q ? D.quoteChangePct(q) : null;
    const inWatch = S.watchlist.includes(d.code);
    bar.innerHTML = '<button class="nav-btn" id="sb-back">‹</button>' +
      '<span class="sb-name">' + esc(m.name) + '</span><span class="muted">' + esc(d.code) + '</span>' +
      '<span class="sb-price ' + chgClass(pct) + '">' + Fmt.price(price) + '</span>' +
      '<span class="' + chgClass(pct) + '">' + Fmt.pct(pct) + '</span>' +
      '<span class="spacer"></span>' +
      (d.list.length > 1 ? '<button class="nav-btn" id="sb-prev">‹</button><button class="nav-btn" id="sb-next">›</button>' : '') +
      '<button class="nav-btn" id="sb-watch">' + (inWatch ? '★' : '☆') + '</button>' +
      '<button class="nav-btn" id="sb-refresh">↻</button>';
    $('sb-back').addEventListener('click', () => { S.judge = null; showView(d.returnView || 'home'); });
    const pv = $('sb-prev'), nx = $('sb-next');
    if (pv) pv.addEventListener('click', () => navDetail(-1));
    if (nx) nx.addEventListener('click', () => navDetail(1));
    $('sb-watch').addEventListener('click', () => $('d-watch') && $('d-watch').click());
    $('sb-refresh').addEventListener('click', manualRefresh);
  }
  window.addEventListener('scroll', () => {
    const bar = $('sticky-bar');
    if (!bar) return;
    bar.classList.toggle('hidden', !(S.detail && S.detail.kind === 'tw' && window.scrollY > 240));
  }, { passive: true });
  // Rapid-tap gate (APK DetailNavGate): taps queue the latest target index.
  let navPending = null;
  function navDetail(delta) {
    const d = S.detail;
    if (!d || d.list.length < 2) return;
    const base = navPending != null ? navPending : d.index;
    const target = ((base + delta) % d.list.length + d.list.length) % d.list.length; // wrap both ends
    navPending = target;
    const t = d.list[target];
    openDetail(t.code, t.ex, d.list, d.returnView, d.sourceLabel);
  }
  function bindDetailHead() {
    const d = S.detail;
    $('d-back').addEventListener('click', () => { S.judge = null; showView(d.returnView || 'home'); });
    const pv = $('d-prev'), nx = $('d-next');
    if (pv) pv.addEventListener('click', () => navDetail(-1));
    if (nx) nx.addEventListener('click', () => navDetail(1));
    $('d-watch').addEventListener('click', () => {
      if (S.watchlist.includes(d.code)) { S.watchlist = S.watchlist.filter(c => c !== d.code); toast('已移出自選'); }
      else { S.watchlist.push(d.code); toast('已加入自選'); }
      LS.set('watchlist', S.watchlist);
      renderDetailHead(); renderWatch();
    });
    $('btn-judge').addEventListener('click', runJudge);
    const rr = $('judge-rerun'), jc = $('judge-close'), jr = $('judge-retry');
    if (rr) rr.addEventListener('click', runJudge);
    if (jr) jr.addEventListener('click', runJudge);
    if (jc) jc.addEventListener('click', () => { S.judge = null; renderDetailHead(); });
  }
  async function openDetail(code, ex, list, returnView, sourceLabel) {
    const listCtx = (list && list.length ? list : [{ code, name: metaOf(code).name, ex }])
      .map(x => ({ code: x.code, name: x.name || metaOf(x.code).name, ex: x.ex || metaOf(x.code).ex }));
    let index = listCtx.findIndex(x => x.code === code);
    if (index < 0) { listCtx.push({ code, name: metaOf(code).name, ex }); index = listCtx.length - 1; }
    navPending = index;
    S.detail = { code, ex, list: listCtx, index, kind: 'tw', returnView: returnView || currentView(),
      sourceLabel: sourceLabel || (listCtx === S.ranking || (list && list === S.ranking) ? '排行' : '清單') };
    S.judge = null;
    showView('detail');
    $('view-detail').innerHTML = '<div id="sticky-bar" class="sticky-bar hidden"></div><div id="detail-head-wrap"></div><div id="detail-body"><div class="card"><div class="loading">個股資料載入中…</div></div></div>';
    renderDetailHead();
    await refreshDetailQuote(code, ex);
    renderDetailHead();
    try {
      await Promise.race([ensureComputed(code, ex, { full: true }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('detail timeout')), 25000))]);
    } catch (e) {
      // Never an infinite 載入中: show retry; background fetch keeps
      // filling the cache so the retry/next open paints from cache.
      if (S.detail && S.detail.code === code) {
        const body = $('detail-body');
        if (body && !S.computed.has(code.toUpperCase())) {
          body.innerHTML = '<div class="card"><div class="err">資料源逾時（證交所連線異常），暫時抓不到日K。報價仍可參考上方即時價。</div>' +
            '<button class="mini-btn" id="detail-retry">重試</button></div>';
          const rb = $('detail-retry');
          if (rb) rb.addEventListener('click', () => openDetail(code, ex, list, returnView, sourceLabel));
        }
      }
    }
    if (!S.detail || S.detail.code !== code) return;
    renderDetailHead();
    renderDetailBody(true);
    // Ranking/watch are hidden behind the detail view: mark dirty
    // instead of rebuilding 200 rows nobody can see (showView flush
    // re-renders on return; the tick keeps quotes fresh meanwhile).
    viewDirty.home = true; viewDirty.watch = true;
  }
  function currentView() {
    for (const v of ['home', 'watch', 'penguin', 'after', 'intl', 'info']) {
      if (!$('view-' + v).classList.contains('hidden')) return v;
    }
    return 'home';
  }
  function renderDetailBody(rebuildChart) {
    const d = S.detail;
    if (!d || d.kind !== 'tw') return;
    const body = $('detail-body');
    if (!body) return;
    const c = S.computed.get(d.code.toUpperCase());
    const q = quoteOf(d.code);
    if (!c) { body.innerHTML = '<div class="card"><div class="loading">計算中…</div></div>'; return; }
    if (!c.liveBars.length) {
      body.innerHTML = '<div class="card"><div class="err">日K資料暫時抓不到（資料源連線異常或額度限制），評分與線型評比無法計算。報價仍可參考上方即時價。</div>' +
        '<button class="mini-btn" id="bars-retry">重試</button></div>';
      const rb = $('bars-retry');
      if (rb) rb.addEventListener('click', async () => {
        rb.disabled = true; rb.textContent = '重試中…';
        S.computed.delete(d.code.toUpperCase());
        await ensureComputed(d.code, d.ex, { full: true, force: true });
        renderDetailHead(); renderDetailBody(true);
      });
      return;
    }
    const advice = c.verdict ? c.verdict.priceAdvice : null;
    // Desktop two-column: charts left, verdict/chips right (wrappers are
    // display:contents on mobile, so the mobile layout is unchanged).
    let mainHtml = '';
    let sideHtml = '';
    if (c.barsStaleFallback) {
      mainHtml += '<div class="card"><div class="err">資料源逾時，顯示快取日K（至 ' +
        Fmt.dateSlash(c.barsFallbackDate || c.dataDate) + '）；背景更新中，下次開啟自動換新。</div></div>';
    }
    // minutes
    mainHtml += '<div class="card"><div class="card-head minutes-head"><h2>分時走勢</h2><span class="muted" id="minutes-note"></span>' +
      '<button class="mini-btn" id="graybuy-toggle">灰買：' + (showGrayBuyPref() ? '開' : '關') + '</button>' +
      '<button class="mini-btn" id="sig-toggle">訊號：' + (showSignalsPref() ? '開' : '關') + '</button>' +
      '<button class="mini-btn" id="k2-toggle">兩分K：' + (show2MinKPref() ? '開' : '關') + '</button></div>' +
      '<canvas class="minutes" id="minutes-canvas"></canvas>' +
      '<div id="replay-bar" class="replay-bar" hidden>' +
      '<button class="mini-btn" id="replay-play">▶ 回放</button>' +
      '<button class="mini-btn replay-speed" data-speed="1">1x</button>' +
      '<button class="mini-btn replay-speed" data-speed="2">2x</button>' +
      '<button class="mini-btn replay-speed" data-speed="4">4x</button>' +
      '<input type="range" id="replay-scrub" min="0" max="100" value="100" aria-label="回放進度">' +
      '<span class="replay-time" id="replay-time"></span>' +
      '<button class="mini-btn" id="replay-exit" hidden>結束</button>' +
      '<button class="mini-btn" id="replay-download">⬇ 下載分享影片</button></div>' +
      '<div id="sig-list"></div></div>';
    // K chart
    const savedSub = LS.get('detail_subplot', 'volume');
    mainHtml += '<div class="card" id="k-card"><div class="card-head k-card-head"><h2>技術線型評比</h2><span class="muted" id="k-data-date">' + chartDataLabel(c.chartBars || c.liveBars) + '</span>' +
      '<span class="k-head-actions">' +
      '<button class="mini-btn" id="daily-sig-toggle">買賣：' + (showDailySignalsPref() ? '開' : '關') + '</button>' +
      '<button class="mini-btn" id="pattern-toggle">型態：' + (showPatternsPref() ? '開' : '關') + '</button>' +
      '<button class="mini-btn" id="chart-full">全螢幕</button></span></div>' +
      '<div class="period-tools" id="k-period-tools">' +
      '<button data-kp="min">即時</button><button data-kp="day" class="active">日</button><button data-kp="week">週</button><button data-kp="month">月</button></div>' +
      '<div class="ma-legend"><span><span class="sw" style="background:#f2cc60"></span>MA5</span><span><span class="sw" style="background:#58a6ff"></span>MA10（十日線）</span><span><span class="sw" style="background:#bc8cff"></span>MA20（月線）</span><span><span class="sw" style="background:#8b949e"></span>MA60（季線）</span><span><span class="sw" style="background:#22d3ee"></span>布林通道（20,2σ）</span><span class="amber">┄ 止損/停利・移動停利（突破買）</span><span style="color:#FF2D20">▲買點</span><span style="color:#00C853">▼賣點</span></div>' +
      '<canvas class="chart" id="k-canvas"></canvas>' +
      '<div class="ohlc-readout" id="ohlc-readout"></div>' +
      '<div class="chart-tools" id="subplot-tools">' +
      [['volume', '成交量'], ['macd', 'MACD'], ['kd', 'KD'], ['rsi', 'RSI'], ['insti', '法人'], ['holder', '大戶比率']].map(([k, label]) =>
        '<button class="chip-btn' + (k === savedSub ? ' active' : '') + '" data-sub="' + k + '">' + label + '</button>').join('') +
      '<button class="chip-btn" id="chart-reset">重置縮放</button></div>' +
      '<div class="note" id="k-levels-note">紅漲綠跌・虛擬參考</div></div>';
    // verdict + score
    sideHtml += '<div class="card"><div class="card-head"><h2>老王線型評比</h2><span class="muted">十日線一條線判讀</span></div>' + verdictHtml(c.verdict, c.liveBars || c.bars) + '</div>';
    sideHtml += '<div class="card">' + scoreCardHtml('多空評分（0–100）', c.score, c.dataDate) +
      '<div class="note">線型趨勢 40＋量能 20＋籌碼 20＋動能 20。' + (c.chips && c.chips.tier === 'INSUFFICIENT' ? '籌碼資料不足，以中性計（不猜測）。' : '') + '虛擬參考，非投資建議。</div></div>';
    // 法人近20日（無資料時不顯示空卡）
    if (c.series && c.series.length) {
      sideHtml += '<div class="card"><div class="card-head"><h2>三大法人近 20 日</h2><span class="muted" id="insti-note"></span></div><div id="insti-box"></div></div>';
    }
    // margin / sbl / valuation / holder
    sideHtml += '<div class="card"><div class="card-head"><h2>融資融券・借券・估值・大戶</h2></div><div id="extra-box"><div class="loading">載入中…</div></div></div>';
    sideHtml += '<div class="card"><div class="card-head"><h2>主力券商進出</h2></div><div id="mainforce-box"><div class="loading">載入中…</div></div></div>';
    // sector peers
    const sec = S.sectorInfo.get(d.code);
    if (sec) {
      const peers = [...S.sectorInfo.entries()].filter(([code, s]) => s.industry === sec.industry && code !== d.code).slice(0, 10);
      if (peers.length) {
        sideHtml += '<div class="card"><div class="card-head"><h2>同產業：' + esc(sec.industry) + '</h2></div>' +
          peers.map(([code, s]) => stockRowHtml(code, s.name, s.ex, null)).join('') + '</div>';
      }
    }
    body.innerHTML = '<div class="detail-cols"><div class="detail-main">' + mainHtml + '</div><div class="detail-side">' + sideHtml + '</div></div>';
    paintDayCandles(body);
    MiniDaily.refresh(body);
    // chart wiring
    const canvas = $('k-canvas');
    const instiByDate = {};
    if (c.series) for (const s of c.series) instiByDate[s.date] = { foreign: s.foreignLots, trust: s.trustLots, dealer: s.dealerLots };
    const holderByDate = {};
    for (const pt of D.holderSeries(d.code)) holderByDate[pt.date] = pt.pct;
    if (S.holder && S.holder.changes[d.code]) {
      const ch = S.holder.changes[d.code];
      const prevIso = D.rocToIso(S.holder.prevWeek), latestIso = D.rocToIso(S.holder.latestWeek);
      if (prevIso && holderByDate[prevIso] == null) holderByDate[prevIso] = ch.pctPrev;
      if (latestIso) holderByDate[latestIso] = ch.pctNow;
    }
    let kPeriod = 'day';
    let kBars = c.chartBars || c.liveBars;
    const readoutFor = (bar) => {
      const el = $('ohlc-readout');
      if (!el) return;
      const idx = kBars.findIndex(b => b.date === bar.date);
      const prev = idx > 0 ? kBars[idx - 1] : null;
      const chgPct = prev ? (bar.close / prev.close - 1) * 100 : null;
      const closes = kBars.map(b => b.close);
      const ma = n => { const s = window.Indicators.sma(closes, n); return s[idx] != null ? Fmt.price(s[idx]) : '--'; };
      el.innerHTML = '<b>' + Fmt.dateSlash(bar.date) + '</b> 開 <b>' + Fmt.price(bar.open) + '</b> 高 <b>' + Fmt.price(bar.high) + '</b> 低 <b>' + Fmt.price(bar.low) + '</b> 收 <b class="' + chgClass(chgPct) + '">' + Fmt.price(bar.close) + '（' + Fmt.pct(chgPct) + '）</b> 量 <b>' + Fmt.lots(Math.round(bar.volumeShares / 1000)) + '</b>' + barStateSuffix(bar) +
        (kPeriod === 'day' && showDailySignalsPref() ? (() => { const sg = window.KChart.dailySignals(kBars).find(x => x.date === bar.date); return sg ? '<br><b class="' + (sg.side === 'buy' ? 'up' : 'down') + '">' + sg.label + '</b>' : ''; })() : '') +
        '<br><span class="muted">MA5 ' + ma(5) + '・MA10 ' + ma(10) + '・MA20 ' + ma(20) + '・MA60 ' + ma(60) + '</span>';
    };
    S.chart = window.KChart.create(canvas, { onSelect: readoutFor });
    // Daily-K levels: exactly one target line + one stop line.
    // Breakout stocks: target = 移動停利 (replaces generic 停利).
    // Stop = advice stop when it exists; advice gives none when
    // MA10 is above price (e.g. 欣興 3037 MA10 598.9 > 561, verdict
    // NOBUY) — then derive from the intraday exit line actually in
    // force: VWAP （均價線， 縮口真賣線）, else the breakout price.
    // Penguin breakout holdings: MA10 if below price, else -5% hard
    // stop. Source is labeled on the line and in the note below.
    const kLevels = () => {
      const refPrice = (quoteOf(d.code) && quoteOf(d.code).price) ||
        (kBars.length ? kBars[kBars.length - 1].close : null);
      const adviceStop = advice && advice.stopPrice != null && refPrice && advice.stopPrice < refPrice
        ? { stopPrice: advice.stopPrice, stopLabel: '止損' } : null;
      const pt = penguinTrailingFor(d.code);
      if (pt) {
        const ma10 = c.verdict && c.verdict.ma10 != null ? c.verdict.ma10 : null;
        const stop = adviceStop ||
          (ma10 != null && refPrice && ma10 < refPrice
            ? { stopPrice: Math.round(ma10 * 100) / 100, stopLabel: '止損（十日線）' }
            : { stopPrice: Math.round(pt.holding.avgCost * 0.95 * 100) / 100, stopLabel: '止損（硬停損-5%）' });
        return { targetPrice: pt.level, targetLabel: pt.label, ...stop };
      }
      const bi = breakoutInfoFor(d.code);
      if (bi) {
        let stop = adviceStop;
        if (!stop && bi.ma10Price != null && refPrice && bi.ma10Price < refPrice) {
          stop = { stopPrice: bi.ma10Price, stopLabel: '止損（十日線）' };
        }
        if (!stop && bi.vwap != null && refPrice && bi.vwap < refPrice) {
          stop = { stopPrice: Math.round(bi.vwap * 100) / 100, stopLabel: '止損（均價線）' };
        }
        if (!stop && bi.sig && bi.sig.price > 0 && refPrice && bi.sig.price < refPrice) {
          stop = { stopPrice: bi.sig.price, stopLabel: '止損（突破點）' };
        }
        return { targetPrice: bi.level, targetLabel: '移動停利', ...(stop || { stopPrice: null, stopLabel: '止損' }) };
      }
      return { targetPrice: advice ? advice.targetPrice : null, targetLabel: '停利',
        stopPrice: advice ? advice.stopPrice : null, stopLabel: '止損' };
    };
    const applyKData = () => {
      const lv = kLevels();
      S.chart.setData(kBars, { instiByDate, holderByDate, showDailySignals: kPeriod === 'day' && showDailySignalsPref(),
        patterns: kPeriod === 'day' ? patternOverlayFor(c.chartBars || c.liveBars) : [],
        ...lv, breakoutTargetPrice: advice ? advice.breakoutTargetPrice : null });
      const note = $('k-levels-note');
      if (note) note.textContent = (lv.targetLabel !== '停利' && lv.targetPrice != null)
        ? lv.targetLabel + ' ' + Fmt.price(lv.targetPrice) +
          (lv.stopPrice != null ? '・' + lv.stopLabel + ' ' + Fmt.price(lv.stopPrice) : '') +
          '・紅漲綠跌・虛擬參考'
        : '紅漲綠跌・虛擬參考';
      S.chart.setSubplot(LS.get('detail_subplot', 'volume'));
      if (kBars.length) readoutFor(kBars[kBars.length - 1]);
    };
    applyKData();
    // Live forming-candle refresh (quote ticks): rebuild chart bars
    // from the fresh quote and update in place, keeping zoom/pan.
    S.detailChartRefresh = () => {
      const cc = S.computed.get(d.code.toUpperCase());
      if (!cc || !S.chart) return;
      const fresh = window.LiveJudge.withFormingBar(cc.bars, quoteOf(d.code));
      cc.chartBars = fresh;
      kBars = aggregateBars(fresh, kPeriod);
      S.chart.updateBars(kBars, { instiByDate, holderByDate, showDailySignals: kPeriod === 'day' && showDailySignalsPref(),
        patterns: kPeriod === 'day' ? patternOverlayFor(fresh) : [],
        ...kLevels(), breakoutTargetPrice: advice ? advice.breakoutTargetPrice : null });
      const lbl = $('k-data-date');
      if (lbl) lbl.textContent = chartDataLabel(fresh);
    };
    $('k-period-tools').querySelectorAll('[data-kp]').forEach(btn => {
      btn.addEventListener('click', () => {
        const p = btn.getAttribute('data-kp');
        $('k-period-tools').querySelectorAll('[data-kp]').forEach(b => b.classList.toggle('active', b === btn));
        if (p === 'min') {
          const mc = $('minutes-canvas');
          if (mc) mc.scrollIntoView({ behavior: 'smooth', block: 'center' });
          return;
        }
        kPeriod = p;
        kBars = aggregateBars(c.chartBars || c.liveBars, p);
        applyKData();
      });
    });
    $('subplot-tools').querySelectorAll('[data-sub]').forEach(btn => {
      btn.addEventListener('click', () => {
        $('subplot-tools').querySelectorAll('[data-sub]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        LS.set('detail_subplot', btn.getAttribute('data-sub'));
        S.chart.setSubplot(btn.getAttribute('data-sub'));
      });
    });
    $('chart-reset').addEventListener('click', () => S.chart.resetView());
    const dailySigToggle = $('daily-sig-toggle');
    if (dailySigToggle) dailySigToggle.addEventListener('click', () => {
      LS.set('show_daily_signals', !showDailySignalsPref());
      dailySigToggle.textContent = '買賣：' + (showDailySignalsPref() ? '開' : '關');
      applyKData();
    });
    const patternToggle = $('pattern-toggle');
    if (patternToggle) patternToggle.addEventListener('click', () => {
      LS.set('show_patterns', !showPatternsPref());
      patternToggle.textContent = '型態：' + (showPatternsPref() ? '開' : '關');
      applyKData();
    });
    $('chart-full').addEventListener('click', () => {
      const card = $('k-card');
      if (card && card.requestFullscreen) card.requestFullscreen().catch(() => toast('此瀏覽器不支援全螢幕'));
      else toast('此瀏覽器不支援全螢幕');
    });
    // minutes: seed from MinuteStore (weekend/offline shows last trading day),
    // then fetch fresh, persist, and render with 買/賣 markers + signal list.
    // 回放 (user 2026-12-31): post-close only (13:30後才出現； viewing
    // a past session also counts). Speeds 1x/2x/4x (user 2026-12-31, 8x too fast):
    // Nx = N minutes of data per 250ms tick (1x ~67s, 2x ~34s, 4x ~17s full day). Signals appear
    // in sync via untilEpoch; scrub to any minute for backtesting.
    const replay = { pts: [], dateIso: null, idx: -1, speed: 1, timer: null, active: false };
    const replayVisible = dateIso => !!dateIso &&
      (dateIso < D.todayIso() || (dateIso === D.todayIso() && taipeiNowMinutes() >= 13 * 60 + 30));
    const replayStopTimer = () => { if (replay.timer) { clearInterval(replay.timer); replay.timer = null; } };
    const replayPaint = () => {
      const mc = $('minutes-canvas'); if (!mc || !replay.pts.length) return;
      const cut = replay.pts[Math.max(0, Math.min(replay.idx, replay.pts.length - 1))];
      renderMinutesWithSignals(mc, replay.pts, q ? q.prevClose : null,
        { listEl: $('sig-list'), listKey: d.code, detailCode: d.code, untilEpoch: cut.epochSec,
          prevDayVolumeLotsOf: iso => prevDayVolumeLotsOf(d.code, iso) });
      const t = $('replay-time');
      if (t) t.textContent = hmOf(cut.epochSec) + '・' + Fmt.price(cut.close);
      const sc = $('replay-scrub');
      if (sc && replay.pts.length > 1) sc.value = String(Math.round(replay.idx / (replay.pts.length - 1) * 100));
      const note = $('minutes-note');
      if (note) note.textContent = '回放中 ' + hmOf(cut.epochSec) + '（訊號同步出現・回測用）';
    };
    const replaySetPlaying = playing => {
      replayStopTimer();
      const btn = $('replay-play');
      if (btn) btn.textContent = playing ? '⏸ 暫停' : (replay.active ? '▶ 繼續' : '▶ 回放');
      if (!playing) return;
      replay.timer = setInterval(() => {
        if (!S.detail || S.detail.code !== d.code || !$('minutes-canvas')) { replayStopTimer(); return; }
        replay.idx += replay.speed;
        if (replay.idx >= replay.pts.length - 1) {
          replay.idx = replay.pts.length - 1; replayPaint(); replaySetPlaying(false);
          const b2 = $('replay-play'); if (b2) b2.textContent = '▶ 重播';
          return;
        }
        replayPaint();
      }, 250);
    };
    const renderDetailMinutes = (points, dateIso) => {
      const mc = $('minutes-canvas');
      if (!mc) return;
      const sess = sessionWindow(points);
      if (sess.points.length) { replay.pts = sess.points; replay.dateIso = dateIso || sess.dateIso; }
      const bar = $('replay-bar');
      if (bar) bar.hidden = !replayVisible(replay.dateIso);
      if (replay.active) { replayPaint(); return; } // refresh must not overwrite replay
      renderMinutesWithSignals(mc, points, q ? q.prevClose : null, { listEl: $('sig-list'), listKey: d.code, detailCode: d.code, prevDayVolumeLotsOf: iso => prevDayVolumeLotsOf(d.code, iso) });
      const note = $('minutes-note');
      if (note) {
        note.textContent = points && points.length
          ? (dateIso === D.todayIso() ? '今日盤中走勢' : Fmt.mmdd(dateIso) + ' 盤中走勢' +
              (inSession() ? '（今日分時資料更新中）' : '')) + '・藍線為均價線（VWAP）・橘線為四分MA5（訊號開啟時）・紫線為兩分MA5（可開關，預設關）・下方為每分鐘成交量・黃▼=攻擊量・▲=突破買'
          : '尚無分時資料';
      }
    };
    const storedMin = MinuteStore.latest(d.code);
    if (storedMin) renderDetailMinutes(storedMin.points, storedMin.dateIso);
    else {
      const n0 = $('minutes-note'); if (n0) n0.textContent = '分時資料載入中…';
      const l0 = $('sig-list'); if (l0) l0.innerHTML = '<div class="note">分時資料載入中…</div>';
      window.KChart.drawMinutes($('minutes-canvas'), [], q ? q.prevClose : null, {});
    }
    const grayBuyToggle = $('graybuy-toggle');
    if (grayBuyToggle) grayBuyToggle.addEventListener('click', () => {
      LS.set('show_gray_buy', !showGrayBuyPref());
      grayBuyToggle.textContent = '灰買：' + (showGrayBuyPref() ? '開' : '關');
      const cur = MinuteStore.latest(d.code);
      if (cur) renderDetailMinutes(cur.points, cur.dateIso);
    });
    const sigToggle = $('sig-toggle');
    if (sigToggle) sigToggle.addEventListener('click', () => {
      LS.set('show_signals', !showSignalsPref());
      sigToggle.textContent = '訊號：' + (showSignalsPref() ? '開' : '關');
      const cur = MinuteStore.latest(d.code);
      if (cur) renderDetailMinutes(cur.points, cur.dateIso);
    });
    const k2Toggle = $('k2-toggle');
    if (k2Toggle) k2Toggle.addEventListener('click', () => {
      LS.set('show_2min_k', !show2MinKPref());
      k2Toggle.textContent = '兩分K：' + (show2MinKPref() ? '開' : '關');
      const cur = MinuteStore.latest(d.code);
      if (cur) renderDetailMinutes(cur.points, cur.dateIso);
    });
    const replayPlay = $('replay-play');
    if (replayPlay) replayPlay.addEventListener('click', () => {
      if (!replay.pts.length) return;
      if (replay.timer) { replaySetPlaying(false); return; }
      if (!replay.active || replay.idx >= replay.pts.length - 1) replay.idx = 0;
      replay.active = true;
      const ex = $('replay-exit'); if (ex) ex.hidden = false;
      replayPaint(); replaySetPlaying(true);
    });
    document.querySelectorAll('.replay-speed').forEach(b => {
      if (Number(b.getAttribute('data-speed')) === replay.speed) b.classList.add('primary');
      b.addEventListener('click', () => {
        replay.speed = Number(b.getAttribute('data-speed')) || 1;
        document.querySelectorAll('.replay-speed').forEach(x => x.classList.toggle('primary', x === b));
      });
    });
    const replayScrub = $('replay-scrub');
    if (replayScrub) replayScrub.addEventListener('input', () => {
      if (!replay.pts.length) return;
      replay.active = true;
      const ex = $('replay-exit'); if (ex) ex.hidden = false;
      replay.idx = Math.round(Number(replayScrub.value) / 100 * (replay.pts.length - 1));
      replayPaint();
    });
    const replayExit = $('replay-exit');
    if (replayExit) replayExit.addEventListener('click', () => {
      replayStopTimer(); replay.active = false; replay.idx = -1;
      replayExit.hidden = true;
      const btn = $('replay-play'); if (btn) btn.textContent = '▶ 回放';
      const t = $('replay-time'); if (t) t.textContent = '';
      const cur = MinuteStore.latest(d.code);
      if (cur) renderDetailMinutes(cur.points, cur.dateIso);
    });

    // 下載分享影片 (user 2027-01-01): render the replay into a
    // 720x960 portrait video (stock name/date/price + chart with
    // signals appearing in sync) at the selected 1x/2x/4x speed.
    // Frame step = speed points per 100ms frame, so 2x/4x videos
    // are 1/2 and 1/4 the length of 1x. Generation is realtime
    // (MediaRecorder); when done the button becomes 分享影片 so
    // navigator.share runs inside a fresh user tap (transient
    // activation expires during recording), else it downloads.
    const replayDl = $('replay-download');
    let replayVideo = null; // {blob, name} ready to share/download
    let replayExporting = false, replayExportCancel = false;
    if (replayDl) replayDl.addEventListener('click', async () => {
      if (replayExporting) { replayExportCancel = true; return; }
      if (replayVideo) {
        const file = new File([replayVideo.blob], replayVideo.name, { type: replayVideo.blob.type });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          try { await navigator.share({ files: [file], title: replayVideo.name }); return; }
          catch (e) { if (e && e.name === 'AbortError') return; }
        }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(replayVideo.blob); a.download = replayVideo.name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        return;
      }
      if (!replay.pts.length) { toast('分時資料還沒載入，稍等再試'); return; }
      if (!window.MediaRecorder || !document.createElement('canvas').captureStream) {
        toast('此瀏覽器不支援影片產生，請用 Chrome 開啟'); return;
      }
      replayStopTimer();
      const speed = replay.speed || 1;
      const pts = replay.pts, dateIso = replay.dateIso || '';
      const meta = metaOf(d.code);
      const mime = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm']
        .find(m => { try { return MediaRecorder.isTypeSupported(m); } catch (e) { return false; } }) || '';
      const out = document.createElement('canvas'); out.width = 720; out.height = 960;
      const octx = out.getContext('2d');
      const tmp = document.createElement('canvas');
      tmp.style.cssText = 'position:fixed;left:-10000px;top:0;width:360px;height:300px;visibility:hidden'; // rendered small, upscaled 2x so chart labels stay readable in video
      document.body.appendChild(tmp);
      const stream = out.captureStream(0);
      const track = stream.getVideoTracks()[0];
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 2500000 } : { videoBitsPerSecond: 2500000 });
      const chunks = []; rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
      const stopped = new Promise(r => { rec.onstop = r; });
      replayExporting = true; replayExportCancel = false;
      replayDl.dataset.state = 'recording'; replayDl.dataset.speed = String(speed);
      let frames = 0;
      const paintFrame = idx => {
        const cut = pts[idx];
        renderMinutesWithSignals(tmp, pts, q ? q.prevClose : null,
          { listEl: null, listKey: d.code, detailCode: d.code, untilEpoch: cut.epochSec,
            prevDayVolumeLotsOf: iso => prevDayVolumeLotsOf(d.code, iso) });
        octx.fillStyle = '#0d1117'; octx.fillRect(0, 0, 720, 960);
        octx.fillStyle = '#e6edf3'; octx.font = 'bold 30px sans-serif';
        octx.fillText('達達即時看盤・分時走勢回放', 24, 48);
        octx.font = 'bold 44px sans-serif';
        octx.fillText(meta.name + ' ' + d.code, 24, 108);
        octx.font = '24px sans-serif'; octx.fillStyle = '#8b949e';
        octx.fillText(Fmt.dateSlash(dateIso) + '・' + speed + 'x 回放・訊號同步出現', 24, 146);
        const up = !(q && q.prevClose) || cut.close >= q.prevClose;
        octx.fillStyle = up ? '#f85149' : '#3fb950'; octx.font = 'bold 56px sans-serif';
        octx.fillText(Fmt.price(cut.close), 24, 214);
        octx.fillStyle = '#e6edf3'; octx.font = 'bold 34px sans-serif';
        octx.fillText(hmOf(cut.epochSec), 560, 214);
        octx.fillStyle = '#161b22'; octx.fillRect(20, 236, 680, 600);
        octx.drawImage(tmp, 20, 236, 680, 600);
        octx.fillStyle = '#21262d'; octx.fillRect(24, 864, 672, 10);
        octx.fillStyle = '#58a6ff'; octx.fillRect(24, 864, 672 * (pts.length > 1 ? idx / (pts.length - 1) : 1), 10);
        octx.fillStyle = '#8b949e'; octx.font = '22px sans-serif';
        octx.fillText('虛擬參考・非投資建議', 24, 918);
        if (track && track.requestFrame) track.requestFrame();
        frames++;
      };
      try {
        rec.start(250);
        for (let idx = 0; idx < pts.length; idx += speed) {
          if (replayExportCancel || !S.detail || S.detail.code !== d.code) break;
          paintFrame(idx);
          replayDl.textContent = '產生影片 ' + Math.round(idx / (pts.length - 1) * 100) + '%（點我取消）';
          await new Promise(r => setTimeout(r, 100));
        }
        if (!replayExportCancel && S.detail && S.detail.code === d.code) {
          paintFrame(pts.length - 1);
          await new Promise(r => setTimeout(r, 350)); // hold final frame
        }
      } finally {
        try { rec.stop(); } catch (e) {}
        await stopped;
        tmp.remove();
        replayExporting = false;
      }
      if (replayExportCancel || !chunks.length) {
        replayDl.textContent = '⬇ 下載分享影片'; replayDl.dataset.state = 'idle';
        toast('影片產生已取消'); return;
      }
      const type = (mime || 'video/webm').split(';')[0];
      const ext = type === 'video/mp4' ? 'mp4' : 'webm';
      const blob = new Blob(chunks, { type });
      replayVideo = { blob, name: d.code + meta.name + '-' + dateIso.replace(/-/g, '') + '-走勢回放-' + speed + 'x.' + ext };
      replayDl.textContent = '⬇ 分享影片（' + speed + 'x・點我）';
      replayDl.dataset.state = 'ready';
      replayDl.dataset.size = String(blob.size);
      replayDl.dataset.type = type;
      replayDl.dataset.frames = String(frames);
      toast('影片產生完成，點「分享影片」傳給別人');
    });

    const loadDetailMinutes = (force) => {
      D.fetchTwMinutes(d.code, d.ex, q ? q.prevClose : null, { force: !!force }).then(m => {
        if (!m || !m.points.length) {
          const stored = MinuteStore.latest(d.code);
          if (!stored) {
            const n1 = $('minutes-note'); if (n1) n1.textContent = '分時資料暫時無法取得';
            minutesRetry($('sig-list'), loadDetailMinutes);
          } else if (inSession() && stored.dateIso !== D.todayIso()) {
            // Never silently present yesterday as current in-session.
            renderDetailMinutes(stored.points, stored.dateIso);
          }
          return;
        }
        MinuteStore.save(d.code, m.points);
        const fresh = sessionWindow(m.points);
        const latest = MinuteStore.latest(d.code);
        // Fresh session wins when it is newer (e.g. today's first bars
        // vs yesterday's stored session).
        if (fresh.dateIso && (!latest || fresh.dateIso >= latest.dateIso)) {
          renderDetailMinutes(fresh.points, fresh.dateIso);
        } else if (latest) renderDetailMinutes(latest.points, latest.dateIso);
        else renderDetailMinutes(m.points, fresh.dateIso);
      }).catch(() => {
        const stored = MinuteStore.latest(d.code);
        if (!stored) {
          const n1 = $('minutes-note'); if (n1) n1.textContent = '分時資料暫時無法取得';
          minutesRetry($('sig-list'), loadDetailMinutes);
        } else if (inSession() && stored.dateIso !== D.todayIso()) {
          renderDetailMinutes(stored.points, stored.dateIso);
        }
      });
    };
    loadDetailMinutes();
    // Keep the detail minute chart live: refresh ~every 45s in-session
    // and after close until today's series reaches 13:30.
    armDetailMinutesRefresh(d.code, loadDetailMinutes, () => MinuteStore.latest(d.code));
    // insti table: 今日 + 近5/10/20日累計 summary, then daily rows with ▲▼
    const instiBox = $('insti-box');
    if (instiBox && c.series && c.series.length) {
      $('insti-note').textContent = '資料日 ' + Fmt.dateSlash(c.series[c.series.length - 1].date) + (d.ex === 'otc' ? '・FinMind' : '・證交所 T86');
      const sumN = (n, key) => c.series.slice(-n).reduce((s, x) => s + (x[key] || 0), 0);
      const sumRow = (label, n) => '<tr><td>' + label + '</td><td>' + instiCell(sumN(n, 'foreignLots')) + '</td><td>' + instiCell(sumN(n, 'trustLots')) + '</td><td>' + instiCell(sumN(n, 'dealerLots')) + '</td><td>' + instiCell(sumN(n, 'totalLots')) + '</td></tr>';
      instiBox.innerHTML = '<table class="kv-table"><tr><th>累計</th><th class="insti-name">外資</th><th class="insti-name">投信</th><th class="insti-name">自營商</th><th>合計</th></tr>' +
        sumRow('今日', 1) + sumRow('近5日', 5) + sumRow('近10日', 10) + sumRow('近20日', 20) + '</table>' +
        '<table class="kv-table"><tr><th>日期</th><th class="insti-name">外資</th><th class="insti-name">投信</th><th class="insti-name">自營商</th><th>合計</th></tr>' +
        c.series.slice().reverse().map(s => '<tr><td>' + Fmt.mmdd(s.date) + '</td>' +
          '<td>' + instiCell(s.foreignLots) + '</td>' +
          '<td>' + instiCell(s.trustLots) + '</td>' +
          '<td>' + instiCell(s.dealerLots) + '</td>' +
          '<td>' + instiCell(s.totalLots) + '</td></tr>').join('') +
        '</table><div class="note">單位：張。買超紅▲、賣超綠▼。' + (c.chips ? esc(c.chips.basis) : '') + '</div>';
    }
    // extras
    loadDetailExtras(d, c);
    loadDetailHeaderExtras(d, c);
    // peers binding
    body.querySelectorAll('.stock-row').forEach(row => {
      row.addEventListener('click', () => openDetail(row.getAttribute('data-code'), row.getAttribute('data-ex'), d.list, d.returnView));
    });
  }
  async function loadDetailHeaderExtras(d, c) {
    const chipsEl = $('dh-chips'), sectorEl = $('dh-sector');
    if (!chipsEl) return;
    const q = quoteOf(d.code);
    const chips = [];
    // 總量/量增量縮 (broker header): today lots vs yesterday full-day lots.
    let volText = '';
    if (q && q.volumeLots != null && c.bars.length >= 2) {
      // Yesterday = last completed bar before the QUOTE's session
      // date (liveBars are completed-only since the 2026-12-21
      // forming-bar fix). Quote date, not today: next morning the
      // quote is still yesterday's session, and b.date < today would
      // compare yesterday's volume against itself （量縮1% bug).
      const qIso = q.date && q.date.length === 8
        ? q.date.slice(0, 4) + '-' + q.date.slice(4, 6) + '-' + q.date.slice(6, 8) : D.todayIso();
      const yBar = [...c.liveBars].reverse().find(b => b.date < qIso) || c.liveBars[c.liveBars.length - 1];
      const yLots = yBar ? Math.round(yBar.volumeShares / 1000) : 0;
      if (yLots > 0) {
        const pct = (q.volumeLots - yLots) / yLots * 100;
        // Basis labeled: this % is vs yesterday; the verdict's
        // 量比 is vs the prior-20-day average.
        volText = '總量 ' + Fmt.int(q.volumeLots) + ' 張・' + (pct >= 0 ? '量增 ' : '量縮 ') + Math.abs(pct).toFixed(0) + '%（較昨日）';
        // 預估量 (user 2026-12-22): projected full-day lots =
        // cumulative ÷ typical cumulative fraction at this clock
        // time (LiveJudge pace curve — the SAME curve behind the
        // verdict's paced 量比, one volume standard). Morning
        // projection is noisy: before 09:30 show a ±35% range and
        // label it. After close the actual total stands alone.
        const mins = taipeiNowMinutes();
        if (inSession() && q.volumeLots > 0 && window.LiveJudge && window.LiveJudge.paceFractionAtMinute) {
          const frac = window.LiveJudge.paceFractionAtMinute(mins);
          if (frac > 0 && frac < 1) {
            const proj = q.volumeLots / frac;
            const prior20 = c.liveBars.filter(b => b.date < qIso).slice(-20);
            const avg20Lots = prior20.length ? prior20.reduce((s, b) => s + b.volumeShares, 0) / prior20.length / 1000 : 0;
            const fmtLots = v => v >= 10000 ? (v / 10000).toFixed(1) + '萬張' : Fmt.int(Math.round(v)) + '張';
            const vsY = '約昨日 ' + (proj / yLots).toFixed(1) + ' 倍';
            const vr = avg20Lots > 0 ? '・量比 ' + (proj / avg20Lots).toFixed(1) : '';
            volText += mins < 9 * 60 + 30
              ? '・預估量 ' + fmtLots(proj * 0.65) + '–' + fmtLots(proj * 1.35) + '（' + vsY + vr + '・早期預估波動大）'
              : '・預估量 ' + fmtLots(proj) + '（' + vsY + vr + '）';
          }
        }
      }
    }
    const rankIdx = S.ranking.findIndex(r => r.code === d.code);
    if (rankIdx >= 0 && rankIdx < 50) chips.push({ text: '熱門股（成交值第 ' + (rankIdx + 1) + '）', cls: 'chip-hot' });
    const [dayTrade, mainForce, eps] = await Promise.all([
      D.fetchDayTradeEligible(d.code, d.ex).catch(() => null),
      D.fetchMainForce(d.code, d.ex).catch(() => null),
      D.fetchEpsYoy(d.code).catch(() => null)
    ]);
    if (!$('dh-chips')) return;
    if (dayTrade && dayTrade.eligible) chips.unshift({ text: dayTrade.suspended ? '可當沖（暫停先賣後買）' : '可當沖', cls: 'chip-dt' });
    if (mainForce) {
      const buyNet = mainForce.buys.reduce((s, x) => s + Math.abs(x.netLots), 0);
      const sellNet = mainForce.sells.reduce((s, x) => s + Math.abs(x.netLots), 0);
      const totalLots = q && q.volumeLots ? q.volumeLots : null;
      const buyPct = totalLots ? buyNet / totalLots * 100 : 0;
      const sellPct = totalLots ? sellNet / totalLots * 100 : 0;
      if (buyNet > 0 || sellNet > 0) {
        chips.push(buyNet >= sellNet
          ? { text: buyPct >= 10 ? '主力熱門買超' : '主力買超', cls: 'chip-up' }
          : { text: sellPct >= 10 ? '主力熱門賣超' : '主力賣超', cls: 'chip-down' });
      }
    }
    if (eps && eps.yoyPct > 0) chips.push({ text: '獲利成長（EPS 年增 ' + eps.yoyPct.toFixed(0) + '%）', cls: 'chip-eps' });
    chipsEl.innerHTML = (volText ? '<span class="dh-vol">' + esc(volText) + '</span>' : '') +
      chips.map(ch => '<span class="dh-chip ' + ch.cls + '">' + esc(ch.text) + '</span>').join('');
    // sector line + 龍頭 (market cap from TDCC-implied shares × price)
    const sec = S.sectorInfo.get(d.code);
    if (sectorEl && sec) {
      let leaderTxt = '';
      try {
        if (!S.holder) S.holder = await D.fetchHolderChanges();
        const peers = [...S.sectorInfo.entries()].filter(([, s]) => s.industry === sec.industry);
        // Hoist the holder_snaps parse out of the peer loop: the blob
        // is multi-MB and was re-parsed once per peer (50-200x per
        // detail open). D.holderSnaps memoizes the parsed object.
        const snaps = D.holderSnaps();
        const weeks = Object.keys(snaps).sort();
        const lastSnaps = weeks.length ? snaps[weeks[weeks.length - 1]] : {};
        let best = null;
        for (const [code, s] of peers) {
          const pctNow = S.holder && S.holder.pctNow ? S.holder.pctNow[code] : null;
          const ch = S.holder && S.holder.changes[code] ? S.holder.changes[code] : null;
          const pq = quoteOf(code);
          if (pctNow == null || !ch || !pq || pq.price == null) continue;
          // total shares ≈ big-holder shares / pct (holder snaps estimate)
          const last = lastSnaps[code];
          const snapShares = last && last[0] > 0 ? last[1] / (last[0] / 100) : null;
          if (!snapShares) continue;
          const cap = snapShares * pq.price;
          if (!best || cap > best.cap) best = { code, name: s.name, cap };
        }
        if (best) leaderTxt = '・龍頭 ' + best.name + '（' + best.code + '）' + (best.code === d.code ? '（本股）' : '');
      } catch (e) { /* leader optional */ }
      if ($('dh-sector')) sectorEl.textContent = (sec.group ? sec.group + '・' : '') + sec.industry + leaderTxt;
    }
    // 主力券商 table into extras when available
    if (mainForce) {
      const mfBox = $('mainforce-box');
      if (mfBox) {
        const row = x => '<tr><td>' + esc(x.broker) + '</td><td class="' + chgClass(x.netLots) + '">' + Fmt.signedInt(x.netLots) + '</td><td>' + Fmt.int(x.buyLots) + '</td><td>' + Fmt.int(x.sellLots) + '</td></tr>';
        mfBox.innerHTML = '<div class="two-col"><div><h3 class="up">買超前十</h3><table class="kv-table"><tr><th>券商</th><th>淨買</th><th>買</th><th>賣</th></tr>' +
          mainForce.buys.slice(0, 10).map(row).join('') + '</table></div><div><h3 class="down">賣超前十</h3><table class="kv-table"><tr><th>券商</th><th>淨賣</th><th>買</th><th>賣</th></tr>' +
          mainForce.sells.slice(0, 10).map(row).join('') + '</table></div></div>' +
          '<div class="note">資料日 ' + Fmt.dateSlash(mainForce.date) + '・' + esc(mainForce.source) + '（券商層級，非分點）・單位：張。</div>';
      }
    }
  }
  async function loadDetailExtras(d, c) {
    const box = $('extra-box');
    if (!box) return;
    const [marginSnap, sbl, valuation] = await Promise.all([
      D.fetchMarginSnapshot(), d.ex === 'tse' ? D.fetchLatestSbl() : Promise.resolve(null), D.fetchValuation(d.code, d.ex)
    ]);
    if (!$('extra-box')) return;
    let marginStock = marginSnap.stocks.find(s => s.code === d.code) || null;
    if (!marginStock && d.ex === 'otc') marginStock = await D.fetchMarginStockFinmind(d.code);
    if (!S.holder) S.holder = await D.fetchHolderChanges();
    const holderCh = S.holder && S.holder.changes[d.code] ? S.holder.changes[d.code] : null;
    const holderPct = S.holder && S.holder.pctNow ? S.holder.pctNow[d.code] : null;
    let html = '<table class="kv-table">';
    if (marginStock) {
      html += '<tr><td>融資餘額</td><td>' + Fmt.lots(marginStock.marginToday) + '</td><td class="' + chgClass(marginStock.marginToday - marginStock.marginPrev) + '">' + Fmt.signedInt(marginStock.marginToday - marginStock.marginPrev) + ' 張</td></tr>' +
        '<tr><td>融券餘額</td><td>' + Fmt.lots(marginStock.shortToday) + '</td><td class="' + chgClass(marginStock.shortToday - marginStock.shortPrev) + '">' + Fmt.signedInt(marginStock.shortToday - marginStock.shortPrev) + ' 張</td></tr>' +
        (marginStock.usagePct != null ? '<tr><td>融資使用率</td><td colspan="2">' + marginStock.usagePct.toFixed(1) + '%</td></tr>' : '') +
        (marginStock.marginToday > 0 ? '<tr><td>券資比</td><td colspan="2">' + (marginStock.shortToday / marginStock.marginToday * 100).toFixed(2) + '%（融券/融資）</td></tr>' : '');
    }
    if (sbl && sbl.rows[d.code]) {
      const r = sbl.rows[d.code];
      html += '<tr><td>借券賣出餘額</td><td>' + Fmt.lots(r.sblLots) + '</td><td class="' + chgClass(r.changeLots) + '">' + (r.changeLots != null ? Fmt.signedInt(r.changeLots) + ' 張' : '') + '</td></tr>' +
        (r.soldLots != null ? '<tr><td>借券賣出（今日）</td><td colspan="2">' + Fmt.lots(r.soldLots) + '・還券 ' + Fmt.lots(r.returnedLots) + '（' + Fmt.dateSlash(sbl.date) + '）</td></tr>' : '');
    }
    if (valuation) {
      html += '<tr><td>本益比</td><td colspan="2">' + (valuation.pe != null ? valuation.pe.toFixed(2) : '--') + '</td></tr>' +
        '<tr><td>殖利率</td><td colspan="2">' + (valuation.yieldPct != null ? valuation.yieldPct.toFixed(2) + '%' : '--') + '</td></tr>' +
        '<tr><td>股價淨值比</td><td colspan="2">' + (valuation.pb != null ? valuation.pb.toFixed(2) : '--') + '</td></tr>';
    }
    if (holderPct != null) {
      html += '<tr><td>大戶持股比率（≥400張）</td><td colspan="2">' + holderPct.toFixed(2) + '%' +
        (holderCh ? '（週 ' + (holderCh.dPp >= 0 ? '+' : '') + holderCh.dPp.toFixed(2) + 'pp）' : '') + '</td></tr>';
    }
    html += '</table><div class="note">融資資料日 ' + Fmt.dateSlash(marginSnap.date) + '（約 20:30–21:00 公布）；估值資料日 ' + (valuation ? Fmt.dateSlash(valuation.date) : '--') +
      '；大戶為集保週資料（' + (S.holder ? Fmt.dateSlash(D.rocToIso(S.holder.latestWeek)) : '--') + '）。證交所未公布個股融資金額，無個股融資維持率。</div>';
    box.innerHTML = html;
  }

  // index / TXF / US detail
  async function openIndexDetail(code) {
    S.detail = { code, ex: code === 'o00' ? 'otc' : 'tse', list: [{ code, name: code === 't00' ? '加權指數' : '櫃買指數', ex: 'tse' }], index: 0, kind: 'index', returnView: 'home' };
    S.judge = null;
    showView('detail');
    const q = quoteOf(code);
    const name = code === 't00' ? '加權指數' : '櫃買指數';
    $('view-detail').innerHTML = '<div class="detail-nav"><button class="nav-btn" id="d-back">‹ 返回</button></div>' +
      '<div class="detail-head"><div class="dh-top"><span class="dh-name">' + name + '</span>' +
      '<span class="dh-price ' + chgClass(q && q.prevClose ? q.price - q.prevClose : null) + '">' + Fmt.price(q ? q.price : null) + '</span>' +
      '<span class="dh-chg ' + chgClass(q && q.prevClose ? q.price - q.prevClose : null) + '">' + (q ? Fmt.pct(D.quoteChangePct(q)) : '') + '</span></div>' +
      '<div class="note">資料來源：鉅亨即時・' + sessionLabel() + '</div></div>' +
      '<div class="detail-cols"><div class="detail-main"><div class="card"><div class="card-head"><h2>分時走勢</h2><span class="muted" id="minutes-note"></span></div><canvas class="minutes" id="minutes-canvas"></canvas><div id="sig-list"></div></div>' +
      '<div id="index-body"><div class="card"><div class="loading">指數日K載入中…</div></div></div></div><div class="detail-side" id="index-side"></div></div>';
    $('d-back').addEventListener('click', () => showView('home'));
    const renderIndexMinutes = (points, dateIso) => {
      const mc = $('minutes-canvas');
      if (!mc) return;
      const sigs = renderMinutesWithSignals(mc, points, q ? q.prevClose : null, { indexMode: true, listEl: $('sig-list'), listKey: 'index-' + code });
      const note = $('minutes-note');
      if (note) note.textContent = points && points.length
        ? (dateIso === D.todayIso() ? '今日盤中走勢' : Fmt.mmdd(dateIso) + ' 盤中走勢') +
          '・資料至 ' + hmOf(sessionWindow(points).points.slice(-1)[0].epochSec) +
          '・轉強/轉弱訊號 ' + sigs.length + ' 個'
        : '尚無分時資料';
    };
    const storedIdx = MinuteStore.latest(code);
    if (storedIdx) renderIndexMinutes(storedIdx.points, storedIdx.dateIso);
    else { const n0 = $('minutes-note'); if (n0) n0.textContent = '分時資料載入中…'; }
    const loadIndexMinutes = (force) => {
      const fetchFn = code === 't00' ? D.fetchTaiexMinutes : D.fetchOtcMinutes;
      return fetchFn(q ? q.prevClose : null, { force: !!force }).then(m => {
        if (!m || !m.points.length) {
          if (!MinuteStore.latest(code)) {
            const n1 = $('minutes-note'); if (n1) n1.textContent = '分時資料暫時無法取得';
            minutesRetry($('sig-list'), loadIndexMinutes);
          }
          return;
        }
        MinuteStore.save(code, m.points);
        const latest = MinuteStore.latest(code);
        const merged = mergeMinutePoints(latest && latest.points, m.points);
        renderIndexMinutes(merged, sessionWindow(merged).dateIso);
      }).catch(() => {
        if (!MinuteStore.latest(code)) {
          const n1 = $('minutes-note'); if (n1) n1.textContent = '分時資料暫時無法取得';
          minutesRetry($('sig-list'), loadIndexMinutes);
        }
      });
    };
    armDetailMinutesRefresh(code, loadIndexMinutes, () => MinuteStore.latest(code));
    if (code === 't00') {
      loadIndexMinutes();
      const renderIndexBody = bars => {
        if (!bars || !bars.length) return false;
        const liveBars = window.LiveJudge.completedBars(bars);
        const chartBars = window.LiveJudge.withFormingBar(bars, q);
        const ind = window.Indicators.compute(liveBars);
        const ms = marketScoreFromBars(bars);
        const score = ms ? ms.score : window.BullBear.scoreIndex(liveBars, ind);
        const verdict = window.PatternVerdict.analyze(liveBars, ind, score, null, false, true);
        const body = $('index-body');
        if (!body) return false;
        body.innerHTML =
          '<div class="card"><div class="card-head"><h2>技術線型評比</h2><span class="muted">' + chartDataLabel(chartBars) + '</span></div>' +
          '<canvas class="chart" id="k-canvas"></canvas><div class="ohlc-readout" id="ohlc-readout"></div></div>';
        const idxSide = $('index-side');
        if (idxSide) idxSide.innerHTML =
          '<div class="card"><div class="card-head"><h2>老王線型評比（指數）</h2></div>' + verdictHtml(verdict, liveBars) + '</div>' +
          '<div class="card">' + scoreCardHtml('大盤多空評分（0–100）', score, liveBars.length ? liveBars[liveBars.length - 1].date : null) + '</div>';
        S.chart = window.KChart.create($('k-canvas'), {
          onSelect: bar => { $('ohlc-readout').innerHTML = '<b>' + Fmt.dateSlash(bar.date) + '</b> 開 <b>' + Fmt.price(bar.open) + '</b> 高 <b>' + Fmt.price(bar.high) + '</b> 低 <b>' + Fmt.price(bar.low) + '</b> 收 <b>' + Fmt.price(bar.close) + '</b>' + barStateSuffix(bar); }
        });
        const adv = verdict.priceAdvice;
        S.chart.setData(chartBars, { stopPrice: adv ? adv.stopPrice : null,
          targetPrice: adv ? adv.targetPrice : null, patterns: patternOverlayFor(chartBars),
          breakoutTargetPrice: adv ? adv.breakoutTargetPrice : null });
        return true;
      };
      // Cache-first paint, then live refresh in place (never a stuck 載入中）.
      const painted = renderIndexBody(S.indexBars.length ? S.indexBars : await D.cachedIndexBars().catch(() => null));
      const bars = await D.fetchIndexBars().catch(() => null);
      if (bars && bars.length) {
        S.indexBars = bars;
        renderIndexBody(bars);
      } else if (!painted) {
        const body = $('index-body');
        if (body) body.innerHTML = '<div class="card"><div class="loading">指數日K暫時無法取得 <button class="mini-btn" id="idx-retry">重試</button></div></div>';
        const rb = $('idx-retry');
        if (rb) rb.addEventListener('click', () => openIndexDetail('t00'));
      }
    } else {
      await loadIndexMinutes();
      // 櫃買 detail: daily K + score from FinMind OTC index bars when available.
      try {
        const bars = await D.fetchOtcIndexBars();
        if (bars && bars.length >= 25) {
          const liveBars = window.LiveJudge.completedBars(bars);
          const chartBars = window.LiveJudge.withFormingBar(bars, q);
          const ind = window.Indicators.compute(liveBars);
          const score = window.BullBear.scoreIndex(liveBars, ind);
          const verdict = window.PatternVerdict.analyze(liveBars, ind, score, null, false, true);
          $('index-body').innerHTML =
            '<div class="card"><div class="card-head"><h2>技術線型評比</h2><span class="muted">' + chartDataLabel(chartBars) + '</span></div>' +
            '<canvas class="chart" id="k-canvas"></canvas><div class="ohlc-readout" id="ohlc-readout"></div></div>';
          const otcSide = $('index-side');
          if (otcSide) otcSide.innerHTML =
            '<div class="card"><div class="card-head"><h2>老王線型評比（指數）</h2></div>' + verdictHtml(verdict, liveBars) + '</div>' +
            '<div class="card">' + scoreCardHtml('櫃買多空評分（0–100）', score, liveBars[liveBars.length - 1].date) + '</div>';
          S.chart = window.KChart.create($('k-canvas'), {
            onSelect: bar => { $('ohlc-readout').innerHTML = '<b>' + Fmt.dateSlash(bar.date) + '</b> 開 <b>' + Fmt.price(bar.open) + '</b> 高 <b>' + Fmt.price(bar.high) + '</b> 低 <b>' + Fmt.price(bar.low) + '</b> 收 <b>' + Fmt.price(bar.close) + '</b>' + barStateSuffix(bar); }
          });
          const adv = verdict.priceAdvice;
          S.chart.setData(chartBars, { stopPrice: adv ? adv.stopPrice : null,
            targetPrice: adv ? adv.targetPrice : null, patterns: patternOverlayFor(chartBars),
            breakoutTargetPrice: adv ? adv.breakoutTargetPrice : null });
          } else {
          $('index-body').innerHTML = '<div class="card"><div class="note">櫃買指數日K資料來源未開放（TPEx 封鎖跨站讀取），僅顯示分時走勢。</div></div>';
        }
      } catch (e) {
        $('index-body').innerHTML = '<div class="card"><div class="note">櫃買指數日K暫時無法取得，僅顯示分時走勢。</div></div>';
      }
    }
  }
  async function openTxfDetail() {
    S.detail = { code: 'txf', ex: 'tse', list: [{ code: 'txf', name: '台指期', ex: 'tse' }], index: 0, kind: 'txf', returnView: 'home' };
    showView('detail');
    const t = S.txf;
    const t00 = quoteOf('t00');
    const basis = t && t.price != null && t00 && t00.price != null ? t.price - t00.price : null;
    $('view-detail').innerHTML = '<div class="detail-nav"><button class="nav-btn" id="d-back">‹ 返回</button></div>' +
      '<div class="detail-head"><div class="dh-top"><span class="dh-name">台指期（近月）</span>' +
      '<span class="dh-price ' + chgClass(t ? t.change : null) + '">' + Fmt.price(t ? t.price : null) + '</span>' +
      '<span class="dh-chg ' + chgClass(t ? t.change : null) + '">' + (t ? Fmt.pct(t.changePct) : '') + '</span></div>' +
      '<div class="dh-grid"><div><span class="k">昨結算</span> <span class="v">' + Fmt.price(t ? t.prevSettlement : null) + '</span></div>' +
      '<div><span class="k">加權指數</span> <span class="v">' + Fmt.price(t00 ? t00.price : null) + '</span></div>' +
      '<div><span class="k">基差</span> <span class="v">' + (basis != null ? (basis >= 0 ? '+' : '') + basis.toFixed(1) : '--') + '</span></div>' +
      '<div><span class="k">來源</span> <span class="v">鉅亨期貨</span></div></div>' +
      '<div class="note">正基差（期貨高於現貨）通常代表市場偏多情緒，負基差偏保守；仍須配合現貨籌碼判讀。台指期含夜盤（15:00–05:00），非日盤時段與加權指數（日盤收盤）比較的基差僅供參考。</div></div>' +
      '<div class="card"><div class="card-head minutes-head"><h2>分時走勢</h2><span class="muted" id="minutes-note"></span></div><canvas class="minutes" id="minutes-canvas"></canvas><div id="sig-list"></div></div>';
    $('d-back').addEventListener('click', () => showView('home'));
    const renderTxfMinutes = (points, dateIso) => {
      const mc = $('minutes-canvas');
      if (!mc) return;
      const sigs = renderMinutesWithSignals(mc, points, t ? t.prevSettlement : null, { indexMode: true, txf: true, listEl: $('sig-list'), listKey: 'txf' });
      const note = $('minutes-note');
      const sess = points && points.length ? sessionWindow(points, { txf: true }) : null;
      if (note) note.textContent = points && points.length
        ? (sess && sess.night
          ? '電子盤 ' + Fmt.mmdd(TT.taipeiDateIso(sess.start)) + ' 15:00–05:00'
          : (dateIso === D.todayIso() ? '今日盤中走勢' : Fmt.mmdd(dateIso) + ' 盤中走勢'))
          + '・轉強/轉弱訊號 ' + sigs.length + ' 個'
        : '尚無分時資料';
    };
    const storedTxf = MinuteStore.latestMerged('txf');
    if (storedTxf) renderTxfMinutes(storedTxf.points, storedTxf.dateIso);
    else { const n0 = $('minutes-note'); if (n0) n0.textContent = '分時資料載入中…'; }
    const loadTxfMinutes = (force) => {
      D.fetchTxfMinutes(t ? t.prevSettlement : null, { force: !!force }).then(m => {
        if (!m || !m.points.length) {
          if (!MinuteStore.latestMerged('txf')) {
            const n1 = $('minutes-note'); if (n1) n1.textContent = '分時資料暫時無法取得';
            minutesRetry($('sig-list'), loadTxfMinutes);
          }
          return;
        }
        MinuteStore.save('txf', m.points);
        const latest0 = MinuteStore.latestMerged('txf');
        const latest = { points: mergeMinutePoints(latest0 && latest0.points, m.points), dateIso: sessionWindow(m.points, { txf: true }).dateIso };
        if (latest) renderTxfMinutes(latest.points, latest.dateIso);
        else renderTxfMinutes(m.points, sessionWindow(m.points).dateIso);
      }).catch(() => {
        if (!MinuteStore.latestMerged('txf')) {
          const n1 = $('minutes-note'); if (n1) n1.textContent = '分時資料暫時無法取得';
          minutesRetry($('sig-list'), loadTxfMinutes);
        }
      });
    };
    loadTxfMinutes();
    armDetailMinutesRefresh('txf', loadTxfMinutes, () => MinuteStore.latestMerged('txf'), { txf: true });
  }
  async function openUsDetail(item) {
    S.detail = { code: item.symbol, ex: 'us', list: S.usWatchlist.map(x => ({ code: x.symbol, name: x.name, ex: 'us' })),
      index: S.usWatchlist.findIndex(x => x.symbol === item.symbol), kind: 'us', returnView: 'intl', usItem: item };
    showView('detail');
    const q = S.usQuotes[item.symbol];
    const sess = usSessionInfo();
    const usList = S.detail.list.length ? S.detail.list : S.usWatchlist.map(x => ({ code: x.symbol, name: x.name, ex: 'us' }));
    $('view-detail').innerHTML = '<div class="detail-nav"><button class="nav-btn" id="d-back">‹ 返回</button>' +
      (usList.length > 1 ? '<button class="nav-btn" id="d-prev">‹ 上一檔</button><span class="nav-pos">美股自選 ' + (S.detail.index + 1) + '/' + usList.length + '</span><button class="nav-btn" id="d-next">下一檔 ›</button>' : '') + '</div>' +
      '<div class="detail-head"><div class="dh-top"><span class="dh-name">' + esc(item.name) + '</span><span class="muted">' + esc(item.symbol) + (item.kind === 'INDEX' ? '・指數ETF' : item.kind === 'FUTURES' ? '・商品ETF' : '') + '</span>' +
      '<span class="dh-price ' + chgClass(q ? q.change : null) + '">' + (q ? Fmt.price(q.price) : '--') + '</span>' +
      '<span class="dh-chg ' + chgClass(q ? q.change : null) + '">' + (q ? Fmt.pct(q.changePct) : '--') + '</span>' +
      '<span class="session-chip">' + esc(sess.label) + '</span></div>' +
      (q ? '<div class="note">來源：' + esc(q.source) + '・昨收 ' + Fmt.price(q.prevClose) + (q.volume ? '・量 ' + Fmt.int(q.volume) : '') + '・' + esc(sess.next) + '</div>' : '') + '</div>' +
      '<div class="detail-cols"><div class="detail-main"><div class="card"><div class="card-head"><h2>分時走勢</h2><span class="muted" id="us-minutes-note"></span></div><canvas class="minutes" id="us-minutes-canvas"></canvas></div>' +
      '<div id="us-body"><div class="card"><div class="loading">日K載入中…</div></div></div></div><div class="detail-side" id="us-side"></div></div>';
    $('d-back').addEventListener('click', () => showView('intl'));
    const usNav = delta => {
      const n = usList.length;
      const target = ((S.detail.index + delta) % n + n) % n;
      const nextItem = S.usWatchlist.find(x => x.symbol === usList[target].code) || { symbol: usList[target].code, name: usList[target].name, kind: 'STOCK' };
      openUsDetail(nextItem);
    };
    const pv = $('d-prev'), nx = $('d-next');
    if (pv) pv.addEventListener('click', () => usNav(-1));
    if (nx) nx.addEventListener('click', () => usNav(1));
    // US minutes via Cnyes charting (USS symbol)
    D.fetchMinutes('USS:' + (item.fetchSymbol || item.symbol) + ':STOCK', q ? q.prevClose : null).then(m => {
      const mc = $('us-minutes-canvas');
      if (!mc) return;
      const pts = m ? m.points : [];
      window.KChart.drawMinutes(mc, pts, q ? q.prevClose : null, { volUnit: '股', usSession: true });
      const note = $('us-minutes-note');
      if (note) note.textContent = pts.length ? '鉅亨美股分時・藍線為均價線' : '尚無分時資料（非美股盤中時段）';
    }).catch(() => { const note = $('us-minutes-note'); if (note) note.textContent = '分時資料暫時無法取得'; });
    const bars = await D.fetchUsBars(item.symbol, item.kind, item.yahooSymbol);
    const body = $('us-body');
    if (!body) return;
    if (bars.length < 25) {
      body.innerHTML = '<div class="card"><div class="err">美股日K資料暫時抓不到（FinMind 額度或資料源限制），評分與線型評比無法計算。</div></div>';
      return;
    }
    const ind = window.Indicators.compute(bars);
    const score = window.BullBear.score(bars, ind, null);
    const verdict = window.PatternVerdict.analyze(bars, ind, score, null, false, false);
    S.usComputed.set(item.symbol, { bars, ind, score });
    const advice = verdict.priceAdvice;
    const trendTxt = ind.ma10 != null && ind.ma20 != null
      ? (bars[bars.length - 1].close >= ind.ma10 ? '站上十日線' : '跌破十日線') + '・' + (ind.ma10 >= ind.ma20 ? '短均在月線之上' : '短均在月線之下') +
        (ind.rsi14 != null ? '・RSI ' + ind.rsi14.toFixed(1) : '')
      : '';
    body.innerHTML =
      '<div class="card"><div class="card-head"><h2>技術線型評比</h2><span class="muted">資料日 ' + Fmt.dateSlash(bars[bars.length - 1].date) + '</span></div>' +
      '<div class="period-tools" id="us-period-tools"><button data-up="day" class="active">日</button><button data-up="week">週</button><button data-up="month">月</button></div>' +
      '<canvas class="chart" id="k-canvas"></canvas><div class="ohlc-readout" id="ohlc-readout"></div>' +
      '<div class="note">美股日K來源：FinMind。紅漲綠跌（台股慣例）。</div></div>';
    const usSide = $('us-side');
    if (usSide) usSide.innerHTML =
      '<div class="card"><div class="card-head"><h2>老王線型評比</h2></div>' + verdictHtml(verdict, bars) + '</div>' +
      '<div class="card">' + scoreCardHtml('多空評分（0–100）', score, bars[bars.length - 1].date) +
      '<div class="market-oneliner">' + esc(trendTxt) + '</div>' +
      '<div class="note">美股無三大法人籌碼資料，籌碼以中性計。虛擬參考，非投資建議。</div></div>';
    let usBars = bars;
    let usPeriod = 'day';
    S.chart = window.KChart.create($('k-canvas'), {
      onSelect: bar => {
        const idx = usBars.findIndex(b => b.date === bar.date);
        const closes = usBars.map(b => b.close);
        const ma = n => { const s = window.Indicators.sma(closes, n); return s[idx] != null ? Fmt.price(s[idx]) : '--'; };
        $('ohlc-readout').innerHTML = '<b>' + Fmt.dateSlash(bar.date) + '</b> 開 <b>' + Fmt.price(bar.open) + '</b> 高 <b>' + Fmt.price(bar.high) + '</b> 低 <b>' + Fmt.price(bar.low) + '</b> 收 <b>' + Fmt.price(bar.close) + '</b>' +
          '<br><span class="muted">MA5 ' + ma(5) + '・MA10 ' + ma(10) + '・MA20 ' + ma(20) + '・MA60 ' + ma(60) + '</span>';
      }
    });
    const applyUs = () => {
      S.chart.setData(usBars, { stopPrice: advice ? advice.stopPrice : null, targetPrice: advice ? advice.targetPrice : null, patterns: usPeriod === 'day' ? patternOverlayFor(bars) : [], breakoutTargetPrice: advice ? advice.breakoutTargetPrice : null });
    };
    applyUs();
    $('us-period-tools').querySelectorAll('[data-up]').forEach(btn => {
      btn.addEventListener('click', () => {
        $('us-period-tools').querySelectorAll('[data-up]').forEach(b => b.classList.toggle('active', b === btn));
        usPeriod = btn.getAttribute('data-up');
        usBars = aggregateBars(bars, usPeriod);
        applyUs();
      });
    });
  }

  // ---------- progressive ranking scores ----------
  // 10 workers compute in parallel; each score renders into its row the
  // moment it lands. A stock that takes >6s shows 資料不足 (and still
  // updates if its computation later completes). At 25s any still-pending
  // ranking row is marked 資料不足 so the column always resolves ~30s.
  async function scoreOne(p, tsePool) {
    const key = p.code.toUpperCase();
    if (S.computed.has(key)) { updateScoreCell(p.code); return; }
    const q = quoteOf(p.code);
    const ch = ScoreCache.get(p.code, expectedDataDate(p.code));
    // Legacy entries without an rr field (pre-v1.1.30) must not take
    // the shortcut: recomputing fills rr so 「低」 tags paint without
    // a detail-page tap (user 2026-12-21 17:37). The badge still
    // paints from cache meanwhile via scoreBadgeHtml.
    if (ch && ch.rr !== undefined && q && ch.price != null && Math.abs(ch.price - q.price) < 1e-9 && !inSession()) {
      S.scoreCached.add(key);
      updateScoreCell(p.code);
      return;
    }
    const prom = ensureComputed(p.code, p.ex, { alsoCodes: tsePool });
    prom.then(() => { S.scoreFailed.delete(key); updateScoreCell(p.code); })
      .catch(() => { if (!S.computed.has(key)) { S.scoreFailed.add(key); updateScoreCell(p.code); } });
    const r = await Promise.race([
      prom.then(() => 'ok').catch(() => 'err'),
      new Promise(res => setTimeout(() => res('timeout'), 6000))
    ]);
    if (r !== 'ok' && !S.computed.has(key)) S.scoreFailed.add(key);
    updateScoreCell(p.code);
  }
  async function computeRankingScores() {
    const tsePool = S.pool.filter(p => p.ex === 'tse').map(p => ({ code: p.code }));
    const inRanking = new Set(S.ranking.map(r => r.code.toUpperCase()));
    const ordered = [...S.ranking.map(r => ({ code: r.code, ex: r.ex })),
      ...S.pool.filter(p => !inRanking.has(p.code.toUpperCase())),
      // Watch-only codes outside the pool must score too (APK precomputes watchlist).
      ...S.watchlist.filter(c => !inRanking.has(c.toUpperCase()) && !S.pool.some(p => p.code.toUpperCase() === c.toUpperCase()))
        .map(c => ({ code: c, ex: metaOf(c).ex }))];
    const total = S.ranking.length || ordered.length;
    const progress = () => {
      const done = updateRankingProgress();
      showProgress('計算排行評分 ' + done + '/' + total + '…', 0.6 + 0.3 * (total ? done / total : 1));
    };
    progress();
    const deadline = setTimeout(() => {
      for (const r of S.ranking) {
        const k = r.code.toUpperCase();
        if (!S.computed.has(k) && !ScoreCache.get(r.code, expectedDataDate(r.code))) S.scoreFailed.add(k);
        updateScoreCell(r.code);
      }
      progress();
    }, 25000);
    let idx = 0;
    async function worker() {
      while (idx < ordered.length) {
        const p = ordered[idx++];
        await scoreOne(p, tsePool);
        progress();
      }
    }
    const workers = Array.from({ length: 12 }, () => worker());
    // Boot continues after ~28s at the latest; workers keep updating rows.
    await Promise.race([Promise.all(workers), new Promise(r => setTimeout(r, 28000))]);
    clearTimeout(deadline);
    progress();
  }

  // ---------- boot / timers ----------
  async function boot() {
    if ('serviceWorker' in navigator) {
      // auto-update: when a new SW takes control, reload once so fresh
      // HTML/CSS/JS apply immediately instead of lingering stale layout.
      let swReloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (swReloaded) return; swReloaded = true;
        try {
          // Throttle only (30s), NOT once-per-session: the old
          // 'sw-reloaded-v11' flag blocked every later deploy in the
          // same tab session from auto-reloading (stuck on old version).
          const last = +sessionStorage.getItem('sw-reloaded-at') || 0;
          if (Date.now() - last < 30000) return;
          sessionStorage.setItem('sw-reloaded-at', String(Date.now()));
        } catch (e) {}
        location.reload();
      });
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => { reg.update().catch(() => {}); }).catch(() => {});
    }
    $('about-version').textContent = '網頁版 v1.1.222（2027-01-02）・虛擬參考・非投資建議';
    loadPaper();
    const savedAlerts = LS.get('alerts', null);
    if (savedAlerts && savedAlerts.date === sessionIso()) S.alertsToday = savedAlerts.list || [];
    updatePenguinBadge(); // tab badge + （N）title prefix reflect stored unread on load
    markMissedSlots();
    // Cache-first first paint: market score, pool, quotes, ranking scores
    // render from local cache immediately; network refreshes behind them.
    const msCache = LS.get('market_score_cache_v1', null);
    if (msCache && msCache.score) { S.marketScore = msCache; S.marketScoreFromCache = true; S.breadthPct = msCache.breadthPct; }
    renderMarketScore();
    loadHuazhiwan().catch(() => {});
    loadNana().catch(() => {});
    renderHomeChart().catch(() => {});
    refreshMarketScore().catch(() => {});
    armIndexWatchdog();
    const poolCache = LS.get('pool', null);
    // Paint only a pool that contains listed stocks; an OTC-only
    // cache (first-visit poisoning artifact) must not seed scoring.
    if (poolCache && poolCache.pool && poolCache.pool.length &&
        poolCache.pool.some(p => p.ex === 'tse')) S.pool = poolCache.pool;
    const nameCache = LS.get('nameindex', null);
    if (nameCache && nameCache.entries) for (const e of nameCache.entries) S.nameIndex.set(e.code, e);
    const quotesCache = LS.get('quotes_cache_v1', null);
    if (quotesCache && quotesCache.quotes) {
      S.quotes = quotesCache.quotes;
      S.quoteSource = (quotesCache.source || '') + '（快取）';
      updateRanking();
      renderTiles(); renderRanking(); renderWatch(); renderAlerts();
    }
    // Start score workers immediately from cached pool/quotes; network
    // refresh below only updates prices (recomputeWithLive) afterwards.
    const scoringP = S.ranking.length ? computeRankingScores() : null;
    // Fetch the server feed in parallel from the start (not after
    // scoring settles) so shared picks/signals and the feed's
    // rrByCode low-R:R tags paint as soon as rows render.
    fetchFeed().catch(() => {});
    showProgress('載入股票清單與產業分類…', 0.05);
    const [entries, universe, indMap] = await Promise.all([D.fetchNameIndex(), D.sectorUniverse(), D.loadIndustryMap()]);
    S.industryMap = indMap.industry || {};
    for (const e of entries) S.nameIndex.set(e.code, e);
    // Deep link (?code=2359, e.g. from a LINE alert): open that
    // stock's detail directly instead of landing on the home tab.
    try {
      const deepCode = new URLSearchParams(location.search).get('code');
      if (deepCode && S.nameIndex.has(deepCode)) {
        openDetail(deepCode, metaOf(deepCode).ex, null, 'home', 'LINE提醒');
      }
    } catch (e) {}
    const tech = window.PaperTech.index(await D.loadSectors());
    for (const [code, u] of Object.entries(universe)) {
      S.sectorInfo.set(code, { name: u.name, ex: u.ex, industry: u.industry, group: u.group, isTech: tech[code] ? tech[code].isTech : false });
    }
    renderWatch();
    showProgress('建立成交值排行候選池…', 0.15);
    S.pool = await D.fetchTurnoverPool((done, total) => showProgress('掃描上櫃成交值 ' + done + '/' + total + '…', 0.15 + 0.25 * done / total));
    showProgress('抓取即時報價…', 0.45);
    await Promise.all([D.fetchTxfQuote().then(setTxf), refreshQuotes()]);
    renderTiles();
    renderRanking();
    renderWatch();
    renderAlerts();
    // Market score: index bars were already refreshed in background;
    // blend in breadth from fresh quotes now (never blocks on ranking scores).
    const bNow = breadthPctFromQuotes();
    if (bNow != null) S.breadthPct = bNow;
    if (!S.indexBars.length) await refreshMarketScore().catch(() => {});
    computeMarketScore();
    showProgress('計算排行評分（日K＋法人籌碼）…', 0.6);
    // 法人 prefetch at idle, off the boot critical path (its sentinel
    // cache check is cheap now, but T86 fetches still compete with
    // scoring); T86 day-cache dedupes shared fetches either way.
    const idlePrefetch = () => D.prefetchInstiForPool(S.pool.filter(p => p.ex === 'tse').map(p => p.code),
      S.indexBars.slice(-20).map(b => b.date)).catch(() => {});
    if (window.requestIdleCallback) requestIdleCallback(idlePrefetch, { timeout: 4000 });
    else setTimeout(idlePrefetch, 2000);
    if (scoringP) await scoringP; else await computeRankingScores();
    renderRanking(); renderWatch();
    hideProgress();
    S.booted = true;
    // Feed first: when the server feed is fresh its picks/signals are
    // canonical, so boot skips the local picks computation (200 input
    // builds + a cold TDCC fetch) entirely. Feed stale -> local picks
    // deferred to idle / penguin-tab open (ensurePicks), not boot.
    // (Early parallel fetch above usually landed it already.)
    if (!S.feed) await fetchFeed().catch(() => {});
    await maybeSettle();
    checkScans();
    scanTightWatch(true).catch(() => {});
    renderPicks();
    if (feedFresh()) {
      // applyFeed already merged picks + feed signals; local replay
      // covers only scope codes the feed does not.
      scanIntradaySignals(null).catch(() => {});
    } else {
      picksDeferred = true;
      const idlePicks = () => ensurePicks().then(() => { renderPicks(); scanIntradaySignals(null).catch(() => {}); });
      if (window.requestIdleCallback) requestIdleCallback(idlePicks, { timeout: 6000 });
      else setTimeout(idlePicks, 3000);
      scanIntradaySignals(null).catch(() => {});
    }
  }
  async function manualRefresh() {
    const btn = $('btn-refresh');
    btn.disabled = true;
    try {
      await Promise.all([D.fetchTxfQuote().then(setTxf), refreshQuotes()]);
      for (const code of [...S.computed.keys()]) recomputeWithLive(code);
      MiniDaily.repaintVisible();
      const bNow = breadthPctFromQuotes();
      if (bNow != null) { S.breadthPct = bNow; computeMarketScore(); }
      renderTiles(); renderRanking(); renderWatch(); renderHomeChart().catch(() => {});
      viewDirty.home = false; viewDirty.watch = false;
      if (S.detail && S.detail.kind === 'tw') {
        renderDetailHead();
        if (S.judge && S.judge.result) await runJudge();
        else renderDetailBody(false);
        if (S.detailChartRefresh) S.detailChartRefresh();
      }
      scanIntradaySignals(null).catch(() => {});
      toast('已更新 ' + TT.hms(D.nowSec()).slice(0, 5));
    } catch (e) {
      toast('更新失敗：' + e.message);
    } finally { btn.disabled = false; }
  }
  function tickClock() {
    const p = TT.taipeiParts(D.nowSec());
    $('clock-label').textContent = String(p.mo).padStart(2, '0') + '/' + String(p.d).padStart(2, '0') + ' ' +
      String(p.h).padStart(2, '0') + ':' + String(p.mi).padStart(2, '0') + ':' + String(p.s).padStart(2, '0') + '・' + sessionLabel();
  }
  let lastQuoteRefresh = 0;
  async function tickTimers() {
    tickClock();
    maybeFetchFeed();
    checkScans();
    const now = Date.now();
    // Detail minute chart catch-up runs even after close (until the
    // series reaches 13:30); the armed closure throttles to 45s and
    // stops when complete. Previously tickTimers stopped entirely
    // at 13:30 and index detail never refreshed, freezing 分時 at
    // page-open time (12:30) after close.
    if (S.booted && document.visibilityState === 'visible' && S.detail && S.detailMinutesRefresh) {
      S.detailMinutesRefresh();
    }
    if (S.booted && inSession() && document.visibilityState === 'visible' && now - lastQuoteRefresh > 30000) {
      lastQuoteRefresh = now;
      try {
        // TXF quote and pool quotes are independent: fetch in parallel
        // instead of serializing the cycle on two round-trips.
        await Promise.all([D.fetchTxfQuote().then(setTxf), refreshQuotes()]);
        for (const code of [...S.computed.keys()]) recomputeWithLive(code);
        const bNow = breadthPctFromQuotes();
        if (bNow != null) { S.breadthPct = bNow; computeMarketScore(); }
        // Visible view only; hidden views re-render on switch (dirty).
        if (activeView === 'home') { renderTiles(); renderRanking({ inPlace: true }); MiniDaily.repaintVisible(); }
        else viewDirty.home = true;
        if (activeView === 'watch') { renderWatch(); MiniDaily.repaintVisible(); }
        else viewDirty.watch = true;
        evaluateTightCheap();
        maybeReplaySignals();
        if (!$('view-home').classList.contains('hidden')) renderHomeChart().catch(() => {});
        if (S.detail && S.detail.kind === 'tw') {
          renderDetailHead();
          if (S.detailChartRefresh) S.detailChartRefresh();
          if (S.detailMinutesRefresh) S.detailMinutesRefresh();
        }
      } catch (e) { /* next tick retries */ }
    }
  }
  document.querySelectorAll('#tabbar .tab').forEach(tab => {
    tab.addEventListener('click', () => {
      const view = tab.getAttribute('data-view');
      S.judge = null;
      showView(view);
      if (view === 'penguin') { maybeSettle().then(renderPenguin); renderPenguin(); ensurePicks().then(() => { renderPicks(); scanIntradaySignals(null).catch(() => {}); }); }
      if (view === 'after') renderAfter();
      if (view === 'intl') renderIntl();
      if (view === 'info') renderInfo();
      if (view === 'watch') renderWatch();
      if (view === 'home') { renderTiles(); renderRanking(); renderAlerts(); renderPicks(); renderHomeChart().catch(() => {}); }
    });
  });
  document.querySelectorAll('#home-period-tools [data-period]').forEach(btn => {
    btn.addEventListener('click', () => {
      homePeriod = btn.getAttribute('data-period');
      document.querySelectorAll('#home-period-tools [data-period]').forEach(b => b.classList.toggle('active', b === btn));
      renderHomeChart().catch(() => {});
    });
  });
  $('btn-refresh').addEventListener('click', manualRefresh);
  $('btn-watch-edit').addEventListener('click', () => { watchEditing = !watchEditing; renderWatch(); });
  document.querySelectorAll('[data-rank-mode]').forEach(b =>
    b.addEventListener('click', () => setRankMode(b.getAttribute('data-rank-mode'))));
  $('btn-us-edit').addEventListener('click', () => { usEditing = !usEditing; renderIntl(); });
  $('us-sort').addEventListener('change', () => renderIntl());
  $('btn-us-add').addEventListener('click', async () => {
    const sym = $('us-add-input').value.trim().toUpperCase();
    if (!sym) return;
    if (S.usWatchlist.some(x => x.symbol === sym)) { toast(sym + ' 已在自選'); return; }
    const btn = $('btn-us-add');
    btn.disabled = true; btn.textContent = '驗證中…';
    try {
      const q = await D.fetchUsQuote({ symbol: sym, kind: 'STOCK' });
      if (!q) { toast('找不到美股代號 ' + sym + '，請確認代號'); return; }
      S.usWatchlist.push({ symbol: sym, name: sym, kind: 'STOCK', yahooSymbol: sym });
      LS.set('us_watchlist', S.usWatchlist);
      $('us-add-input').value = '';
      toast('已新增 ' + sym + '（編輯模式可改中文名）');
      renderIntl();
    } finally { btn.disabled = false; btn.textContent = '新增'; }
  });
  $('us-add-input').addEventListener('keydown', e => { if (e.key === 'Enter') $('btn-us-add').click(); });
  $('btn-search').addEventListener('click', doSearch);
  $('search-input').addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });
  $('search-input').addEventListener('input', onSearchInput);
  $('btn-holder-refresh').addEventListener('click', () => renderHolder(true));
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (S.chart) S.chart.draw();
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      paintDayCandles(document);
      MiniDaily.refresh(document);
      MiniDaily.repaintVisible(); // canvas widths changed: redraw handled minis
      if (!$('view-home').classList.contains('hidden')) renderHomeChart().catch(() => {});
      if (S.detail && S.detail.kind === 'tw') {
        const cur = MinuteStore.latest(S.detail.code);
        const mc = $('minutes-canvas');
        if (cur && mc) renderMinutesWithSignals(mc, cur.points, (quoteOf(S.detail.code) || {}).prevClose, { listEl: $('sig-list'), listKey: S.detail.code, detailCode: S.detail.code, prevDayVolumeLotsOf: iso => prevDayVolumeLotsOf(S.detail.code, iso) });
      }
    }, 250);
  });
  // Desktop keyboard: ←/→ switch 上一檔/下一檔 in detail (not while typing).
  document.addEventListener('keydown', e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if ($('view-detail').classList.contains('hidden')) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    const delta = e.key === 'ArrowLeft' ? -1 : 1;
    if (S.detail && S.detail.kind === 'tw') { e.preventDefault(); navDetail(delta); return; }
    const btn = $(delta < 0 ? 'd-prev' : 'd-next');
    if (btn) { e.preventDefault(); btn.click(); }
  });
  boot().catch(e => {
    hideProgress();
    toast('載入失敗：' + e.message);
  });
  setInterval(tickTimers, 5000);
  tickClock();
})();

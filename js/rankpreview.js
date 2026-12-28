'use strict';
/* Desktop ranking inline intraday mini charts (user 2026-12-23 22:25):
   replaces the sticky hover preview panel. ≥1024px only, mobile
   unchanged. Left side of each row unchanged （名稱/當日K棒/近3月/開口/
   價格/評分）; right side of EACH ranking row gets a mini 今日走勢 box
   (price line + VWAP + 四分MA5) with buy/sell markers as colored dots
   (user: text labels too small — 紅買點/淺紅搶買/橘加碼買/綠賣點/
   淺綠縮賣/灰洗盤・觀察）, legend once above the list. 22:39 resize:
   chart ~half width (cap 290px), freed right space lists today's
   signal points (dot + time + type + price, 2 compact columns).
   Perf: IntersectionObserver lazy-render visible rows only; data from
   server feed bars5 first, fallback direct minutes fetch + localStorage
   cache (post-close still shows today's chart), fallback fetches capped
   at 3 concurrent. Self-contained: own feed fetch, injected CSS. */
(function () {
  if (typeof document === 'undefined') return;
  const mq = window.matchMedia('(min-width: 1024px)');
  let feed = null, feedAt = 0, feedPromise = null;
  const memCache = new Map(); // code -> {at, entry}
  let fetchActive = 0; const fetchQueue = [];

  const css = `
  /* Mobile (<1024px, user 2026-12-26): row 1 left-to-right
     rank/name/code/量增縮 -> 當日K -> 價格 -> 漲跌幅 -> 近3月 (last),
     columns sized to fill the row (name capped so day-K/mini sit
     right beside it, mini flexes to soak the rest — no empty
     middle). Row 2: intraday chart + right stack 開口/score only
     (price is back in row 1, never duplicated). Grid with
     .s-price{display:contents} splits price/pct into columns.
     Desktop layout below unchanged. */
  @media (max-width:1023px){
    #ranking-list .stock-row{display:grid;align-items:center;
      grid-template-columns:18px 120px 16px 60px 70px minmax(64px,1fr);
      grid-template-rows:auto 34px 34px;column-gap:5px;row-gap:0}
    #ranking-list .s-rank{grid-column:1;grid-row:1;width:auto;font-size:14px}
    #ranking-list .s-main{grid-column:2;grid-row:1;min-width:0}
    #ranking-list .s-name{font-size:15.5px}
    #ranking-list .s-code{font-size:12.5px}
    #ranking-list .s-day{grid-column:3;grid-row:1;width:16px;height:44px}
    #ranking-list .s-mini{grid-column:6;grid-row:1;width:auto;min-width:0;max-width:none;height:44px;margin-right:0}
    #ranking-list .s-price{display:contents}
    #ranking-list .s-price .p{grid-column:4;grid-row:1;text-align:right;
      font-size:15px;font-weight:700;white-space:nowrap}
    #ranking-list .s-price .c{grid-column:5;grid-row:1;text-align:right;
      font-size:15.5px;font-weight:800;white-space:nowrap}
    #ranking-list .s-gap{grid-column:6;grid-row:2;min-width:0;display:flex;
      justify-content:flex-end;align-items:baseline;gap:3px;white-space:nowrap}
    #ranking-list .s-gap .g{font-size:12.5px;flex:0 0 auto}
    #ranking-list .s-gap .gl{font-size:10px;max-width:none;flex:0 0 auto;overflow:visible}
    #ranking-list .s-gap .gl-sweet{display:none}
    #ranking-list .s-name:has(.flip-badge){white-space:normal;line-height:1.3}
    #ranking-list .flip-sub{font-size:11px}
    #ranking-list .s-score{grid-column:6;grid-row:3;min-width:0;text-align:right}
    #ranking-list .stock-row:not(:has(.s-gap)) .s-score{grid-row:2/4;align-self:center}
    #ranking-list .score-badge{min-width:40px;font-size:14px;padding:2px 7px}
    #ranking-list .rp-inline{grid-column:1/6;grid-row:2/4}
  }
  @media (max-width:430px){
    #ranking-list .stock-row{grid-template-columns:16px 108px 15px 54px 66px minmax(52px,1fr);column-gap:4px}
    #ranking-list .s-name{font-size:15px}
    #ranking-list .s-day{width:15px}
    #ranking-list .s-price .p{font-size:14px}
    #ranking-list .s-price .c{font-size:15px}
    #ranking-list .s-gap .g{font-size:12px}
  }
  @media (max-width:380px){
    #ranking-list .stock-row{grid-template-columns:14px 96px 13px 50px 60px minmax(44px,1fr);column-gap:3px}
    #ranking-list .s-name{font-size:14px}
    #ranking-list .s-day{width:13px}
  }
  .rp-legend{display:flex;gap:10px;flex-wrap:wrap;font-size:11px;color:var(--muted);padding:6px 4px 2px}
  .rp-legend i{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:3px;vertical-align:-1px;border:1px solid rgba(255,255,255,.55)}
  /* Mobile chart left of the price/gap/score stack (user 2026-12-26),
     height 68 like desktop; width fills grid cols 1-4 (~290 at 390px). */
  .rp-inline{display:flex;height:68px;margin-top:2px}
  .rp-chart{flex:1 1 auto;min-width:0;border:1px solid var(--border);border-radius:8px;
    background:rgba(139,148,158,.05);overflow:hidden}
  .rp-chart canvas{display:block;width:100%;height:100%}
  .rp-sigs{display:none}
  @media (min-width:1024px){
    #home-ranking-card #ranking-list{display:block}
    #ranking-list .s-main{flex:0 1 150px}
    .rp-legend{display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:var(--muted);padding:6px 4px 2px}
    .rp-legend i{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:4px;vertical-align:-1px;border:1px solid rgba(255,255,255,.55)}
    .rp-inline{display:flex;flex:1 1 520px;min-width:430px;height:68px;margin-top:0;margin-left:10px;gap:8px;align-items:stretch}
    .rp-chart{flex:0 1 290px;min-width:190px;max-width:290px;border:1px solid var(--border);border-radius:8px;
      background:rgba(139,148,158,.05);overflow:hidden}
    .rp-chart canvas{display:block;width:100%;height:100%}
    .rp-sigs{flex:1 1 220px;min-width:176px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));
      grid-template-rows:repeat(4,1fr);grid-auto-flow:column;column-gap:10px;align-content:center;font-size:11px;line-height:1.35;
      color:var(--muted);overflow:hidden}
    .rp-sig{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .rp-sig i{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:4px;vertical-align:0;
      border:1px solid rgba(255,255,255,.55)}
    .rp-sig b{color:var(--text);font-weight:600}
    .rp-sigs .rp-none{grid-column:1/-1}
  }`;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  const DOTS = [
    ['買點', '#d73a31'], ['搶買', '#f3b3ae'], ['加碼買', '#f0883e'], ['翻多', '#d6336c'],
    ['賣點', '#2ea043'], ['縮賣', '#7ee2a0'], ['洗盤/觀察', '#8b949e'], ['突破買', '#F85149'],
  ];
  // 突破買 = engine attackBreakout flag: merged onto a nearby buy
  // marker （站上均價線/爆量突破/開盤區間突破…) it is still the
  // breakout at that price （欣興 3037 11:50 @548) — exact-type
  // check hid 42 such markers. Only flip-merged markers （矽力
  // 6415 開口翻多） keep their flip kind/dot, never the red ▲.
  const isBreakoutBuy = s => !!(window.IntradaySignals && window.IntradaySignals.isBreakoutBuySignal(s)); // strict true break + attack proof
  function sigKind(s) {
    if (isBreakoutBuy(s)) return '突破買';
    const t = s.type || '', r = s.reason || '';
    if (s.gapWatch || t.includes('開口收窄')) return '洗盤/觀察';
    if (s.rangeBound || s.gapFlat || s.quality === 'range' || s.quality === 'gap-flat' ||
        r.includes('洗盤') || r.includes('盤整')) return '洗盤/觀察';
    if (s.early || t.includes('開盤搶先') || t.includes('一分')) return '搶買';
    if (s.gapFlip || t.includes('開口翻多')) return '翻多';
    if (s.gapExpand || t.includes('開口擴大')) return '加碼買';
    if (s.gapShrink || t.includes('開口縮小')) return '縮賣';
    return s.buy ? '買點' : '賣點';
  }
  const dotColor = k => (DOTS.find(d => d[0] === k) || [])[1] || '#888';
  // Attack volume per 5-min bar: vol >= 2.5x median of prior up-to-12
  // bars (opening auction bar excluded from baseline and never red,
  // so the 09:05 auction print doesn't false-trigger). >=4 prior bars.
  function attackVolFlags(bars) {
    const vol = b => (b.vol != null ? b.vol : b.volume) || 0;
    return bars.map((b, i) => {
      if (i < 5 || !(vol(b) > 0)) return false;
      const prior = bars.slice(Math.max(1, i - 12), i).map(vol).filter(v => v > 0);
      if (prior.length < 4) return false;
      const s = prior.slice().sort((a, c) => a - c);
      const med = s[Math.floor(s.length / 2)];
      return med > 0 && vol(b) >= 2.5 * med;
    });
  }
  // Taipei 09:00 epoch of the session containing endEpoch.
  // (endEpoch+8h)%86400 = seconds since Taipei midnight; subtract to
  // get Taipei-midnight epoch, +9h = 09:00. An extra -8h here once
  // shifted dayStart to 01:00 Taipei, clamping every bar to the right
  // edge and filtering out all signal dots (2026-12-23 evening bug).
  function sessionDayStart(endEpoch) {
    return endEpoch - ((endEpoch + 8 * 3600) % 86400) + 9 * 3600;
  }
  // Price-line value at epoch: bar close interpolated between the
  // surrounding 5-min bar ends (the exact polyline draw() strokes).
  // Dots snap to this so their center sits ON the line (user
  // 2026-12-23 22:51: ±7px buy/sell offset looked detached).
  function linePriceAt(bars, epoch) {
    if (!bars.length) return null;
    if (epoch <= bars[0].endEpoch) return bars[0].close;
    for (let i = 1; i < bars.length; i++) {
      if (epoch <= bars[i].endEpoch) {
        const a = bars[i - 1], b = bars[i];
        const t = (epoch - a.endEpoch) / Math.max(1, b.endEpoch - a.endEpoch);
        return a.close + (b.close - a.close) * t;
      }
    }
    return bars[bars.length - 1].close;
  }

  async function loadFeed() {
    if (feed && Date.now() - feedAt < 60000) return feed;
    if (feedPromise) return feedPromise;
    feedPromise = (async () => {
      try {
        const r = await fetch('data/live_feed.json?t=' + Date.now(), { cache: 'no-store' });
        if (r.ok) { const raw = await r.json(); feed = window.TwData && window.TwData.normalizeFeed ? window.TwData.normalizeFeed(raw) : raw; feedAt = Date.now(); }
      } catch (e) { /* keep old */ }
      feedPromise = null;
      return feed;
    })();
    return feedPromise;
  }
  const CACHE_KEY = 'rp_cache_v1';
  function cacheGet(code) {
    try { const all = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}'); return all[code] || null; } catch (e) { return null; }
  }
  function cacheSet(code, e) {
    try {
      const all = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
      all[code] = { at: Date.now(), price: e.price, prevClose: e.prevClose, bars5: e.bars5, signals: e.signals, dateIso: e.dateIso || null };
      const keys = Object.keys(all);
      if (keys.length > 60) keys.sort((a, b) => all[a].at - all[b].at).slice(0, keys.length - 60).forEach(k => delete all[k]);
      localStorage.setItem(CACHE_KEY, JSON.stringify(all));
    } catch (err) { /* quota: ignore */ }
  }
  // Fallback: ranking rows outside feed Top200 pool （東典 6588) fetch
  // intraday minutes directly like detail page (Cnyes res=1, latest
  // session incl. post-close), aggregate 5-min VWAP/MA5 + signals.
  async function fallbackEntry(code, ex) {
    const D = window.TwData, TT = window.TaipeiTime;
    if (!D || !TT) return null;
    let prevClose = null, price = null;
    try {
      const q = await D.fetchQuotes([{ code, ex: ex || 'tse' }]);
      const quote = q && q.quotes && (q.quotes[String(code).toLowerCase()] || q.quotes[code]);
      if (quote) { prevClose = quote.prevClose; price = quote.price; }
    } catch (e) { /* minutes still usable */ }
    const m = await D.fetchTwMinutes(code, ex || 'tse', prevClose);
    const pts = (m && m.points || []).filter(p => p.close > 0);
    if (!pts.length) return null;
    const last = pts[pts.length - 1];
    const iso = TT.taipeiDateIso(last.epochSec);
    const sess = pts.filter(p => TT.taipeiDateIso(p.epochSec) === iso);
    const start = TT.sessionStartEpoch(sess[0].epochSec);
    const bars5 = window.IntradaySignals ? window.IntradaySignals.aggregate(sess, start) : [];
    let signals = [];
    if (window.IntradaySignals && sess.length >= 10) {
      signals = window.IntradaySignals.compute(sess, start, { prevClose, earlyLane: true, gapLane: true });
      signals = signals.map(sg => Object.assign({}, sg, { time: TT.hms(sg.epochSec).slice(0, 5) }));
    }
    return { price: price != null ? price : last.close, prevClose: prevClose != null ? prevClose : sess[0].close,
      bars5, signals, dateIso: iso };
  }
  function capped(fn) {
    return new Promise((resolve, reject) => {
      const run = () => { fetchActive++; fn().then(resolve, reject).finally(() => {
        fetchActive--; const next = fetchQueue.shift(); if (next) next(); }); };
      fetchActive < 3 ? run() : fetchQueue.push(run);
    });
  }
  // Weekday at/after 09:00 Taipei: the chart must be TODAY's session.
  // Bug 2026-12-28 09:01: feed was still prev-session carry (12/24,
  // first scan slot 09:15) and entryFor used its bars5 unconditionally,
  // so ranking rows showed live today prices over yesterday's full-day
  // chart + yesterday's signal dots. When feed.date !== today during
  // the trading day, fetch today's minutes directly (fallbackEntry);
  // prev-session feed chart is only for pre-open/weekend/holiday
  // display. Returns today iso, or null when prev-session display is OK.
  function tradingTodayIso() {
    const TT = window.TaipeiTime;
    if (!TT) return null;
    const now = Math.floor(Date.now() / 1000);
    const p = TT.taipeiParts(now);
    if (p.dow >= 6 || p.h * 60 + p.mi < 9 * 60) return null;
    return TT.taipeiDateIso(now);
  }
  async function entryFor(code, ex) {
    const todayIso = tradingTodayIso();
    const hit = memCache.get(code);
    if (hit && Date.now() - hit.at < (hit.ttl || 120000) &&
        (!todayIso || hit.entry.dateIso === todayIso)) return hit.entry;
    const f = await loadFeed();
    const e = f && f.signalsByCode && f.signalsByCode[String(code).toUpperCase()];
    const feedIsToday = !todayIso || (f && f.date === todayIso);
    if (e && e.bars5 && e.bars5.length && feedIsToday) {
      e.dateIso = f.date || e.dateIso || null;
      // Older feeds lack bar volume: merge from cache, else direct
      // fetch (visible rows only, capped) so volume bars show tonight.
      if (!e.bars5.some(b => (b.vol != null ? b.vol : b.volume) > 0)) {
        const mergeVol = src => {
          if (!src || !src.bars5) return false;
          const byEp = new Map(src.bars5.map(b => [b.endEpoch, b.vol != null ? b.vol : b.volume]));
          let n = 0;
          for (const b of e.bars5) if (byEp.get(b.endEpoch) > 0) { b.vol = byEp.get(b.endEpoch); n++; }
          return n > 0;
        };
        if (!mergeVol(cacheGet(code))) {
          try { mergeVol(await capped(() => fallbackEntry(code, ex))); } catch (err) { /* no vol */ }
        }
      }
      cacheSet(code, e); memCache.set(code, { at: Date.now(), entry: e }); return e;
    }
    try {
      const fb = await capped(() => fallbackEntry(code, ex));
      if (fb && fb.bars5.length) {
        // Holiday (weekday, no today session): minutes' latest session
        // is the prev trading day — prefer the server feed entry for
        // that same day (server signals, one truth) when available.
        if (todayIso && fb.dateIso !== todayIso && e && e.bars5 && e.bars5.length) {
          e.dateIso = f.date || fb.dateIso;
          cacheSet(code, e); memCache.set(code, { at: Date.now(), entry: e }); return e;
        }
        cacheSet(code, fb);
        // Local today entry: shorter TTL so the server feed takes over
        // soon after the first scan slot publishes today's bars5.
        memCache.set(code, { at: Date.now(), entry: fb, ttl: 60000 }); return fb;
      }
    } catch (err) { /* fall to cache */ }
    const cached = cacheGet(code);
    // During the trading day a cached prev-session chart must never
    // pose as today (old caches carry no dateIso): show 未到 instead.
    if (cached && cached.bars5 && cached.bars5.length &&
        (!todayIso || cached.dateIso === todayIso)) {
      memCache.set(code, { at: Date.now(), entry: cached }); return cached;
    }
    return null;
  }
  function draw(canvas, e) {
    const dpr = window.devicePixelRatio || 1;
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    if (!cw || !ch) return;
    canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
    const ctx = canvas.getContext('2d'); ctx.scale(dpr, dpr);
    const W = cw, H = ch, padL = 4, padR = 4, padT = 7;
    const volH = Math.round(H * 0.2), padB = volH + 3; // bottom 20%: volume
    const bars = ((e && e.bars5) || []).filter(b => b.close != null);
    if (!bars.length) {
      ctx.fillStyle = '#888'; ctx.font = '11px sans-serif';
      ctx.fillText('今日走勢資料未到', padL + 2, H / 2 + 4); return;
    }
    const prev = parseFloat(e.prevClose) || bars[0].close;
    let lo = Math.min(prev, ...bars.map(b => Math.min(b.close, b.vwap || b.close)));
    let hi = Math.max(prev, ...bars.map(b => Math.max(b.close, b.vwap || b.close)));
    const span = (hi - lo) || hi * 0.01; lo -= span * 0.14; hi += span * 0.14;
    const dayStart = sessionDayStart(bars[0].endEpoch);
    const X = ep => padL + Math.min(270, Math.max(0, (ep - dayStart) / 60)) / 270 * (W - padL - padR);
    const Y = p => padT + (hi - p) / (hi - lo) * (H - padT - padB);
    ctx.strokeStyle = 'rgba(128,128,128,.45)'; ctx.setLineDash([4, 4]); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(padL, Y(prev)); ctx.lineTo(W - padR, Y(prev)); ctx.stroke(); ctx.setLineDash([]);
    const line = (get, color, width) => {
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.beginPath(); let started = false;
      for (const b of bars) { const v = get(b); if (v == null) continue;
        const x = X(b.endEpoch), y = Y(v); started ? ctx.lineTo(x, y) : ctx.moveTo(x, y); started = true; }
      ctx.stroke();
    };
    // Volume: thin bars in bottom 20% (user 2026-12-23 22:52), per
    // 5-min bar, p98 scale excl. opening bar (auction dwarfs rest).
    // Attack-volume bars red (user 23:18 「攻擊量用紅色線標出來」):
    // bar vol >= 2.5x median of prior up-to-12 bars (excl. opening
    // auction bar, itself never red); needs >=4 prior bars.
    const vols = bars.map(b => b.vol != null ? b.vol : b.volume).filter(v => v > 0);
    const atkFlags = vols.length ? attackVolFlags(bars) : [];
    if (vols.length) {
      const sorted = vols.slice(1).sort((a, b) => a - b);
      const vmax = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.98))] : vols[0];
      const atk = atkFlags;
      // Attack volume = red volume bars (kept); no wide red blocks
      // and no triangle per attack bar — ▲ is 突破買 only.
      for (const pass of [false, true]) {
        ctx.lineWidth = pass ? 2.4 : 1.4;
        ctx.strokeStyle = pass ? 'rgba(248,81,73,.98)' : 'rgba(77,163,255,.75)';
        ctx.beginPath();
        bars.forEach((b, i) => {
          if (!!atk[i] !== pass) return;
          const v = b.vol != null ? b.vol : b.volume;
          if (!(v > 0)) return;
          const x = X(b.endEpoch - 120);
          const h = Math.max(1, Math.min(1, v / (vmax || 1)) * (volH - 2));
          ctx.moveTo(x, H - 1); ctx.lineTo(x, H - 1 - h);
        });
        ctx.stroke();
      }
      canvas.removeAttribute('data-attack-buckets');
    }
    line(b => b.vwap, '#4da3ff', 1.2);   // 均價線
    line(b => b.ma5, '#f0883e', 1.2);    // 四分MA5
    ctx.lineWidth = 1.8;
    for (let i = 1; i < bars.length; i++) {
      ctx.strokeStyle = bars[i].close >= prev ? '#F85149' : '#3FB950'; ctx.beginPath();
      ctx.moveTo(X(bars[i - 1].endEpoch), Y(bars[i - 1].close));
      ctx.lineTo(X(bars[i].endEpoch), Y(bars[i].close)); ctx.stroke();
    }
    if (bars.length === 1) { // just after open: one bar, draw its point
      ctx.beginPath(); ctx.arc(X(bars[0].endEpoch), Y(bars[0].close), 3, 0, Math.PI * 2);
      ctx.fillStyle = bars[0].close >= prev ? '#F85149' : '#3FB950'; ctx.fill();
    }
    // Colored dots (shades kept): center exactly ON the price line
    // at the signal time. 突破買 instead gets the ONLY red ▲
    // triangle, tip at its price point (user 2026-12-25 correction:
    // attack volume = red bars; triangle only at 突破買價位）.
    const breakouts = [];
    for (const s of (e.signals || [])) {
      if (!s.epochSec) continue;
      if (s.epochSec < dayStart || s.epochSec > dayStart + 270 * 60 + 300) continue;
      const kind = sigKind(s);
      const x = X(s.epochSec);
      const lp = linePriceAt(bars, s.epochSec);
      const y = Math.min(Math.max(Y(lp != null ? lp : s.price), 5), H - padB + 2);
      if (isBreakoutBuy(s)) { breakouts.push({ x, y }); continue; }
      ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fillStyle = dotColor(kind); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = 1; ctx.stroke();
    }
    const tw = H >= 60 ? 5.5 : 5, th = H >= 60 ? 9 : 8;
    for (const p of breakouts) {
      const x = Math.min(Math.max(p.x, padL + tw), W - padR - tw);
      const tipY = Math.min(p.y + 2, H - padB + 4);
      ctx.beginPath();
      ctx.moveTo(x, tipY); ctx.lineTo(x - tw, tipY + th); ctx.lineTo(x + tw, tipY + th);
      ctx.closePath();
      ctx.fillStyle = '#F85149'; ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 1; ctx.stroke();
    }
  }
  const io = ('IntersectionObserver' in window) ? new IntersectionObserver(entries => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      io.unobserve(en.target);
      renderBox(en.target);
    }
  }, { rootMargin: '300px' }) : null;
  function sigTime(s) {
    if (s.time) return String(s.time).slice(0, 5);
    if (!s.epochSec) return '--:--';
    const d = new Date((s.epochSec + 8 * 3600) * 1000);
    return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  }
  function sigPrice(s) {
    const v = parseFloat(s.price);
    return isFinite(v) ? (Math.round(v * 100) / 100).toString() : '';
  }
  // Chronological ascending (user 2026-12-23: 按時間順序出來).
  // Grid fills left column top-down, then right column, so reading
  // order is ascending too. Over 8 points: keep the latest 8.
  function topSignals(signals) {
    return (signals || []).filter(s => s.price != null)
      .slice().sort((a, b) => (a.epochSec || 0) - (b.epochSec || 0))
      .slice(-8);
  }
  function renderSigs(box, e) {
    const el = box.querySelector('.rp-sigs'); if (!el) return;
    const list = topSignals(e && e.signals);
    el.innerHTML = list.length ? list.map(s => {
      const k = sigKind(s);
      return '<span class="rp-sig"><i style="background:' + dotColor(k) + '"></i>' +
        sigTime(s) + ' <b>' + k + '</b> ' + sigPrice(s) + '</span>';
    }).join('') : '<span class="rp-none">今日尚無買賣點</span>';
  }
  async function renderBox(box) {
    if (box.dataset.done) return;
    box.dataset.done = '1';
    const code = box.dataset.code, ex = box.dataset.ex;
    const e = await entryFor(code, ex);
    if (!box.isConnected) return;
    draw(box.querySelector('canvas'), e);
    renderSigs(box, e);
    if (e && e.signals && e.signals.length) {
      box.title = topSignals(e.signals).map(s => sigKind(s) + ' ' + sigTime(s) + ' ' + s.price).join('\n');
    }
  }
  function attach() {
    const list = document.getElementById('ranking-list');
    if (!list) return;
    if (!list.parentNode.querySelector('.rp-legend')) {
      const lg = document.createElement('div'); lg.className = 'rp-legend';
      lg.innerHTML = '<span>今日走勢</span>' + DOTS.filter(d => d[0] !== '突破買').map(d =>
        '<span><i style="background:' + d[1] + '"></i>' + d[0] + '</span>').join('') +
        '<span><span style="color:#F85149">▲</span>突破買</span>' +
        '<span><i style="background:#4da3ff;border-radius:2px;height:3px"></i>均價線</span>' +
        '<span><i style="background:#f0883e;border-radius:2px;height:3px"></i>四分MA5</span>' +
        '<span><i style="background:rgba(77,163,255,.75);border-radius:1px;width:3px;height:9px"></i>量</span>' +
        '<span><i style="background:rgba(248,81,73,.98);border-radius:1px;width:3px;height:9px"></i>紅量=攻擊量</span>';
      list.parentNode.insertBefore(lg, list);
    }
    list.querySelectorAll('.stock-row[data-code]').forEach(row => {
      if (row.querySelector('.rp-inline')) return;
      const box = document.createElement('div');
      box.className = 'rp-inline';
      box.dataset.code = row.getAttribute('data-code');
      box.dataset.ex = row.getAttribute('data-ex') || 'tse';
      box.innerHTML = '<div class="rp-chart"><canvas></canvas></div><div class="rp-sigs"></div>';
      row.appendChild(box);
      if (io) io.observe(box); else renderBox(box);
    });
  }
  let attachTimer = null;
  const mo = new MutationObserver(() => {
    clearTimeout(attachTimer); attachTimer = setTimeout(attach, 30);
  });
  const boot = () => {
    const l = document.getElementById('ranking-list');
    if (l) { mo.observe(l, { childList: true }); attach(); }
  };
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', boot) : boot();
  if (mq.addEventListener) mq.addEventListener('change', attach);
  window.__rankInlineAttach = attach; // test hook
  window.__rankInlineDayStart = sessionDayStart; // test hook
  window.__rankTopSignals = topSignals; // test hook
  window.__rankLinePriceAt = linePriceAt; // test hook
  window.__rankAttackVolFlags = attackVolFlags; // test hook
  window.__rankTradingTodayIso = tradingTodayIso; // test hook
  window.__rankEntryFor = entryFor; // test hook
})();

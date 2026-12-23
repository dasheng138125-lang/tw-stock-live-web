'use strict';
/* Desktop ranking preview (user 2026-12-23 22:17): on ≥1024px the ranking
   card's right side was empty (gap lists are short, two-column grid left
   half blank). Sticky mini box: hovered row's 今日走勢 (5-min close +
   VWAP + 五分MA5 from server feed bars5) with 買賣點 markers.
   Self-contained: own feed fetch, event delegation, injected CSS —
   mobile untouched (panel hidden <1024px, hover only). */
(function () {
  if (typeof document === 'undefined') return;
  const mq = window.matchMedia('(min-width: 1024px) and (hover: hover)');
  let feed = null, feedAt = 0, curCode = null, panel = null, canvas = null, headEl = null, listEl = null;

  const css = `
  #rank-preview{display:none}
  @media (min-width:1024px) and (hover:hover){
    #home-ranking-card .rank-cols{display:grid;grid-template-columns:minmax(0,1fr) 400px;gap:16px;align-items:start}
    #home-ranking-card #ranking-list{display:block}
    #rank-preview{display:block;position:sticky;top:112px;border:1px solid var(--border);border-radius:12px;padding:12px;background:var(--card2,transparent)}
    #rank-preview .rp-head{font-weight:800;font-size:16px;margin-bottom:2px}
    #rank-preview .rp-sub{font-size:12px;color:var(--muted);margin-bottom:8px}
    #rank-preview canvas{width:100%;height:240px;display:block}
    #rank-preview .rp-sigs{margin-top:8px;font-size:13px;line-height:1.7}
    #rank-preview .rp-sigs .buy{color:var(--up)} #rank-preview .rp-sigs .sell{color:var(--down)}
    #ranking-list .stock-row.rp-active{background:var(--card2)}
  }`;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  function ensurePanel() {
    const list = document.getElementById('ranking-list');
    if (!list || panel) return !!panel;
    const cols = document.createElement('div'); cols.className = 'rank-cols';
    list.parentNode.insertBefore(cols, list); cols.appendChild(list);
    panel = document.createElement('div'); panel.id = 'rank-preview';
    panel.innerHTML = '<div class="rp-head">今日走勢</div><div class="rp-sub">滑鼠移到排行股票上預覽</div>' +
      '<canvas width="752" height="480"></canvas><div class="rp-sigs"></div>';
    cols.appendChild(panel);
    headEl = panel.querySelector('.rp-head'); canvas = panel.querySelector('canvas');
    listEl = panel.querySelector('.rp-sigs');
    return true;
  }
  async function loadFeed() {
    if (feed && Date.now() - feedAt < 60000) return feed;
    try {
      const r = await fetch('data/live_feed.json?t=' + Date.now(), { cache: 'no-store' });
      if (r.ok) { feed = await r.json(); feedAt = Date.now(); }
    } catch (e) { /* keep old */ }
    return feed;
  }
  function sigLabel(s) {
    const t = s.type || '';
    if (s.early || t.includes('開盤搶先') || t.includes('一分')) return '搶買';
    if (s.gapExpand || t.includes('開口擴大')) return '加碼買';
    if (s.gapShrink || t.includes('開口縮小')) return '縮賣';
    if (s.gapWatch || t.includes('開口收窄')) return '觀察';
    return s.buy ? '買' : '賣';
  }
  function draw(e) {
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height, padL = 8, padR = 92, padT = 26, padB = 34;
    ctx.clearRect(0, 0, W, H);
    const bars = (e.bars5 || []).filter(b => b.close != null);
    if (!bars.length) { ctx.fillStyle = '#888'; ctx.font = '26px sans-serif'; ctx.fillText('今日走勢資料未到', padL, 60); return; }
    const prev = parseFloat(e.prevClose) || bars[0].close;
    let lo = Math.min(prev, ...bars.map(b => Math.min(b.close, b.vwap || b.close)));
    let hi = Math.max(prev, ...bars.map(b => Math.max(b.close, b.vwap || b.close)));
    const span = (hi - lo) || hi * 0.01; lo -= span * 0.12; hi += span * 0.12;
    // x: full session 09:00-13:30 (270m), bar endEpoch -> minutes from 09:00 Taipei
    const dayStart = bars[0].endEpoch - ((bars[0].endEpoch + 8 * 3600) % 86400) + 9 * 3600 - 8 * 3600;
    const X = ep => padL + Math.min(270, Math.max(0, (ep - dayStart) / 60)) / 270 * (W - padL - padR);
    const Y = p => padT + (hi - p) / (hi - lo) * (H - padT - padB);
    ctx.strokeStyle = 'rgba(128,128,128,.45)'; ctx.setLineDash([6, 6]); ctx.beginPath();
    ctx.moveTo(padL, Y(prev)); ctx.lineTo(W - padR, Y(prev)); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = '#999'; ctx.font = '22px sans-serif';
    ctx.fillText(prev.toFixed(prev < 100 ? 2 : 0), W - padR + 8, Y(prev) + 7);
    for (const [h, lab] of [[0, '09:00'], [60, '10:00'], [120, '11:00'], [180, '12:00'], [240, '13:00']])
      ctx.fillText(lab, padL + h / 270 * (W - padL - padR) - 18, H - 8);
    const line = (get, color, width) => {
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.beginPath(); let started = false;
      for (const b of bars) { const v = get(b); if (v == null) continue;
        const x = X(b.endEpoch), y = Y(v); started ? ctx.lineTo(x, y) : ctx.moveTo(x, y); started = true; }
      ctx.stroke();
    };
    line(b => b.vwap, '#4da3ff', 2.5);           // 均價線
    line(b => b.ma5, '#f0883e', 2.5);            // 五分MA5
    // price line red above prev close / green below (segmented)
    ctx.lineWidth = 3.5;
    for (let i = 1; i < bars.length; i++) {
      ctx.strokeStyle = bars[i].close >= prev ? '#F85149' : '#3FB950'; ctx.beginPath();
      ctx.moveTo(X(bars[i - 1].endEpoch), Y(bars[i - 1].close));
      ctx.lineTo(X(bars[i].endEpoch), Y(bars[i].close)); ctx.stroke();
    }
    ctx.font = 'bold 21px sans-serif';
    ctx.fillStyle = '#4da3ff'; ctx.fillText('均價線', padL, 22);
    ctx.fillStyle = '#f0883e'; ctx.fillText('五分MA5', padL + 96, 22);
    // markers: buy below price, sell above, name-only chips
    for (const s of (e.signals || [])) {
      if (s.price == null || !s.epochSec) continue;
      if (s.epochSec < dayStart || s.epochSec > dayStart + 270 * 60 + 300) continue; // stale/other-day signal: never squeeze at edge
      const x = X(s.epochSec), y = Y(s.price), lab = sigLabel(s);
      const buy = !!s.buy;
      ctx.fillStyle = lab === '搶買' ? '#f3b3ae' : lab === '加碼買' ? '#f0883e' : buy ? '#d73a31' : (lab === '觀察' ? '#8b949e' : '#2ea043');
      const w = lab.length * 24 + 14, h = 30;
      const cx = Math.min(Math.max(x - w / 2, padL), W - padR - w);
      const cy = buy ? Math.min(y + 10, H - padB - h) : Math.max(y - 10 - h, padT);
      ctx.beginPath(); ctx.roundRect(cx, cy, w, h, 7); ctx.fill();
      ctx.fillStyle = lab === '搶買' ? '#7a1f1a' : '#fff'; ctx.textAlign = 'center';
      ctx.fillText(lab, cx + w / 2, cy + 22); ctx.textAlign = 'left';
      ctx.strokeStyle = 'rgba(200,200,200,.6)'; ctx.lineWidth = 1.5; ctx.beginPath();
      ctx.moveTo(x, y); ctx.lineTo(cx + w / 2, buy ? cy : cy + h); ctx.stroke();
    }
  }
  const CACHE_KEY = 'rp_cache_v1';
  function cacheGet(code) {
    try { const all = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}'); return all[code] || null; } catch (e) { return null; }
  }
  function cacheSet(code, e) {
    try {
      const all = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
      all[code] = { at: Date.now(), price: e.price, prevClose: e.prevClose, bars5: e.bars5, signals: e.signals };
      const keys = Object.keys(all);
      if (keys.length > 30) keys.sort((a, b) => all[a].at - all[b].at).slice(0, keys.length - 30).forEach(k => delete all[k]);
      localStorage.setItem(CACHE_KEY, JSON.stringify(all));
    } catch (err) { /* quota: ignore */ }
  }
  function render(code, name, e, sub) {
    const price = parseFloat(e.price), prev = parseFloat(e.prevClose);
    const pct = prev ? (price / prev - 1) * 100 : null;
    headEl.innerHTML = name + '（' + code + '） <span style="color:' + (pct >= 0 ? 'var(--up)' : 'var(--down)') + '">' +
      price + (pct != null ? ' ' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%' : '') + '</span>';
    panel.querySelector('.rp-sub').textContent = sub;
    draw(e);
    const sigs = (e.signals || []).slice(-8).reverse();
    listEl.innerHTML = sigs.length
      ? sigs.map(sg => '<div><span class="' + (sg.buy ? 'buy' : 'sell') + '"><b>' + sigLabel(sg) + '</b></span> ' +
          (sg.time || '') + '・' + sg.price + '</div>').join('')
      : '<div>今日尚無買賣點</div>';
  }
  // Fallback (user 2026-12-23 22:22): ranking rows outside the feed
  // Top200 pool （東典 6588 in 漲幅榜） have no feed bars5 — fetch
  // intraday minutes directly like the detail page (Cnyes res=1,
  // latest session incl. post-close full day), aggregate 5-min
  // VWAP/MA5 + compute signals locally. Result cached so evening
  // preview still shows today's chart.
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
  async function show(code, name, ex) {
    if (!mq.matches || !ensurePanel()) return;
    curCode = code;
    headEl.textContent = name + '（' + code + '）';
    panel.querySelector('.rp-sub').textContent = '今日走勢載入中…';
    const ctx = canvas.getContext('2d'); ctx.clearRect(0, 0, canvas.width, canvas.height);
    listEl.innerHTML = '';
    const f = await loadFeed();
    if (curCode !== code) return;
    const e = f && f.signalsByCode && f.signalsByCode[String(code).toUpperCase()];
    if (e && e.bars5 && e.bars5.length) {
      cacheSet(code, e);
      render(code, name, e, '今日走勢・買賣點（虛擬）・掃描 ' + (f.generatedAtHm || ''));
      return;
    }
    try {
      const fb = await fallbackEntry(code, ex);
      if (curCode !== code) return;
      if (fb && fb.bars5.length) {
        cacheSet(code, fb);
        render(code, name, fb, '今日走勢・買賣點（虛擬）・直抓 ' + (fb.dateIso || ''));
        return;
      }
    } catch (err) { /* fall to cache */ }
    if (curCode !== code) return;
    const cached = cacheGet(code);
    if (cached && cached.bars5 && cached.bars5.length) {
      render(code, name, cached, '今日走勢・買賣點（虛擬）・快取');
      return;
    }
    listEl.textContent = '今日走勢資料未到';
  }
  let hoverTimer = null;
  document.addEventListener('mouseover', ev => {
    if (!mq.matches) return;
    const row = ev.target.closest && ev.target.closest('#ranking-list .stock-row');
    if (!row) return;
    const code = row.getAttribute('data-code');
    if (!code || code === curCode) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      document.querySelectorAll('#ranking-list .rp-active').forEach(r => r.classList.remove('rp-active'));
      row.classList.add('rp-active');
      const nameEl = row.querySelector('.s-name');
      show(code, nameEl ? nameEl.textContent.replace(/^低/, '').trim() : code, row.getAttribute('data-ex'));
    }, 80);
  });
  // default: first row once list renders
  const mo = new MutationObserver(() => {
    if (!mq.matches || curCode) return;
    const row = document.querySelector('#ranking-list .stock-row');
    if (row) { const c = row.getAttribute('data-code'); if (c) show(c, c, row.getAttribute('data-ex')); }
  });
  const boot = () => { const l = document.getElementById('ranking-list'); if (l) mo.observe(l, { childList: true }); };
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', boot) : boot();
  window.__rankPreviewShow = show; // test hook
})();

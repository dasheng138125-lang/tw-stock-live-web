// 台股即時看盤 web app. Mirrors the APK's tabs and logic (老王 score/verdict,
// R:R gate, 精選， penguin paper trading, 卡位提醒） with browser-honest limits:
// penguin scans only while the page is open; missed slots are 未執行， never backfilled.
(function () {
  'use strict';
  const D = window.TwData, TT = window.TaipeiTime;
  const LS = D.LS;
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
    quotes: {},                // codeLower -> quote
    quoteSource: '',
    pool: [],                  // [{code,name,ex,prevValue}]
    ranking: [],               // published Top100 [{code,name,ex}] in order
    rankingComplete: false,
    rankingNote: '',
    computed: new Map(),       // code -> {bars, ind, score, verdict, chips, series, quote}
    computing: new Set(),
    scoreFailed: new Set(),    // codes whose score timed out/failed (show 資料不足）
    scoreCached: new Set(),    // codes resolved from the persistent score cache
    indexBars: [],
    marketScore: null,
    marketScoreFromCache: false,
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
    booted: false
  };
  const US_DEFAULTS = [
    ['AAPL', '蘋果', 'STOCK'], ['UMC', '聯電', 'STOCK'], ['SKHY', 'SK海力士', 'STOCK'],
    ['COHR', 'Coherent', 'STOCK'], ['MRVL', '邁威爾科技', 'STOCK'], ['MSFT', '微軟', 'STOCK'],
    ['ARM', 'Arm Holdings', 'STOCK'], ['GLW', '康寧', 'STOCK'], ['PLTR', 'Palantir', 'STOCK'],
    ['NOK', '諾基亞', 'STOCK'], ['NBIS', 'NEBIUS', 'STOCK'], ['IREN', 'IREN Ltd', 'STOCK'],
    ['AAOI', 'Applied Optoelectronics', 'STOCK'], ['GOOGL', '谷歌-A', 'STOCK'],
    ['SNDK', '閃迪', 'STOCK'], ['SMR', 'NuScale Power', 'STOCK'], ['ORCL', '甲骨文', 'STOCK'],
    ['TSM', '台積電', 'STOCK'], ['INTC', '英特爾', 'STOCK'], ['ASML', '阿斯麥', 'STOCK'],
    ['SMCI', '超微電腦', 'STOCK'], ['GOOG', '谷歌-C', 'STOCK'], ['AVGO', '博通', 'STOCK'],
    ['MU', '美光科技', 'STOCK'], ['AMD', '美國超微公司', 'STOCK'], ['NOC', '諾斯羅普格魯曼', 'STOCK'],
    ['NVDA', '英偉達', 'STOCK']
  ].map(a => ({ symbol: a[0], name: a[1], kind: a[2], yahooSymbol: a[3] || a[0] }));
  if (!S.usWatchlist) S.usWatchlist = US_DEFAULTS.slice();
  // Index/futures quotes have no browser-accessible source: drop them.
  S.usWatchlist = S.usWatchlist.filter(x => x.kind === 'STOCK');

  function metaOf(code) {
    const m = S.nameIndex.get(code) || S.nameIndex.get(String(code).toUpperCase());
    if (m) return m;
    const sec = S.sectorInfo.get(code);
    return { code, name: sec ? sec.name || code : code, ex: sec ? sec.ex : 'tse' };
  }
  function quoteOf(code) { return S.quotes[String(code).toLowerCase()] || null; }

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
    set(code, dataDate, price, score) {
      if (!dataDate || !score) return;
      const m = this.load();
      m[String(code).toUpperCase()] = { dataDate, price, score, savedAt: Date.now() };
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
  function scoreBadgeHtml(code) {
    const key = String(code).toUpperCase();
    const c = S.computed.get(key);
    if (c && c.liveBars.length >= 25) return '<span class="score-badge ' + scoreBadgeClass(c.score.total) + '">' + c.score.total + '</span>';
    if (c) return '<span class="score-badge na">資料不足</span>';
    if (S.scoreFailed.has(key)) return '<span class="score-badge na">資料不足</span>';
    const ch = ScoreCache.get(code, expectedDataDate(code));
    if (ch) return '<span class="score-badge ' + scoreBadgeClass(ch.score.total) + '">' + ch.score.total + '</span>';
    return '<span class="score-badge pending">…</span>';
  }
  function scoreResolved(code) {
    const key = String(code).toUpperCase();
    if (S.computed.has(key)) return true;
    if (S.scoreFailed.has(key)) return true;
    if (S.scoreCached.has(key)) return true;
    return !!ScoreCache.get(code, expectedDataDate(code));
  }
  function updateRankingProgress() {
    if (!S.ranking.length) return 0;
    const done = S.ranking.filter(r => scoreResolved(r.code)).length;
    const el = $('ranking-status');
    if (el) el.textContent = '評分 ' + done + '/' + S.ranking.length + '・' + S.quoteSource;
    return done;
  }
  function updateScoreCell(code) {
    const html = scoreBadgeHtml(code);
    document.querySelectorAll('.stock-row[data-code="' + code + '"] .s-score')
      .forEach(el => { el.innerHTML = html; });
    updateRankingProgress();
  }
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.add('hidden'), 2600);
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
  function inSession() { return TT.inTradingWindow(D.nowSec()); }
  function sessionLabel() {
    const mins = taipeiNowMinutes();
    const dow = D.dowMon1(D.todayIso());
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
      const liveBars = window.LiveJudge.withLiveBarPaced(bars, quote);
      const ind = window.Indicators.compute(liveBars);
      let series = D.cachedInstiSeries(code);
      const needChips = !series || series.length < 10 || (series.length && series[series.length - 1].date < (liveBars.length ? liveBars[liveBars.length - 1].date : ''));
      if (needChips && liveBars.length >= 25) {
        const dates = D.tradingDatesFromBars(liveBars, 20);
        series = await D.fetchInstiSeries(code, ex, dates, { alsoCodes: opts.alsoCodes || [] });
      }
      let chips = null;
      if (series && series.length) {
        const volLotsByDate = {};
        for (const b of liveBars) volLotsByDate[b.date] = Math.floor(b.volumeShares / 1000);
        chips = window.ChipsVerdict.assess(series, volLotsByDate);
      }
      const score = window.BullBear.score(liveBars, ind, chips);
      const verdict = window.PatternVerdict.analyze(liveBars, ind, score, series, false, false);
      const out = { code, ex, bars, liveBars, ind, score, verdict, chips, series, quote,
        dataDate: liveBars.length ? liveBars[liveBars.length - 1].date : null };
      S.computed.set(key, out);
      ScoreCache.set(code, out.dataDate, quote ? quote.price : null, score);
      return out;
    } finally { S.computing.delete(key); }
  }
  function recomputeWithLive(code) {
    const c = S.computed.get(code.toUpperCase());
    if (!c) return null;
    const quote = quoteOf(code);
    const liveBars = window.LiveJudge.withLiveBarPaced(c.bars, quote);
    const ind = window.Indicators.compute(liveBars);
    let chips = null;
    if (c.series && c.series.length) {
      const volLotsByDate = {};
      for (const b of liveBars) volLotsByDate[b.date] = Math.floor(b.volumeShares / 1000);
      chips = window.ChipsVerdict.assess(c.series, volLotsByDate);
    }
    const score = window.BullBear.score(liveBars, ind, chips);
    const verdict = window.PatternVerdict.analyze(liveBars, ind, score, c.series, false, false);
    const out = Object.assign({}, c, { liveBars, ind, score, verdict, chips, quote,
      dataDate: liveBars.length ? liveBars[liveBars.length - 1].date : null });
    S.computed.set(code.toUpperCase(), out);
    return out;
  }

  // ---------- quotes / ranking ----------
  async function refreshQuotes(extraPairs) {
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

  // A pool quote is usable when it carries a price and (in session) volume/turnover.
  function quoteUsable(q) {
    if (!q || q.price == null) return false;
    if (!TT.inSession()) return true;
    return (q.volumeShares > 0) || (q.turnoverYuan > 0);
  }
  function updateRanking() {
    if (!S.pool.length) return;
    const withQ = S.pool.map(p => ({ p, q: quoteOf(p.code) })).filter(x => quoteUsable(x.q));
    const sorted = withQ.slice().sort((a, b) => D.turnoverKey(b.q) - D.turnoverKey(a.q)).slice(0, 100)
      .map(x => ({ code: x.p.code, name: x.q.name || x.p.name, ex: x.p.ex }));
    const prev = LS.get('ranking_order', null);
    // APK gate: publish a new order only at 100% usable; never a partial batch.
    if (withQ.length >= S.pool.length && sorted.length >= 90) {
      S.ranking = sorted;
      S.rankingComplete = true;
      S.rankingNote = '';
      LS.set('ranking_order', { date: D.todayIso(), codes: sorted });
    } else if (prev && prev.codes && prev.codes.length) {
      S.ranking = prev.codes;
      S.rankingComplete = false;
      const missing = S.pool.length - withQ.length;
      S.rankingNote = '部分資料（缺 ' + missing + ' 檔）・排行沿用前次完整資料（' + Fmt.dateSlash(prev.date) + '）';
    } else {
      S.ranking = sorted;
      S.rankingComplete = false;
      S.rankingNote = '載入中 ' + withQ.length + '/' + S.pool.length + '（資料齊全後發布完整排行）';
    }
  }

  // ---------- rendering: home ----------
  function tileHtml(code, name, q, sub) {
    if (!q || q.price == null) {
      return '<div class="tile" data-open="' + code + '"><div class="t-name">' + esc(name) + '</div><div class="t-price">--</div><div class="t-chg muted">載入中</div></div>';
    }
    const chg = q.price - (q.prevClose || q.price);
    const pct = D.quoteChangePct(q);
    return '<div class="tile" data-open="' + code + '"><div class="t-name">' + esc(name) + '</div>' +
      '<div class="t-price ' + chgClass(chg) + '">' + Fmt.price(q.price) + '</div>' +
      '<div class="t-chg ' + chgClass(chg) + '">' + (chg >= 0 ? '▲' : '▼') + ' ' + Fmt.price(Math.abs(chg)) + '（' + Fmt.pct(pct) + '）</div>' +
      (sub ? '<div class="t-sub">' + esc(sub) + '</div>' : '') + '</div>';
  }
  function renderTiles() {
    const t00 = quoteOf('t00'), o00 = quoteOf('o00');
    let txfHtml;
    if (S.txf && S.txf.price != null) {
      const basis = (t00 && t00.price != null) ? S.txf.price - t00.price : null;
      txfHtml = '<div class="tile" data-open="txf"><div class="t-name">台指期（近月）</div>' +
        '<div class="t-price ' + chgClass(S.txf.change) + '">' + Fmt.price(S.txf.price) + '</div>' +
        '<div class="t-chg ' + chgClass(S.txf.change) + '">' + Fmt.pct(S.txf.changePct) + '</div>' +
        '<div class="t-sub">' + (basis != null ? '基差 ' + (basis >= 0 ? '+' : '') + basis.toFixed(1) : '鉅亨期貨') + '</div></div>';
    } else {
      txfHtml = '<div class="tile" data-open="txf"><div class="t-name">台指期（近月）</div><div class="t-price">--</div><div class="t-chg muted">載入中</div></div>';
    }
    $('index-tiles').innerHTML = tileHtml('t00', '加權指數', t00, t00 && t00.date ? '資料日 ' + Fmt.mmdd(D.rocToIso(t00.date)) : '') +
      tileHtml('o00', '櫃買指數', o00, '') + txfHtml;
    document.querySelectorAll('#index-tiles .tile').forEach(el => {
      el.addEventListener('click', () => {
        const c = el.getAttribute('data-open');
        if (c === 'txf') openTxfDetail();
        else openIndexDetail(c);
      });
    });
  }
  function scoreCardHtml(title, score, dataDate) {
    if (!score) return '<div class="loading">評分計算中…</div>';
    const comps = score.components.map(c =>
      '<div class="comp-row"><span>' + esc(c.name) + '</span><span class="pts">' + c.earned.toFixed(1) + ' / ' + c.max.toFixed(0) + '</span></div>').join('');
    const reasons = score.components.map(c =>
      '<div class="comp-reason"><b>' + esc(c.name) + '</b>：' + esc(c.reason) + '</div>').join('');
    return '<div class="card-head"><h2>' + esc(title) + '</h2><span class="muted">資料日 ' + Fmt.dateSlash(dataDate) + '</span></div>' +
      '<div class="score-row"><div class="score-big ' + (score.total >= 55 ? 'up' : score.total < 45 ? 'down' : '') + '">' + score.total + '</div>' +
      '<div><div class="score-label">' + esc(score.label) + '</div><div class="muted">' + esc(score.verdict) + '</div></div></div>' +
      '<div class="score-bar"><div class="marker" style="left:' + score.total + '%"></div></div>' + comps +
      '<details class="comp-detail"><summary>評分依據（白話版）</summary>' + reasons + '</details>';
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
    const liveBars = window.LiveJudge.withLiveBarPaced(bars, quoteOf('t00'));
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
  async function refreshMarketScore() {
    // 1) Instant: cached index bars -> score now.
    try {
      const cached = await D.cachedIndexBars();
      if (cached && cached.length) { S.indexBars = cached; computeMarketScore(); }
    } catch (e) { /* fall through to fetch */ }
    // 2) Background: fresh index bars (8s cap) -> recompute in place.
    try {
      const bars = await withTimeout(D.fetchIndexBars(), 8000);
      if (bars && bars.length) { S.indexBars = bars; computeMarketScore(); }
    } catch (e) { /* keep cached score */ }
    // 3) Breadth from quotes -> blend update.
    const b = breadthPctFromQuotes();
    if (b != null) { S.breadthPct = b; computeMarketScore(); }
  }
  function renderMarketScore() {
    const el = $('market-score-card');
    if (!S.marketScore) { el.innerHTML = '<div class="loading">大盤評分計算中…</div>'; return; }
    const ms = S.marketScore;
    const blendNote = ms.breadthPct != null
      ? '技術分 ' + ms.baseTotal + ' ×80% ＋ 市場廣度 ' + ms.breadthPct.toFixed(0) + '% ×20%（與 App 版相同）。'
      : '市場廣度計算中，先以技術分顯示。';
    el.innerHTML = scoreCardHtml('大盤多空評分（0–100）', ms.score, ms.dataDate) +
      '<div class="note">老王式評分：' + blendNote + (S.marketScoreFromCache ? '快取資料・背景更新中。' : '') + '虛擬參考，非投資建議。</div>';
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
    const prevLabel = q && q.livePrice == null && q.price != null ? '<div class="s-code">昨收</div>' : '';
    return '<div class="stock-row" data-code="' + esc(code) + '" data-ex="' + esc(ex) + '">' +
      (rank != null ? '<div class="s-rank">' + rank + '</div>' : '') +
      '<div class="s-main"><div class="s-name">' + esc(name) + '</div><div class="s-code">' + esc(code) + (ex === 'otc' ? '・上櫃' : '') + '</div>' + trial + prevLabel + '</div>' +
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
  function renderRanking() {
    const el = $('ranking-list');
    if (!S.ranking.length) { el.innerHTML = '<div class="loading">排行載入中…</div>'; return; }
    el.innerHTML = S.ranking.map((r, i) => stockRowHtml(r.code, r.name, r.ex, i + 1)).join('');
    bindStockRows(el, S.ranking);
    updateRankingProgress();
    $('ranking-note').textContent = (S.rankingNote ? S.rankingNote + '・' : '') +
      '依即時累計成交值排序（' + sessionLabel() + '）。評分 0–100 為老王式線型/量能/籌碼/動能，虛擬參考。';
  }
  function renderAlerts() {
    const card = $('home-alerts');
    const banner = $('alert-banner');
    const today = D.todayIso();
    const list = S.alertsToday.filter(a => a.dateIso === today);
    if (!list.length) {
      card.classList.add('hidden');
      banner.classList.add('hidden');
      return;
    }
    const latest = list[list.length - 1];
    banner.innerHTML = '🔔 卡位提醒：<b>' + esc(latest.name) + '（' + esc(latest.code) + '）</b> ' + esc(latest.pattern) +
      '・現價 ' + Fmt.price(latest.priceSeen) + '・風險報酬比 ' + (latest.riskRewardRatio != null ? window.RiskReward.format(latest.riskRewardRatio) : '--') +
      '（虛擬提醒，非投資建議）';
    banner.classList.remove('hidden');
    card.classList.remove('hidden');
    card.innerHTML = '<div class="card-head"><h2>今日卡位提醒</h2><button class="mini-btn" id="btn-notify">開啟通知</button></div>' +
      list.map(a => '<div class="trade-row" data-alert-code="' + esc(a.code) + '" data-alert-ex="' + esc(a.ex) + '">' +
        '<div class="t-head"><b>' + esc(a.name) + '（' + esc(a.code) + '）</b><span class="muted">' + esc(a.timeHhMm) + '</span>' +
        '<span class="amber">' + esc(a.pattern) + '</span></div>' +
        '<div class="t-reason">提醒價 ' + Fmt.price(a.priceSeen) + '（' + Fmt.pct(a.changePct) + '）・評分 ' + a.score +
        '・止損 ' + Fmt.price(a.stopPrice) + '・目標 ' + Fmt.price(a.targetPrice) + (a.targetKind ? '（' + esc(a.targetKind) + '）' : '') +
        '・風險報酬比 ' + (a.riskRewardRatio != null ? window.RiskReward.format(a.riskRewardRatio) : '--') +
        (a.heldByPenguin ? '・企鵝已持有' : '') + (a.upgraded ? '・升級強勢啟動' : '') + '</div></div>').join('') +
      '<div class="note">網頁版提醒只在頁面開啟時掃描（每 5 分鐘）；iPhone 需「加入主畫面」並允許通知才可能收到推播，頁面關閉時不會掃描。虛擬提醒，非投資建議。</div>';
    card.querySelectorAll('[data-alert-code]').forEach(el => {
      el.addEventListener('click', () => openDetail(el.getAttribute('data-alert-code'), el.getAttribute('data-alert-ex'), S.ranking));
    });
    const nb = $('btn-notify');
    if (nb) nb.addEventListener('click', async () => {
      if (!('Notification' in window)) { toast('此瀏覽器不支援通知'); return; }
      const p = await Notification.requestPermission();
      toast(p === 'granted' ? '通知已開啟（頁面開啟時才會掃描提醒）' : '通知未開啟，提醒仍會顯示在頁面內');
    });
  }

  // ---------- rendering: watchlist ----------
  let watchEditing = false;
  function renderWatch() {
    const el = $('watch-list');
    el.innerHTML = S.watchlist.map(code => {
      const m = metaOf(code);
      return stockRowHtml(code, m.name, m.ex, null, { deletable: watchEditing });
    }).join('') || '<div class="loading">自選清單是空的，用下方查詢加入。</div>';
    bindStockRows(el, S.watchlist.map(c => ({ code: c, name: metaOf(c).name, ex: metaOf(c).ex })));
    $('watch-note').textContent = '評分與總覽共用同一套計算（同股同分）。資料來源：' + (S.quoteSource || '載入中') + '・' + sessionLabel() + '。';
    $('btn-watch-edit').textContent = watchEditing ? '完成' : '編輯';
  }
  function doSearch() {
    const q = $('search-input').value.trim();
    const box = $('search-results');
    if (!q) { box.innerHTML = ''; return; }
    const ql = q.toLowerCase();
    const hits = [];
    for (const m of S.nameIndex.values()) {
      if (m.code.toLowerCase().includes(ql) || m.name.includes(q)) hits.push(m);
      if (hits.length >= 30) break;
    }
    if (!hits.length) { box.innerHTML = '<div class="loading">找不到「' + esc(q) + '」，換個代號或名稱試試。</div>'; return; }
    box.innerHTML = hits.map(m => stockRowHtml(m.code, m.name, m.ex, null)).join('');
    bindStockRows(box, hits.map(m => ({ code: m.code, name: m.name, ex: m.ex })));
    // fetch quotes for hits not yet loaded
    const missing = hits.filter(m => !quoteOf(m.code)).map(m => ({ code: m.code, ex: m.ex }));
    if (missing.length) {
      D.fetchQuotes(missing).then(({ quotes }) => {
        Object.assign(S.quotes, quotes);
        box.innerHTML = hits.map(m => stockRowHtml(m.code, m.name, m.ex, null)).join('');
        bindStockRows(box, hits.map(m => ({ code: m.code, name: m.name, ex: m.ex })));
      }).catch(() => {});
    }
  }

  // ---------- picks （精選） ----------
  function picksFridayFor(basisDay) {
    return window.WeeklyPicksEngine.mondayOf(basisDay) && addDays(window.WeeklyPicksEngine.mondayOf(basisDay), 4);
  }
  function addDays(iso, n) { return D.addDaysIso(iso, n); }
  async function computePicks() {
    const W = window.WeeklyPicksEngine;
    const basisDay = W.latestBasisDay(D.todayIso(), taipeiNowMinutes());
    const fridayIso = addDays(W.mondayOf(basisDay), 4);
    const existing = S.picksArchive.find(r => W.archiveDateOf(r) === basisDay);
    // Past basis days are immutable; today's entry is final once computed.
    if (existing && (existing.computedFor === D.todayIso() || basisDay < D.todayIso())) return existing;
    if (!S.holder) S.holder = await D.fetchHolderChanges();
    const inputs = [];
    const poolCodes = S.pool.map(p => p.code);
    let done = 0;
    for (const p of S.pool) {
      const sec = S.sectorInfo.get(p.code);
      const c = await ensureComputed(p.code, p.ex, { alsoCodes: S.pool.filter(x => x.ex === 'tse').map(x => ({ code: x.code })) });
      done++;
      if (done % 10 === 0) showProgress('精選計算中 ' + done + '/' + S.pool.length + '（掃描科技股門檻）', done / S.pool.length);
      if (!c || !c.bars.length) continue;
      const holder = S.holder && S.holder.changes[p.code] ? S.holder.changes[p.code] : null;
      const input = W.inputOf(p.code, p.name, p.ex, sec ? sec.industry : '', sec ? sec.isTech : false,
        c.bars, c.series, holder, fridayIso);
      if (input) inputs.push(input);
    }
    const holderLatestIso = S.holder ? D.rocToIso(S.holder.latestWeek) : '';
    const holderPrevIso = S.holder ? D.rocToIso(S.holder.prevWeek) : '';
    const result = W.rank(inputs, fridayIso, basisDay, Date.now(), S.pool.length, holderLatestIso, holderPrevIso);
    result.computedFor = D.todayIso();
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
      '<div class="pick-reasons">' + pick.reasons.map(esc).join('<br>') + '</div>' +
      '<div class="pick-line">' + esc(pick.entryLine) + '</div>' +
      '<div class="pick-line amber">' + esc(pick.stopLine) + '</div>' +
      '<div class="pick-line amber">' + esc(pick.targetLine) + '</div>' +
      '<div class="pick-line">' + esc(pick.rrLine) + '（' + rr + '）</div>' +
      (follow ? '<div class="pick-line">' + esc(follow) + '</div>' : '') +
      '</div>';
  }
  async function renderPicks() {
    const box = $('picks-home');
    const W = window.WeeklyPicksEngine;
    const dates = W.archiveDates(S.picksArchive);
    if (!dates.length) { box.innerHTML = '<div class="loading">精選計算中（每日盤後重算，掃描成交值 Top100 科技股）…</div>'; return; }
    if (!S.picksDate || !dates.includes(S.picksDate)) S.picksDate = dates[0];
    const r = S.picksArchive.find(x => W.archiveDateOf(x) === S.picksDate);
    if (!r) { box.innerHTML = '<div class="loading">精選資料載入中…</div>'; return; }
    const prev = W.neighborDate(dates, S.picksDate, -1);
    const next = W.neighborDate(dates, S.picksDate, 1);
    let html = '<div class="date-nav">' +
      '<button class="nav-btn" id="pick-prev" ' + (prev ? '' : 'disabled') + '>‹ 前一天</button>' +
      '<input type="date" id="pick-date" value="' + esc(S.picksDate) + '">' +
      '<button class="nav-btn" id="pick-next" ' + (next ? '' : 'disabled') + '>後一天 ›</button>' +
      '<button class="mini-btn" id="pick-share">分享</button></div>';
    html += '<div class="note">' + esc(W.weekLabel(r)) + '・基準日 ' + Fmt.dateSlash(r.basisDate) +
      '・掃描 ' + r.universeCount + ' 檔（科技股 ' + r.techCount + '）・通過門檻 ' + r.eligibleCount + ' 檔' +
      (r.note ? '・' + esc(r.note) : '') + '</div>';
    if (!r.picks.length) {
      html += '<div class="loading">這天沒有股票通過全部門檻（線型/評分/法人週買超/風險報酬比 2:1），精選從缺，不硬湊。</div>';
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
    html += '<div class="note">' + esc(W.DISCIPLINE_LINE) + '<br>' + esc(W.DISCLAIMER) + '。精選每日盤後重算並依日期存檔（保留 90 天），可用上方日期切換查看歷史推薦。</div>';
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
  }
  async function sharePicks(r) {
    const W = window.WeeklyPicksEngine;
    let text = '🐧 下週精選 5 檔・科技股（虛擬）\n' + W.weekLabel(r) + '・基準日 ' + Fmt.dateSlash(r.basisDate) + '\n';
    for (const p of r.picks) {
      text += '\n' + p.rank + '. ' + p.name + '（' + p.code + '）' + Fmt.price(p.basisClose) + '・綜合 ' + p.composite.toFixed(1) +
        '\n' + p.stopLine + '\n' + p.targetLine + '\n' + p.rrLine + '\n';
    }
    text += '\n' + W.DISCIPLINE_LINE + '\n' + W.DISCLAIMER + '\n（台股即時看盤・網頁版）';
    await shareText('下週精選（虛擬）', text);
  }
  async function shareText(title, text) {
    if (navigator.share) {
      try { await navigator.share({ title, text }); return; } catch (e) { /* fall through */ }
    }
    try { await navigator.clipboard.writeText(text); toast('已複製分享文字'); }
    catch (e) { toast('分享失敗，請手動複製'); }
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
if (nowMin > window.PaperScan.slotDeadline(slot) &&!log[today][window.PaperScan.slotLabel(slot)]) {
log[today][window.PaperScan.slotLabel(slot)] = 'missed';
changed = true;
}
}
if (changed) saveScanLog(log);
}
async function buildCandidates(allowClose) {
// Daily candidates from pool Top100 using cached bars + live quotes.
const candidates = {};
const list = [];
for (const p of S.pool) {
const q = quoteOf(p.code);
if (!q) continue;
const price = allowClose ? (q.livePrice ?? q.price) : q.livePrice;
if (price == null) continue;
const c = await ensureComputed(p.code, p.ex);
if (!c ||!c.bars.length) continue;
const sec = S.sectorInfo.get(p.code);
const cand = window.PaperCandidate.fromBars(p.code, p.name, price, c.bars, q,
sec? { industry: sec.industry, isTech: sec.isTech}: null, c.chips, c.series);
if (cand) { candidates[p.code] = cand; list.push(cand);}
}
return { candidates, list};
}
async function attachMinutesFor(cands) {
// Fetch minutes only for daily-qualified / alert-prefiltered stocks (paced).
const E = window.PaperEngine, A = window.PositionAlerts;
const targets = cands.filter(c => E.dailyQualifies(c) || E.qualityDailyQualifies(c) || A.dailyPrefilter(c) ||
(S.paper && S.paper.holdings.some(h => h.code === c.code)));
const now = D.nowSec();
for (const c of targets) {
const ex = metaOf(c.code).ex;
const mins = await D.fetchTwMinutes(c.code, ex, c.prevClose);
const signal = window.PaperIntraday.compute(mins? mins.points: [], c.price, now);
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
await refreshQuotes();
const { candidates, list} = await buildCandidates();
await attachMinutesFor(list);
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
// 卡位提醒 on the same candidates
const heldCodes = new Set(S.paper.holdings.map(h => h.code));
const exOf = {};
for (const p of S.pool) exOf[p.code] = p.ex;
const [todayAlerts, fresh] = window.PositionAlerts.evaluate(list, S.alertsToday, heldCodes, today, slotLabel, timeHhMm, exOf);
S.alertsToday = todayAlerts;
LS.set('alerts', { date: today, list: todayAlerts});
if (fresh.length && 'Notification' in window && Notification.permission === 'granted') {
for (const a of fresh) {
try { new Notification('卡位提醒：' + a.name + '（' + a.code + '）', { body: a.pattern + '・現價 ' + Fmt.price(a.priceSeen) + '・虛擬提醒，非投資建議'});} catch (e) {}
}
}
log[today][slotLabel] = 'done';
saveScanLog(log);
renderAlerts();
if (!$('view-penguin').classList.contains('hidden')) renderPenguin();
} catch (e) {
log[today][slotLabel] = 'missed';
saveScanLog(log);
}
}
function checkScans() {
markMissedSlots();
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
await refreshQuotes();
const report = E.settle(S.paper, due, paperPrices());
S.paper = E.applySettlement(S.paper, report);
savePaper();
}
async function penguinPreview() {
// 明日策略 preview: decide without intraday requirement on latest data. Not a trade.
const { candidates, list} = await buildCandidates(true);
const E = window.PaperEngine;
const actions = E.decide(S.paper, candidates, D.todayIso(), false);
return { actions, list};
}
function scanGridHtml() {
const today = D.todayIso();
const log = (scanLog()[today]) || {};
const nowMin = taipeiNowMinutes();
return '<div class="scan-grid">' + window.PaperScan.SLOTS_MIN.map(slot => {
const label = window.PaperScan.slotLabel(slot);
const st = log[label];
const cls = st === 'done'? 'done': st === 'missed'? 'missed': (nowMin >= slot && nowMin <= window.PaperScan.slotDeadline(slot))? 'now': '';
const mark = st === 'done'? '✓': st === 'missed'? '未執行': '';
return '<span class="scan-cell ' + cls + '">' + label + (mark? ' ' + mark: '') + '</span>';
}).join('') + '</div>';
}
async function renderPenguin() {
const root = $('penguin-root');
loadPaper();
const E = window.PaperEngine;
const prices = paperPrices();
const assets = E.totalAssets(S.paper, prices);
const cumPct = (assets / E.START_CASH - 1) * 100;
const today = D.todayIso();
const tradesToday = E.tradesDoneToday(S.paper, today);
let html = '<div class="card"><div class="penguin-hero"><img src="assets/icon-192.png" alt="企鵝">' +
'<div><div class="muted">企鵝操盤・虛擬模擬（非投資建議）</div>' +
'<div class="assets-big">' + Fmt.money(assets) + '</div>' +
'<div class="' + chgClass(cumPct) + '">累計 ' + Fmt.pct1(cumPct) + '・現金 ' + Fmt.money(S.paper.cash) + '</div>' +
'<div class="muted">起始資金 NT$1,500,000・今日已交易 ' + tradesToday + '/10・持股 ' + S.paper.holdings.length + '/5</div></div></div>' +
'<div class="note">網頁版企鵝：頁面開啟時才掃描（每 5 分鐘，09:30–13:00 共 43 次）。頁面關閉期間錯過的掃描一律標記「未執行」，絕不事後補單——只用頁面開啟時實際看到的即時價交易。規則：卡位買進（評分 54–67、距月線 −3%～+4%、動能轉強、風險報酬比 ≥2:1、站上均價線才進場）、優質股搶先卡位（法人認養）、跌破十日線出場、−6% 硬停損、漲停不追、單檔上限 1,000 元。</div></div>';
// holdings
html += '<div class="card"><div class="card-head"><h2>目前持股</h2></div>';
if (!S.paper.holdings.length) html += '<div class="loading">目前空手，企鵝在等卡位機會。</div>';
for (const h of S.paper.holdings) {
const price = prices[h.code]?? h.avgCost;
const pnlPct = E.holdingPnlPct(h, price);
const pnl = (price - h.avgCost) * h.shares;
html += '<div class="trade-row" data-hold="' + esc(h.code) + '"><div class="t-head"><b>' + esc(h.name) + '（' + esc(h.code) + '）</b>' +
'<span>' + (h.shares / 1000) + ' 張</span><span class="' + chgClass(pnlPct) + '">' + Fmt.pct1(pnlPct) + '（' + Fmt.money(pnl) + '）</span></div>' +
'<div class="t-reason">成本 ' + Fmt.price(h.avgCost) + '・現價 ' + Fmt.price(price) + '・進場日 ' + Fmt.dateSlash(h.entryDate) + '・進場評分 ' + h.entryScore + '<br>' + esc(h.entryReason) + '</div></div>';
}
html += '</div>';
// scans
html += '<div class="card"><div class="card-head"><h2>今日掃描（09:30–13:00）</h2></div>' + scanGridHtml() +
'<div class="note">✓＝已執行；未執行＝頁面未開啟或掃描失敗，依公平規則不補單。</div></div>';
// preview
html += '<div class="card"><div class="card-head"><h2>明日策略預覽</h2><button class="mini-btn" id="btn-preview">計算預覽</button></div><div id="preview-box"><div class="loading">以最新收盤資料試算明日可能的動作（預覽，不成交）。</div></div></div>';
// trades
html += '<div class="card"><div class="card-head"><h2>交易紀錄</h2><button class="mini-btn" id="btn-paper-share">分享戰績</button></div>';
const trades = S.paper.trades.slice().reverse().slice(0, 30);
if (!trades.length) html += '<div class="loading">尚無交易紀錄。</div>';
for (const t of trades) {
html += '<div class="trade-row"><div class="t-head"><span class="' + (t.side === 'BUY'? 'side-buy': 'side-sell') + '">' + (t.side === 'BUY'? '買進': '賣出') + '</span>' +
'<b>' + esc(t.name) + '（' + esc(t.code) + '）</b><span>' + (t.shares / 1000) + ' 張 @ ' + Fmt.price(t.price) + '</span>' +
(t.pnl!= null? '<span class="' + chgClass(t.pnl) + '">' + Fmt.money(t.pnl) + '</span>': '') + '</div>' +
'<div class="t-reason">' + Fmt.dateSlash(t.date) + ' ' + esc(t.time) + '・手續費 ' + Fmt.int(t.fee) + (t.tax? '・證交稅 ' + Fmt.int(t.tax): '') + '<br>' + esc(t.reason) + '</div></div>';
}
html += '</div>';
// weekly reports
if (S.paper.weeklyReports.length) {
html += '<div class="card"><div class="card-head"><h2>每週結算</h2></div>';
for (const r of S.paper.weeklyReports.slice().reverse()) {
html += '<div class="trade-row"><div class="t-head"><b>' + Fmt.dateSlash(r.fridayDate) + ' 結算</b>' +
'<span class="' + chgClass(r.weekPnlPct) + '">本週 ' + Fmt.pct1(r.weekPnlPct) + '</span>' +
'<span class="' + chgClass(r.cumPnlPct) + '">累計 ' + Fmt.pct1(r.cumPnlPct) + '</span></div>' +
'<div class="t-reason">總資產 ' + Fmt.money(r.totalAssets) + '・交易 ' + r.tradeCount + ' 筆' +
(r.winRatePct!= null? '・勝率 ' + r.winRatePct.toFixed(0) + '%': '') +
'<br>最佳：' + esc(r.bestLabel) + '・最差：' + esc(r.worstLabel) + '<br>' + esc(r.commentary) + '</div></div>';
}
html += '</div>';
}
html += '<div class="card"><div class="card-head"><h2>帳戶管理</h2></div>' +
'<button class="mini-btn" id="btn-paper-reset">重置虛擬帳戶（回到 NT$1,500,000）</button>' +
'<div class="note">重置會清除本機的虛擬持股與交易紀錄，無法復原。虛擬模擬・非投資建議。</div></div>';
root.innerHTML = html;
root.querySelectorAll('[data-hold]').forEach(el => {
el.addEventListener('click', () => openDetail(el.getAttribute('data-hold'), metaOf(el.getAttribute('data-hold')).ex, S.ranking));
});
$('btn-preview').addEventListener('click', async () => {
const box = $('preview-box');
box.innerHTML = '<div class="loading">計算中（掃描 Top100 日線條件）…</div>';
try {
const { actions} = await penguinPreview();
if (!actions.length) box.innerHTML = '<div class="loading">以目前資料，明日暫無符合條件的動作（卡位條件＋風險報酬比 2:1 都要過）。</div>';
else box.innerHTML = actions.map(a =>
'<div class="trade-row"><div class="t-head"><span class="' + (a.side === 'BUY'? 'side-buy': 'side-sell') + '">' + (a.side === 'BUY'? '預覽買進': '預覽賣出') + '</span><b>' + esc(a.name) + '（' + esc(a.code) + '）</b><span>' + (a.shares / 1000) + ' 張 @ ' + Fmt.price(a.price) + '</span></div><div class="t-reason">' + esc(a.reason) + '</div></div>').join('') +
'<div class="note">預覽以最新收盤試算，實際進場還要等盤中站上均價線確認；預覽不成交。</div>';
} catch (e) { box.innerHTML = '<div class="err">預覽計算失敗：' + esc(e.message) + '</div>';}
});
$('btn-paper-share').addEventListener('click', async () => {
const assets2 = E.totalAssets(S.paper, paperPrices());
const pct = (assets2 / E.START_CASH - 1) * 100;
let text = '🐧 企鵝操盤戰績（虛擬模擬・非投資建議）\n總資產 ' + Fmt.money(assets2) + '（累計 ' + Fmt.pct1(pct) + '）\n持股：' +
(S.paper.holdings.map(h => h.name + '（' + h.code + '）' + (h.shares / 1000) + '張').join('、') || '空手') +
'\n規則：卡位買進＋風險報酬比 2:1＋跌破十日線出場（老王一條線）\n（台股即時看盤・網頁版，頁面開啟時才掃描）';
await shareText('企鵝操盤戰績（虛擬）', text);
});
$('btn-paper-reset').addEventListener('click', () => {
if (confirm('確定要重置虛擬帳戶？持股與交易紀錄會清除，回到 NT$1,500,000。')) {
S.paper = freshPaper();
savePaper();
LS.set('paper_scans', {});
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
const AFTER_PUBLISH = { trust: 14 * 60 + 50, bfi: 15 * 60, insti: 15 * 60, futures: 15 * 60, sbl: 16 * 60, breadth: 14 * 60, margin: 21 * 60 };
function afterExpectedDate(publishMin) {
let d = D.todayIso();
if (D.dowMon1(d) <= 5 && taipeiNowMinutes() < publishMin) d = D.addDaysIso(d, -1);
while (D.dowMon1(d) >= 6) d = D.addDaysIso(d, -1);
return d;
}
function afterSectionDate(key, val) {
if (!val) return null;
if (key === 'futures') return val.days && val.days.length ? val.days[val.days.length - 1].date.replace(/\//g, '-') : null;
return val.date || null;
}
async function loadAfterData() {
const cache = LS.get('after_cache_v1', null);
const data = cache && cache.data ? cache.data : {};
const fetchers = { bfi: () => D.fetchLatestBfi82u(), insti: () => D.fetchLatestInstiDay(), trust: () => D.fetchLatestTrust(),
margin: () => D.fetchMarginSnapshot(), sbl: () => D.fetchLatestSbl(), breadth: () => D.fetchBreadth(), futures: () => D.fetchFuturesLatest('TXF') };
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
const { bfi, insti, trust, sbl, breadth, futures } = data;
const margin = data.margin || { market: null, stocks: [], date: null };
let html = fromCache ? '<div class="note">盤後固定資料（快取）・背景更新中…</div>' : '';
// 三大法人金額
html += '<div class="card"><div class="card-head"><h2>三大法人買賣金額（上市）</h2><span class="muted">' + (bfi? '資料日 ' + Fmt.dateSlash(bfi.date): '資料未取得') + '</span></div>';
if (bfi) {
const row = (name, v) => '<tr><td class="insti-name">' + name + '</td><td class="' + chgClass(v) + '">' + (v > 0? '買超 ': v < 0? '賣超 ': '') + Fmt.money(Math.abs(v)) + '</td><td class="' + chgClass(v) + '">' + (v > 0? '▲': v < 0? '▼': '') + '</td></tr>';
html += '<table class="kv-table">' + row('外資及陸資', bfi.foreign) + row('投信', bfi.trust) +
row('自營商（自行買賣）', bfi.self) + row('自營商（避險）', bfi.hedge) + row('合計', bfi.total) + '</table>' +
'<div class="note">來源：證交所 BFI82U（盤後約 15:00 公布）。</div>';
} else html += '<div class="err">法人金額資料暫時抓不到，稍後再試。</div>';
html += '</div>';
// breadth
if (breadth) {
html += '<div class="card"><div class="card-head"><h2>大盤漲跌家數（上市）</h2><span class="muted">資料日 ' + Fmt.dateSlash(breadth.date) + '</span></div>' +
'<div class="score-row"><div><span class="up"><b>' + Fmt.int(breadth.up) + '</b> 上漲（漲停 ' + Fmt.int(breadth.limitUp || 0) + '）</span>・<span class="down"><b>' + Fmt.int(breadth.down) + '</b> 下跌（跌停 ' + Fmt.int(breadth.limitDown || 0) + '）</span>・持平 ' + Fmt.int(breadth.flat) + '</div></div>' +
(breadth.turnoverYuan? '<div class="note">成交金額 ' + Fmt.money(breadth.turnoverYuan) + '（證交所 MI_INDEX）</div>': '') + '</div>';
}
// per-stock insti rankings
if (insti) {
const rows = Object.values(insti.rows);
html += '<div class="card">' + instiRankHtml(rows, 'foreignLots', '外資買賣超排行（上市）') +
'<div class="note">資料日 ' + Fmt.dateSlash(insti.date) + '・證交所 T86（上市）。</div></div>';
html += '<div class="card">' + instiRankHtml(rows, 'trustLots', '投信買賣超排行（上市）') + '</div>';
html += '<div class="card">' + instiRankHtml(rows, 'totalLots', '三大法人合計買賣超（上市）') + '</div>';
} else {
html += '<div class="card"><div class="err">法人買賣超排行暫時抓不到。</div></div>';
}
if (trust) {
const rows = trust.rows.map(r => ({ code: r.code, name: r.name, netLots: r.netLots}));
html += '<div class="card">' + instiRankHtml(rows, 'netLots', '投信買賣超彙總（TWT44U）') +
'<div class="note">資料日 ' + Fmt.dateSlash(trust.date) + '・約 14:50 公布。</div></div>';
}
// margin
html += '<div class="card"><div class="card-head"><h2>融資融券（上市）</h2><span class="muted">' + (margin.date? '資料日 ' + Fmt.dateSlash(margin.date): '') + '</span></div>';
if (margin.market) {
const m = margin.market;
html += '<table class="kv-table">' +
'<tr><td>融資餘額</td><td>' + Fmt.lots(m.marginLotsToday) + '</td><td class="' + chgClass(m.marginLotsToday - m.marginLotsPrev) + '">' + Fmt.signedInt(m.marginLotsToday - m.marginLotsPrev) + ' 張</td></tr>' +
'<tr><td>融資金額</td><td>' + Fmt.money(m.marginAmountKToday * 1000) + '</td><td class="' + chgClass(m.marginAmountKToday - m.marginAmountKPrev) + '">' + Fmt.money((m.marginAmountKToday - m.marginAmountKPrev) * 1000) + '</td></tr>' +
'<tr><td>融券餘額</td><td>' + Fmt.lots(m.shortLotsToday) + '</td><td class="' + chgClass(m.shortLotsToday - m.shortLotsPrev) + '">' + Fmt.signedInt(m.shortLotsToday - m.shortLotsPrev) + ' 張</td></tr></table>';
}
if (margin.stocks.length) {
const inc = margin.stocks.map(s => Object.assign({ d: s.marginToday - s.marginPrev}, s)).sort((a, b) => b.d - a.d).slice(0, 10);
const dec = margin.stocks.map(s => Object.assign({ d: s.marginToday - s.marginPrev}, s)).sort((a, b) => a.d - b.d).slice(0, 10);
const usage = margin.stocks.filter(s => s.usagePct!= null).sort((a, b) => b.usagePct - a.usagePct).slice(0, 10);
const colM = (list, label, valFn, cls) => '<div><h3>' + label + '</h3>' + list.map(r =>
'<div class="rank-row" data-code="' + esc(r.code) + '"><span class="r-name">' + esc(r.name) + '</span><span class="r-sub">' + esc(r.code) + '</span><span class="r-val ' + cls + '">' + valFn(r) + '</span></div>').join('') + '</div>';
html += '<div class="two-col">' + colM(inc, '融資增加 Top 10', r => Fmt.signedInt(r.d) + ' 張', 'up') +
colM(dec, '融資減少 Top 10', r => Fmt.signedInt(r.d) + ' 張', 'down') + '</div>' +
'<h3 style="font-size:13.5px;margin:10px 0 6px">融資使用率 Top 10</h3>' +
usage.map(r => '<div class="rank-row" data-code="' + esc(r.code) + '"><span class="r-name">' + esc(r.name) + '</span><span class="r-sub">' + esc(r.code) + '・餘額 ' + Fmt.lots(r.marginToday) + '</span><span class="r-val">' + r.usagePct.toFixed(1) + '%</span></div>').join('');
}
html += '<div class="note">證交所 MI_MARGN（約 20:30–21:00 公布，上市）。證交所未公布個股融資金額，無個股融資維持率。</div></div>';
// SBL
if (sbl) {
const top = Object.values(sbl.rows).sort((a, b) => b.sblLots - a.sblLots).slice(0, 10);
html += '<div class="card"><div class="card-head"><h2>借券賣出餘額 Top 10（上市）</h2><span class="muted">資料日 ' + Fmt.dateSlash(sbl.date) + '</span></div>' +
top.map(r => '<div class="rank-row" data-code="' + esc(r.code) + '"><span class="r-name">' + esc(metaOf(r.code).name) + '</span><span class="r-sub">' + esc(r.code) + '</span><span class="r-val">' + Fmt.lots(r.sblLots) + '</span></div>').join('') +
'<div class="note">證交所 TWT93U。</div></div>';
}
// futures （法人未平倉無資料時不顯示空卡）
if (futures && futures.days.length) {
html += '<div class="card"><div class="card-head"><h2>台指期法人未平倉</h2><span class="muted">' + esc(futures.source || '') + '</span></div>';
if (S.txf && S.txf.price!= null) {
html += '<div class="pick-line">台指期近月 <b>' + Fmt.price(S.txf.price) + '</b> <span class="' + chgClass(S.txf.change) + '">' + Fmt.pct(S.txf.changePct) + '</span>（鉅亨期貨）</div>';
}
const lastDay = futures.days[futures.days.length - 1];
html += '<table class="kv-table"><tr><th>身份別</th><th>交易淨額</th><th>未平倉淨額</th><th>多單</th><th>空單</th></tr>' +
lastDay.rows.map(r => '<tr><td class="insti-name">' + esc(r.party) + '</td><td class="' + chgClass(r.tradeNet) + '">' + Fmt.signedInt(r.tradeNet) + '</td><td class="' + chgClass(r.oiNet) + '">' + Fmt.signedInt(r.oiNet) + '</td><td>' + Fmt.int(r.oiLong) + '</td><td>' + Fmt.int(r.oiShort) + '</td></tr>').join('') +
'</table><div class="note">資料日 ' + esc(lastDay.date) + '・單位：口。外資未平倉淨多單增加通常偏多看待，仍須配合現貨籌碼。</div>';
html += '</div>';
}
root.innerHTML = html;
root.querySelectorAll('[data-code]').forEach(el => {
el.addEventListener('click', () => {
const code = el.getAttribute('data-code');
openDetail(code, metaOf(code).ex, S.ranking);
});
});
}

// ---------- international (US) ----------
let usEditing = false;
async function renderIntl() {
const el = $('us-list');
el.innerHTML = '<div class="loading">美股報價載入中…</div>';
await Promise.all(S.usWatchlist.map(async item => {
try { S.usQuotes[item.symbol] = await D.fetchUsQuote(item);} catch (e) { S.usQuotes[item.symbol] = null;}
}));
const renderRows = () => {
el.innerHTML = S.usWatchlist.map(item => {
const q = S.usQuotes[item.symbol];
const c = S.usComputed.get(item.symbol);
const scoreHtml = c? '<span class="score-badge ' + scoreBadgeClass(c.score.total) + '">' + c.score.total + '</span>'
: '<span class="score-badge pending">…</span>';
return '<div class="stock-row" data-us="' + esc(item.symbol) + '">' +
'<div class="s-main"><div class="s-name">' + esc(item.name) + '</div><div class="s-code">' + esc(item.symbol) + (item.kind!== 'STOCK'? '・' + (item.kind === 'INDEX'? '指數': '期貨'): '') + '</div></div>' +
'<div class="s-price"><div class="p ' + chgClass(q? q.change: null) + '">' + (q? Fmt.price(q.price): '--') + '</div>' +
'<div class="c ' + chgClass(q? q.change: null) + '">' + (q? Fmt.pct(q.changePct): '--') + '</div></div>' +
'<div class="s-score">' + scoreHtml + '</div>' +
(usEditing? '<button class="s-del" data-usdel="' + esc(item.symbol) + '">✕</button>': '') + '</div>';
}).join('');
el.querySelectorAll('[data-us]').forEach(row => {
row.addEventListener('click', e => {
if (e.target.classList.contains('s-del')) return;
const item = S.usWatchlist.find(x => x.symbol === row.getAttribute('data-us'));
if (item) openUsDetail(item);
});
});
el.querySelectorAll('[data-usdel]').forEach(btn => {
btn.addEventListener('click', e => {
e.stopPropagation();
S.usWatchlist = S.usWatchlist.filter(x => x.symbol!== btn.getAttribute('data-usdel'));
LS.set('us_watchlist', S.usWatchlist);
renderRows();
});
});
};
renderRows();
$('us-note').textContent = '美股報價：鉅亨美股。評分以日K線型/量能/動能計算（美股無三大法人籌碼，籌碼以中性計）。虛擬參考，非投資建議。';
$('btn-us-edit').textContent = usEditing? '完成': '編輯';
// scores progressively
for (const item of S.usWatchlist) {
if (S.usComputed.has(item.symbol)) continue;
try {
const bars = await D.fetchUsBars(item.symbol, item.kind, item.yahooSymbol);
if (bars.length >= 25) {
const ind = window.Indicators.compute(bars);
const score = window.BullBear.score(bars, ind, null);
S.usComputed.set(item.symbol, { bars, ind, score});
renderRows();
}
} catch (e) { /* score unavailable */}
}
}
async function renderCalendar() {
const el = $('calendar-list');
if (!el.innerHTML) el.innerHTML = '<div class="loading">行事曆載入中…</div>';
const { events, ffOk} = await D.fetchCalendar();
const now = D.nowSec();
const upcoming = events.filter(e => e.epochSec >= now - 86400).slice(0, 12);
el.innerHTML = upcoming.map(e => {
const p = TT.taipeiParts(e.epochSec);
const when = String(p.mo).padStart(2, '0') + '/' + String(p.d).padStart(2, '0') + ' ' +
String(p.h).padStart(2, '0') + ':' + String(p.mi).padStart(2, '0');
const past = e.epochSec < now;
return '<div class="cal-item"><div class="cal-when">' + when + '<br>台北時間</div>' +
'<div><span class="cal-stars">' + '★'.repeat(e.stars) + '</span> ' + esc(e.nameZh) +
(e.actual? ' <b class="amber">實際 ' + esc(e.actual) + '</b>': '') +
'<div class="news-meta">' + (e.forecast? '預估 ' + esc(e.forecast) + '・': '') + (e.previous? '前值 ' + esc(e.previous): '') +
(past &&!e.actual? '（已公布，實際值待補）': '') + '</div></div></div>';
}).join('') + '<div class="note">' + (ffOk? '來源：ForexFactory（僅美國 High/Medium 事件）＋內建 CPI/FOMC。': '來源：內建 CPI/FOMC 與非農慣例日期（預估以官方公告為準）。') + '公布前 30 分鐘與公布後請留意波動。</div>';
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
list.slice(0, n).map(r => '<div class="rank-row" data-code="' + esc(r.code) + '" data-ex="' + esc(r.ex) + '"><span class="r-name">' + esc(r.name) + '</span><span class="r-sub">' + esc(r.code) + '</span><span class="r-val ' + cls + '">' + (r.dPp >= 0? '+': '') + r.dPp.toFixed(2) + 'pp</span></div>').join('') + '</div>';
el.innerHTML = '<div class="two-col">' + col(up, '大戶持股增加', 'up') + col(down, '大戶持股減少', 'down') + '</div>' +
'<div class="note">大戶＝持股 400 張以上（集保分級 12–15 級合計）。比較 ' + Fmt.dateSlash(D.rocToIso(S.holder.prevWeek)) + ' → ' + Fmt.dateSlash(D.rocToIso(S.holder.latestWeek)) +
'・成交值前100＋自選・共比對 ' + compared + ' 檔' +
(excludedInScope? '・已排除股本異動 ' + excludedInScope + ' 檔（總股數週變動逾 20%）': '') +
'・來源：' + esc(S.holder.source) + '。每週六更新（集保週資料）。</div>' +
'<div style="display:flex;gap:8px;margin-top:8px"><button class="mini-btn" id="holder-more">' + (holderExpanded? '收合': '更多（Top 30）') + '</button>' +
'<button class="mini-btn" id="holder-share">分享排行</button></div>';
el.querySelectorAll('[data-code]').forEach(row => {
row.addEventListener('click', () => openDetail(row.getAttribute('data-code'), row.getAttribute('data-ex'), S.ranking));
});
$('holder-more').addEventListener('click', () => { holderExpanded =!holderExpanded; renderHolder();});
$('holder-share').addEventListener('click', async () => {
let text = '🐧 本週大戶持股增減排行（400張以上）\n' + Fmt.dateSlash(D.rocToIso(S.holder.prevWeek)) + ' → ' + Fmt.dateSlash(D.rocToIso(S.holder.latestWeek)) + '\n\n\n';
text += up.slice(0, 10).map((r, i) => (i + 1) + '. ' + r.name + '（' + r.code + '）+' + r.dPp.toFixed(2) + 'pp').join('\n');
text += '\n\n\n' + down.slice(0, 10).map((r, i) => (i + 1) + '. ' + r.name + '（' + r.code + '）' + r.dPp.toFixed(2) + 'pp').join('\n');
text += '\n\n資料來源：集保結算所（TDCC）・虛擬參考，非投資建議\n（台股即時看盤・網頁版）';
await shareText('大戶持股增減排行', text);
});
}

  // ---------- detail ----------
  function showView(name) {
    for (const v of ['home', 'watch', 'penguin', 'after', 'intl', 'info', 'detail']) {
      $('view-' + v).classList.toggle('hidden', v !== name);
    }
    document.querySelectorAll('#tabbar .tab').forEach(t => {
      t.classList.toggle('active', t.getAttribute('data-view') === name);
    });
    window.scrollTo(0, 0);
  }
  function ratingClass(level) { return level >= 1 ? 'rating-good' : level <= -1 ? 'rating-bad' : 'rating-mid'; }
  function verdictHtml(v) {
    if (!v) return '<div class="loading">線型評比計算中…</div>';
    let html = '<div class="verdict-head">' + esc(v.pattern) + '<span class="rating ' + ratingClass(v.ratingLevel) + '">' + esc(v.rating) + '</span></div>';
    html += '<div class="combine-line">' + esc(v.lineOpportunity) + '</div>';
    html += '<div class="combine-line">' + esc(v.combineLine) + '</div>';
    const a = v.priceAdvice;
    if (a) {
      html += '<div class="advice-box"><div class="a-sug">價位建議（虛擬）：' + esc(a.suggestion) + '</div>';
      if (a.stopLine) html += '<div class="a-line amber">' + esc(a.stopLine) + '</div>';
      if (a.targetLine) html += '<div class="a-line amber">' + esc(a.targetLine) + '</div>';
      if (a.riskRewardLine) html += '<div class="a-line">' + esc(a.riskRewardLine) + '</div>';
      html += '<div class="note">' + esc(a.basis) + '</div></div>';
    }
    for (const s of v.sections) {
      html += '<div class="section-block"><h3>' + esc(s.title) + '</h3><div class="section-basis">' + esc(s.basis) + '</div>' +
        s.notes.map(n => '<div class="note-item"><span class="n-name">' + esc(n.name) + '</span> <span class="n-detail">' + esc(n.detail) + '</span></div>').join('') + '</div>';
    }
    return html;
  }
  function judgePanelHtml() {
    if (!S.judge) return '';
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
      if (inSession()) {
        const m = await D.fetchTwMinutes(d.code, d.ex, quote ? quote.prevClose : null);
        minutes = m ? m.points : [];
      }
      const result = window.LiveJudge.judge(c.bars, quote, minutes, c.series, D.nowSec(), S.quoteSource || '即時');
      S.judge = { result, price: result.price };
      renderDetailHead();
      renderDetailBody(false);
    } catch (e) {
      toast('即時判斷失敗：' + e.message);
    } finally {
      const b2 = $('btn-judge');
      if (b2) { b2.disabled = false; b2.textContent = '即時判斷'; }
    }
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
    return '<div class="detail-nav">' +
      '<button class="nav-btn" id="d-back">‹ 返回</button>' +
      '<button class="nav-btn" id="d-prev" ' + (d.index > 0 ? '' : 'disabled') + '>上一檔</button>' +
      '<button class="nav-btn" id="d-next" ' + (d.index < d.list.length - 1 ? '' : 'disabled') + '>下一檔</button>' +
      '<span class="spacer"></span>' +
      '<button class="mini-btn" id="d-watch">' + (inWatch ? '★ 已在自選' : '☆ 加入自選') + '</button></div>' +
      '<div class="detail-head"><div class="dh-top"><span class="dh-name">' + esc(m.name) + '</span><span class="muted">' + esc(d.code) + (d.ex === 'otc' ? '・上櫃' : '・上市') + '</span>' +
      '<span class="dh-price ' + chgClass(chg) + '">' + Fmt.price(price) + '</span>' +
      '<span class="dh-chg ' + chgClass(chg) + '">' + (chg != null ? (chg >= 0 ? '▲' : '▼') + ' ' + Fmt.price(Math.abs(chg)) + '（' + Fmt.pct(pct) + '）' : '') + '</span>' +
      (c ? '<span class="score-badge ' + scoreBadgeClass(c.score.total) + '">' + c.score.total + '</span><span class="muted">' + esc(c.score.label) + '</span>' : '') +
      '<span class="spacer" style="flex:1"></span><button class="judge-btn" id="btn-judge">即時判斷</button></div>' +
      '<div class="dh-grid">' + grid + '</div>' + judgePanelHtml() + '</div>';
  }
  function renderDetailHead() {
    const head = $('detail-head-wrap');
    if (!head) return;
    head.innerHTML = detailHeadHtml();
    bindDetailHead();
  }
  function bindDetailHead() {
    const d = S.detail;
    $('d-back').addEventListener('click', () => { S.judge = null; showView(d.returnView || 'home'); });
    const pv = $('d-prev'), nx = $('d-next');
    if (pv) pv.addEventListener('click', () => { if (d.index > 0) { const t = d.list[d.index - 1]; openDetail(t.code, t.ex, d.list, d.returnView); } });
    if (nx) nx.addEventListener('click', () => { if (d.index < d.list.length - 1) { const t = d.list[d.index + 1]; openDetail(t.code, t.ex, d.list, d.returnView); } });
    $('d-watch').addEventListener('click', () => {
      if (S.watchlist.includes(d.code)) { S.watchlist = S.watchlist.filter(c => c !== d.code); toast('已移出自選'); }
      else { S.watchlist.push(d.code); toast('已加入自選'); }
      LS.set('watchlist', S.watchlist);
      renderDetailHead(); renderWatch();
    });
    $('btn-judge').addEventListener('click', runJudge);
    const rr = $('judge-rerun'), jc = $('judge-close');
    if (rr) rr.addEventListener('click', runJudge);
    if (jc) jc.addEventListener('click', () => { S.judge = null; renderDetailHead(); });
  }
  async function openDetail(code, ex, list, returnView) {
    const listCtx = (list && list.length ? list : [{ code, name: metaOf(code).name, ex }])
      .map(x => ({ code: x.code, name: x.name || metaOf(x.code).name, ex: x.ex || metaOf(x.code).ex }));
    let index = listCtx.findIndex(x => x.code === code);
    if (index < 0) { listCtx.push({ code, name: metaOf(code).name, ex }); index = listCtx.length - 1; }
    S.detail = { code, ex, list: listCtx, index, kind: 'tw', returnView: returnView || currentView() };
    S.judge = null;
    showView('detail');
    $('view-detail').innerHTML = '<div id="detail-head-wrap"></div><div id="detail-body"><div class="card"><div class="loading">個股資料載入中…</div></div></div>';
    renderDetailHead();
    await refreshQuotes([{ code, ex }]);
    renderDetailHead();
    await ensureComputed(code, ex, { full: true });
    renderDetailHead();
    renderDetailBody(true);
    renderRanking(); renderWatch();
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
      body.innerHTML = '<div class="card"><div class="err">日K資料暫時抓不到（' + (d.ex === 'otc' ? '上櫃日K經 FinMind 取得，可能額度暫時用盡' : '證交所連線異常') + '），評分與線型評比無法計算。報價仍可參考上方即時價。</div></div>';
      return;
    }
    const advice = c.verdict ? c.verdict.priceAdvice : null;
    let html = '';
    // minutes
    html += '<div class="card"><div class="card-head"><h2>分時走勢</h2><span class="muted" id="minutes-note"></span></div><canvas class="minutes" id="minutes-canvas"></canvas></div>';
    // K chart
    html += '<div class="card"><div class="card-head"><h2>技術線型評比</h2><span class="muted">資料日 ' + Fmt.dateSlash(c.dataDate) + '</span></div>' +
      '<div class="ma-legend"><span><span class="sw" style="background:#f0b429"></span>MA5</span><span><span class="sw" style="background:#58a6ff"></span>MA10（十日線）</span><span><span class="sw" style="background:#bc8cff"></span>MA20（月線）</span><span><span class="sw" style="background:#8b949e"></span>MA60（季線）</span><span>布林通道（20,2σ）</span><span class="amber">┄ 止損/停利（虛擬）</span></div>' +
      '<canvas class="chart" id="k-canvas"></canvas>' +
      '<div class="ohlc-readout" id="ohlc-readout"></div>' +
      '<div class="chart-tools" id="subplot-tools">' +
      [['volume', '成交量'], ['macd', 'MACD'], ['kd', 'KD'], ['rsi', 'RSI'], ['insti', '法人'], ['holder', '大戶比率']].map(([k, label]) =>
        '<button class="chip-btn' + (k === 'volume' ? ' active' : '') + '" data-sub="' + k + '">' + label + '</button>').join('') +
      '<button class="chip-btn" id="chart-reset">重置縮放</button></div>' +
      '<div class="note">預設顯示約 60 根日K（3 個月）；雙指縮放、拖曳平移、點選看 OHLC、雙擊重置。紅漲綠跌（台股慣例）。</div></div>';
    // verdict + score
    html += '<div class="card"><div class="card-head"><h2>老王線型評比</h2><span class="muted">十日線一條線判讀</span></div>' + verdictHtml(c.verdict) + '</div>';
    html += '<div class="card">' + scoreCardHtml('多空評分（0–100）', c.score, c.dataDate) +
      '<div class="note">線型趨勢 40＋量能 20＋籌碼 20＋動能 20。' + (c.chips && c.chips.tier === 'INSUFFICIENT' ? '籌碼資料不足，以中性計（不猜測）。' : '') + '虛擬參考，非投資建議。</div></div>';
    // 法人近20日（無資料時不顯示空卡）
    if (c.series && c.series.length) {
      html += '<div class="card"><div class="card-head"><h2>三大法人近 20 日</h2><span class="muted" id="insti-note"></span></div><div id="insti-box"></div></div>';
    }
    // margin / sbl / valuation / holder
    html += '<div class="card"><div class="card-head"><h2>融資融券・借券・估值・大戶</h2></div><div id="extra-box"><div class="loading">載入中…</div></div></div>';
    // sector peers
    const sec = S.sectorInfo.get(d.code);
    if (sec) {
      const peers = [...S.sectorInfo.entries()].filter(([code, s]) => s.industry === sec.industry && code !== d.code).slice(0, 10);
      if (peers.length) {
        html += '<div class="card"><div class="card-head"><h2>同產業：' + esc(sec.industry) + '</h2></div>' +
          peers.map(([code, s]) => stockRowHtml(code, s.name, s.ex, null)).join('') + '</div>';
      }
    }
    body.innerHTML = html;
    // chart wiring
    const canvas = $('k-canvas');
    const instiByDate = {};
    if (c.series) for (const s of c.series) instiByDate[s.date] = { foreign: s.foreignLots, trust: s.trustLots, dealer: s.dealerLots };
    const holderByDate = {};
    if (S.holder && S.holder.changes[d.code]) {
      const ch = S.holder.changes[d.code];
      const prevIso = D.rocToIso(S.holder.prevWeek), latestIso = D.rocToIso(S.holder.latestWeek);
      if (prevIso) holderByDate[prevIso] = ch.pctPrev;
      if (latestIso) holderByDate[latestIso] = ch.pctNow;
    }
    S.chart = window.KChart.create(canvas, {
      onSelect: (bar) => {
        const el = $('ohlc-readout');
        if (!el) return;
        const idx = c.liveBars.findIndex(b => b.date === bar.date);
        const prev = idx > 0 ? c.liveBars[idx - 1] : null;
        const chgPct = prev ? (bar.close / prev.close - 1) * 100 : null;
        el.innerHTML = '<b>' + Fmt.dateSlash(bar.date) + '</b> 開 <b>' + Fmt.price(bar.open) + '</b> 高 <b>' + Fmt.price(bar.high) + '</b> 低 <b>' + Fmt.price(bar.low) + '</b> 收 <b class="' + chgClass(chgPct) + '">' + Fmt.price(bar.close) + '（' + Fmt.pct(chgPct) + '）</b> 量 <b>' + Fmt.lots(Math.round(bar.volumeShares / 1000)) + '</b>' + (bar.isLive ? '・盤中即時' : '');
      }
    });
    S.chart.setData(c.liveBars, { instiByDate, holderByDate, stopPrice: advice ? advice.stopPrice : null, targetPrice: advice ? advice.targetPrice : null });
    $('subplot-tools').querySelectorAll('[data-sub]').forEach(btn => {
      btn.addEventListener('click', () => {
        $('subplot-tools').querySelectorAll('[data-sub]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        S.chart.setSubplot(btn.getAttribute('data-sub'));
      });
    });
    $('chart-reset').addEventListener('click', () => S.chart.resetView());
    // minutes
    D.fetchTwMinutes(d.code, d.ex, q ? q.prevClose : null).then(m => {
      const mc = $('minutes-canvas');
      if (!mc) return;
      window.KChart.drawMinutes(mc, m ? m.points : [], q ? q.prevClose : null);
      const note = $('minutes-note');
      if (note) note.textContent = m && m.points.length ? '鉅亨分時・藍線為均價線（VWAP）・資料日 ' + Fmt.mmdd(TT.taipeiDateIso(m.points[m.points.length - 1].epochSec)) : '尚無分時資料';
    });
    // insti table
    const instiBox = $('insti-box');
    if (instiBox && c.series && c.series.length) {
      $('insti-note').textContent = '資料日 ' + Fmt.dateSlash(c.series[c.series.length - 1].date) + (d.ex === 'otc' ? '・FinMind' : '・證交所 T86');
      instiBox.innerHTML = '<table class="kv-table"><tr><th>日期</th><th class="insti-name">外資</th><th class="insti-name">投信</th><th class="insti-name">自營商</th><th>合計</th></tr>' +
        c.series.slice().reverse().map(s => '<tr><td>' + Fmt.mmdd(s.date) + '</td>' +
          '<td class="' + chgClass(s.foreignLots) + '">' + Fmt.signedInt(s.foreignLots) + '</td>' +
          '<td class="' + chgClass(s.trustLots) + '">' + Fmt.signedInt(s.trustLots) + '</td>' +
          '<td class="' + chgClass(s.dealerLots) + '">' + Fmt.signedInt(s.dealerLots) + '</td>' +
          '<td class="' + chgClass(s.totalLots) + '">' + Fmt.signedInt(s.totalLots) + '</td></tr>').join('') +
        '</table><div class="note">單位：張。買超紅▲、賣超綠▼（以正負號與顏色表示）。' + (c.chips ? esc(c.chips.basis) : '') + '</div>';
    }
    // extras
    loadDetailExtras(d, c);
    // peers binding
    body.querySelectorAll('.stock-row').forEach(row => {
      row.addEventListener('click', () => openDetail(row.getAttribute('data-code'), row.getAttribute('data-ex'), d.list, d.returnView));
    });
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
        (marginStock.usagePct != null ? '<tr><td>融資使用率</td><td colspan="2">' + marginStock.usagePct.toFixed(1) + '%</td></tr>' : '');
    }
    if (sbl && sbl.rows[d.code]) {
      html += '<tr><td>借券賣出餘額</td><td colspan="2">' + Fmt.lots(sbl.rows[d.code].sblLots) + '（' + Fmt.dateSlash(sbl.date) + '）</td></tr>';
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
      '<div class="card"><div class="card-head"><h2>分時走勢</h2></div><canvas class="minutes" id="minutes-canvas"></canvas></div>' +
      '<div id="index-body"><div class="card"><div class="loading">指數日K載入中…</div></div></div>';
    $('d-back').addEventListener('click', () => showView('home'));
    if (code === 't00') {
      D.fetchTaiexMinutes(q ? q.prevClose : null).then(m => {
        const mc = $('minutes-canvas');
        if (mc) window.KChart.drawMinutes(mc, m ? m.points : [], q ? q.prevClose : null);
      });
      const bars = await D.fetchIndexBars();
      const liveBars = window.LiveJudge.withLiveBar(bars, q);
      const ind = window.Indicators.compute(liveBars);
      const ms = marketScoreFromBars(bars);
      const score = ms ? ms.score : window.BullBear.scoreIndex(liveBars, ind);
      const verdict = window.PatternVerdict.analyze(liveBars, ind, score, null, false, true);
      $('index-body').innerHTML =
        '<div class="card"><div class="card-head"><h2>技術線型評比</h2><span class="muted">資料日 ' + Fmt.dateSlash(liveBars.length ? liveBars[liveBars.length - 1].date : null) + '</span></div>' +
        '<canvas class="chart" id="k-canvas"></canvas><div class="ohlc-readout" id="ohlc-readout"></div></div>' +
        '<div class="card"><div class="card-head"><h2>老王線型評比（指數）</h2></div>' + verdictHtml(verdict) + '</div>' +
        '<div class="card">' + scoreCardHtml('大盤多空評分（0–100）', score, liveBars.length ? liveBars[liveBars.length - 1].date : null) + '</div>';
      S.chart = window.KChart.create($('k-canvas'), {
        onSelect: bar => { $('ohlc-readout').innerHTML = '<b>' + Fmt.dateSlash(bar.date) + '</b> 開 <b>' + Fmt.price(bar.open) + '</b> 高 <b>' + Fmt.price(bar.high) + '</b> 低 <b>' + Fmt.price(bar.low) + '</b> 收 <b>' + Fmt.price(bar.close) + '</b>'; }
      });
      S.chart.setData(liveBars, {});
    } else {
      $('index-body').innerHTML = '';
      const m = await D.fetchOtcMinutes(q ? q.prevClose : null);
      const mc = $('minutes-canvas');
      if (mc) window.KChart.drawMinutes(mc, m ? m.points : [], q ? q.prevClose : null);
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
      '<div class="card"><div class="card-head"><h2>分時走勢</h2></div><canvas class="minutes" id="minutes-canvas"></canvas></div>' +
      '<div class="card"><div class="card-head"><h2>法人未平倉</h2></div><div id="txf-futures"><div class="loading">載入中…</div></div></div>';
    $('d-back').addEventListener('click', () => showView('home'));
    D.fetchTxfMinutes(t ? t.prevSettlement : null).then(m => {
      const mc = $('minutes-canvas');
      if (mc) window.KChart.drawMinutes(mc, m ? m.points : [], t ? t.prevSettlement : null);
    });
    const futures = await D.fetchFuturesLatest('TXF');
    const box = $('txf-futures');
    if (!box) return;
    if (futures.days.length) {
      const lastDay = futures.days[futures.days.length - 1];
      box.innerHTML = '<table class="kv-table"><tr><th>身份別</th><th>交易淨額</th><th>未平倉淨額</th><th>多單</th><th>空單</th></tr>' +
        lastDay.rows.map(r => '<tr><td class="insti-name">' + esc(r.party) + '</td><td class="' + chgClass(r.tradeNet) + '">' + Fmt.signedInt(r.tradeNet) + '</td><td class="' + chgClass(r.oiNet) + '">' + Fmt.signedInt(r.oiNet) + '</td><td>' + Fmt.int(r.oiLong) + '</td><td>' + Fmt.int(r.oiShort) + '</td></tr>').join('') +
        '</table><div class="note">資料日 ' + esc(lastDay.date) + '・' + esc(futures.source) + '・單位：口。</div>';
    } else {
      const card = box.closest('.card');
      if (card) card.remove();
    }
  }
  async function openUsDetail(item) {
    S.detail = { code: item.symbol, ex: 'us', list: S.usWatchlist.map(x => ({ code: x.symbol, name: x.name, ex: 'us' })),
      index: S.usWatchlist.findIndex(x => x.symbol === item.symbol), kind: 'us', returnView: 'intl', usItem: item };
    showView('detail');
    const q = S.usQuotes[item.symbol];
    $('view-detail').innerHTML = '<div class="detail-nav"><button class="nav-btn" id="d-back">‹ 返回</button>' +
      '<button class="nav-btn" id="d-prev" ' + (S.detail.index > 0 ? '' : 'disabled') + '>上一檔</button>' +
      '<button class="nav-btn" id="d-next" ' + (S.detail.index < S.usWatchlist.length - 1 ? '' : 'disabled') + '>下一檔</button></div>' +
      '<div class="detail-head"><div class="dh-top"><span class="dh-name">' + esc(item.name) + '</span><span class="muted">' + esc(item.symbol) + '</span>' +
      '<span class="dh-price ' + chgClass(q ? q.change : null) + '">' + (q ? Fmt.price(q.price) : '--') + '</span>' +
      '<span class="dh-chg ' + chgClass(q ? q.change : null) + '">' + (q ? Fmt.pct(q.changePct) : '--') + '</span></div>' +
      (q ? '<div class="note">來源：' + esc(q.source) + '・昨收 ' + Fmt.price(q.prevClose) + '</div>' : '') + '</div>' +
      '<div id="us-body"><div class="card"><div class="loading">日K載入中…</div></div></div>';
    $('d-back').addEventListener('click', () => showView('intl'));
    const pv = $('d-prev'), nx = $('d-next');
    if (pv) pv.addEventListener('click', () => { if (S.detail.index > 0) openUsDetail(S.usWatchlist[S.detail.index - 1]); });
    if (nx) nx.addEventListener('click', () => { if (S.detail.index < S.usWatchlist.length - 1) openUsDetail(S.usWatchlist[S.detail.index + 1]); });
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
    body.innerHTML =
      '<div class="card"><div class="card-head"><h2>技術線型評比</h2><span class="muted">資料日 ' + Fmt.dateSlash(bars[bars.length - 1].date) + '</span></div>' +
      '<canvas class="chart" id="k-canvas"></canvas><div class="ohlc-readout" id="ohlc-readout"></div>' +
      '<div class="note">美股日K來源：FinMind。紅漲綠跌（台股慣例）。</div></div>' +
      '<div class="card"><div class="card-head"><h2>老王線型評比</h2></div>' + verdictHtml(verdict) + '</div>' +
      '<div class="card">' + scoreCardHtml('多空評分（0–100）', score, bars[bars.length - 1].date) +
      '<div class="note">美股無三大法人籌碼資料，籌碼以中性計。虛擬參考，非投資建議。</div></div>';
    S.chart = window.KChart.create($('k-canvas'), {
      onSelect: bar => { $('ohlc-readout').innerHTML = '<b>' + Fmt.dateSlash(bar.date) + '</b> 開 <b>' + Fmt.price(bar.open) + '</b> 高 <b>' + Fmt.price(bar.high) + '</b> 低 <b>' + Fmt.price(bar.low) + '</b> 收 <b>' + Fmt.price(bar.close) + '</b>'; }
    });
    S.chart.setData(bars, { stopPrice: advice ? advice.stopPrice : null, targetPrice: advice ? advice.targetPrice : null });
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
    if (ch && q && ch.price != null && Math.abs(ch.price - q.price) < 1e-9 && !inSession()) {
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
      ...S.pool.filter(p => !inRanking.has(p.code.toUpperCase()))];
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
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
    $('about-version').textContent = '網頁版 v1.0.1（2026-12-20）・邏輯與 App v1.5.6.41 同步（老王評分/風險報酬比 2:1/即時判斷）。';
    loadPaper();
    const savedAlerts = LS.get('alerts', null);
    if (savedAlerts && savedAlerts.date === D.todayIso()) S.alertsToday = savedAlerts.list || [];
    markMissedSlots();
    // Cache-first first paint: market score, pool, quotes, ranking scores
    // render from local cache immediately; network refreshes behind them.
    const msCache = LS.get('market_score_cache_v1', null);
    if (msCache && msCache.score) { S.marketScore = msCache; S.marketScoreFromCache = true; S.breadthPct = msCache.breadthPct; }
    renderMarketScore();
    refreshMarketScore().catch(() => {});
    const poolCache = LS.get('pool', null);
    if (poolCache && poolCache.pool && poolCache.pool.length) S.pool = poolCache.pool;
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
    showProgress('載入股票清單與產業分類…', 0.05);
    const [entries, universe] = await Promise.all([D.fetchNameIndex(), D.sectorUniverse()]);
    for (const e of entries) S.nameIndex.set(e.code, e);
    const tech = window.PaperTech.index(await D.loadSectors());
    for (const [code, u] of Object.entries(universe)) {
      S.sectorInfo.set(code, { name: u.name, ex: u.ex, industry: u.industry, group: u.group, isTech: tech[code] ? tech[code].isTech : false });
    }
    renderWatch();
    showProgress('建立成交值排行候選池…', 0.15);
    S.pool = await D.fetchTurnoverPool((done, total) => showProgress('掃描上櫃成交值 ' + done + '/' + total + '…', 0.15 + 0.25 * done / total));
    showProgress('抓取即時報價…', 0.45);
    S.txf = await D.fetchTxfQuote();
    await refreshQuotes();
    renderTiles();
    renderRanking();
    renderWatch();
    renderAlerts();
    // Market score: index bars were already refreshed in background;
    // blend in breadth from fresh quotes now (never blocks on ranking scores).
    const bNow = breadthPctFromQuotes();
    if (bNow != null) S.breadthPct = bNow;
    if (!S.indexBars.length) {
      try { S.indexBars = await withTimeout(D.fetchIndexBars(), 8000); } catch (e) { /* cache score stays */ }
    }
    computeMarketScore();
    showProgress('計算排行評分（日K＋法人籌碼）…', 0.6);
    // 法人 prefetch runs concurrently; T86 day-cache dedupes shared fetches.
    D.prefetchInstiForPool(S.pool.filter(p => p.ex === 'tse').map(p => p.code),
      S.indexBars.slice(-20).map(b => b.date)).catch(() => {});
    if (scoringP) await scoringP; else await computeRankingScores();
    renderRanking(); renderWatch();
    hideProgress();
    S.booted = true;
    await maybeSettle();
    checkScans();
    // picks after scores (uses cached bars/chips)
    computePicks().then(() => renderPicks()).catch(() => renderPicks());
    renderPicks();
  }
  async function manualRefresh() {
    const btn = $('btn-refresh');
    btn.disabled = true;
    try {
      S.txf = await D.fetchTxfQuote();
      await refreshQuotes();
      for (const code of [...S.computed.keys()]) recomputeWithLive(code);
      const bNow = breadthPctFromQuotes();
      if (bNow != null) { S.breadthPct = bNow; computeMarketScore(); }
      renderTiles(); renderRanking(); renderWatch();
      if (S.detail && S.detail.kind === 'tw') {
        renderDetailHead();
        if (S.judge) await runJudge();
        else renderDetailBody(false);
      }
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
    checkScans();
    const now = Date.now();
    if (S.booted && inSession() && document.visibilityState === 'visible' && now - lastQuoteRefresh > 30000) {
      lastQuoteRefresh = now;
      try {
        S.txf = await D.fetchTxfQuote();
        await refreshQuotes();
        for (const code of [...S.computed.keys()]) recomputeWithLive(code);
        const bNow = breadthPctFromQuotes();
        if (bNow != null) { S.breadthPct = bNow; computeMarketScore(); }
        renderTiles(); renderRanking(); renderWatch();
        if (S.detail && S.detail.kind === 'tw') renderDetailHead();
      } catch (e) { /* next tick retries */ }
    }
  }
  document.querySelectorAll('#tabbar .tab').forEach(tab => {
    tab.addEventListener('click', () => {
      const view = tab.getAttribute('data-view');
      S.judge = null;
      showView(view);
      if (view === 'penguin') { maybeSettle().then(renderPenguin); renderPenguin(); }
      if (view === 'after') renderAfter();
      if (view === 'intl') renderIntl();
      if (view === 'info') renderInfo();
      if (view === 'watch') renderWatch();
      if (view === 'home') { renderTiles(); renderRanking(); renderAlerts(); renderPicks(); }
    });
  });
  $('btn-refresh').addEventListener('click', manualRefresh);
  $('btn-watch-edit').addEventListener('click', () => { watchEditing = !watchEditing; renderWatch(); });
  $('btn-us-edit').addEventListener('click', () => { usEditing = !usEditing; renderIntl(); });
  $('btn-search').addEventListener('click', doSearch);
  $('search-input').addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });
  $('btn-holder-refresh').addEventListener('click', () => renderHolder(true));
  window.addEventListener('resize', () => { if (S.chart) S.chart.draw(); });
  boot().catch(e => {
    hideProgress();
    toast('載入失敗：' + e.message);
  });
  setInterval(tickTimers, 5000);
  tickClock();
})();

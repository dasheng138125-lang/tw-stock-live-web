// Data layer for 台股即時看盤 web. Endpoint/CORS strategy verified 2026-12-19
// with real Origin headers (see tests/TEST-REPORT.md):
//  CORS:* (browser-usable): Cnyes ws.api (quotes/minutes/TXF/US), www.twse.com.tw
//    rwd tables (STOCK_DAY/T86/TWT44U/BFI82U/MI_MARGN/TWT93U/MI_INDEX/FMTQIK/
//    MI_5MINS_HIST/BWIBBU_d), TDCC OpenAPI.
//  No ACAO (browser-blocked): MIS, TWSE OpenAPI, TPEx, TAIFEX, Yahoo, Nasdaq,
//    news sites/RSS, ForexFactory. Those paths are attempted once, then the
//    app degrades honestly (Cnyes quotes, FinMind fallbacks, embedded
//    snapshots, clear labels) — never fabricated data.
(function (global) {
  'use strict';
  const TT = global.TaipeiTime;

  // ---------- tiny utils ----------
  const num = s => { if (s == null) return null; const v = parseFloat(String(s).replace(/,/g, '').trim()); return isNaN(v) ? null : v; };
  const longNum = s => { if (s == null) return 0; const v = parseInt(String(s).replace(/,/g, '').trim(), 10); return isNaN(v) ? 0 : v; };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  function rocToIso(s) {
    if (!s) return null;
    const str = String(s).trim();
    let m = str.match(/^(\d{2,3})[/-](\d{1,2})[/-](\d{1,2})$/);
    if (m) { const y = +m[1] > 1911 ? +m[1] : +m[1] + 1911; return y + '-' + String(+m[2]).padStart(2, '0') + '-' + String(+m[3]).padStart(2, '0'); }
    m = str.match(/^(\d{3})(\d{2})(\d{2})$/);
    if (m) return (+m[1] + 1911) + '-' + m[2] + '-' + m[3];
    m = str.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (m) return m[1] + '-' + m[2] + '-' + m[3];
    m = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return m[1] + '-' + m[2] + '-' + m[3];
    return null;
  }
  function nowSec() { return Math.floor(Date.now() / 1000); }
  function todayIso() { return TT.taipeiDateIso(nowSec()); }
  function ymdOf(iso) { return iso.replace(/-/g, ''); }
  function addDaysIso(iso, n) {
    const p = iso.split('-').map(Number);
    const d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    d.setUTCDate(d.getUTCDate() + n);
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  }
  function monthStartIso(iso) { return iso.slice(0, 8) + '01'; }
  function addMonthsIso(iso, n) {
    const p = iso.split('-').map(Number);
    const d = new Date(Date.UTC(p[0], p[1] - 1 + n, 1));
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-01';
  }
  function dowMon1(iso) {
    const p = iso.split('-').map(Number);
    const js = new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay();
    return js === 0 ? 7 : js;
  }

  // ---------- fetch with timeout ----------
  async function fetchText(url, opts) {
    opts = opts || {};
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), opts.timeoutMs || 12000);
    try {
      const r = await fetch(url, { signal: ctl.signal, headers: opts.headers || {} });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.text();
    } finally { clearTimeout(timer); }
  }
  async function fetchJson(url, opts) {
    const t = await fetchText(url, opts);
    return JSON.parse(t);
  }

  // ---------- persistent cache (localStorage, versioned) ----------
  const LS = {
    get(key, fallback) {
      try { const v = localStorage.getItem('twweb_' + key); return v == null ? fallback : JSON.parse(v); }
      catch (e) { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem('twweb_' + key, JSON.stringify(value)); }
      catch (e) {
        try {
          const keys = Object.keys(localStorage).filter(k => k.startsWith('twweb_bars_') || k.startsWith('twweb_usbars_'));
          keys.slice(0, Math.ceil(keys.length / 2)).forEach(k => localStorage.removeItem(k));
          localStorage.setItem('twweb_' + key, JSON.stringify(value));
        } catch (e2) { /* give up silently */ }
      }
    },
    remove(key) { try { localStorage.removeItem('twweb_' + key); } catch (e) {} }
  };

  // ---------- IndexedDB cache (bars/index history; LS fallback) ----------
  // iOS Safari can leave indexedDB.open() (or a transaction) pending forever
  // (blocked upgrade, wedged WebKit IDB). Every IDB await is therefore
  // time-boxed: on timeout IDB is marked broken for this session and callers
  // fall back to localStorage / embedded snapshots — never an endless wait.
  const IDB = {
    _db: null, _openPromise: null, _broken: false,
    _race(promise, ms, fallback) {
      return Promise.race([promise, new Promise(res => setTimeout(() => res(fallback), ms))]);
    },
    open() {
      if (this._broken) return Promise.resolve(null);
      if (this._db) return Promise.resolve(this._db);
      if (!this._openPromise) {
        const inner = new Promise(resolve => {
          try {
            const req = indexedDB.open('twweb_cache', 1);
            req.onupgradeneeded = () => { req.result.createObjectStore('kv'); };
            req.onsuccess = () => { this._db = req.result; resolve(this._db); };
            req.onerror = () => resolve(null);
            req.onblocked = () => resolve(null);
          } catch (e) { resolve(null); }
        });
        this._openPromise = this._race(inner, 2000, null).then(db => {
          if (!db) this._broken = true;
          return db;
        });
      }
      return this._openPromise;
    },
    async get(key) {
      const db = await this.open();
      if (!db) return null;
      const inner = new Promise(resolve => {
        try {
          const req = db.transaction('kv', 'readonly').objectStore('kv').get(key);
          req.onsuccess = () => resolve(req.result != null ? req.result : null);
          req.onerror = () => resolve(null);
        } catch (e) { resolve(null); }
      });
      return this._race(inner, 2000, null);
    },
    async set(key, value) {
      const db = await this.open();
      if (!db) return;
      const inner = new Promise(resolve => {
        try {
          const tx = db.transaction('kv', 'readwrite');
          tx.objectStore('kv').put(value, key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch (e) { resolve(); }
      });
      return this._race(inner, 2000, undefined);
    }
  };

  /** Last trading day whose daily bar should already exist (weekday approx;
   *  holidays simply make one refetch refresh savedDate, then cache serves). */
  function expectedLastBarDate() {
    let d = todayIso();
    const tp = TT.taipeiParts(nowSec());
    const mins = tp.h * 60 + tp.mi;
    if (dowMon1(d) <= 5 && mins < 13 * 60 + 35) d = addDaysIso(d, -1);
    while (dowMon1(d) >= 6) d = addDaysIso(d, -1);
    return d;
  }
  /** Last day whose 法人 (T86) data should be published (~15:00 boundary). */
  function expectedInstiDate() {
    let d = todayIso();
    const tp = TT.taipeiParts(nowSec());
    const mins = tp.h * 60 + tp.mi;
    if (dowMon1(d) <= 5 && mins < 15 * 60) d = addDaysIso(d, -1);
    while (dowMon1(d) >= 6) d = addDaysIso(d, -1);
    return d;
  }

  // ---------- quotes (Cnyes primary; MIS attempted for 五檔） ----------
  function quoteFromCnyesRow(r) {
    const code = String(r['200010'] || '').trim();
    if (!code) return null;
    const last = num(r['6']);
    const prevClose = num(r['21']);
    const epoch = num(r['200007']);
    const epochSec = epoch ? Math.trunc(epoch) : null;
    const dateIso = epochSec ? TT.taipeiDateIso(epochSec) : '';
    const isToday = dateIso === todayIso();
    return {
      code, name: String(r['200009'] || '').trim(), ex: String(r['800013'] || '').startsWith('OTC') ? 'otc' : 'tse',
      price: last != null ? last : prevClose,
      livePrice: (last != null && isToday) ? last : null,
      prevClose, volumeLots: num(r['200013']) != null ? Math.trunc(num(r['200013'])) : null,
      bestBid: null, bestAsk: null,
      time: epochSec ? TT.hms(epochSec) : '', date: ymdOf(dateIso),
      open: num(r['19']), high: num(r['12']), low: num(r['13']),
      limitUp: null, limitDown: null, bids: [], asks: [],
      turnoverYuan: num(r['200067']),
      trialPrice: null, trialVolumeLots: null, trialFlag: false,
      changePct: num(r['56']),
      epochSec, source: '鉅亨即時'
    };
  }

  async function fetchCnyesQuotes(pairs) {
    const symbols = pairs.map(p => {
      if (p.code === 't00') return 'TSE:TSE01:INDEX';
      if (p.code === 'o00') return 'OTC:OTC01:INDEX';
      return (p.ex === 'otc' ? 'OTC:' : 'TSE:') + p.code.toUpperCase() + ':STOCK';
    });
    const out = {};
    for (let i = 0; i < symbols.length; i += 60) {
      const chunk = symbols.slice(i, i + 60);
      const url = 'https://ws.api.cnyes.com/ws/api/v1/quote/quotes/' + chunk.join(',');
      let json = null;
      try { json = await fetchJson(url); }
      catch (e) { await sleep(800); json = await fetchJson(url); }
      const data = json && json.data;
      if (Array.isArray(data)) {
        for (const r of data) {
          const q = quoteFromCnyesRow(r);
          if (!q) continue;
          const req = String(r['800013'] || '');
          if (req === 'TSE:TSE01:INDEX') { q.code = 't00'; q.name = '加權指數'; }
          if (req === 'OTC:OTC01:INDEX') { q.code = 'o00'; q.name = '櫃買指數'; }
          out[q.code.toLowerCase()] = q;
        }
      }
      if (i + 60 < symbols.length) await sleep(250);
    }
    return out;
  }

  /** Quotes via Cnyes (browser-accessible). MIS is CORS-blocked in
   *  browsers, so it is not attempted at all. */
  async function fetchQuotes(pairs) {
    const cnyes = await fetchCnyesQuotes(pairs);
    return { quotes: cnyes, misOk: false, misError: '', source: '鉅亨即時' };
  }

  function quoteChangePct(q) {
    if (!q || q.price == null || !q.prevClose) return null;
    return (q.price - q.prevClose) / q.prevClose * 100.0;
  }
  function intradayAvgPrice(q) {
    const vol = q.volumeLots || 0;
    if (q.turnoverYuan > 0 && vol > 0) return q.turnoverYuan / (vol * 1000.0);
    const last = q.livePrice ?? q.price;
    if (last != null && q.open > 0 && q.high > 0 && q.low > 0) return (q.open + q.high + q.low + last) / 4.0;
    return last;
  }
  function turnoverKey(q) {
    if (q.turnoverYuan > 0) return q.turnoverYuan;
    const avg = intradayAvgPrice(q);
    if (avg > 0 && q.volumeLots > 0) return avg * q.volumeLots * 1000.0;
    return 0;
  }

  // ---------- sector map (embedded) ----------
  let sectorCache = null;
  async function loadSectors() {
    if (sectorCache) return sectorCache;
    try {
      const json = await fetchJson('data/sector_map.json');
      const defs = (json.industries || []).map(ind => ({
        name: ind.name, group: ind.group || '其他',
        stocks: (ind.stocks || []).map(s => ({ code: s.code, name: s.name, ex: s.ex }))
      }));
      sectorCache = defs;
      return defs;
    } catch (e) { return []; }
  }
  async function sectorUniverse() {
    const defs = await loadSectors();
    const byCode = {};
    for (const ind of defs) for (const s of ind.stocks) {
      byCode[s.code] = { code: s.code, name: s.name, ex: s.ex, industry: ind.name, group: ind.group };
    }
    return byCode;
  }

  // ---------- official industry map (TWSE/TPEx 產業別 snapshot) ----------
  // code -> official industry name （半導體業/金融保險/...). Used by the
  // 卡位提醒 tech-only gate （電子八大類）; codes absent here are 產業資料不足.
  let industryCache = null;
  async function loadIndustryMap() {
    if (industryCache) return industryCache;
    try {
      const json = await fetchJson('data/industry_map.json');
      industryCache = { date: json.date || null, tech8: json.tech8 || [], industry: json.industry || {} };
    } catch (e) { industryCache = { date: null, tech8: [], industry: {} }; }
    return industryCache;
  }

  // ---------- name index / turnover pool ----------
  function parseMiIndexStocks(json) {
    const root = typeof json === 'string' ? JSON.parse(json) : json;
    const out = [];
    let date = null;
    for (const t of (root.tables || [])) {
      const fields = t.fields || [];
      const iCode = fields.findIndex(f => String(f).includes('證券代號'));
      const iVal = fields.findIndex(f => String(f).includes('成交金額'));
      if (iCode < 0 || iVal < 0) continue;
      const iName = fields.findIndex(f => String(f).includes('證券名稱'));
      const iClose = fields.findIndex(f => String(f).includes('收盤價'));
      const titleDate = String(t.title || '').match(/(\d{3})年(\d{1,2})月(\d{1,2})日/);
      if (titleDate) date = (+titleDate[1] + 1911) + '-' + String(+titleDate[2]).padStart(2, '0') + '-' + String(+titleDate[3]).padStart(2, '0');
      for (const r of (t.data || [])) {
        const code = String(r[iCode] || '').trim();
        if (!code) continue;
        out.push({ code, name: iName >= 0 ? String(r[iName] || '').trim() : code, ex: 'tse',
          close: iClose >= 0 ? num(r[iClose]) : null, tradeValue: longNum(r[iVal]), date });
      }
      break;
    }
    return out;
  }

  /** Name index: MI_INDEX listed table (incl. ETFs) + embedded sector map (OTC names). */
  async function fetchNameIndex() {
    const cached = LS.get('nameindex', null);
    if (cached && cached.date === todayIso() && cached.entries && cached.entries.length > 500) return cached.entries;
    const byCode = {};
    try {
      const listed = parseMiIndexStocks(await fetchJson('https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?response=json&type=ALLBUT0999', { timeoutMs: 20000 }));
      for (const e of listed) byCode[e.code] = e;
    } catch (e) { /* sector fallback below */ }
    const universe = await sectorUniverse();
    for (const [code, u] of Object.entries(universe)) {
      if (!byCode[code]) byCode[code] = { code, name: u.name, ex: u.ex, close: null, tradeValue: 0, date: null };
      else if (!byCode[code].name) byCode[code].name = u.name;
    }
    const entries = Object.values(byCode);
    if (entries.length > 500) LS.set('nameindex', { date: todayIso(), entries });
    return entries;
  }

  /** Turnover pool: previous trading day's combined listed+OTC Top100 by
   * turnover (APK TURNOVER_POOL_SIZE=100). Listed values come from MI_INDEX
   * (last completed day); OTC values from FinMind bulk daily prices, falling
   * back to a Cnyes turnover scan. Cached per basis date. */
  async function fetchTurnoverPool(onProgress) {
    const entries = await fetchNameIndex();
    const basisDate = (entries.find(e => e.date) || {}).date || expectedLastBarDate();
    const cached = LS.get('pool', null);
    if (cached && cached.date === basisDate && cached.pool && cached.pool.length >= 90) return cached.pool;
    const candidates = [];
    const listed = entries.filter(e => e.ex === 'tse' && e.tradeValue > 0)
      .sort((a, b) => b.tradeValue - a.tradeValue).slice(0, 130);
    for (const e of listed) candidates.push({ code: e.code, name: e.name, ex: 'tse', prevValue: e.tradeValue });
    // OTC previous-day turnover: FinMind bulk first, Cnyes scan fallback.
    let otcRanked = [];
    try {
      const rows = await finmindBulkPrices(basisDate);
      const universe = await sectorUniverse();
      otcRanked = rows
        .filter(r => universe[r.code] && universe[r.code].ex === 'otc')
        .map(r => ({ code: r.code, name: universe[r.code].name, ex: 'otc', prevValue: r.money }))
        .filter(x => x.prevValue > 0)
        .sort((a, b) => b.prevValue - a.prevValue).slice(0, 60);
    } catch (e) { /* fall through to Cnyes scan */ }
    if (otcRanked.length < 10) {
      try {
        const universe = await sectorUniverse();
        const otcCodes = Object.values(universe).filter(u => u.ex === 'otc').map(u => ({ code: u.code, ex: 'otc' }));
        const quotes = {};
        for (let i = 0; i < otcCodes.length; i += 60) {
          const chunk = otcCodes.slice(i, i + 60);
          try { Object.assign(quotes, await fetchCnyesQuotes(chunk)); } catch (e) { /* skip chunk */ }
          if (onProgress) onProgress(Math.min(i + 60, otcCodes.length), otcCodes.length);
          if (i + 60 < otcCodes.length) await sleep(200);
        }
        otcRanked = Object.values(quotes)
          .map(q => ({ code: q.code, name: q.name, ex: 'otc', prevValue: turnoverKey(q) }))
          .filter(x => x.prevValue > 0)
          .sort((a, b) => b.prevValue - a.prevValue).slice(0, 60);
      } catch (e) { /* listed-only pool */ }
    }
    for (const e of otcRanked) candidates.push(e);
    const seen = new Set();
    const pool = candidates
      .sort((a, b) => b.prevValue - a.prevValue)
      .filter(x => { if (seen.has(x.code)) return false; seen.add(x.code); return true; })
      .slice(0, 100);
    if (pool.length >= 50) LS.set('pool', { date: basisDate, pool });
    return pool;
  }

  /** FinMind bulk daily prices for one date (all stocks). Throws when unavailable. */
  async function finmindBulkPrices(dateIso) {
    if (finmindUsable === false) throw new Error('FinMind unavailable');
    const url = 'https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockPrice&start_date=' + dateIso + '&end_date=' + dateIso;
    const json = await fetchJson(url, { timeoutMs: 25000 });
    if (!json || json.status !== 200 || !Array.isArray(json.data) || !json.data.length) throw new Error('FinMind bulk empty');
    finmindUsable = true;
    return json.data.map(r => ({ code: String(r.stock_id || ''), money: longNum(r.Trading_money), close: num(r.close) }))
      .filter(r => r.code);
  }

  // ---------- day-trade screen universe （當沖候選 nightly stage) ----------
  // Prior-day gainers with liquidity: gain > 0 AND (volume >= 1,000 lots OR
  // combined turnover rank <= 150). Stocks only (4-digit codes, ETFs out).
  // Listed day table: TWSE MI_INDEX for the basis date. OTC day table:
  // build-time snapshot summary (data/otc-screen.json, exact for the
  // snapshot's last date) first, then a date-validated Cnyes scan, then
  // FinMind bulk (sponsor-gated on some IPs; best effort).
  function isScreenStockCode(code) { return /^[0-9]{4}$/.test(code) && !code.startsWith('00'); }
  function parseMiIndexDayTable(json) {
    const root = typeof json === 'string' ? JSON.parse(json) : json;
    const out = [];
    for (const t of (root.tables || [])) {
      const fields = t.fields || [];
      const idx = name => fields.findIndex(f => String(f).includes(name));
      const iCode = idx('證券代號'), iName = idx('證券名稱'), iVol = idx('成交股數'),
        iVal = idx('成交金額'), iClose = idx('收盤價'), iSign = idx('漲跌(+/-)'), iDiff = idx('漲跌價差');
      if (iCode < 0 || iClose < 0 || iDiff < 0) continue;
      for (const r of (t.data || [])) {
        const code = String(r[iCode] || '').trim();
        if (!isScreenStockCode(code)) continue;
        const close = num(r[iClose]);
        if (close == null || close <= 0) continue;
        const signTxt = String(r[iSign] || '');
        const sign = signTxt.includes('+') ? 1 : signTxt.includes('-') ? -1 : 0;
        const diff = sign * (num(r[iDiff]) || 0);
        const prevClose = close - diff;
        out.push({
          code, name: iName >= 0 ? String(r[iName] || '').trim() : code, ex: 'tse',
          close, gainPct: prevClose > 0 ? diff / prevClose * 100 : null,
          volumeLots: iVol >= 0 ? Math.floor(longNum(r[iVol]) / 1000) : 0,
          tradeValue: iVal >= 0 ? longNum(r[iVal]) : 0
        });
      }
      break;
    }
    return out;
  }
  async function fetchListedDayTable(basisDate) {
    const url = 'https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?response=json&type=ALLBUT0999&date=' + ymdOf(basisDate);
    return parseMiIndexDayTable(await fetchJson(url, { timeoutMs: 25000 }));
  }
  async function fetchOtcDayTable(basisDate, onProgress) {
    // 1) Build-time snapshot summary (exact TPEx-derived, snapshot date only).
    try {
      const j = await fetchJson('data/otc-screen.json');
      if (j && j.date === basisDate && Array.isArray(j.rows) && j.rows.length > 100) {
        const universe = await sectorUniverse();
        return {
          source: '上櫃快照（櫃買日行情）',
          rows: j.rows.filter(r => isScreenStockCode(r.code)).map(r => ({
            code: r.code, name: (universe[r.code] && universe[r.code].name) || r.code, ex: 'otc',
            close: r.close, gainPct: r.gainPct, volumeLots: r.volumeLots || 0, tradeValue: r.tradeValue || 0
          }))
        };
      }
    } catch (e) { /* fall through */ }
    // 2) Cnyes scan of the OTC universe; only rows whose quote date is the
    // basis date count (weekend / pre-open quotes still carry Friday).
    try {
      const universe = await sectorUniverse();
      const otcCodes = Object.values(universe).filter(u => u.ex === 'otc' && isScreenStockCode(u.code))
        .map(u => ({ code: u.code, ex: 'otc' }));
      const rows = [];
      for (let i = 0; i < otcCodes.length; i += 60) {
        const chunk = otcCodes.slice(i, i + 60);
        try {
          const quotes = await fetchCnyesQuotes(chunk);
          for (const q of Object.values(quotes)) {
            if (q.date !== ymdOf(basisDate)) continue;
            rows.push({
              code: q.code, name: q.name || (universe[q.code] && universe[q.code].name) || q.code, ex: 'otc',
              close: q.price, gainPct: quoteChangePct(q), volumeLots: q.volumeLots || 0,
              tradeValue: turnoverKey(q)
            });
          }
        } catch (e) { /* skip chunk */ }
        if (onProgress) onProgress(Math.min(i + 60, otcCodes.length), otcCodes.length);
        if (i + 60 < otcCodes.length) await sleep(200);
      }
      if (rows.length > 100) return { source: '鉅亨即時（上櫃掃描）', rows };
    } catch (e) { /* fall through */ }
    // 3) FinMind bulk (full fields; may be sponsor-gated).
    const url = 'https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockPrice&start_date=' + basisDate + '&end_date=' + basisDate;
    const json = await fetchJson(url, { timeoutMs: 25000 });
    if (!json || json.status !== 200 || !Array.isArray(json.data) || !json.data.length) throw new Error('OTC day table unavailable');
    const universe = await sectorUniverse();
    return {
      source: 'FinMind',
      rows: json.data
        .filter(r => universe[String(r.stock_id || '')] && universe[String(r.stock_id)].ex === 'otc' && isScreenStockCode(String(r.stock_id)))
        .map(r => {
          const close = num(r.close), spread = num(r.spread) || 0;
          const prevClose = close != null ? close - spread : null;
          return {
            code: String(r.stock_id), name: universe[String(r.stock_id)].name, ex: 'otc',
            close, gainPct: prevClose > 0 ? spread / prevClose * 100 : null,
            volumeLots: Math.floor(longNum(r.Trading_Volume) / 1000), tradeValue: longNum(r.Trading_money)
          };
        })
        .filter(r => r.close > 0)
    };
  }
  async function fetchDayGainers(basisDate, onProgress) {
    const cacheKey = 'daygainers_' + basisDate;
    const cached = LS.get(cacheKey, null);
    if (cached && cached.rows && cached.rows.length) return cached;
    const [listed, otc] = await Promise.all([
      fetchListedDayTable(basisDate),
      fetchOtcDayTable(basisDate, onProgress)
    ]);
    const all = listed.concat(otc.rows).filter(r => r.close > 0 && r.gainPct != null);
    const byValue = all.slice().sort((a, b) => b.tradeValue - a.tradeValue);
    const rankOf = new Map();
    byValue.forEach((r, i) => rankOf.set(r.code, i + 1));
    const passing = all
      .map(r => Object.assign({}, r, { turnoverRank: rankOf.get(r.code) }))
      .filter(r => r.gainPct > 0 && (r.volumeLots >= 1000 || r.turnoverRank <= 150));
    // Compute set: top gainers UNION turnover-top-150 gainers (a high-turnover
    // mid-gainer like 4916 must not be cut by the gain cap alone).
    const pickSet = (rows, gainCap) => {
      const byGain = rows.slice().sort((a, b) => b.gainPct - a.gainPct).slice(0, gainCap);
      const seen = new Set(byGain.map(r => r.code));
      for (const r of rows) if (r.turnoverRank <= 150 && !seen.has(r.code)) { byGain.push(r); seen.add(r.code); }
      return byGain;
    };
    const rows = pickSet(passing.filter(r => r.ex === 'tse'), 60)
      .concat(pickSet(passing.filter(r => r.ex === 'otc'), 120));
    const result = {
      basisDate, rows, universeCount: passing.length,
      listedCount: listed.length, otcCount: otc.rows.length, otcSource: otc.source
    };
    if (rows.length) LS.set(cacheKey, result);
    return result;
  }

  // ---------- FinMind (fallback for OTC bars/chips, US bars, news, futures) ----------
  let finmindUsable = null;
  let finmindFailures = 0;
  async function finmind(dataset, dataId, startDate, endDate) {
    if (finmindUsable === false) throw new Error('FinMind unavailable');
    let url = 'https://api.finmindtrade.com/api/v4/data?dataset=' + dataset + '&data_id=' + encodeURIComponent(dataId) + '&start_date=' + startDate;
    if (endDate) url += '&end_date=' + endDate;
    try {
      const json = await fetchJson(url, { timeoutMs: 20000 });
      if (!json || json.status !== 200 || !Array.isArray(json.data)) throw new Error('FinMind status ' + (json && json.status));
      finmindUsable = true;
      finmindFailures = 0;
      return json.data;
    } catch (e) {
      finmindFailures++;
      if (String(e.message || '').includes('402') || finmindFailures >= 2) finmindUsable = false;
      throw e;
    }
  }
  function parseFinmindBars(rows) {
    const out = [];
    for (const r of rows || []) {
      const date = rocToIso(r.date);
      const close = num(r.close);
      if (!date || close == null) continue;
      out.push({ date, open: num(r.open) ?? close, high: num(r.max) ?? close, low: num(r.min) ?? close,
        close, volumeShares: longNum(r.Trading_Volume ?? r.volume), isLive: false });
    }
    return out.sort((a, b) => a.date < b.date ? -1 : 1);
  }

  // ---------- daily bars ----------
  function parseTwseStockDay(json) {
    const root = typeof json === 'string' ? JSON.parse(json) : json;
    if (!root || String(root.stat || '').toUpperCase() !== 'OK') return [];
    const fields = root.fields || [];
    const idx = name => fields.findIndex(f => String(f).includes(name));
    const iDate = idx('日期'), iVol = idx('成交股數'), iOpen = idx('開盤'), iHigh = idx('最高'), iLow = idx('最低'), iClose = idx('收盤');
    if (iDate < 0 || iClose < 0) return [];
    const out = [];
    for (const r of (root.data || [])) {
      const date = rocToIso(r[iDate]);
      const close = num(r[iClose]);
      if (!date || close == null) continue;
      out.push({ date, open: num(r[iOpen]) ?? close, high: num(r[iHigh]) ?? close,
        low: num(r[iLow]) ?? close, close, volumeShares: iVol >= 0 ? longNum(r[iVol]) : 0, isLive: false });
    }
    return out;
  }
  function parseTpexStockDay(json) {
    const root = typeof json === 'string' ? JSON.parse(json) : json;
    if (!root || String(root.stat || '').toLowerCase() !== 'ok') return [];
    const table = (root.tables || [])[0];
    if (!table) return [];
    const fields = table.fields || [];
    const idx = name => fields.findIndex(f => String(f).replace(/ /g, '').includes(name));
    const iDate = idx('日期'), iVol = idx('成交張數'), iOpen = idx('開盤'), iHigh = idx('最高'), iLow = idx('最低'), iClose = idx('收盤');
    if (iDate < 0 || iClose < 0) return [];
    const out = [];
    for (const r of (table.data || [])) {
      const date = rocToIso(r[iDate]);
      const close = num(r[iClose]);
      if (!date || close == null) continue;
      out.push({ date, open: num(r[iOpen]) ?? close, high: num(r[iHigh]) ?? close,
        low: num(r[iLow]) ?? close, close, volumeShares: (iVol >= 0 ? longNum(r[iVol]) : 0) * 1000, isLive: false });
    }
    return out;
  }

  async function fetchMonthBars(code, ex, monthIso) {
    if (ex === 'otc') {
      const url = 'https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock?code=' + code +
        '&date=' + monthIso.slice(0, 4) + '/' + monthIso.slice(5, 7) + '/01&id=&response=json';
      return parseTpexStockDay(await fetchJson(url, { timeoutMs: 8000 }));
    }
    const url = 'https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=' + ymdOf(monthIso) + '&stockNo=' + code + '&response=json';
    return parseTwseStockDay(await fetchJson(url));
  }

  function mergeBars(lists) {
    const byDate = new Map();
    for (const list of lists) for (const b of list) byDate.set(b.date, b);
    return [...byDate.values()].sort((a, b) => a.date < b.date ? -1 : 1);
  }

  // OTC bars primary source: build-time TPEx snapshot under data/otc-bars/
  // (per-stock JSON aligned to a shared date axis, regenerated each deploy
  // by tools/gen-otc-bars.py). TPEx itself sends no CORS headers and
  // FinMind's anonymous per-IP quota burns fast when the ranking scores
  // dozens of OTC stocks, so FinMind only fills the gap after the
  // snapshot's last date (and remains the full fallback with no snapshot).
  let otcSnapIndex = null; // {generatedAt, dates, codes:Set}
  async function loadOtcSnapIndex() {
    if (otcSnapIndex) return otcSnapIndex;
    try {
      const j = await fetchJson('data/otc-bars/index.json');
      if (j && Array.isArray(j.dates) && j.dates.length) {
        otcSnapIndex = { generatedAt: j.generatedAt || '', dates: j.dates, codes: new Set(j.codes || []) };
      }
    } catch (e) { /* snapshot unavailable; FinMind path below */ }
    return otcSnapIndex;
  }
  async function otcSnapshotBars(code) {
    const ix = await loadOtcSnapIndex();
    if (!ix || !ix.codes.has(code)) return [];
    const cacheKey = 'otc_snap_' + code.toLowerCase();
    const hit = await IDB.get(cacheKey);
    if (hit && hit.generatedAt === ix.generatedAt && hit.bars && hit.bars.length) return hit.bars;
    try {
      const j = await fetchJson('data/otc-bars/' + code + '.json?g=' + encodeURIComponent(ix.generatedAt));
      const bars = [];
      for (let i = 0; i < ix.dates.length; i++) {
        const close = num(j.c && j.c[i]);
        if (close == null) continue;
        bars.push({ date: ix.dates[i], open: num(j.o && j.o[i]) ?? close, high: num(j.h && j.h[i]) ?? close,
          low: num(j.l && j.l[i]) ?? close, close, volumeShares: longNum(j.v && j.v[i]), isLive: false });
      }
      if (bars.length) IDB.set(cacheKey, { generatedAt: ix.generatedAt, bars });
      return bars;
    } catch (e) { return hit && hit.bars ? hit.bars : []; }
  }

  /** ~13 months of daily bars. Listed: TWSE STOCK_DAY. OTC: TPEx snapshot + FinMind gap-fill. Cached per code. */
  let tpexBarsFailed = false;
  async function fetchBars(code, ex, opts) {
    opts = opts || {};
    const cacheKey = 'bars_' + code.toLowerCase();
    let cached = await IDB.get(cacheKey);
    if (!cached) cached = LS.get(cacheKey, null);
    const today = todayIso();
    const minCached = (opts.monthsBack || 6) >= 13 ? 200 : 60;
    const lastBarDate = cached && cached.bars && cached.bars.length ? cached.bars[cached.bars.length - 1].date : null;
    // Cache-first: serve without network when no newer trading day should exist.
    if (cached && cached.bars && cached.bars.length >= minCached &&
      (cached.savedDate === today || (lastBarDate && lastBarDate >= expectedLastBarDate()))) return cached.bars;
    let bars = [];
    if (ex === 'otc') {
      const snap = await otcSnapshotBars(code);
      if (snap.length) bars = mergeBars([cached && cached.bars ? cached.bars : [], snap]);
      const lastDate = bars.length ? bars[bars.length - 1].date : null;
      const needGap = bars.length < 60 || (lastDate && lastDate < expectedLastBarDate());
      if (needGap) {
        try {
          const start = bars.length >= 60 && lastDate ? addDaysIso(lastDate, 1) : addDaysIso(today, -400);
          if (start <= today) {
            const fm = parseFinmindBars(await finmind('TaiwanStockPrice', code, start, today));
            if (fm.length) bars = mergeBars([bars, fm]);
          }
        } catch (e) { /* snapshot bars still serve; the stale-date label stays honest */ }
      }
      if (bars.length < 60 && !tpexBarsFailed) {
        // TPEx attempt (currently CORS-blocked): probe one month; on failure,
        // skip TPEx for every later OTC stock this session (no retry storms).
        try {
          const curMonth = monthStartIso(today);
          const probe = await fetchMonthBars(code, ex, curMonth);
          if (!probe.length) throw new Error('TPEx empty');
          const lists = [probe];
          for (let i = 1; i < 13; i++) {
            try { lists.push(await fetchMonthBars(code, ex, addMonthsIso(curMonth, -i))); } catch (e) { /* skip */ }
          }
          const tp = mergeBars(lists);
          if (tp.length > bars.length) bars = tp;
        } catch (e) { tpexBarsFailed = true; }
      }
    } else {
      const monthsBack = opts.monthsBack || 13;
      const curMonth = monthStartIso(today);
      const wanted = [];
      for (let i = 0; i < monthsBack; i++) wanted.push(addMonthsIso(curMonth, -i));
      const have = new Map();
      if (cached && cached.bars) {
        for (const b of cached.bars) {
          const mk = monthStartIso(b.date);
          if (!have.has(mk)) have.set(mk, []);
          have.get(mk).push(b);
        }
      }
      const missing = wanted.filter(m => !have.has(m) || m === curMonth);
      for (let i = 0; i < missing.length; i += 6) {
        const chunk = missing.slice(i, i + 6);
        const results = await Promise.all(chunk.map(async m => {
          try { return await fetchMonthBars(code, ex, m); } catch (e) { return []; }
        }));
        results.forEach((r, j) => { if (r.length) have.set(chunk[j], r); });
        if (opts.onProgress) opts.onProgress(Math.min(i + 6, missing.length), missing.length);
        if (i + 6 < missing.length) await sleep(120);
      }
      // One retry pass for months that came back empty (transient TWSE
      // failures must not silently shift indicators/scores).
      const stillMissing = missing.filter(m => !have.has(m));
      for (const m of stillMissing) {
        await sleep(250);
        try {
          const r = await fetchMonthBars(code, ex, m);
          if (r.length) have.set(m, r);
        } catch (e) { /* keep gap; FinMind fallback below if too short */ }
      }
      bars = mergeBars(wanted.map(m => have.get(m) || []));
      if (bars.length < 60) {
        try {
          const fm = parseFinmindBars(await finmind('TaiwanStockPrice', code, addDaysIso(today, -400), today));
          if (fm.length > bars.length) bars = mergeBars([bars, fm]);
        } catch (e) { /* keep official */ }
      }
    }
    if (bars.length) { await IDB.set(cacheKey, { savedDate: today, bars }); LS.remove(cacheKey); }
    else if (cached && cached.bars) bars = cached.bars;
    return bars;
  }

  /** Cache-only daily bars (IDB/LS, no network): the mini daily chart
   *  paints from these instantly; null when nothing is cached yet. */
  async function cachedBars(code) {
    const cacheKey = 'bars_' + String(code).toLowerCase();
    let cached = await IDB.get(cacheKey);
    if (!cached) cached = LS.get(cacheKey, null);
    return cached && cached.bars && cached.bars.length ? cached.bars : null;
  }

  // Light daily bars for the day-trade nightly screen: DayTradeEngine
  // .screenStats needs only the last ~26 bars up to the basis date, so
  // this never pulls 13 months per stock (the old path fetched 13 months
  // x ~152 stocks and saturated the page for minutes). Cache-first: bars
  // already cached by ranking/detail are reused as-is; on a miss only the
  // 3 months ending at the basis month are fetched and MERGED into the
  // cache. A short merged history is never written back over the bars_
  // cache (detail/score paths expect >= 60-200 bars; a 60-bar write with
  // savedDate=today would make ensureComputed skip its own top-up).
  // Concurrent calls for one code share a single in-flight promise.
  function barsCoverBasis(bars, basisDate) {
    if (!bars || bars.length < 26) return false;
    let upto = 0, hasBasis = false;
    for (const b of bars) {
      if (b && b.date <= basisDate) { upto++; if (b.date === basisDate) hasBasis = true; }
    }
    return hasBasis && upto >= 26;
  }
  const screenBarsInflight = new Map();
  async function fetchBarsScreen(code, ex, basisDate) {
    const key = String(code).toUpperCase();
    if (screenBarsInflight.has(key)) return screenBarsInflight.get(key);
    const p = (async () => {
      const cacheKey = 'bars_' + code.toLowerCase();
      let cached = await IDB.get(cacheKey);
      if (!cached) cached = LS.get(cacheKey, null);
      let bars = cached && cached.bars ? cached.bars : [];
      if (barsCoverBasis(bars, basisDate)) return bars;
      if (ex === 'otc') {
        const snap = await otcSnapshotBars(code);
        if (snap.length) bars = mergeBars([bars, snap]);
        if (!barsCoverBasis(bars, basisDate)) {
          const lastDate = bars.length ? bars[bars.length - 1].date : null;
          try {
            const start = lastDate ? addDaysIso(lastDate, 1) : addDaysIso(basisDate, -120);
            if (start <= basisDate) {
              const fm = parseFinmindBars(await finmind('TaiwanStockPrice', code, start, basisDate));
              if (fm.length) bars = mergeBars([bars, fm]);
            }
          } catch (e) { /* snapshot/cache still serve; screenStats rejects a stale basis */ }
        }
      } else {
        const bm = monthStartIso(basisDate);
        const months = [bm, addMonthsIso(bm, -1), addMonthsIso(bm, -2)];
        const haveMonth = new Set(bars.map(b => monthStartIso(b.date)));
        const missing = months.filter(m => !haveMonth.has(m) ||
          (m === bm && !bars.some(b => b.date === basisDate)));
        if (missing.length) {
          const lists = await Promise.all(missing.map(async m => {
            try { return await fetchMonthBars(code, ex, m); } catch (e) { return []; }
          }));
          bars = mergeBars([bars, ...lists]);
        }
        if (!barsCoverBasis(bars, basisDate)) {
          // One retry of the basis month (transient TWSE empties must not
          // silently drop a candidate).
          await sleep(200);
          try {
            const r = await fetchMonthBars(code, ex, bm);
            if (r.length) bars = mergeBars([bars, r]);
          } catch (e) { /* keep what we have */ }
        }
      }
      // Persist only a history long enough for the score/detail paths;
      // merges only ever grow the cached array.
      if (bars.length >= 120) {
        await IDB.set(cacheKey, { savedDate: todayIso(), bars });
        LS.remove(cacheKey);
      }
      return bars;
    })();
    screenBarsInflight.set(key, p);
    try { return await p; } finally { screenBarsInflight.delete(key); }
  }

  // ---------- index history ----------
  function parseTwseIndexHist(json) {
    const root = typeof json === 'string' ? JSON.parse(json) : json;
    if (!root || String(root.stat || '').toUpperCase() !== 'OK') return [];
    const fields = root.fields || [];
    const idx = name => fields.findIndex(f => String(f).includes(name));
    const iDate = idx('日期'), iOpen = idx('開盤'), iHigh = idx('最高'), iLow = idx('最低'), iClose = idx('收盤');
    if (iDate < 0 || iClose < 0) return [];
    const out = [];
    for (const r of (root.data || [])) {
      const date = rocToIso(r[iDate]);
      const close = num(r[iClose]);
      if (!date || close == null) continue;
      out.push({ date, open: num(r[iOpen]) ?? close, high: num(r[iHigh]) ?? close,
        low: num(r[iLow]) ?? close, close, volumeShares: 0, isLive: false });
    }
    return out;
  }
  function parseFmtqikVolumes(json) {
    const root = typeof json === 'string' ? JSON.parse(json) : json;
    const out = {};
    if (!root || String(root.stat || '').toUpperCase() !== 'OK') return out;
    const fields = root.fields || [];
    const iDate = fields.findIndex(f => String(f).includes('日期'));
    const iVol = fields.findIndex(f => String(f).includes('成交股數'));
    if (iDate < 0 || iVol < 0) return out;
    for (const r of (root.data || [])) {
      const date = rocToIso(r[iDate]);
      if (date) out[date] = longNum(r[iVol]);
    }
    return out;
  }

  // Build-time TAIEX snapshot (data/index-bars.json): same-origin, SW-cached,
  // so even a first-ever visit (or a wedged TWSE fetch) paints chart + score.
  let _indexSnapshotPromise = null;
  function parseIndexSnapshot(j) {
    if (!j || !Array.isArray(j.dates) || !j.dates.length) return null;
    const out = [];
    for (let i = 0; i < j.dates.length; i++) {
      const c = num(j.c && j.c[i]);
      if (c == null) continue;
      out.push({ date: j.dates[i], open: num(j.o && j.o[i]) ?? c, high: num(j.h && j.h[i]) ?? c,
        low: num(j.l && j.l[i]) ?? c, close: c, volumeShares: num(j.v && j.v[i]) || 0, isLive: false });
    }
    return out.length ? out : null;
  }
  function snapshotIndexBars() {
    if (!_indexSnapshotPromise) {
      _indexSnapshotPromise = fetchJson('data/index-bars.json', { timeoutMs: 6000 })
        .then(parseIndexSnapshot)
        .catch(() => null)
        .then(bars => {
          // Never memoize a failure: a later retry must refetch.
          if (!bars) _indexSnapshotPromise = null;
          return bars;
        });
    }
    return _indexSnapshotPromise;
  }
  /** Instant index bars for first paint: IDB/LS cache merged over the
   *  embedded snapshot (cache wins per date). Null only if all fail. */
  async function cachedIndexBars() {
    let cached = await IDB.get('bars_t00');
    if (!cached || !cached.bars || !cached.bars.length) cached = LS.get('bars_t00', null);
    const cachedBars = cached && cached.bars && cached.bars.length ? cached.bars : null;
    const snap = await snapshotIndexBars();
    if (cachedBars && snap) return mergeBars([snap, cachedBars]);
    return cachedBars || snap;
  }
  async function fetchIndexBars() {
    const today = todayIso();
    const base = await cachedIndexBars(); // cache + snapshot, always time-boxed
    const lastBarDate = base && base.length ? base[base.length - 1].date : null;
    const saved = LS.get('bars_t00', null);
    if (base && base.length > 60 && lastBarDate && lastBarDate >= expectedLastBarDate() &&
      saved && saved.savedDate === today) return base;
    // Only fetch months needed to cover the gap after the base's last bar
    // (plus the current month); a cold base needs the full 13 months.
    const curMonth = monthStartIso(today);
    const months = [];
    const needFrom = lastBarDate ? monthStartIso(lastBarDate) : addMonthsIso(curMonth, -12);
    for (let m = curMonth; m >= needFrom && months.length < 14; m = addMonthsIso(m, -1)) months.push(m);
    // Parallel pool (6 workers), 8s per request, 12s overall deadline:
    // on deadline we merge whatever arrived over the base — the caller
    // always gets paintable bars, never an indefinite wait.
    const deadline = Date.now() + 12000;
    const lists = months.map(() => []);
    const volMaps = months.map(() => ({}));
    async function fetchMonth(i) {
      const m = months[i];
      const [hist, fmt] = await Promise.all([
        fetchJson('https://www.twse.com.tw/indicesReport/MI_5MINS_HIST?response=json&date=' + ymdOf(m), { timeoutMs: 8000 }).catch(() => null),
        fetchJson('https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?response=json&date=' + ymdOf(m), { timeoutMs: 8000 }).catch(() => null)
      ]);
      const bars = hist ? parseTwseIndexHist(hist) : [];
      if (bars.length) lists[i] = bars;
      if (fmt) volMaps[i] = parseFmtqikVolumes(fmt);
      return bars.length > 0;
    }
    let nextIdx = 0;
    async function poolWorker() {
      while (nextIdx < months.length && Date.now() < deadline) {
        const i = nextIdx++;
        await fetchMonth(i);
      }
    }
    await Promise.all(Array.from({ length: Math.min(6, months.length) }, () => poolWorker()));
    // A silently-missing month shifts MACD/KD/volume-ratio (market score
    // wobbles 51 vs 53): retry empty months once while time remains.
    for (let i = 0; i < months.length && Date.now() < deadline; i++) {
      if (lists[i].length) continue;
      await sleep(300);
      if (Date.now() >= deadline) break;
      await fetchMonth(i);
    }
    // Continuity guard: a >12-day gap means a month is still missing —
    // refetch that month once (bounded by the same deadline).
    {
      const merged0 = mergeBars([base || [], ...lists]);
      const gapMonths = new Set();
      for (let i = 1; i < merged0.length; i++) {
        const gapDays = (Date.parse(merged0[i].date) - Date.parse(merged0[i - 1].date)) / 86400000;
        if (gapDays > 12) gapMonths.add(monthStartIso(addDaysIso(merged0[i].date, -Math.floor(gapDays / 2))));
      }
      for (const gm of gapMonths) {
        if (Date.now() >= deadline) break;
        const gi = months.indexOf(gm);
        if (gi < 0) continue;
        await fetchMonth(gi);
      }
    }
    let bars = mergeBars([base || [], ...lists]);
    const volAll = Object.assign({}, ...volMaps);
    bars = bars.map(b => volAll[b.date] ? Object.assign({}, b, { volumeShares: volAll[b.date] }) : b);
    if (bars.length < 30 && Date.now() < deadline + 4000) {
      // Fallback: FinMind TAIEX daily bars (keeps market score alive if
      // MI_5MINS_HIST returns empty, e.g. month-boundary/weekend quirks).
      // Skipped once well past the deadline so a total outage still
      // resolves promptly into the cache/failure UI.
      try {
        const fm = parseFinmindBars(await finmind('TaiwanStockPrice', 'TAIEX', addDaysIso(today, -400), today));
        if (fm.length > bars.length) bars = mergeBars([bars, fm]);
      } catch (e) { /* keep TWSE result */ }
    }
    if (bars.length) {
      // Persist to BOTH stores: LS is small (~260 bars) and survives a
      // broken IDB; savedDate gates the same-day fast path above.
      const rec = { savedDate: today, bars };
      LS.set('bars_t00', rec);
      await IDB.set('bars_t00', rec);
    }
    return bars;
  }

  // ---------- minutes (Cnyes charting) ----------
  function parseCnyesCharting(json, prevClose) {
    const data = json && json.data;
    if (!data || !Array.isArray(data.t)) return null;
    const pts = [];
    const n = data.t.length;
    for (let i = 0; i < n; i++) {
      const close = num(data.c && data.c[i]);
      if (close == null) continue;
      pts.push({ epochSec: Math.trunc(num(data.t[i]) || 0), open: num(data.o && data.o[i]) ?? close,
        high: num(data.h && data.h[i]) ?? close, low: num(data.l && data.l[i]) ?? close,
        close, volume: num(data.v && data.v[i]) || 0 });
    }
    pts.sort((a, b) => a.epochSec - b.epochSec);
    return { points: pts, prevClose: prevClose ?? null };
  }
  const minutesCache = new Map(); // symbol -> {at, value} (20s TTL)
  async function fetchMinutes(symbol, prevClose) {
    const hit = minutesCache.get(symbol);
    if (hit && Date.now() - hit.at < 20000) return hit.value;
    const now = nowSec();
    // 4-day window covers a normal weekend; widen once to 8 days (long
    // holidays) when the first response has no usable session.
    for (const days of [4, 8]) {
      const url = 'https://ws.api.cnyes.com/ws/api/v1/charting/history?symbol=' + symbol + '&resolution=1&from=' + (now - days * 86400) + '&to=' + now;
      try {
        const v = parseCnyesCharting(await fetchJson(url), prevClose);
        if (v && v.points.length >= 5) {
          minutesCache.set(symbol, { at: Date.now(), value: v });
          return v;
        }
      } catch (e) { /* fall through to wider window / stale hit */ }
    }
    return hit ? hit.value : null;
  }
  function fetchTwMinutes(code, ex, prevClose) {
    return fetchMinutes((ex === 'otc' ? 'OTC:' : 'TSE:') + code.toUpperCase() + ':STOCK', prevClose);
  }
  /** OTC （櫃買） index daily bars via FinMind (TPEx is CORS-blocked). Cached. */
  async function fetchOtcIndexBars() {
    const cached = await IDB.get('bars_o00');
    if (cached && cached.bars && cached.bars.length > 60 &&
      cached.bars[cached.bars.length - 1].date >= expectedLastBarDate()) return cached.bars;
    const start = addMonthsIso(monthStartIso(todayIso()), -13);
    const rows = await finmind('TaiwanStockPrice', 'OTC', start);
    const bars = parseFinmindBars(rows);
    if (bars.length) IDB.set('bars_o00', { bars, savedDate: todayIso() });
    return bars;
  }
  function fetchTaiexMinutes(prevClose) { return fetchMinutes('TSE:TSE01:INDEX', prevClose); }
  function fetchOtcMinutes(prevClose) { return fetchMinutes('OTC:OTC01:INDEX', prevClose); }
  function fetchTxfMinutes(prevSettlement) { return fetchMinutes('TWF:TXF:FUTURES', prevSettlement); }

  // ---------- TXF quote (Cnyes) ----------
  async function fetchTxfQuote() {
    try {
      const json = await fetchJson('https://ws.api.cnyes.com/ws/api/v1/quote/quotes/TWF:TXF:FUTURES');
      const data = json && json.data;
      const r = Array.isArray(data) ? data[0] : data;
      if (!r) return null;
      const last = num(r['6']), prevSettle = num(r['21']);
      return { price: last, change: num(r['11']), changePct: num(r['56']), prevSettlement: prevSettle,
        epochSec: num(r['200007']) ? Math.trunc(num(r['200007'])) : null, source: '鉅亨期貨' };
    } catch (e) { return null; }
  }

  // ---------- chips (T86 listed; FinMind for OTC) ----------
  function parseT86All(json) {
    const root = typeof json === 'string' ? JSON.parse(json) : json;
    if (!root || String(root.stat || '').toUpperCase() !== 'OK') return null;
    const date = rocToIso(root.date);
    const rows = {};
    for (const r of (root.data || [])) {
      const code = String(r[0] || '').trim();
      if (!code) continue;
      rows[code] = { code, name: String(r[1] || '').trim(),
        foreignLots: Math.trunc(longNum(r[4]) / 1000), trustLots: Math.trunc(longNum(r[10]) / 1000),
        dealerLots: Math.trunc(longNum(r[11]) / 1000), totalLots: Math.trunc(longNum(r[18]) / 1000) };
    }
    return { date, rows };
  }
  const t86DayCache = new Map(); // isoDate -> Promise<day|null> (session dedupe)
  async function fetchT86Day(isoDate) {
    if (t86DayCache.has(isoDate)) return t86DayCache.get(isoDate);
    const p = (async () => {
      const url = 'https://www.twse.com.tw/rwd/zh/fund/T86?date=' + ymdOf(isoDate) + '&selectType=ALLBUT0999&response=json';
      return parseT86All(await fetchJson(url));
    })();
    t86DayCache.set(isoDate, p);
    try {
      const v = await p;
      if (!v) t86DayCache.delete(isoDate); // unpublished day: allow later retry
      return v;
    } catch (e) { t86DayCache.delete(isoDate); throw e; }
  }

  /** Prefetch T86 for the given dates once and merge rows into each code's
   *  insti cache, so per-stock scoring never re-fetches the same day. */
  async function prefetchInstiForPool(codes, tradingDates) {
    if (!codes || !codes.length || !tradingDates || !tradingDates.length) return;
    const codeSet = new Set(codes.map(c => String(c).toUpperCase()));
    // Cache-first: only fetch dates that at least one code still misses.
    const expDate = expectedInstiDate();
    const wanted = tradingDates.filter(d => d <= expDate);
    const datesToFetch = wanted.filter(d => {
      for (const code of codeSet) {
        const s = cachedInstiSeries(code);
        if (!s || !s.some(p => p.date === d)) return true;
      }
      return false;
    });
    if (!datesToFetch.length) return;
    const byCode = new Map();
    for (let i = 0; i < datesToFetch.length; i += 5) {
      const chunk = datesToFetch.slice(i, i + 5);
      await Promise.all(chunk.map(async d => {
        try {
          const day = await fetchT86Day(d);
          if (!day || !day.rows) return;
          for (const code of codeSet) {
            const row = day.rows[code];
            if (!row) continue;
            if (!byCode.has(code)) byCode.set(code, []);
            byCode.get(code).push({ date: d, foreignLots: row.foreignLots, trustLots: row.trustLots, dealerLots: row.dealerLots, totalLots: row.totalLots });
          }
        } catch (e) { /* skip date */ }
      }));
      if (i + 5 < datesToFetch.length) await sleep(120);
    }
    for (const [code, points] of byCode) mergeInstiCache(code, points);
  }
  function parseFinmindInsti(rows) {
    const byDate = {};
    for (const r of rows || []) {
      const date = rocToIso(r.date);
      if (!date) continue;
      const name = String(r.name || '');
      const netLots = Math.trunc((longNum(r.buy) - longNum(r.sell)) / 1000);
      if (!byDate[date]) byDate[date] = { date, foreignLots: 0, trustLots: 0, dealerLots: 0, totalLots: 0 };
      if (name.includes('外資')) byDate[date].foreignLots += netLots;
      else if (name.includes('投信')) byDate[date].trustLots += netLots;
      else if (name.includes('自營')) byDate[date].dealerLots += netLots;
    }
    return Object.values(byDate).map(d => Object.assign(d, { totalLots: d.foreignLots + d.trustLots + d.dealerLots }))
      .sort((a, b) => a.date < b.date ? -1 : 1);
  }

  /** Per-stock 法人 series for the given trading dates (oldest first). Cached per stock. */
  async function fetchInstiSeries(code, ex, tradingDates, opts) {
    opts = opts || {};
    const cacheKey = 'insti_' + code.toLowerCase();
    const cached = LS.get(cacheKey, null);
    const byDate = new Map();
    if (cached && cached.series) for (const s of cached.series) byDate.set(s.date, s);
    const tp = TT.taipeiParts(nowSec());
    const nowMin = tp.h * 60 + tp.mi;
    // Today's T86 is published ~15:00; before that, don't burn a fetch per stock.
    const missing = tradingDates.filter(d => !byDate.has(d) && !(d === todayIso() && nowMin < 15 * 60));
    if (missing.length) {
      if (ex === 'otc') {
        try {
          const rows = await finmind('TaiwanStockInstitutionalInvestorsBuySell', code, tradingDates[0], tradingDates[tradingDates.length - 1]);
          for (const p of parseFinmindInsti(rows)) byDate.set(p.date, p);
        } catch (e) { /* OTC chips unavailable */ }
      } else {
        const extraCodes = opts.alsoCodes || [];
        for (let i = 0; i < missing.length; i += 4) {
          const chunk = missing.slice(i, i + 4);
          await Promise.all(chunk.map(async d => {
            try {
              const day = await fetchT86Day(d);
              if (day && day.rows) {
                const row = day.rows[code] || day.rows[code.toUpperCase()];
                if (row) byDate.set(d, { date: d, foreignLots: row.foreignLots, trustLots: row.trustLots, dealerLots: row.dealerLots, totalLots: row.totalLots });
                for (const ec of extraCodes) {
                  const er = day.rows[ec.code] || day.rows[ec.code.toUpperCase()];
                  if (er) mergeInstiCache(ec.code, [{ date: d, foreignLots: er.foreignLots, trustLots: er.trustLots, dealerLots: er.dealerLots, totalLots: er.totalLots }]);
                }
              }
            } catch (e) { /* skip date */ }
          }));
          if (opts.onProgress) opts.onProgress(Math.min(i + 4, missing.length), missing.length);
          if (i + 4 < missing.length) await sleep(200);
        }
        if (byDate.size < 3) {
          try {
            const rows = await finmind('TaiwanStockInstitutionalInvestorsBuySell', code, tradingDates[0], tradingDates[tradingDates.length - 1]);
            for (const p of parseFinmindInsti(rows)) byDate.set(p.date, p);
          } catch (e) { /* keep T86 result */ }
        }
      }
    }
    const series = [...byDate.values()].sort((a, b) => a.date < b.date ? -1 : 1).slice(-25);
    LS.set(cacheKey, { savedDate: todayIso(), series });
    return series;
  }
  function mergeInstiCache(code, points) {
    const cacheKey = 'insti_' + code.toLowerCase();
    const cached = LS.get(cacheKey, null);
    const byDate = new Map();
    if (cached && cached.series) for (const s of cached.series) byDate.set(s.date, s);
    for (const p of points) byDate.set(p.date, p);
    const series = [...byDate.values()].sort((a, b) => a.date < b.date ? -1 : 1).slice(-25);
    LS.set(cacheKey, { savedDate: todayIso(), series });
  }
  function cachedInstiSeries(code) {
    const cached = LS.get('insti_' + code.toLowerCase(), null);
    return cached && cached.series ? cached.series : null;
  }

  /** Latest published T86 day (probes back up to 7 days). */
  async function fetchLatestInstiDay() {
    let d = todayIso();
    for (let i = 0; i < 8; i++) {
      try {
        const day = await fetchT86Day(d);
        if (day && Object.keys(day.rows).length) return day;
      } catch (e) { /* probe back */ }
      d = addDaysIso(d, -1);
    }
    return null;
  }

  function parseTwt44u(json) {
    const root = typeof json === 'string' ? JSON.parse(json) : json;
    if (!root || String(root.stat || '').toUpperCase() !== 'OK') return null;
    const rows = [];
    for (const r of (root.data || [])) {
      if (!r || r.length < 6) continue;
      const code = String(r[1] || '').trim();
      if (!code) continue;
      rows.push({ code, name: String(r[2] || '').trim(), buyLots: Math.trunc(longNum(r[3]) / 1000),
        sellLots: Math.trunc(longNum(r[4]) / 1000), netLots: Math.trunc(longNum(r[5]) / 1000) });
    }
    return { date: rocToIso(root.date) || String(root.date || ''), rows };
  }
  /** BFI82U series for streaks/bars: probe back up to 25 calendar days. */
  async function fetchBfiSeries(maxDays) {
    const out = [];
    let d = todayIso();
    for (let i = 0; i < 25 && out.length < (maxDays || 15); i++) {
      if (dowMon1(d) <= 5) {
        try {
          const day = parseBfi82u(await fetchJson('https://www.twse.com.tw/rwd/zh/fund/BFI82U?dayDate=' + ymdOf(d) + '&type=day&response=json', { timeoutMs: 8000 }));
          if (day) out.push(day);
        } catch (e) { /* skip */ }
      }
      d = addDaysIso(d, -1);
    }
    return out.sort((a, b) => a.date < b.date ? -1 : 1);
  }
  /** Market margin series (last ~6 trading days) for the 5-day bars. */
  async function fetchMarginSeries() {
    const out = [];
    let d = todayIso();
    for (let i = 0; i < 14 && out.length < 6; i++) {
      if (dowMon1(d) <= 5) {
        try {
          const ms = parseMarginMarket(await fetchJson('https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?response=json&selectType=MS&date=' + ymdOf(d), { timeoutMs: 8000 }));
          if (ms && ms.date === d) out.push(ms);
        } catch (e) { /* skip */ }
      }
      d = addDaysIso(d, -1);
    }
    return out.sort((a, b) => a.date < b.date ? -1 : 1);
  }
  async function fetchLatestTrust() {
    let d = todayIso();
    for (let i = 0; i < 8; i++) {
      try {
        const day = parseTwt44u(await fetchJson('https://www.twse.com.tw/rwd/zh/fund/TWT44U?response=json&date=' + ymdOf(d)));
        if (day && day.rows.length) return day;
      } catch (e) { /* probe */ }
      d = addDaysIso(d, -1);
    }
    return null;
  }

  function parseBfi82u(json) {
    const root = typeof json === 'string' ? JSON.parse(json) : json;
    if (!root || String(root.stat || '').toUpperCase() !== 'OK') return null;
    let foreign = 0, trust = 0, self = 0, hedge = 0, total = 0, seen = false;
    for (const r of (root.data || [])) {
      const unit = String(r[0] || '');
      const net = longNum(r[3]);
      if (unit.includes('自行')) { self = net; seen = true; }
      else if (unit.includes('避險')) { hedge = net; seen = true; }
      else if (unit.includes('投信')) { trust = net; seen = true; }
      else if (unit.includes('外資及陸資')) { foreign = net; seen = true; }
      else if (unit.includes('合計')) { total = net; seen = true; }
    }
    if (!seen || String(root.date || '').length !== 8) return null;
    return { date: rocToIso(root.date), foreign, trust, self, hedge, total };
  }
  async function fetchLatestBfi82u() {
    let d = todayIso();
    for (let i = 0; i < 8; i++) {
      try {
        const day = parseBfi82u(await fetchJson('https://www.twse.com.tw/rwd/zh/fund/BFI82U?dayDate=' + ymdOf(d) + '&type=day&response=json'));
        if (day) return day;
      } catch (e) { /* probe */ }
      d = addDaysIso(d, -1);
    }
    return null;
  }

  // ---------- margin (listed MI_MARGN; OTC via FinMind per-stock) ----------
  function parseMarginMarket(json) {
    const root = typeof json === 'string' ? JSON.parse(json) : json;
    if (!root || root.stat !== 'OK') return null;
    for (const t of (root.tables || [])) {
      let mLots = null, sLots = null, amount = null;
      for (const row of (t.data || [])) {
        if (!row || row.length < 6) continue;
        const item = String(row[0] || '');
        const prev = longNum(row[4]), today = longNum(row[5]);
        if (item.startsWith('融資金額')) amount = [prev, today];
        else if (item.startsWith('融資')) mLots = [prev, today];
        else if (item.startsWith('融券')) sLots = [prev, today];
      }
      if (mLots && amount) {
        return { date: rocToIso(root.date), marginLotsPrev: mLots[0], marginLotsToday: mLots[1],
          shortLotsPrev: sLots ? sLots[0] : 0, shortLotsToday: sLots ? sLots[1] : 0,
          marginAmountKPrev: amount[0], marginAmountKToday: amount[1] };
      }
    }
    return null;
  }
  function parseMarginTwseAll(json) {
    const root = typeof json === 'string' ? JSON.parse(json) : json;
    if (!root || root.stat !== 'OK') return [];
    for (const t of (root.tables || [])) {
      const fields = t.fields || [];
      if (fields.length < 14 || fields[0] !== '代號') continue;
      const out = [];
      for (const row of (t.data || [])) {
        if (!row || row.length < 14) continue;
        const code = String(row[0] || '').trim();
        if (!code) continue;
        const marginToday = longNum(row[6]), quota = longNum(row[7]);
        out.push({ code, name: String(row[1] || '').trim(), ex: 'tse',
          marginPrev: longNum(row[5]), marginToday,
          shortPrev: longNum(row[11]), shortToday: longNum(row[12]),
          usagePct: quota > 0 ? marginToday * 100.0 / quota : null });
      }
      return out;
    }
    return [];
  }
  async function fetchMarginSnapshot() {
    const cached = LS.get('margin_snapshot', null);
    if (cached && cached.savedDate === todayIso()) return cached.data;
    const out = { market: null, stocks: [], date: null, otcNote: '' };
    try {
      const ms = await fetchJson('https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?response=json&selectType=MS');
      out.market = parseMarginMarket(ms);
      if (out.market) out.date = out.market.date;
    } catch (e) { /* keep */ }
    try {
      const all = await fetchJson('https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?response=json&selectType=ALL');
      out.stocks = parseMarginTwseAll(all);
    } catch (e) { /* keep */ }
    if (out.market || out.stocks.length) LS.set('margin_snapshot', { savedDate: todayIso(), data: out });
    return out;
  }
  async function fetchMarginStockFinmind(code) {
    try {
      const rows = await finmind('TaiwanStockMarginPurchaseShortSale', code, addDaysIso(todayIso(), -10), todayIso());
      if (!rows.length) return null;
      const last = rows[rows.length - 1];
      const prev = rows.length >= 2 ? rows[rows.length - 2] : last;
      return { code, name: '', ex: 'otc',
        marginPrev: longNum(prev.MarginPurchaseTodayBalance), marginToday: longNum(last.MarginPurchaseTodayBalance),
        shortPrev: longNum(prev.ShortSaleTodayBalance), shortToday: longNum(last.ShortSaleTodayBalance),
        usagePct: null, date: rocToIso(last.date) };
    } catch (e) { return null; }
  }

  // ---------- SBL ----------
  function parseSblAll(json) {
    const root = typeof json === 'string' ? JSON.parse(json) : json;
    if (!root || String(root.stat || '').toUpperCase() !== 'OK') return null;
    const date = rocToIso(root.date);
    const rows = {};
    const fields = root.fields || [];
    const iCode = fields.findIndex(f => String(f).includes('證券代號') || String(f) === '代號');
    const iBal = fields.findIndex(f => String(f).includes('當日餘額') || String(f).includes('借券賣出餘額'));
    const iPrev = fields.findIndex(f => String(f).includes('前日餘額'));
    const iSold = fields.findIndex(f => String(f).includes('賣出') && !String(f).includes('餘額'));
    const iRet = fields.findIndex(f => String(f).includes('還券'));
    const lotsOf = (r, i) => i >= 0 ? Math.trunc(longNum(r[i]) / 1000) : null;
    for (const r of (root.data || [])) {
      const code = String(r[iCode >= 0 ? iCode : 0] || '').trim();
      if (!code) continue;
      const bal = lotsOf(r, iBal >= 0 ? iBal : 8);
      const prevBal = lotsOf(r, iPrev);
      rows[code] = { code, sblLots: bal, prevLots: prevBal,
        changeLots: bal != null && prevBal != null ? bal - prevBal : null,
        soldLots: lotsOf(r, iSold), returnedLots: lotsOf(r, iRet) };
    }
    return { date, rows };
  }
  async function fetchLatestSbl() {
    let d = todayIso();
    for (let i = 0; i < 8; i++) {
      try {
        const day = parseSblAll(await fetchJson('https://www.twse.com.tw/exchangeReport/TWT93U?response=json&date=' + ymdOf(d)));
        if (day && Object.keys(day.rows).length) return day;
      } catch (e) { /* probe */ }
      d = addDaysIso(d, -1);
    }
    return null;
  }

  // ---------- breadth (MI_INDEX MS) ----------
  function parseMiIndexBreadth(json) {
    const root = typeof json === 'string' ? JSON.parse(json) : json;
    let up = null, down = null, flat = null, turnover = null, date = null, limitUp = 0, limitDown = 0;
    for (const t of (root.tables || [])) {
      const title = String(t.title || '');
      const titleDate = title.match(/(\d{3})年(\d{1,2})月(\d{1,2})日/);
      if (titleDate && !date) date = (+titleDate[1] + 1911) + '-' + String(+titleDate[2]).padStart(2, '0') + '-' + String(+titleDate[3]).padStart(2, '0');
      const fields = t.fields || [];
      const iStock = fields.findIndex(f => String(f).includes('股票'));
      for (const row of (t.data || [])) {
        const label = String(row[0] || '');
        const cell = String((iStock >= 0 ? row[iStock] : row[1]) || '');
        const pair = cell.match(/([\d,]+)\s*\(([\d,]+)\)/);
        const plain = longNum(cell);
        if (label.includes('上漲')) { up = pair ? longNum(pair[1]) : plain; if (pair) limitUp = longNum(pair[2]); }
        else if (label.includes('下跌')) { down = pair ? longNum(pair[1]) : plain; if (pair) limitDown = longNum(pair[2]); }
        else if (label.includes('持平') || label.includes('平盤')) flat = plain;
        else if (label.includes('一般股票') && fields.some(f => String(f).includes('成交金額'))) { if (plain > 0) turnover = plain; }
      }
    }
    if (up == null && down == null) return null;
    return { date, up: up || 0, down: down || 0, flat: flat || 0, limitUp, limitDown, turnoverYuan: turnover };
  }
  // Breadth: 60s TTL cache (LS-persisted) + in-flight dedupe, so repeated
  // home renders/revisits paint instantly instead of refetching MI_INDEX;
  // a failed refresh falls back to the stale cache (its date is labeled).
  let _breadthInFlight = null;
  async function fetchBreadth() {
    const cached = LS.get('breadth_cache_v1', null);
    // TTL applies to failures too (data:null) so a broken upstream shape
    // refetches at most once a minute instead of on every home render.
    if (cached && Date.now() - cached.savedAt < 60000) return cached.data || null;
    if (_breadthInFlight) return _breadthInFlight;
    _breadthInFlight = (async () => {
      try {
        const data = parseMiIndexBreadth(await fetchJson('https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?response=json&type=MS', { timeoutMs: 10000 }));
        LS.set('breadth_cache_v1', { savedAt: Date.now(), data: data || (cached && cached.data) || null });
        return data || (cached && cached.data) || null;
      } catch (e) {
        LS.set('breadth_cache_v1', { savedAt: Date.now(), data: (cached && cached.data) || null });
        return (cached && cached.data) || null;
      }
      finally { _breadthInFlight = null; }
    })();
    return _breadthInFlight;
  }

  // ---------- futures institutional (TAIFEX blocked → FinMind attempt) ----------
  function parseTaifexCsv(csv) {
    const out = [];
    for (const line of String(csv).split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('日期')) continue;
      const p = t.split(',');
      if (p.length < 15) continue;
      const numL = i => { const v = parseInt(String(p[i] || '').replace(/,/g, '').trim(), 10); return isNaN(v) ? 0 : v; };
      const date = (p[0] || '').trim();
      if (!/^\d{4}\/\d{2}\/\d{2}$/.test(date)) continue;
      out.push({ date, product: (p[1] || '').trim(), party: (p[2] || '').trim(),
        tradeNet: numL(7), oiNet: numL(13), oiLong: numL(9), oiShort: numL(11) });
    }
    return out;
  }
  function isTaifexErrorPage(text) {
    const t = String(text).trimStart();
    return t.startsWith('<') || text.includes('DateTime error') || text.includes('futContractsDateView');
  }
  async function fetchFuturesTaifex(commodityId) {
    const today = todayIso();
    const ends = [today];
    let d = today;
    while (ends.length <= 5) {
      d = addDaysIso(d, -1);
      const dow = dowMon1(d);
      if (dow >= 1 && dow <= 5) ends.push(d);
    }
    for (const end of ends) {
      try {
        const start = addDaysIso(end, -14).replace(/-/g, '/');
        const url = 'https://www.taifex.com.tw/cht/3/futContractsDateDown?queryStartDate=' + start +
          '&queryEndDate=' + end.replace(/-/g, '/') + '&commodityId=' + commodityId;
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 12000);
        let csv;
        try {
          const r = await fetch(url, { signal: ctl.signal });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          csv = new TextDecoder('big5').decode(await r.arrayBuffer());
        } finally { clearTimeout(timer); }
        if (isTaifexErrorPage(csv)) continue;
        const rows = parseTaifexCsv(csv);
        const byDate = new Map();
        for (const r of rows) {
          if (!byDate.has(r.date)) byDate.set(r.date, []);
          byDate.get(r.date).push(r);
        }
        const days = [...byDate.entries()].map(([date, rs]) => ({ date, product: commodityId, rows: rs }))
          .sort((a, b) => a.date < b.date ? -1 : 1);
        if (days.length) return days;
      } catch (e) { /* try earlier end */ }
    }
    return [];
  }
  function parseFinmindFutures(rows, commodityId) {
    const byDate = new Map();
    for (const r of rows || []) {
      const date = rocToIso(r.date);
      if (!date) continue;
      const party = String(r.institutional_investors || r.name || '');
      const oiLong = longNum(r.long_open_interest_balance_volume ?? r.long_oi);
      const oiShort = longNum(r.short_open_interest_balance_volume ?? r.short_oi);
      const tradeNet = longNum(r.long_deal_volume) - longNum(r.short_deal_volume);
      const key = date.replace(/-/g, '/');
      if (!byDate.has(key)) byDate.set(key, []);
      byDate.get(key).push({ date: key, product: commodityId, party, tradeNet, oiNet: oiLong - oiShort, oiLong, oiShort });
    }
    return [...byDate.entries()].map(([date, rs]) => ({ date, product: commodityId, rows: rs }))
      .sort((a, b) => a.date < b.date ? -1 : 1);
  }
  async function fetchFuturesLatest(commodityId) {
    const taifex = await fetchFuturesTaifex(commodityId);
    if (taifex.length) return { days: taifex, source: '期交所', error: false };
    try {
      const rows = await finmind('TaiwanFuturesInstitutionalInvestors', commodityId, addDaysIso(todayIso(), -21), todayIso());
      const days = parseFinmindFutures(rows, commodityId);
      if (days.length) return { days, source: 'FinMind（期交所資料）', error: false };
    } catch (e) { /* unavailable */ }
    return { days: [], source: '', error: true };
  }

  // ---------- TDCC 大戶 ----------
  const BIG_TIERS = { 12: '400,001', 13: '600,001', 14: '800,001', 15: '1,000,001' };
  function parseTdccOpenApi(json) {
    const arr = typeof json === 'string' ? JSON.parse(json) : json;
    if (!Array.isArray(arr) || !arr.length) return null;
    const pct = {}, shares = {}, tiersSeen = {}, totalShares = {}, tier17 = {};
    let date = '';
    for (const o of arr) {
      if (!date) {
        for (const k of Object.keys(o)) if (k.includes('資料日期')) { date = String(o[k]).trim(); break; }
      }
      const tier = parseInt(String(o['持股分級'] || '').trim(), 10);
      const code = String(o['證券代號'] || '').trim().toUpperCase();
      if (!code) continue;
      const s = longNum(o['股數']);
      if (tier >= 1 && tier <= 15) totalShares[code] = (totalShares[code] || 0) + s;
      if (tier === 17) tier17[code] = s; // 合計 row when present
      if (!(tier in BIG_TIERS)) continue;
      const p = num(o['占集保庫存數比例%']);
      if (p == null) continue;
      pct[code] = (pct[code] || 0) + p;
      shares[code] = (shares[code] || 0) + s;
      (tiersSeen[code] = tiersSeen[code] || new Set()).add(tier);
    }
    if (date.length !== 8) return null;
    const map = {};
    for (const code of Object.keys(tiersSeen)) {
      if (tiersSeen[code].size !== 4) continue;
      map[code] = { pct: pct[code], shares: shares[code], lots: Math.round(shares[code] / 1000),
        totalShares: tier17[code] > 0 ? tier17[code] : (totalShares[code] || 0) };
    }
    return Object.keys(map).length ? { date, map } : null;
  }
  /** Total custody shares: explicit total, else derived from big-holder pct. */
  function holderTotalShares(v) {
    if (!v) return 0;
    if (v.totalShares > 0) return v.totalShares;
    return v.pct > 0 ? v.shares / (v.pct / 100) : 0;
  }

  let tdccSnapshotCache = null;
  async function loadTdccSnapshot() {
    if (tdccSnapshotCache) return tdccSnapshotCache;
    try {
      const snap = await fetchJson('data/tdcc-snapshot.json', { timeoutMs: 15000 });
      tdccSnapshotCache = snap;
      return snap;
    } catch (e) { return null; }
  }

  /** Expected latest TDCC week (yyyymmdd of last Friday <= today). */
  function expectedHolderWeek() {
    let d = todayIso();
    while (dowMon1(d) !== 5) d = addDaysIso(d, -1);
    return ymdOf(d);
  }
  /** Holder changes: weekly cache (Saturday cadence) over live OpenAPI
   *  (CORS:*) merged with the embedded portal snapshot. */
  async function fetchHolderChanges(force) {
    const cached = LS.get('holder_cache_v3', null);
    if (!force && cached && cached.result && cached.result.latestWeek >= expectedHolderWeek()) {
      return cached.result;
    }
    const snap = await loadTdccSnapshot();
    let latest = null, prev = null, source = '';
    try {
      const live = parseTdccOpenApi(await fetchJson('https://openapi.tdcc.com.tw/v1/opendata/1-5', { timeoutMs: 30000 }));
      if (live) { latest = live; source = 'TDCC OpenAPI 即時'; }
    } catch (e) { /* snapshot fallback */ }
    const toMap = m => {
      const out = {};
      for (const [code, v] of Object.entries(m || {})) out[code] = { pct: v[0], shares: v[1], lots: Math.round(v[1] / 1000) };
      return out;
    };
    if (snap) {
      const snapLatest = { date: snap.latestWeek, map: toMap(snap.latestMap) };
      const snapPrev = { date: snap.prevWeek, map: toMap(snap.prevMap) };
      if (!latest) { latest = snapLatest; prev = snapPrev; source = '內建快照（' + snap.builtAt + ' 建置）'; }
      else if (latest.date > snapLatest.date) { prev = snapLatest; }
      else if (latest.date === snapLatest.date) { prev = snapPrev; }
      else if (latest.date === snapPrev.date) { latest = snapLatest; prev = snapPrev; source = '內建快照（OpenAPI 較舊）'; }
      else { prev = snapPrev; }
    }
    if (!latest || !prev) return null;
    // Rolling weekly snapshots (APK keeps 4+ weeks): persist each fetched week
    // so the comparison week stays the immediately-previous week over time,
    // and detail 大戶 subplots can draw a multi-week line.
    const snaps = LS.get('holder_snaps', {});
    const saveSnap = (week) => {
      if (!week || !week.date) return;
      const m = {};
      for (const [code, v] of Object.entries(week.map)) m[code] = [v.pct, v.shares];
      snaps[week.date] = m;
    };
    saveSnap(latest); saveSnap(prev);
    const snapWeeks = Object.keys(snaps).sort();
    const nearerPrev = snapWeeks.filter(w => w < latest.date && w > prev.date).pop();
    if (nearerPrev) {
      prev = { date: nearerPrev, map: toMap(snaps[nearerPrev]) };
      source += '・前週取自本機滾動快照';
    }
    while (snapWeeks.length > 12) delete snaps[snapWeeks.shift()];
    LS.set('holder_snaps', snaps);
    const changes = {};
    const pctNow = {};
    let excludedCapitalChange = 0;
    const excludedCodes = [];
    for (const [code, now] of Object.entries(latest.map)) {
      pctNow[code] = now.pct;
      const before = prev.map[code];
      if (!before) continue;
      // Anomaly guard (APK v43): issued/custody shares moved >20% WoW
      // （股本異動/新上市） distort the pp change — exclude from ranking.
      const totNow = holderTotalShares(now), totPrev = holderTotalShares(before);
      if (totNow > 0 && totPrev > 0 && Math.abs(totNow / totPrev - 1) > 0.20) {
        excludedCapitalChange++;
        excludedCodes.push(code);
        continue;
      }
      changes[code] = { dPp: now.pct - before.pct, dLots: Math.round((now.shares - before.shares) / 1000), pctNow: now.pct, pctPrev: before.pct };
    }
    const result = { latestWeek: latest.date, prevWeek: prev.date, changes, pctNow, source,
      scopeFull: Object.keys(latest.map).length > 1000, excludedCapitalChange, excludedCodes };
    LS.set('holder_cache_v3', { savedDate: todayIso(), result });
    return result;
  }

  function computeBigHolderRankings(changes, metaByCode, topN, scopeCodes) {
    topN = topN || 30;
    const isStock = code => /^\d{4}$/.test(code);
    const scope = scopeCodes && scopeCodes.length ? new Set(scopeCodes.map(c => String(c).toUpperCase())) : null;
    const rows = [];
    for (const [code, ch] of Object.entries(changes)) {
      if (!isStock(code)) continue;
      if (scope && !scope.has(code.toUpperCase())) continue;
      const meta = metaByCode[code];
      if (!meta) continue; // delisted/terminated codes still in TDCC data: not tradable stocks
      rows.push({ code, name: meta.name, ex: meta.ex,
        pctNow: ch.pctNow, pctPrev: ch.pctPrev, dPp: ch.dPp, dLots: ch.dLots });
    }
    const up = rows.filter(r => r.dPp > 0).sort((a, b) => (b.dPp - a.dPp) || (Math.abs(b.dLots) - Math.abs(a.dLots)) || (a.code < b.code ? -1 : 1)).slice(0, topN);
    const down = rows.filter(r => r.dPp < 0).sort((a, b) => (a.dPp - b.dPp) || (Math.abs(b.dLots) - Math.abs(a.dLots)) || (a.code < b.code ? -1 : 1)).slice(0, topN);
    return { up, down, compared: rows.length };
  }

  // ---------- US (Cnyes primary; FinMind bars) ----------
  async function fetchUsQuoteCnyes(symbol) {
    const json = await fetchJson('https://ws.api.cnyes.com/ws/api/v1/quote/quotes/USS:' + symbol.toUpperCase() + ':STOCK');
    const data = json && json.data;
    const r = Array.isArray(data) ? data[0] : data;
    if (!r) return null;
    const prevClose = num(r['21']);
    const change = num(r['11']);
    if (prevClose == null || change == null) return null;
    return { symbol: symbol.toUpperCase(), price: prevClose + change, change,
      changePct: num(r['56']), prevClose, volume: longNum(r['200013']) || longNum(r['800001']) || null,
      open: num(r['12']) != null ? num(r['21']) + num(r['12']) : null,
      epochSec: num(r['200007']) ? Math.trunc(num(r['200007'])) : null, source: '鉅亨美股' };
  }
  async function fetchUsQuote(item) {
    // item: {symbol, kind, yahooSymbol, fetchSymbol?} — index/futures entries
    // carry an ETF fetchSymbol (SOXX/QQQ/GLD/USO) readable via Cnyes.
    if (item.kind === 'STOCK' || item.fetchSymbol) {
      try { return await fetchUsQuoteCnyes(item.fetchSymbol || item.symbol); } catch (e) { return null; }
    }
    // INDEX / FUTURES: Cnyes USS symbols are different instruments (e.g. CL=Colgate);
    // only FinMind may carry them — otherwise honestly unavailable.
    try {
      const rows = await finmind('USStockPrice', item.yahooSymbol || item.symbol, addDaysIso(todayIso(), -7), todayIso());
      const bars = parseFinmindBars(rows);
      if (bars.length >= 2) {
        const last = bars[bars.length - 1], prev = bars[bars.length - 2];
        return { symbol: item.symbol, price: last.close, change: last.close - prev.close,
          changePct: (last.close / prev.close - 1) * 100, prevClose: prev.close, volume: last.volumeShares,
          epochSec: null, source: 'FinMind（收盤）' };
      }
    } catch (e) { /* unavailable */ }
    return null;
  }
  async function fetchUsBars(symbol, kind, yahooSymbol) {
    const cacheKey = 'usbars_' + symbol.toUpperCase();
    let cached = await IDB.get(cacheKey);
    if (!cached) cached = LS.get(cacheKey, null);
    const refresh = async () => {
      let bars = [];
      try {
        const dataId = kind === 'STOCK' ? symbol.toUpperCase() : (yahooSymbol || symbol);
        bars = parseFinmindBars(await finmind('USStockPrice', dataId, addDaysIso(todayIso(), -730), todayIso()));
      } catch (e) { bars = []; }
      if (bars.length) { await IDB.set(cacheKey, { savedDate: todayIso(), bars }); LS.remove(cacheKey); }
      return bars;
    };
    // Stale-while-revalidate: cached bars render instantly; refresh behind.
    if (cached && cached.bars && cached.bars.length > 30) {
      if (cached.savedDate !== todayIso()) refresh().catch(() => {});
      return cached.bars;
    }
    const bars = await refresh();
    return bars.length ? bars : (cached && cached.bars ? cached.bars : []);
  }

  // ---------- US calendar (ForexFactory attempt + embedded + NFP rule) ----------
  const FF_ZH = {
    'CPI m/m': '美國消費者物價指數（月增）', 'CPI y/y': '美國消費者物價指數（年增）',
    'Core CPI m/m': '美國核心 CPI（月增）', 'PPI m/m': '美國生產者物價指數（月增）',
    'Non-Farm Employment Change': '美國非農就業人數變化', 'Unemployment Rate': '美國失業率',
    'Federal Funds Rate': '聯邦基金利率', 'FOMC Statement': 'FOMC 聲明',
    'FOMC Press Conference': 'FOMC 記者會', 'Retail Sales m/m': '美國零售銷售（月增）',
    'GDP q/q': '美國 GDP（季增）', 'ISM Manufacturing PMI': 'ISM 製造業 PMI',
    'ISM Services PMI': 'ISM 服務業 PMI', 'ADP Non-Farm Employment Change': 'ADP 就業人數變化',
    'Unemployment Claims': '初領失業救濟金人數', 'Core PPI m/m': '美國核心 PPI（月增）',
    'PPI y/y': '美國生產者物價指數（年增）', 'Core CPI y/y': '美國核心 CPI（年增）',
    'Average Hourly Earnings m/m': '平均時薪（月增）', 'CB Consumer Confidence': '消費者信心指數',
    'JOLTS Job Openings': 'JOLTS 職缺數', 'PCE Price Index m/m': 'PCE 物價指數（月增）',
    'Core PCE Price Index m/m': '核心 PCE 物價指數（月增）'
  };
  function parseForexFactory(json) {
    const arr = typeof json === 'string' ? JSON.parse(json) : json;
    const out = [];
    for (const o of (arr || [])) {
      const title = String(o.title || '').trim();
      const country = String(o.country || '').trim().toUpperCase();
      const impact = String(o.impact || '').trim();
      if (!title || country !== 'USD') continue;
      if (impact !== 'High' && impact !== 'Medium') continue;
      const epoch = Math.floor(Date.parse(o.date) / 1000);
      if (isNaN(epoch)) continue;
      out.push({ epochSec: epoch, nameZh: FF_ZH[title] || title, country: '美',
        stars: impact === 'High' ? 3 : 2,
        forecast: String(o.forecast || '').trim(), previous: String(o.previous || '').trim(),
        actual: String(o.actual || '').trim(), ffTitle: title });
    }
    return out;
  }
  function etEpoch(y, mo, d, h, mi) {
    const isDst = mo > 3 && mo < 11;
    return Date.UTC(y, mo - 1, d, h + (isDst ? 4 : 5), mi) / 1000;
  }
  function embeddedEvents() {
    const ev = (y, mo, d, h, mi, nameZh, ffTitle, stars) => ({ epochSec: etEpoch(y, mo, d, h, mi), nameZh, country: '美', stars: stars || 3, forecast: '', previous: '', actual: '', ffTitle });
    const events = [
      // CPI (BLS schedule, 08:30 ET) + PPI next day + FOMC 2027 (14:00 ET)
      ev(2027, 1, 13, 8, 30, '美國 CPI（12月）', 'CPI m/m'),
      ev(2027, 1, 14, 8, 30, '美國 PPI（12月）', 'PPI m/m', 2),
      ev(2027, 1, 27, 14, 0, 'FOMC 利率決議', 'Federal Funds Rate'),
      ev(2027, 2, 11, 8, 30, '美國 CPI（1月）', 'CPI m/m'),
      ev(2027, 2, 12, 8, 30, '美國 PPI（1月）', 'PPI m/m', 2),
      ev(2027, 3, 11, 8, 30, '美國 CPI（2月）', 'CPI m/m'),
      ev(2027, 3, 12, 8, 30, '美國 PPI（2月）', 'PPI m/m', 2),
      ev(2027, 3, 17, 14, 0, 'FOMC 利率決議', 'Federal Funds Rate'),
      ev(2027, 4, 10, 8, 30, '美國 CPI（3月）', 'CPI m/m'),
      ev(2027, 4, 13, 8, 30, '美國 PPI（3月）', 'PPI m/m', 2),
      ev(2027, 4, 28, 14, 0, 'FOMC 利率決議', 'Federal Funds Rate'),
      ev(2027, 5, 12, 8, 30, '美國 CPI（4月）', 'CPI m/m'),
      ev(2027, 5, 13, 8, 30, '美國 PPI（4月）', 'PPI m/m', 2),
      ev(2027, 6, 10, 8, 30, '美國 CPI（5月）', 'CPI m/m'),
      ev(2027, 6, 11, 8, 30, '美國 PPI（5月）', 'PPI m/m', 2),
      ev(2027, 6, 16, 14, 0, 'FOMC 利率決議', 'Federal Funds Rate'),
      ev(2027, 7, 14, 8, 30, '美國 CPI（6月）', 'CPI m/m'),
      ev(2027, 7, 15, 8, 30, '美國 PPI（6月）', 'PPI m/m', 2),
      ev(2027, 7, 28, 14, 0, 'FOMC 利率決議', 'Federal Funds Rate'),
      ev(2027, 8, 12, 8, 30, '美國 CPI（7月）', 'CPI m/m'),
      ev(2027, 8, 13, 8, 30, '美國 PPI（7月）', 'PPI m/m', 2),
      ev(2027, 9, 11, 8, 30, '美國 CPI（8月）', 'CPI m/m'),
      ev(2027, 9, 14, 8, 30, '美國 PPI（8月）', 'PPI m/m', 2),
      ev(2027, 9, 15, 14, 0, 'FOMC 利率決議', 'Federal Funds Rate'),
      ev(2027, 10, 13, 8, 30, '美國 CPI（9月）', 'CPI m/m'),
      ev(2027, 10, 14, 8, 30, '美國 PPI（9月）', 'PPI m/m', 2),
      ev(2027, 10, 27, 14, 0, 'FOMC 利率決議', 'Federal Funds Rate'),
      ev(2027, 11, 10, 8, 30, '美國 CPI（10月）', 'CPI m/m'),
      ev(2027, 11, 12, 8, 30, '美國 PPI（10月）', 'PPI m/m', 2),
      ev(2027, 12, 8, 14, 0, 'FOMC 利率決議', 'Federal Funds Rate'),
      ev(2027, 12, 10, 8, 30, '美國 CPI（11月）', 'CPI m/m'),
      ev(2027, 12, 11, 8, 30, '美國 PPI（11月）', 'PPI m/m', 2)
    ];
    // NFP: first Friday of the month, 08:30 ET (BLS convention; labeled as estimate).
    const today = todayIso();
    const p = today.split('-').map(Number);
    for (let k = 0; k < 3; k++) {
      const y = p[0], mo = p[1] + k;
      const yy = y + Math.floor((mo - 1) / 12), mm = ((mo - 1) % 12) + 1;
      let day = 1;
      while (new Date(Date.UTC(yy, mm - 1, day)).getUTCDay() !== 5) day++;
      const epoch = etEpoch(yy, mm, day, 8, 30);
      if (epoch > nowSec() - 86400) {
        events.push({ epochSec: epoch, nameZh: '美國非農就業報告（依 BLS 慣例預估日期）', country: '美', stars: 3, forecast: '', previous: '', actual: '', ffTitle: 'Non-Farm Employment Change' });
      }
    }
    return events;
  }
  // BLS public API (CORS *): CPI/core CPI MoM + payroll change + unemployment.
  async function fetchBlsSeries(seriesId) {
    const y = +todayIso().slice(0, 4);
    const url = 'https://api.bls.gov/publicAPI/v2/timeseries/data/' + seriesId +
      '?startyear=' + (y - 1) + '&endyear=' + y;
    const json = await fetchJson(url, { timeoutMs: 10000 });
    const s = json && json.Results && json.Results.series && json.Results.series[0];
    const rows = (s && s.data ? s.data : []).filter(r => /^M\d\d$/.test(r.period))
      .map(r => ({ ym: r.year + '-' + r.period.slice(1), value: num(r.value) }))
      .filter(r => r.value != null)
      .sort((a, b) => a.ym < b.ym ? -1 : 1);
    return rows;
  }
  async function applyBlsActuals(events) {
    const now = nowSec();
    const need = events.filter(e => e.epochSec < now && !e.actual &&
      ['CPI m/m', 'Core CPI m/m', 'Non-Farm Employment Change', 'Unemployment Rate'].includes(e.ffTitle));
    if (!need.length) return events;
    const series = {};
    try { series.cpi = await fetchBlsSeries('CUSR0000SA0'); } catch (e) { series.cpi = []; }
    try { series.pay = await fetchBlsSeries('PAYEMS'); } catch (e) { series.pay = []; }
    try { series.unr = await fetchBlsSeries('LNS14000000'); } catch (e) { series.unr = []; }
    const mom = rows => rows.length >= 2 ? (rows[rows.length - 1].value / rows[rows.length - 2].value - 1) * 100 : null;
    const fmtPct = v => (v >= 0 ? '+' : '') + v.toFixed(1) + '%';
    for (const e of need) {
      // Expected data month = month before the release (CPI/NFP report prior month).
      const rel = new Date(e.epochSec * 1000);
      const expYm = (() => { const d = new Date(Date.UTC(rel.getUTCFullYear(), rel.getUTCMonth() - 1, 1)); return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0'); })();
      const pick = rows => rows.length && rows[rows.length - 1].ym >= expYm;
      if (e.ffTitle === 'CPI m/m' && pick(series.cpi)) {
        const v = mom(series.cpi);
        if (v != null) { e.actual = fmtPct(v); e.actualSource = 'BLS'; e.actualAt = now; }
      } else if (e.ffTitle === 'Non-Farm Employment Change' && pick(series.pay)) {
        const rows = series.pay;
        const chg = rows[rows.length - 1].value - rows[rows.length - 2].value;
        e.actual = (chg >= 0 ? '+' : '') + Math.round(chg) + 'K'; e.actualSource = 'BLS'; e.actualAt = now;
      } else if (e.ffTitle === 'Unemployment Rate' && pick(series.unr)) {
        e.actual = series.unr[series.unr.length - 1].value.toFixed(1) + '%'; e.actualSource = 'BLS'; e.actualAt = now;
      }
    }
    return events;
  }
  async function fetchCalendar(force) {
    const cached = LS.get('calendar_cache_v1', null);
    if (!force && cached && cached.savedDate === todayIso() && cached.events) {
      // Past releases without actuals must not wait for tomorrow's cache:
      const staleActual = cached.events.some(e => e.epochSec < nowSec() - 120 && !e.actual && e.ffTitle);
      if (!staleActual) return { events: cached.events, ffOk: cached.ffOk, checkedAt: cached.checkedAt || null };
    }
    let ff = [];
    try { ff = ff.concat(parseForexFactory(await fetchJson('https://nfs.faireconomy.media/ff_calendar_thisweek.json', { timeoutMs: 8000 }))); } catch (e) {}
    try { ff = ff.concat(parseForexFactory(await fetchJson('https://nfs.faireconomy.media/ff_calendar_nextweek.json', { timeoutMs: 8000 }))); } catch (e) {}
    const embedded = embeddedEvents();
    const usedFf = new Set();
    const result = [];
    for (const e of embedded) {
      const matchIdx = ff.findIndex((f, i) => !usedFf.has(i) && f.ffTitle === e.ffTitle &&
        Math.abs(f.epochSec - e.epochSec) < 86400 * 3);
      if (matchIdx >= 0) {
        usedFf.add(matchIdx);
        const f = ff[matchIdx];
        result.push(Object.assign({}, e, { epochSec: f.epochSec, nameZh: e.nameZh.replace('（依 BLS 慣例預估日期）', ''),
          forecast: e.forecast || f.forecast, previous: e.previous || f.previous, actual: f.actual || e.actual }));
      } else result.push(e);
    }
    ff.forEach((f, i) => { if (!usedFf.has(i)) result.push(f); });
    const cutoff = nowSec() - 86400 * 2;
    const events = result.filter(e => e.epochSec >= cutoff).sort((a, b) => a.epochSec - b.epochSec);
    await applyBlsActuals(events);
    const checkedAt = nowSec();
    LS.set('calendar_cache_v1', { savedDate: todayIso(), events, ffOk: ff.length > 0, checkedAt });
    return { events, ffOk: ff.length > 0, checkedAt };
  }

  // ---------- valuation ----------
  function parseBwibbuD(json) {
    const root = typeof json === 'string' ? JSON.parse(json) : json;
    if (!root || String(root.stat || '').toUpperCase() !== 'OK') return null;
    const fields = root.fields || [];
    const iCode = fields.findIndex(f => String(f).includes('代號'));
    const iYield = fields.findIndex(f => String(f).includes('殖利率'));
    const iPe = fields.findIndex(f => String(f).includes('本益比'));
    const iPb = fields.findIndex(f => String(f).includes('淨值比'));
    if (iCode < 0) return null;
    const map = {};
    for (const r of (root.data || [])) {
      const code = String(r[iCode] || '').trim();
      if (!code) continue;
      map[code] = { pe: iPe >= 0 ? num(r[iPe]) : null, yieldPct: iYield >= 0 ? num(r[iYield]) : null, pb: iPb >= 0 ? num(r[iPb]) : null };
    }
    return { date: rocToIso(root.date), map };
  }
  async function fetchValuation(code, ex) {
    if (ex === 'otc') {
      try {
        const rows = await finmind('TaiwanStockPER', code, addDaysIso(todayIso(), -10), todayIso());
        if (rows.length) {
          const last = rows[rows.length - 1];
          return { pe: num(last.PER), yieldPct: num(last.dividend_yield), pb: num(last.PBR), date: rocToIso(last.date) };
        }
      } catch (e) { /* unavailable */ }
      return null;
    }
    const cached = LS.get('bwibbu', null);
    if (cached && cached.savedDate === todayIso() && cached.data) {
      const v = cached.data.map[code];
      return v ? Object.assign({ date: cached.data.date }, v) : null;
    }
    let d = todayIso();
    for (let i = 0; i < 8; i++) {
      try {
        const data = parseBwibbuD(await fetchJson('https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_d?date=' + ymdOf(d) + '&response=json'));
        if (data && Object.keys(data.map).length) {
          LS.set('bwibbu', { savedDate: todayIso(), data });
          const v = data.map[code];
          return v ? Object.assign({ date: data.date }, v) : null;
        }
      } catch (e) { /* probe */ }
      d = addDaysIso(d, -1);
    }
    return null;
  }

  // ---------- detail header chips data （可當沖/主力/獲利成長） ----------
  async function fetchDayTradeEligible(code, ex) {
    // Returns {eligible, suspended} or null when unknown (never guessed).
    if (ex === 'otc') {
      try {
        const start = addDaysIso(todayIso(), -14);
        const rows = await finmind('TaiwanStockDayTrading', code, start);
        if (rows && rows.length) return { eligible: true, suspended: false, source: 'FinMind' };
        return null;
      } catch (e) { return null; }
    }
    const cached = LS.get('daytrade_set', null);
    const expected = expectedLastBarDate();
    let set = null;
    if (cached && cached.date >= expected && cached.map) set = cached.map;
    if (!set) {
      let d = todayIso();
      for (let i = 0; i < 8 && !set; i++) {
        try {
          const json = await fetchJson('https://www.twse.com.tw/exchangeReport/TWTB4U?response=json&date=' + ymdOf(d), { timeoutMs: 15000 });
          const root = typeof json === 'string' ? JSON.parse(json) : json;
          for (const t of (root.tables || [])) {
            const fields = t.fields || [];
            const iCode = fields.findIndex(f => String(f).includes('代號'));
            if (iCode < 0) continue;
            const iSusp = fields.findIndex(f => String(f).includes('暫停') || String(f).includes('Suspension'));
            const map = {};
            for (const r of (t.data || [])) {
              const c = String(r[iCode] || '').trim();
              if (c) map[c] = iSusp >= 0 ? String(r[iSusp] || '').trim().toUpperCase() === 'Y' : false;
            }
            if (Object.keys(map).length > 100) { set = map; LS.set('daytrade_set', { date: d, map }); }
          }
        } catch (e) { /* probe earlier day */ }
        d = addDaysIso(d, -1);
      }
    }
    if (!set) return null;
    if (!(code in set)) return { eligible: false, suspended: false, source: '證交所 TWTB4U' };
    return { eligible: true, suspended: !!set[code], source: '證交所 TWTB4U' };
  }
  async function fetchMainForce(code, ex) {
    // Cnyes daily10mainForce （主力券商前十大， broker-level). ACAO:* verified.
    const prefix = ex === 'otc' ? 'OTC' : 'TSE';
    const json = await fetchJson('https://marketinfo.api.cnyes.com/mi/api/v1/chipsObserve/daily10mainForce/' + prefix + ':' + code + ':STOCK', { timeoutMs: 12000 });
    const data = json && json.data;
    if (!data) return null;
    const side = key => (data[key] || []).map(o => ({
      broker: String(o.name || o.brokerName || ''), buyLots: longNum(o.buyVolume), sellLots: longNum(o.sellVolume),
      netLots: longNum(o.netBuySellVol ?? (longNum(o.buyVolume) - longNum(o.sellVolume)))
    })).filter(x => x.broker);
    const buys = side('netBuyTop'), sells = side('netSellTop');
    if (!buys.length && !sells.length) return null;
    return { date: rocToIso(data.date || ''), buys, sells, source: '鉅亨主力券商' };
  }
  async function fetchEpsYoy(code) {
    // FinMind EPS: cumulative YTD vs same quarters last year (APK basis).
    const year = +todayIso().slice(0, 4);
    const rows = await finmind('TaiwanStockFinancialStatements', code, (year - 2) + '-01-01');
    const eps = (rows || []).filter(r => String(r.type || '').toUpperCase() === 'EPS' || String(r.origin_name || '').includes('每股盈餘'))
      .map(r => ({ date: rocToIso(r.date), value: num(r.value) })).filter(r => r.date && r.value != null)
      .sort((a, b) => a.date < b.date ? -1 : 1);
    if (eps.length < 5) return null;
    const latest = eps[eps.length - 1];
    const ly = +latest.date.slice(0, 4), lm = latest.date.slice(5, 7);
    const cumCurrent = eps.filter(r => r.date.slice(0, 4) === String(ly) && r.date.slice(5, 7) <= lm).reduce((s, r) => s + r.value, 0);
    const cumPrior = eps.filter(r => r.date.slice(0, 4) === String(ly - 1) && r.date.slice(5, 7) <= lm).reduce((s, r) => s + r.value, 0);
    if (!cumPrior) return null;
    const q = Math.ceil(+lm / 3);
    return { period: ly + 'Q' + q, cumCurrent, cumPrior, yoyPct: (cumCurrent - cumPrior) / Math.abs(cumPrior) * 100 };
  }

  // ---------- trading calendar helpers ----------
  function tradingDatesFromBars(bars, count, uptoIso) {
    return bars.filter(b => !uptoIso || b.date <= uptoIso).slice(-count).map(b => b.date);
  }

  global.TwData = {
    LS, num, longNum, rocToIso, todayIso, nowSec, addDaysIso, ymdOf, dowMon1,
    fetchText, fetchJson, finmindUsable: () => finmindUsable,
    fetchQuotes, fetchCnyesQuotes, quoteChangePct, intradayAvgPrice, turnoverKey,
    fetchNameIndex, fetchTurnoverPool, fetchDayGainers, loadSectors, sectorUniverse, loadIndustryMap,
    fetchBars, cachedBars, fetchBarsScreen, barsCoverBasis, fetchIndexBars, cachedIndexBars, snapshotIndexBars, mergeBars, expectedLastBarDate, expectedInstiDate,
    fetchMinutes, fetchTwMinutes, fetchTaiexMinutes, fetchOtcMinutes, fetchTxfMinutes, fetchTxfQuote, fetchOtcIndexBars,
    fetchInstiSeries, cachedInstiSeries, prefetchInstiForPool, fetchLatestInstiDay, fetchLatestTrust, fetchLatestBfi82u,
    fetchMarginSnapshot, fetchMarginStockFinmind, fetchLatestSbl, fetchBreadth,
    fetchFuturesLatest,
    fetchHolderChanges, computeBigHolderRankings, loadTdccSnapshot,
    holderSeries(code) {
      const snaps = LS.get('holder_snaps', {});
      return Object.keys(snaps).sort()
        .filter(w => snaps[w][code])
        .map(w => ({ date: rocToIso(w), pct: snaps[w][code][0] }))
        .filter(x => x.date);
    },
    fetchUsQuote, fetchUsBars,
    fetchCalendar, fetchValuation, tradingDatesFromBars,
    fetchDayTradeEligible, fetchMainForce, fetchEpsYoy, fetchBfiSeries, fetchMarginSeries
  };
})(window);

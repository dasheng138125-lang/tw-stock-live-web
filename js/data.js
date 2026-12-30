// Data layer for 台股即時看盤 web. Endpoint/CORS strategy verified 2026-12-19
// with real Origin headers (see tests/TEST-REPORT.md):
//  CORS:* (browser-usable): Cnyes ws.api (quotes/minutes/TXF/US), www.twse.com.tw
//    rwd tables (STOCK_DAY/T86/TWT44U/BFI82U/MI_MARGN/TWT93U/MI_INDEX/FMTQIK/
//    MI_5MINS_HIST/BWIBBU_d), TDCC OpenAPI.
//  No ACAO (browser-blocked): MIS, TWSE OpenAPI, TPEx, Yahoo, Nasdaq,
//    news sites/RSS, ForexFactory. Blocked paths are not attempted at
//    all (2026-12-21 slimming); the app degrades honestly (Cnyes quotes,
//    FinMind fallbacks, embedded snapshots, clear labels) — never
//    fabricated data.
(function (global) {
  'use strict';
  const TT = global.TaipeiTime;

  // Scan pool size: previous trading day's combined listed+OTC turnover
  // Top150 (user 2026-12-29 縮減前150; was Top200 2026-12-21 12:42 掃描池擴大到前200; supersedes Top100).
  // 卡位提醒 / penguin candidates / 大戶 scope / 每日精選 all draw from
  // this pool. Single source of truth — app.js reads D.POOL_SIZE.
  const POOL_SIZE = 150;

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
  // Display session (user 2026-12-24 00:05): after midnight the page
  // still shows the PREVIOUS trading day until 09:00 Taipei — gap
  // ranking went empty at 00:05 because feed.date (12/23) !== today
  // (12/24). Session date flips to today only at 09:00 on a weekday;
  // weekends keep Friday. Holidays: feed date may lag displaySession
  // by more than a day, handled by feedSessionState's window.
  function displaySessionIso(epochSec) {
    const p = TT.taipeiParts(epochSec);
    let iso = TT.taipeiDateIso(epochSec);
    if (p.dow >= 6 || p.h * 60 + p.mi < 9 * 60) {
      do { iso = addDaysIso(iso, -1); } while (dowMon1(iso) >= 6);
    }
    return iso;
  }
  // 'today' = feed is today's session; 'prev' = previous trading day's
  // final feed. General rule (user 2026-12-25): if today has no data
  // yet (holiday, pre-open, scanner not started), keep showing the
  // previous trading day cache labeled 前一交易日 — all rankings —
  // instead of empty lists. Display-only: feedFresh (live/notifications)
  // still requires today's date. 'stale' = future or too old.
  function feedSessionState(feedDate, epochSec) {
    if (!feedDate) return 'stale';
    const today = TT.taipeiDateIso(epochSec);
    if (feedDate === today) return 'today';
    if (feedDate > today) return 'stale';
    const diffDays = Math.round((Date.parse(today) - Date.parse(feedDate)) / 86400000);
    return diffDays <= 7 ? 'prev' : 'stale';
  }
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
          const keys = Object.keys(localStorage).filter(k => k.startsWith('twweb_bars_') || k.startsWith('twweb_usbars_') || k.startsWith('twweb_minutes_v2_'));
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
    // Batches of <=40 symbols, paced, so the Top200 pool refresh stays
    // gentle on the quote source (tiered fetching).
    for (let i = 0; i < symbols.length; i += 40) {
      const chunk = symbols.slice(i, i + 40);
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
      if (i + 40 < symbols.length) await sleep(250);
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
      const json = await fetchJson('data/sector_map.json?v=42');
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
      const json = await fetchJson('data/industry_map.json?v=42');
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

  /** Trade-value coverage of a name-index entry list. A real MI_INDEX
   *  day carries tradeValue>0 on ~99% of listed rows (measured
   *  1394/1405 on 2026-12-21); the sector-map fallback carries 0 on
   *  every row. Coverage is what separates the two. */
  function nameIndexCoverage(entries) {
    let listed = 0, withValue = 0;
    for (const e of entries || []) {
      if (e.ex === 'tse') listed++;
      if (e.tradeValue > 0) withValue++;
    }
    return { total: (entries || []).length, listed, withValue };
  }
  /** A name index is usable for pool building only with meaningful
   *  trade-value coverage: >=100 entries with tradeValue>0 AND at
   *  least half of the listed entries carrying a value. The old
   *  date+count>500 check accepted the all-zero sector fallback and
   *  poisoned the pool for the whole day (2026-12-21 first-visit
   *  bug: the SW controllerchange reload aborted MI_INDEX, the
   *  fallback was cached as today's index, listed candidates = 0,
   *  pool = 120 OTC-only, never self-healing). */
  function nameIndexAcceptable(entries) {
    if (!entries || entries.length <= 500) return false;
    const c = nameIndexCoverage(entries);
    return c.withValue >= 100 && c.withValue >= c.listed * 0.5;
  }

  /** Name index: MI_INDEX listed table (incl. ETFs) + embedded sector map (OTC names).
   *  Only a real MI_INDEX result with trade-value coverage is cached;
   *  the sector fallback is returned for names but never persisted.
   *  A cached index without coverage (poisoned by older builds) is
   *  discarded and refetched. opts.force bypasses cache + in-flight. */
  let nameIndexInFlight = null;
  async function fetchNameIndex(opts) {
    opts = opts || {};
    if (!opts.force) {
      const cached = LS.get('nameindex', null);
      if (cached && cached.date === todayIso() && cached.entries) {
        if (nameIndexAcceptable(cached.entries)) return cached.entries;
        LS.remove('nameindex'); // heal poisoned cache, then refetch
      }
      if (nameIndexInFlight) return nameIndexInFlight;
    }
    const run = (async () => {
      const byCode = {};
      let miOk = false;
      try {
        const listed = parseMiIndexStocks(await fetchJson('https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?response=json&type=ALLBUT0999', { timeoutMs: 20000 }));
        for (const e of listed) byCode[e.code] = e;
        miOk = listed.length > 500;
      } catch (e) { /* sector fallback below: names only, never cached */ }
      const universe = await sectorUniverse();
      for (const [code, u] of Object.entries(universe)) {
        if (!byCode[code]) byCode[code] = { code, name: u.name, ex: u.ex, close: null, tradeValue: 0, date: null };
        else if (!byCode[code].name) byCode[code].name = u.name;
      }
      const entries = Object.values(byCode);
      if (miOk && nameIndexAcceptable(entries)) LS.set('nameindex', { date: todayIso(), entries });
      return entries;
    })();
    nameIndexInFlight = run;
    const clear = () => { if (nameIndexInFlight === run) nameIndexInFlight = null; };
    run.then(clear, clear);
    return run;
  }

  /** Pure pool selection: merge listed + OTC candidates, dedupe by code,
   * rank by previous-day turnover, take the top `size`. Exported for tests. */
  // Ranking display order (user 2026-12-21: 成交值｜分數｜漲幅 toggle).
  // Pool membership is always turnover-Top150; the mode only reorders.
  // scoreOf/pctOf return numbers or null; nulls sink to the bottom in
  // their original turnover order (stable), never a fake value.
  function sortRanking(rows, mode, scoreOf, pctOf) {
    const list = (rows || []).slice();
    if (mode !== 'score' && mode !== 'change') return list;
    const keyOf = mode === 'score' ? scoreOf : pctOf;
    return list
      .map((r, i) => ({ r, i, k: keyOf ? keyOf(r.code) : null }))
      .sort((a, b) => {
        if (a.k == null && b.k == null) return a.i - b.i;
        if (a.k == null) return 1;
        if (b.k == null) return -1;
        return (b.k - a.k) || (a.i - b.i);
      })
      .map(x => x.r);
  }

  // 開口排行 (user 2026-12-23): gap% = (四分MA5−VWAP)/VWAP from the
  // last completed 5-min bar. Ranked ASCENDING by |gap| — a huge gap
  // already ran and can't be bought; the point is finding gaps just
  // opening. |gap| < 0.2% is not-yet-opening noise, excluded.
  const GAP_RANK_MIN_PCT = 0.2;
  const GAP_SWEET_MIN_PCT = 0.4;
  const GAP_SWEET_MAX_PCT = 1.5;
  // 開口多量能門檻 (user 2026-12-24): a long gap on shrinking volume
  // rarely follows through — projected volume below 0.7× yesterday
  // （量縮逾30%) is not recommended and leaves the 開口多 list.
  const GAP_LONG_MIN_VOLUME_RATIO = 0.7;
  // 開口多排除金融股 (user 2026-12-24 16:17 「多方開口刪除金融股」):
  // official 產業別 金融保險 leaves 開口多; 開口空 unchanged.
  const GAP_LONG_EXCLUDED_INDUSTRY = '金融保險';
  // 開口多排除 ETF (user 2026-12-28 「開口多會排除ETF」): 00xxxx codes
  // leave 開口多 (00632R 元大台 entered this morning); 開口空 unchanged.
  // Same ETF test as IntradaySignals.isEtfCode / LINE heavy gate.
  // 開口多 both-lines-rising (user 2026-12-28): 4-min MA above VWAP
  // AND both MA and VWAP rising vs 3 bars ago (~12 min; early session
  // nearest comparable bar). Mirrors IntradaySignals.gapLinesRising —
  // ranking/留單 and heavy/LINE/penguin must agree （一股一真相）.
  const GAP_SLOPE_LOOKBACK = 3;
  function gapSlopeRisingOfBars(bars5, nowSec) {
    if (!Array.isArray(bars5)) return false;
    for (let i = bars5.length - 1; i >= 0; i--) {
      const b = bars5[i];
      if (!b || b.ma5 == null || !(b.vwap > 0)) continue;
      if (nowSec != null && b.endEpoch != null && b.endEpoch > nowSec) continue;
      for (let k = GAP_SLOPE_LOOKBACK; k >= 1; k--) {
        const r = bars5[i - k];
        if (r && r.ma5 != null && r.vwap > 0) return b.ma5 > r.ma5 && b.vwap > r.vwap;
      }
      return false;
    }
    return false;
  }
  function gapPctOfBars(bars5, nowSec) {
    if (!Array.isArray(bars5)) return null;
    for (let i = bars5.length - 1; i >= 0; i--) {
      const b = bars5[i];
      if (!b || b.ma5 == null || !(b.vwap > 0)) continue;
      if (nowSec != null && b.endEpoch != null && b.endEpoch > nowSec) continue;
      return (b.ma5 / b.vwap - 1) * 100;
    }
    return null;
  }
  // Feed slimming (2026-12-23 optimization): server publishes bars5 as
  // compact arrays [close, vwap, ma5, endEpoch, vol] and drops each
  // signal's desc (exactly IntradaySignals.describe output, recomputed
  // here). Normalize back to the object shape every consumer already
  // reads, so downstream code is unchanged. Old object-format feeds
  // pass through untouched (backward compatible both ways).
  function normalizeFeed(f) {
    if (!f || !f.signalsByCode) return f;
    for (const code of Object.keys(f.signalsByCode)) {
      const e = f.signalsByCode[code];
      if (!e) continue;
      if (Array.isArray(e.bars5) && e.bars5.length && Array.isArray(e.bars5[0])) {
        e.bars5 = e.bars5.map(b => ({ close: b[0], vwap: b[1], ma5: b[2], endEpoch: b[3], vol: b[4] }));
      }
      if (Array.isArray(e.signals)) {
        for (const s of e.signals) {
          if (s && s.desc == null) {
            s.desc = (typeof IntradaySignals !== 'undefined' && IntradaySignals.describe)
              ? IntradaySignals.describe(s, false, s.time || '')
              : ((s.time || '') + ' ' + (s.buy ? '買點' : '賣點') + '・' + (s.type || '') + '・價 ' + s.price + '・' + (s.reason || ''));
          }
        }
      }
    }
    return f;
  }
  function gapRankings(rows, gapOf, volumeRatioOf, industryOf, slopeOf, minVolumeOf) {
    const long = [], short = [];
    let excludedLongVolume = 0, excludedLongFinancial = 0, excludedLongSlope = 0, excludedLongEtf = 0;
    (rows || []).forEach((r, i) => {
      const g = gapOf ? gapOf(r.code) : null;
      if (g == null || !isFinite(g) || Math.abs(g) < GAP_RANK_MIN_PCT) return;
      if (g > 0) {
        if (/^00/.test(String(r.code || ''))) { excludedLongEtf++; return; }
        if (industryOf && industryOf(r.code) === GAP_LONG_EXCLUDED_INDUSTRY) {
          excludedLongFinancial++;
          return;
        }
        const volumeRatio = volumeRatioOf ? volumeRatioOf(r.code) : null;
        // Unknown volume stays listed (never exclude on missing data);
        // known projected volume <0.7× yesterday is 量縮逾30%.
        const minVol = minVolumeOf ? minVolumeOf(r.code) : GAP_LONG_MIN_VOLUME_RATIO;
        if (volumeRatio != null && isFinite(volumeRatio) &&
            volumeRatio < minVol) {
          excludedLongVolume++;
          return;
        }
        // 兩線都往上才算開口多 (2026-12-28); slopeOf omitted = legacy
        // callers/tests ungated, app always passes feedGapSlopeOf.
        if (slopeOf && !slopeOf(r.code)) { excludedLongSlope++; return; }
        long.push({ r, i, gap: g, volumeRatio });
      } else {
        short.push({ r, i, gap: g });
      }
    });
    const asc = (a, b) => (Math.abs(a.gap) - Math.abs(b.gap)) || (a.i - b.i);
    long.sort(asc); short.sort(asc);
    return { long, short, excludedLongVolume, excludedLongFinancial, excludedLongSlope, excludedLongEtf };
  }

  function buildTurnoverPool(listed, otc, size) {
    const seen = new Set();
    return [...(listed || []), ...(otc || [])]
      .filter(x => x && x.prevValue > 0)
      .sort((a, b) => b.prevValue - a.prevValue)
      .filter(x => { if (seen.has(x.code)) return false; seen.add(x.code); return true; })
      .slice(0, size || POOL_SIZE);
  }

  /** Turnover pool: previous trading day's combined listed+OTC Top150 by
   * turnover (POOL_SIZE; user 2026-12-21 掃描池擴大到前200). Listed values
   * come from MI_INDEX (last completed day); OTC values from a Cnyes
   * turnover scan. Cached per basis
   * date; the cache records its pool size so a pre-expansion Top100 cache
   * is never accepted as a Top150 pool. */
  async function fetchTurnoverPool(onProgress) {
    const listedOf = entries => entries.filter(e => e.ex === 'tse' && e.tradeValue > 0)
      .sort((a, b) => b.tradeValue - a.tradeValue).slice(0, POOL_SIZE + 20)
      .map(e => ({ code: e.code, name: e.name, ex: 'tse', prevValue: e.tradeValue }));
    let entries = await fetchNameIndex();
    let listed = listedOf(entries);
    if (!listed.length) {
      // No listed candidates: the name index carries no trade values
      // (MI_INDEX failed or was aborted, e.g. by the first-visit SW
      // reload). Retry MI_INDEX once before degrading to OTC-only.
      entries = await fetchNameIndex({ force: true });
      listed = listedOf(entries);
    }
    const basisDate = (entries.find(e => e.date) || {}).date || expectedLastBarDate();
    const cached = LS.get('pool', null);
    if (cached && cached.date === basisDate && cached.size === POOL_SIZE &&
        cached.pool && cached.pool.length >= 150 &&
        cached.pool.some(p => p.ex === 'tse')) return cached.pool;
    // OTC previous-day turnover via the Cnyes scan directly. The
    // FinMind bulk TaiwanStockPrice call (no data_id) deterministically
    // returns HTTP 400, so it is no longer attempted (2026-12-21).
    let otcRanked = [];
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
        .sort((a, b) => b.prevValue - a.prevValue).slice(0, 120);
    } catch (e) { /* listed-only pool */ }
    const pool = buildTurnoverPool(listed, otcRanked, POOL_SIZE);
    // Never cache a pool with no listed entries: it would pin the
    // OTC-only degradation for the rest of the basis day.
    if (pool.length >= 100 && pool.some(p => p.ex === 'tse')) LS.set('pool', { date: basisDate, size: POOL_SIZE, pool });
    return pool;
  }

  // Day-trade screen universe removed 2026-12-21 with the day-trade picks card.
  // ---------- FinMind (fallback for OTC bars/chips, US bars, news) ----------
  let finmindUsable = null;
  let finmindFailures = 0;
  async function finmind(dataset, dataId, startDate, endDate) {
    if (finmindUsable === false) throw new Error('FinMind unavailable');
    let url = 'https://api.finmindtrade.com/api/v4/data?dataset=' + dataset + '&data_id=' + encodeURIComponent(dataId) + '&start_date=' + startDate;
    if (endDate) url += '&end_date=' + endDate;
    try {
      const json = await fetchJson(url, { timeoutMs: 10000 });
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
  // FinMind field names differ per dataset: TaiwanStockPrice uses
  // close/open/max/min/Trading_Volume, USStockPrice uses capitalized
  // Close/Open/High/Low/Volume (verified live 2026-12-21). Reading
  // only the Taiwan schema dropped every US row, so US bars never
  // cached and US scores never rendered. Map case-insensitively:
  // exact keys first, then a lowercased-key fallback (Adj_Close must
  // never satisfy 'close' — it lowercases to 'adj_close', distinct).
  function finmindField(r, keys) {
    for (const k of keys) if (r[k] != null) return r[k];
    const lower = {};
    for (const k of Object.keys(r)) lower[k.toLowerCase()] = r[k];
    for (const k of keys) { const v = lower[k.toLowerCase()]; if (v != null) return v; }
    return undefined;
  }
  function parseFinmindBars(rows) {
    const out = [];
    for (const r of rows || []) {
      const date = rocToIso(finmindField(r, ['date']));
      const close = num(finmindField(r, ['close']));
      if (!date || close == null) continue;
      out.push({ date, open: num(finmindField(r, ['open'])) ?? close,
        high: num(finmindField(r, ['max', 'high'])) ?? close,
        low: num(finmindField(r, ['min', 'low'])) ?? close,
        close, volumeShares: longNum(finmindField(r, ['Trading_Volume', 'volume'])), isLive: false });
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
  // TPEx direct reads are CORS-blocked (no ACAO, verified 2026-12-21):
  // OTC bars come from the build-time snapshot + FinMind gap-fill only,
  // never a doomed direct probe.
  async function fetchMonthBars(code, ex, monthIso) {
    const url = 'https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=' + ymdOf(monthIso) + '&stockNo=' + code + '&response=json';
    return parseTwseStockDay(await fetchJson(url, { timeoutMs: 6000 }));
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
  let otcSnapIndexInFlight = null; // concurrent score workers share one fetch (was 12x cold)
  async function loadOtcSnapIndex() {
    if (otcSnapIndex) return otcSnapIndex;
    if (otcSnapIndexInFlight) return otcSnapIndexInFlight;
    otcSnapIndexInFlight = (async () => {
      try {
        const j = await fetchJson('data/otc-bars/index.json');
        if (j && Array.isArray(j.dates) && j.dates.length) {
          otcSnapIndex = { generatedAt: j.generatedAt || '', dates: j.dates, codes: new Set(j.codes || []) };
        }
      } catch (e) { /* snapshot unavailable; FinMind path below */ }
      return otcSnapIndex;
    })();
    try { return await otcSnapIndexInFlight; }
    finally { otcSnapIndexInFlight = null; }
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
  async function fetchBars(code, ex, opts) {
    opts = opts || {};
    const cacheKey = 'bars_' + code.toLowerCase();
    let cached = await IDB.get(cacheKey);
    if (!cached) cached = LS.get(cacheKey, null);
    const today = todayIso();
    const minCached = (opts.monthsBack || 6) >= 13 ? 200 : 60;
    const lastBarDate = cached && cached.bars && cached.bars.length ? cached.bars[cached.bars.length - 1].date : null;
    // Cache-first: serve without network when the cached bars already
    // reach the last trading day whose bar should exist. The old
    // "savedDate === today" shortcut froze post-close charts on
    // yesterday's bar all evening (2026-12-21 bug): bars cached
    // intraday kept serving after TWSE published today's bar. When
    // the expected bar is still missing (official not published yet,
    // or a holiday), throttle refetches to one per 30 minutes.
    if (cached && cached.bars && cached.bars.length >= minCached &&
      ((lastBarDate && lastBarDate >= expectedLastBarDate()) ||
        (cached.fetchedAtSec && nowSec() - cached.fetchedAtSec < 1800))) return cached.bars;
    // Overall deadline (2026-12-25 高力 detail stuck 載入中): TWSE
    // STOCK_DAY is fetched month by month; when 證交所 hangs or
    // rate-limits, 13 months x 12s + sequential retries stalled the
    // detail page for minutes. Now: usable cache (>=60 bars) serves
    // after a 5s grace period while the refresh continues in the
    // background and updates the cache for next time; with no cache
    // the fetch is capped at 20s and returns partial bars (>=20)
    // instead of loading forever. Fallback bars carry
    // _staleFallback so the UI labels them 快取.
    const cachedBars = cached && cached.bars && cached.bars.length >= 60 ? cached.bars : null;
    let partialBars = cachedBars || [];
    const network = (async () => {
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
      // No TPEx direct fallback: the endpoint sends no CORS headers, so
      // a probe would only burn a doomed request per session. Snapshot
      // + FinMind gap-fill above are the OTC bar sources.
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
        const soFar = mergeBars(wanted.map(m => have.get(m) || []));
        if (soFar.length > partialBars.length) partialBars = soFar;
        if (opts.onProgress) opts.onProgress(Math.min(i + 6, missing.length), missing.length);
        if (i + 6 < missing.length) await sleep(120);
      }
      // One retry pass for months that came back empty (transient TWSE
      // failures must not silently shift indicators/scores).
      // Retry in parallel, recent months first, capped: a sequential
      // retry of every missing month was the multi-minute stall.
      const stillMissing = missing.filter(m => !have.has(m)).slice(0, 6);
      await Promise.all(stillMissing.map(async m => {
        try {
          const r = await fetchMonthBars(code, ex, m);
          if (r.length) have.set(m, r);
        } catch (e) { /* keep gap; FinMind fallback below if too short */ }
      }));
      bars = mergeBars(wanted.map(m => have.get(m) || []));
      if (bars.length < 60) {
        try {
          const fm = parseFinmindBars(await finmind('TaiwanStockPrice', code, addDaysIso(today, -400), today));
          if (fm.length > bars.length) bars = mergeBars([bars, fm]);
        } catch (e) { /* keep official */ }
      }
    }
    if (bars.length) { await IDB.set(cacheKey, { savedDate: today, fetchedAtSec: nowSec(), bars }); LS.remove(cacheKey); }
    else if (cached && cached.bars) bars = cached.bars;
    return bars;
    })();
    const deadlineMs = opts.deadlineMs || (cachedBars ? 5000 : 20000);
    const timed = await Promise.race([network.then(b => ({ bars: b })),
      new Promise(res => setTimeout(() => res(null), deadlineMs))]);
    if (timed) return timed.bars;
    const fb = cachedBars || (partialBars.length >= 20 ? partialBars : []);
    if (fb.length) { fb._staleFallback = true; fb._fallbackDate = fb[fb.length - 1].date; }
    return fb;
  }

  /** Cache-only daily bars (IDB/LS, no network): the mini daily chart
   *  paints from these instantly; null when nothing is cached yet. */
  async function cachedBars(code) {
    const cacheKey = 'bars_' + String(code).toLowerCase();
    let cached = await IDB.get(cacheKey);
    if (!cached) cached = LS.get(cacheKey, null);
    return cached && cached.bars && cached.bars.length ? cached.bars : null;
  }


  /** Yesterday's total lots only (量增% denominator): cached bars first,
   *  else ONE month request (TSE STOCK_DAY) / OTC snapshot — never the
   *  13-month fetchBars, which cost up to 13 requests per ranking row
   *  and could clobber the long bars cache (2026-12-23 23:07). */
  async function fetchPrevDayVolumeLots(code, ex, beforeIso) {
    const pick = bars => {
      const y = bars ? [...bars].reverse().find(b => b.date < beforeIso && b.volumeShares > 0) : null;
      return y ? y.volumeShares / 1000 : null;
    };
    const cached = pick(await cachedBars(code));
    if (cached) return cached;
    try {
      if (ex === 'otc') {
        const snap = pick(await otcSnapshotBars(code));
        if (snap) return snap;
        const fm = parseFinmindBars(await finmind('TaiwanStockPrice', code, addDaysIso(beforeIso, -15), beforeIso));
        return pick(fm);
      }
      const cur = monthStartIso(beforeIso);
      return pick(await fetchMonthBars(code, ex, cur)) ||
        pick(await fetchMonthBars(code, ex, addMonthsIso(cur, -1)));
    } catch (e) { return null; }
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
      _indexSnapshotPromise = fetchJson('data/index-bars.json?v=78', { timeoutMs: 6000 })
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
  const minutesCache = new Map(); // symbol -> {at, value} (60s TTL: signal replay runs every 60s, so a shorter TTL never hit across replays and refetched the full 4-day window each minute)
  async function fetchMinutes(symbol, prevClose, opts) {
    const hit = minutesCache.get(symbol);
    // opts.force bypasses the 60s cache: post-close catch-up must not
    // be served the truncated series cached before the close.
    if (!(opts && opts.force) && hit && Date.now() - hit.at < 60000) return hit.value;
    const now = nowSec();
    // 4-day window covers a normal weekend; widen once to 8 days (long
    // holidays) when the first response has no usable session. A
    // truncated today series after close (last point <13:30) also
    // falls through to a narrower 2-day retry and keeps the longest.
    let best = null;
    for (const days of [4, 2, 8]) {
      const url = 'https://ws.api.cnyes.com/ws/api/v1/charting/history?symbol=' + symbol + '&resolution=1&from=' + (now - days * 86400) + '&to=' + now;
      try {
        const v = parseCnyesCharting(await fetchJson(url), prevClose);
        // Early session: Cnyes returns only today's forming bars (1–4
        // points before ~09:04). Accept them — the old >=5 gate made
        // fetchMinutes return null at the open and charts silently
        // kept yesterday's session (user report 2026-12-22 09:01).
        const lastPt = v && v.points.length ? v.points[v.points.length - 1] : null;
        if (v && (v.points.length >= 5 || (lastPt && TT.taipeiDateIso(lastPt.epochSec) === todayIso()))) {
          if (!best || v.points.length > best.points.length) best = v;
          const tp = TT.taipeiParts(now);
          const afterClose = tp.h * 60 + tp.mi >= 13 * 60 + 30;
          const truncatedToday = lastPt && TT.taipeiDateIso(lastPt.epochSec) === todayIso() &&
            TT.hms(lastPt.epochSec).slice(0, 5) < '13:30' && !symbol.includes('TXF');
          if (afterClose && truncatedToday && days !== 8) continue;
          minutesCache.set(symbol, { at: Date.now(), value: best });
          return best;
        }
      } catch (e) { /* fall through to wider window / stale hit */ }
    }
    if (best) { minutesCache.set(symbol, { at: Date.now(), value: best }); return best; }
    return hit ? hit.value : null;
  }
  function fetchTwMinutes(code, ex, prevClose, opts) {
    return fetchMinutes((ex === 'otc' ? 'OTC:' : 'TSE:') + code.toUpperCase() + ':STOCK', prevClose, opts);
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
  function fetchTaiexMinutes(prevClose, opts) { return fetchMinutes('TSE:TSE01:INDEX', prevClose, opts); }
  function fetchOtcMinutes(prevClose, opts) { return fetchMinutes('OTC:OTC01:INDEX', prevClose, opts); }
  function fetchTxfMinutes(prevSettlement, opts) { return fetchMinutes('TWF:TXF:FUTURES', prevSettlement, opts); }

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
  // Homepage TXF tiles split by session (user 2026-12-23 16:00:
  // 「台指期近月顯示早上8:45到下午1:45的價格，電子盤分開」).
  // Cnyes quote/minutes only carry the CURRENT session, so the other
  // session's tile uses the last quote cached while that session was
  // live; day tile after 13:45 falls back to prevSettlement (the day
  // session settlement) — never the night price.
  // Which session a TXF quote belongs to, by its own trade time
  // (epochSec), not by the clock when the page happens to open.
  // Root cause of the recurring stale 電子盤 tile (user 2026-12-29
  // 07:17: tile 37,988 vs detail 38,627): at 05:00-08:45 sess is
  // 休市, so the tile fell back to the per-session cache (last seen
  // whenever the page was open during the night) while the detail
  // showed the live Cnyes quote — the night close. The quote itself
  // is the single source: its epoch says which session it is.
  function txfQuoteSession(txf, sess, nowMins) {
    if (txf && txf.epochSec) {
      const tp = TT.taipeiParts(txf.epochSec);
      const m = tp.h * 60 + tp.mi;
      if (m >= 8 * 60 + 45 && m < 13 * 60 + 45) return '日盤';
      if (m >= 15 * 60 || m < 5 * 60) return '電子盤（夜盤）';
      return sess;
    }
    if (sess === '休市' && nowMins != null) {
      // No trade time: before the day session the quote is the night
      // close; in the 13:45-15:00 break it is the day close.
      if (nowMins < 8 * 60 + 45) return '電子盤（夜盤）';
      if (nowMins >= 13 * 60 + 45 && nowMins < 15 * 60) return '日盤';
    }
    return sess;
  }
  function txfTileQuotes(txf, sess, cache, today, nowMins) {
    cache = cache || {};
    const live = txf && txf.price != null ? txf : null;
    const qSess = txfQuoteSession(live, sess, nowMins);
    let day = null, night = null;
    if (qSess === '日盤' && live) day = { price: live.price, change: live.change, changePct: live.changePct, live: sess === '日盤' };
    else if (cache.day && cache.day.date === today) day = { price: cache.day.price, change: cache.day.change, changePct: cache.day.changePct, live: false };
    else if (live && live.prevSettlement != null && qSess !== '日盤') day = { price: live.prevSettlement, change: null, changePct: null, live: false };
    else if (cache.day) day = { price: cache.day.price, change: cache.day.change, changePct: cache.day.changePct, live: false, date: cache.day.date };
    if (qSess === '電子盤（夜盤）' && live) night = { price: live.price, change: live.change, changePct: live.changePct, live: sess === '電子盤（夜盤）' };
    else if (cache.night) night = { price: cache.night.price, change: cache.night.change, changePct: cache.night.changePct, live: false, date: cache.night.date };
    return { day, night };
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
  // Negative cache for unpublished T86 days: an unpublished date used
  // to be re-probed once per listed stock per scoring pass (27 exact
  // duplicates measured 2026-12-21) because the day-cache entry was
  // deleted on parse failure. Remember the miss for 30 minutes
  // (session map + LS) so each date is probed at most once per
  // window; after expiry a fresh probe picks up the publication.
  const T86_NEG_TTL_MS = 30 * 60 * 1000;
  const t86Negative = new Map(); // isoDate -> expiresAt (epoch ms)
  function t86NegHit(isoDate) {
    const exp = t86Negative.get(isoDate);
    if (exp && exp > Date.now()) return true;
    if (exp) t86Negative.delete(isoDate);
    const ls = LS.get('t86_neg_v1', null);
    const e = ls && ls[isoDate];
    if (e && e > Date.now()) { t86Negative.set(isoDate, e); return true; }
    return false;
  }
  function t86NegSet(isoDate) {
    const exp = Date.now() + T86_NEG_TTL_MS;
    t86Negative.set(isoDate, exp);
    const ls = LS.get('t86_neg_v1', null) || {};
    for (const k of Object.keys(ls)) if (ls[k] <= Date.now()) delete ls[k];
    ls[isoDate] = exp;
    LS.set('t86_neg_v1', ls);
  }
  function clearT86Negative(isoDates) {
    const ls = LS.get('t86_neg_v1', null) || {};
    for (const d of isoDates || []) { t86Negative.delete(d); delete ls[d]; }
    LS.set('t86_neg_v1', ls);
  }
  async function fetchT86Day(isoDate) {
    if (t86DayCache.has(isoDate)) return t86DayCache.get(isoDate);
    if (t86NegHit(isoDate)) return null;
    const p = (async () => {
      const url = 'https://www.twse.com.tw/rwd/zh/fund/T86?date=' + ymdOf(isoDate) + '&selectType=ALLBUT0999&response=json';
      return parseT86All(await fetchJson(url, { timeoutMs: 25000 })); // TWSE T86 can take >6s; 6s abort made 主力買 empty (2026-12-30)
    })();
    t86DayCache.set(isoDate, p);
    try {
      const v = await p;
      if (!v) { t86DayCache.delete(isoDate); t86NegSet(isoDate); } // unpublished: one probe per window
      return v;
    } catch (e) { t86DayCache.delete(isoDate); t86NegSet(isoDate); return null; }
  }

  /** Prefetch T86 for the given dates once and merge rows into each code's
   *  insti cache, so per-stock scoring never re-fetches the same day. */
  async function prefetchInstiForPool(codes, tradingDates) {
    if (!codes || !codes.length || !tradingDates || !tradingDates.length) return;
    const codeSet = new Set(codes.map(c => String(c).toUpperCase()));
    // Cache-first with a sentinel check: parse ONE code's cached series
    // and fetch only dates newer than its last cached date. The old
    // per-date x per-code check ran ~3,000 LS parses at boot; individual
    // gaps a sentinel cannot see are healed by fetchInstiSeries during
    // scoring (same T86 day-cache), so warm behavior is unchanged.
    const expDate = expectedInstiDate();
    const wanted = tradingDates.filter(d => d <= expDate);
    const sentinel = cachedInstiSeries(codes[0]);
    const sentinelLast = sentinel && sentinel.length ? sentinel[sentinel.length - 1].date : null;
    const datesToFetch = sentinelLast ? wanted.filter(d => d > sentinelLast) : wanted;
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
      // FinMind returns English names (Foreign_Investor / Investment_Trust /
      // Dealer_self / Dealer_Hedging); older payloads used Chinese. Match
      // both — matching Chinese only silently zeroed every OTC series.
      if (name.includes('外資') || name.startsWith('Foreign')) byDate[date].foreignLots += netLots;
      else if (name.includes('投信') || name.includes('Investment_Trust')) byDate[date].trustLots += netLots;
      else if (name.includes('自營') || name.startsWith('Dealer')) byDate[date].dealerLots += netLots;
    }
    return Object.values(byDate).map(d => Object.assign(d, { totalLots: d.foreignLots + d.trustLots + d.dealerLots }))
      .sort((a, b) => a.date < b.date ? -1 : 1);
  }

  /** Per-stock 法人 series for the given trading dates (oldest first). Cached per stock. */
  async function fetchInstiSeries(code, ex, tradingDates, opts) {
    opts = opts || {};
    const cacheKey = 'insti2_' + code.toLowerCase();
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
    const cacheKey = 'insti2_' + code.toLowerCase();
    const cached = LS.get(cacheKey, null);
    const byDate = new Map();
    if (cached && cached.series) for (const s of cached.series) byDate.set(s.date, s);
    for (const p of points) byDate.set(p.date, p);
    const series = [...byDate.values()].sort((a, b) => a.date < b.date ? -1 : 1).slice(-25);
    LS.set(cacheKey, { savedDate: todayIso(), series });
  }
  function cachedInstiSeries(code) {
    const cached = LS.get('insti2_' + code.toLowerCase(), null);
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
    // Daily LS cache: SBL （融券） publishes once per trading day, so a
    // cached day at/after the expected last bar date is final. Without
    // this, every detail open re-ran the <=8-day probe chain. A null
    // result is negative-cached for 10 min so pre-publish opens do not
    // re-probe either.
    const cached = LS.get('sbl_cache_v1', null);
    if (cached && cached.day && cached.day.date >= expectedLastBarDate()) return cached.day;
    if (cached && !cached.day && Date.now() - (cached.savedAt || 0) < 600000) return null;
    let d = todayIso();
    for (let i = 0; i < 8; i++) {
      try {
        const day = parseSblAll(await fetchJson('https://www.twse.com.tw/exchangeReport/TWT93U?response=json&date=' + ymdOf(d)));
        if (day && Object.keys(day.rows).length) {
          LS.set('sbl_cache_v1', { savedAt: Date.now(), day });
          return day;
        }
      } catch (e) { /* probe */ }
      d = addDaysIso(d, -1);
    }
    LS.set('sbl_cache_v1', { savedAt: Date.now(), day: null });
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

  // Futures institutional data removed 2026-12-21 (source blocks cross-origin reads).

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
      const snap = await fetchJson('data/tdcc-snapshot.json?v=42', { timeoutMs: 15000 });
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
  function usQuoteFromCnyesRow(r, symbol) {
    if (!r) return null;
    const prevClose = num(r['21']);
    const change = num(r['11']);
    if (prevClose == null || change == null) return null;
    return { symbol: symbol.toUpperCase(), price: prevClose + change, change,
      changePct: num(r['56']), prevClose, volume: longNum(r['200013']) || longNum(r['800001']) || null,
      open: num(r['12']) != null ? num(r['21']) + num(r['12']) : null,
      epochSec: num(r['200007']) ? Math.trunc(num(r['200007'])) : null, source: '鉅亨美股' };
  }
  // 60s memo keyed by Cnyes symbol: homepage tiles, intl tiles and the
  // watchlist share QQQ/EWJ/EWY — one fetch serves all three surfaces.
  const usQuoteMemo = new Map(); // SYMBOL -> {at, quote}
  async function fetchUsQuoteCnyes(symbol) {
    const sym = symbol.toUpperCase();
    const hit = usQuoteMemo.get(sym);
    if (hit && Date.now() - hit.at < 60000) return hit.quote;
    const json = await fetchJson('https://ws.api.cnyes.com/ws/api/v1/quote/quotes/USS:' + sym + ':STOCK');
    const data = json && json.data;
    const r = Array.isArray(data) ? data[0] : data;
    const q = usQuoteFromCnyesRow(r, sym);
    if (q) usQuoteMemo.set(sym, { at: Date.now(), quote: q });
    return q;
  }
  // Batched US quotes: the Cnyes quotes endpoint accepts a comma list
  // (same pattern as the TW path), so a 31-symbol watchlist is 1 request
  // instead of 31. Returns { SYMBOL: quote|null } keyed by the Cnyes
  // symbol actually fetched (fetchSymbol || symbol).
  async function fetchUsQuotes(items) {
    const out = {};
    const want = [];
    const seen = new Set();
    for (const item of items || []) {
      if (!(item.kind === 'STOCK' || item.fetchSymbol)) continue;
      const sym = (item.fetchSymbol || item.symbol).toUpperCase();
      if (seen.has(sym)) continue;
      seen.add(sym);
      const hit = usQuoteMemo.get(sym);
      if (hit && Date.now() - hit.at < 60000) out[sym] = hit.quote;
      else want.push(sym);
    }
    for (let i = 0; i < want.length; i += 40) {
      const chunk = want.slice(i, i + 40);
      try {
        const json = await fetchJson('https://ws.api.cnyes.com/ws/api/v1/quote/quotes/' + chunk.map(s => 'USS:' + s + ':STOCK').join(','));
        const data = json && json.data;
        if (Array.isArray(data)) {
          for (const r of data) {
            const req = String(r['800013'] || '');
            const sym = (req.split(':')[1] || String(r['200010'] || '')).toUpperCase();
            if (!sym || !seen.has(sym)) continue;
            const q = usQuoteFromCnyesRow(r, sym);
            if (q) { usQuoteMemo.set(sym, { at: Date.now(), quote: q }); out[sym] = q; }
          }
        }
      } catch (e) { /* fall through: per-symbol fallback below */ }
      if (i + 40 < want.length) await sleep(250);
    }
    // Any symbol the batch missed (or a failed batch) falls back to the
    // single-symbol path so behavior never regresses vs the old code.
    for (const sym of want) {
      if (!out[sym]) {
        try { out[sym] = await fetchUsQuoteCnyes(sym); } catch (e) { out[sym] = null; }
      }
    }
    return out;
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

  // ---------- US calendar (embedded official schedule + BLS actuals) ----------
  // The ForexFactory feed sends no CORS headers (acao: null, verified
  // 2026-12-21), so it is not attempted: the embedded CPI/PPI/FOMC/NFP
  // schedule plus BLS actuals carry the calendar. `ffTitle` remains the
  // internal event key BLS matching uses.
  function etEpoch(y, mo, d, h, mi) {
    const isDst = mo > 3 && mo < 11;
    return Date.UTC(y, mo - 1, d, h + (isDst ? 4 : 5), mi) / 1000;
  }
  function embeddedEvents() {
    const ev = (y, mo, d, h, mi, nameZh, ffTitle, stars, forecast, previous) => ({ epochSec: etEpoch(y, mo, d, h, mi), nameZh, country: '美', stars: stars || 3, forecast: forecast || '', previous: previous || '', actual: '', ffTitle });
    const events = [
      // 2026-12-23 batch (BEA/Census/DOL official schedules, 08:30 ET = 21:30 Taipei)
      ev(2026, 12, 23, 8, 30, '美國核心 PCE（11月）', 'Core PCE Price Index m/m', 3, '年增 3.3–3.4%・月增 +0.2%', '年增 3.3%・月增 +0.3%'),
      ev(2026, 12, 23, 8, 30, '美國 PCE 物價指數（11月）', 'PCE Price Index m/m', 3, '年增 3.7%', '年增 3.8%'),
      ev(2026, 12, 23, 8, 30, '美國 Q3 GDP 終值', 'Final GDP q/q', 3, '+4.3%', '+4.3%（二次估計）'),
      ev(2026, 12, 23, 8, 30, '美國耐久財訂單（11月）', 'Durable Goods Orders m/m', 2, '-0.5%', '+0.2%'),
      ev(2026, 12, 23, 8, 30, '美國個人所得／支出（11月）', 'Personal Spending m/m', 2, '支出 +0.3%', '支出 +0.3%・所得 +0.7%'),
      ev(2026, 12, 23, 8, 30, '美國初領失業救濟金', 'Unemployment Claims', 2, '', '181K'),
      ev(2026, 12, 23, 10, 0, '美國新屋銷售（11月）', 'New Home Sales', 2, '652–655K', '701K'),
      ev(2026, 12, 31, 8, 30, '美國初領失業救濟金', 'Unemployment Claims', 2),
      // PCE (BEA Personal Income and Outlays schedule 2027, 08:30 ET) + GDP same-day releases
      ev(2027, 1, 27, 8, 30, '美國耐久財訂單（12月）', 'Durable Goods Orders m/m', 2),
      ev(2027, 1, 27, 10, 0, '美國新屋銷售（12月）', 'New Home Sales', 2),
      ev(2027, 1, 28, 8, 30, '美國核心 PCE（12月）', 'Core PCE Price Index m/m'),
      ev(2027, 1, 28, 8, 30, '美國 Q4 GDP 初值', 'Advance GDP q/q'),
      ev(2027, 2, 25, 8, 30, '美國核心 PCE（1月）', 'Core PCE Price Index m/m'),
      ev(2027, 2, 25, 8, 30, '美國 Q4 GDP 二次估計', 'Prelim GDP q/q', 2),
      ev(2027, 3, 31, 8, 30, '美國核心 PCE（2月）', 'Core PCE Price Index m/m'),
      ev(2027, 3, 31, 8, 30, '美國 Q4 GDP 終值', 'Final GDP q/q', 2),
      ev(2027, 4, 29, 8, 30, '美國核心 PCE（3月）', 'Core PCE Price Index m/m'),
      ev(2027, 4, 29, 8, 30, '美國 Q1 GDP 初值', 'Advance GDP q/q'),
      ev(2027, 5, 27, 8, 30, '美國核心 PCE（4月）', 'Core PCE Price Index m/m'),
      ev(2027, 6, 25, 8, 30, '美國核心 PCE（5月）', 'Core PCE Price Index m/m'),
      ev(2027, 7, 29, 8, 30, '美國核心 PCE（6月）', 'Core PCE Price Index m/m'),
      ev(2027, 8, 25, 8, 30, '美國核心 PCE（7月）', 'Core PCE Price Index m/m'),
      ev(2027, 9, 30, 8, 30, '美國核心 PCE（8月）', 'Core PCE Price Index m/m'),
      ev(2027, 10, 28, 8, 30, '美國核心 PCE（9月）', 'Core PCE Price Index m/m'),
      ev(2027, 11, 24, 8, 30, '美國核心 PCE（10月）', 'Core PCE Price Index m/m'),
      ev(2027, 12, 22, 8, 30, '美國核心 PCE（11月）', 'Core PCE Price Index m/m'),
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
    const bls = id => fetchBlsSeries(id).catch(() => []);
    [series.cpi, series.pay, series.unr] = await Promise.all([bls('CUSR0000SA0'), bls('PAYEMS'), bls('LNS14000000')]);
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
  // Published actuals (data/calendar-actuals.json): filled by the
  // calendar-actuals GitHub Action ~30 min after each release from
  // FRED/BEA/BLS/Census/DOL, so PCE/CPI/FOMC/NFP actuals appear
  // first-time without a manual edit (2026-12-23 PCE sat at
  // 實際值待補 for 2h). Keyed "epochSec|ffTitle". Cache-busted per
  // 10 min; failures leave events untouched (待補 stays honest).
  async function applyPublishedActuals(events) {
    if (!events.some(e => e.epochSec < nowSec() && !e.actual)) return events;
    try {
      const j = await fetchJson('data/calendar-actuals.json?t=' + Math.floor(nowSec() / 600), { timeoutMs: 8000 });
      const map = (j && j.actuals) || {};
      for (const e of events) {
        const hit = map[e.epochSec + '|' + e.ffTitle];
        if (hit && hit.actual && !e.actual) {
          e.actual = hit.actual; e.actualSource = hit.source || '官方公布'; e.actualAt = hit.at || null;
        }
      }
    } catch (err) { /* offline: keep 待補 */ }
    return events;
  }
  async function fetchCalendar(force) {
    const cached = LS.get('calendar_cache_v2', null);
    if (!force && cached && cached.savedDate === todayIso() && cached.events) {
      // Past releases without actuals must not wait for tomorrow's cache:
      const staleActual = cached.events.some(e => e.epochSec < nowSec() - 120 && !e.actual && e.ffTitle);
      if (!staleActual) return { events: cached.events, ffOk: cached.ffOk, checkedAt: cached.checkedAt || null };
    }
    const cutoff = nowSec() - 86400 * 2;
    const events = embeddedEvents().filter(e => e.epochSec >= cutoff).sort((a, b) => a.epochSec - b.epochSec);
    await applyPublishedActuals(events);
    await applyBlsActuals(events);
    const checkedAt = nowSec();
    LS.set('calendar_cache_v2', { savedDate: todayIso(), events, ffOk: false, checkedAt });
    return { events, ffOk: false, checkedAt };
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
  const mainForceInFlight = new Map(); // code -> Promise (detail header + watch-chips share one fetch)
  async function fetchMainForce(code, ex) {
    // Cnyes daily10mainForce （主力券商前十大， broker-level). ACAO:* verified.
    // Daily LS cache: broker top-10 is post-close data for one trading
    // day; a cached result dated at/after the expected last bar date is
    // final, so repeat detail navs cost zero requests.
    const cacheKey = 'mainforce_' + code.toLowerCase();
    const cached = LS.get(cacheKey, null);
    if (cached && cached.result && cached.result.date >= expectedLastBarDate()) return cached.result;
    if (mainForceInFlight.has(cacheKey)) return mainForceInFlight.get(cacheKey);
    const p = (async () => {
      const prefix = ex === 'otc' ? 'OTC' : 'TSE';
      const json = await fetchJson('https://marketinfo.api.cnyes.com/mi/api/v1/chipsObserve/daily10mainForce/' + prefix + ':' + code + ':STOCK', { timeoutMs: 12000 });
      const data = json && json.data;
      if (!data) return cached ? cached.result : null;
      const side = key => (data[key] || []).map(o => ({
        broker: String(o.name || o.brokerName || ''), buyLots: longNum(o.buyVolume), sellLots: longNum(o.sellVolume),
        netLots: longNum(o.netBuySellVol ?? (longNum(o.buyVolume) - longNum(o.sellVolume)))
      })).filter(x => x.broker);
      const buys = side('netBuyTop'), sells = side('netSellTop');
      if (!buys.length && !sells.length) return cached ? cached.result : null;
      const result = { date: rocToIso(data.date || ''), buys, sells, source: '鉅亨主力券商' };
      if (result.date) LS.set(cacheKey, { savedDate: todayIso(), result });
      return result;
    })();
    mainForceInFlight.set(cacheKey, p);
    try { return await p; } finally { mainForceInFlight.delete(cacheKey); }
  }
  async function fetchEpsYoy(code) {
    // FinMind EPS: cumulative YTD vs same quarters last year (APK basis).
    // LS cache (7 days): EPS changes quarterly, so refetching 3 years of
    // statements on every detail nav only burned FinMind quota.
    const cacheKey = 'epsyoy_' + code.toLowerCase();
    const cached = LS.get(cacheKey, null);
    if (cached && cached.savedDate >= addDaysIso(todayIso(), -7)) return cached.result;
    const year = +todayIso().slice(0, 4);
    const rows = await finmind('TaiwanStockFinancialStatements', code, (year - 2) + '-01-01');
    const eps = (rows || []).filter(r => String(r.type || '').toUpperCase() === 'EPS' || String(r.origin_name || '').includes('每股盈餘'))
      .map(r => ({ date: rocToIso(r.date), value: num(r.value) })).filter(r => r.date && r.value != null)
      .sort((a, b) => a.date < b.date ? -1 : 1);
    let result = null;
    if (eps.length >= 5) {
      const latest = eps[eps.length - 1];
      const ly = +latest.date.slice(0, 4), lm = latest.date.slice(5, 7);
      const cumCurrent = eps.filter(r => r.date.slice(0, 4) === String(ly) && r.date.slice(5, 7) <= lm).reduce((s, r) => s + r.value, 0);
      const cumPrior = eps.filter(r => r.date.slice(0, 4) === String(ly - 1) && r.date.slice(5, 7) <= lm).reduce((s, r) => s + r.value, 0);
      if (cumPrior) {
        const q = Math.ceil(+lm / 3);
        result = { period: ly + 'Q' + q, cumCurrent, cumPrior, yoyPct: (cumCurrent - cumPrior) / Math.abs(cumPrior) * 100 };
      }
    }
    LS.set(cacheKey, { savedDate: todayIso(), result });
    return result;
  }

  // Memoized holder_snaps parse: the blob holds up to 12 weeks x ~2,000
  // codes (multi-MB JSON); re-parsing it per caller (sector-leader loop,
  // holder series) cost 50-200 parses per detail open. Keyed by the raw
  // stored string, so a weekly TDCC refresh invalidates it naturally.
  let holderSnapsMemo = { raw: null, parsed: {} };
  function holderSnapsParsed() {
    let raw = null;
    try { raw = localStorage.getItem('twweb_holder_snaps'); } catch (e) { /* shim */ }
    if (raw == null) return LS.get('holder_snaps', {});
    if (holderSnapsMemo.raw !== raw) {
      let parsed = {};
      try { parsed = JSON.parse(raw) || {}; } catch (e) { parsed = {}; }
      holderSnapsMemo = { raw, parsed };
    }
    return holderSnapsMemo.parsed;
  }

  // ---------- trading calendar helpers ----------
  function tradingDatesFromBars(bars, count, uptoIso) {
    return bars.filter(b => !uptoIso || b.date <= uptoIso).slice(-count).map(b => b.date);
  }

  global.TwData = {
    LS, num, longNum, rocToIso, todayIso, nowSec, addDaysIso, ymdOf, dowMon1, displaySessionIso, feedSessionState,
    fetchText, fetchJson, finmindUsable: () => finmindUsable,
    fetchQuotes, fetchCnyesQuotes, quoteChangePct, intradayAvgPrice, turnoverKey,
    POOL_SIZE, buildTurnoverPool, sortRanking, gapPctOfBars, gapSlopeRisingOfBars, GAP_SLOPE_LOOKBACK, gapRankings, normalizeFeed,
    GAP_RANK_MIN_PCT, GAP_SWEET_MIN_PCT, GAP_SWEET_MAX_PCT, GAP_LONG_MIN_VOLUME_RATIO, GAP_LONG_EXCLUDED_INDUSTRY,
    fetchNameIndex, fetchTurnoverPool, nameIndexAcceptable, nameIndexCoverage,
    parseFinmindBars, fetchT86Day, t86NegHit, clearT86Negative, loadOtcSnapIndex,
    loadSectors, sectorUniverse, loadIndustryMap,
    fetchBars, cachedBars, fetchPrevDayVolumeLots, fetchIndexBars, cachedIndexBars, snapshotIndexBars, mergeBars, expectedLastBarDate, expectedInstiDate,
    fetchMinutes, fetchTwMinutes, fetchTaiexMinutes, fetchOtcMinutes, fetchTxfMinutes, fetchTxfQuote, txfTileQuotes, txfQuoteSession, fetchOtcIndexBars,
    fetchInstiSeries, cachedInstiSeries, prefetchInstiForPool, fetchLatestInstiDay, fetchLatestTrust, fetchLatestBfi82u,
    fetchMarginSnapshot, fetchMarginStockFinmind, fetchLatestSbl, fetchBreadth,
    fetchHolderChanges, computeBigHolderRankings, loadTdccSnapshot,
    holderSnaps: holderSnapsParsed,
    holderSeries(code) {
      const snaps = holderSnapsParsed();
      return Object.keys(snaps).sort()
        .filter(w => snaps[w][code])
        .map(w => ({ date: rocToIso(w), pct: snaps[w][code][0] }))
        .filter(x => x.date);
    },
    fetchUsQuote, fetchUsQuotes, fetchUsBars,
    fetchCalendar, fetchValuation, tradingDatesFromBars,
    fetchDayTradeEligible, fetchMainForce, fetchEpsYoy, fetchBfiSeries, fetchMarginSeries
  };
})(window);

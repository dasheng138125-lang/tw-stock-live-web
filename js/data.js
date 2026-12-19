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

  function parseMis(jsonText) {
    const root = JSON.parse(jsonText);
    const rtcode = root.rtcode || '';
    if (rtcode && rtcode !== '0000') throw new Error('MIS rtcode ' + rtcode);
    const arr = root.msgArray || [];
    const out = [];
    const firstNum = s => { if (!s) return null; for (const part of String(s).split('_')) { const v = num(part); if (v != null) return v; } return null; };
    const levels = (prices, volumes) => {
      if (!prices) return [];
      const ps = String(prices).split('_').map(num).filter(v => v != null);
      const vs = volumes ? String(volumes).split('_').map(s => { const v = parseInt(String(s).replace(/,/g, '').trim(), 10); return isNaN(v) ? null : v; }) : [];
      return ps.map((p, i) => ({ price: p, volumeLots: vs[i] ?? null }));
    };
    for (const r of arr) {
      const code = String(r.c || '').trim();
      if (!code) continue;
      const z = num(r.z);
      const tradeZ = r.trade ? num(r.trade.z) : null;
      const y = num(r.y);
      const live = z != null ? z : tradeZ;
      const pz = num(r.pz);
      const dateYmd = String(r.d || '').trim();
      const time = String(r.t || '').trim();
      let epochSec = null;
      if (/^\d{8}$/.test(dateYmd) && /^\d{2}:\d{2}:\d{2}$/.test(time)) {
        epochSec = Date.UTC(+dateYmd.slice(0, 4), +dateYmd.slice(4, 6) - 1, +dateYmd.slice(6, 8),
          +time.slice(0, 2) - 8, +time.slice(3, 5), +time.slice(6, 8)) / 1000;
      }
      out.push({
        code, name: String(r.n || '').trim(), ex: String(r.ex || '').trim(),
        price: live != null ? live : y, livePrice: live, prevClose: y,
        volumeLots: r.v ? parseInt(String(r.v).replace(/,/g, '').trim(), 10) : null,
        bestBid: firstNum(r.b), bestAsk: firstNum(r.a),
        time, date: dateYmd,
        open: num(r.o), high: num(r.h), low: num(r.l),
        limitUp: num(r.u), limitDown: num(r.w),
        bids: levels(r.b, r.g), asks: levels(r.a, r.f),
        turnoverYuan: null,
        trialPrice: (pz != null && pz > 0) ? pz : null,
        trialVolumeLots: r.ps ? Math.round(parseFloat(String(r.ps).replace(/,/g, ''))) : null,
        trialFlag: String(r.ts || '').trim() === '1',
        changePct: (y != null && y > 0) ? ((live != null ? live : y) / y - 1.0) * 100.0 : null,
        epochSec, source: '證交所即時'
      });
    }
    return out;
  }

  let misUsable = null;
  (function restoreMisFlag() {
    const f = LS.get('mis_flag', null);
    if (f && f.date === todayIso()) misUsable = f.usable;
  })();
  async function fetchMisQuotes(pairs) {
    const out = {};
    const chunkSize = pairs.length <= 60 ? 40 : 20;
    for (let i = 0; i < pairs.length; i += chunkSize) {
      const chunk = pairs.slice(i, i + chunkSize);
      const exCh = chunk.map(p => p.ex + '_' + p.code + '.tw').join('|');
      const url = 'https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=' + encodeURIComponent(exCh) + '&json=1&delay=0';
      const text = await fetchText(url, { timeoutMs: 8000 });
      const rows = parseMis(text);
      if (!rows.length && chunk.length) throw new Error('MIS empty batch');
      for (const q of rows) out[q.code.toLowerCase()] = q;
      if (i + chunkSize < pairs.length) await sleep(300);
    }
    return out;
  }

  /** Quotes: MIS attempted once per day (for 五檔/trial); Cnyes is the reliable path. */
  async function fetchQuotes(pairs) {
    let mis = null, misError = '';
    if (misUsable !== false) {
      try {
        mis = await fetchMisQuotes(pairs);
        misUsable = true; LS.set('mis_flag', { date: todayIso(), usable: true });
      } catch (e) {
        misError = String(e && e.message || e);
        misUsable = false; LS.set('mis_flag', { date: todayIso(), usable: false });
      }
    }
    let cnyes = null;
    try { cnyes = await fetchCnyesQuotes(pairs); } catch (e) { /* keep mis */ }
    const out = {};
    for (const p of pairs) {
      const key = p.code.toLowerCase();
      const m = mis ? mis[key] : null;
      const c = cnyes ? cnyes[key] : null;
      if (m && c) {
        const q = Object.assign({}, m);
        if (q.livePrice == null && c.livePrice != null) { q.livePrice = c.livePrice; q.price = c.price; }
        if (q.turnoverYuan == null) q.turnoverYuan = c.turnoverYuan;
        if (q.volumeLots == null) q.volumeLots = c.volumeLots;
        out[key] = q;
      } else if (m) out[key] = m;
      else if (c) out[key] = c;
    }
    return { quotes: out, misOk: !!mis, misError, source: mis ? '證交所即時' : '鉅亨即時' };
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

  /** Turnover pool candidates: listed Top80 by MI_INDEX 成交金額 + OTC Top40 by Cnyes scan. Cached daily. */
  async function fetchTurnoverPool(onProgress) {
    const cached = LS.get('pool', null);
    if (cached && cached.date === todayIso() && cached.pool && cached.pool.length >= 80) return cached.pool;
    const pool = [];
    const seen = new Set();
    const entries = await fetchNameIndex();
    const listed = entries.filter(e => e.ex === 'tse' && e.tradeValue > 0)
      .sort((a, b) => b.tradeValue - a.tradeValue).slice(0, 80);
    for (const e of listed) {
      if (seen.has(e.code)) continue;
      seen.add(e.code);
      pool.push({ code: e.code, name: e.name, ex: 'tse', prevValue: e.tradeValue });
    }
    // OTC: scan sector universe quotes (Cnyes) and rank by turnover.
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
      const ranked = Object.values(quotes)
        .map(q => ({ code: q.code, name: q.name, ex: 'otc', prevValue: turnoverKey(q) }))
        .filter(x => x.prevValue > 0)
        .sort((a, b) => b.prevValue - a.prevValue).slice(0, 40);
      for (const e of ranked) {
        if (seen.has(e.code)) continue;
        seen.add(e.code);
        pool.push(e);
      }
    } catch (e) { /* listed-only pool */ }
    if (pool.length >= 50) LS.set('pool', { date: todayIso(), pool });
    return pool;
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

  /** ~13 months of daily bars. Listed: TWSE STOCK_DAY. OTC: FinMind (TPEx has no CORS). Cached per code. */
  let tpexBarsFailed = false;
  async function fetchBars(code, ex, opts) {
    opts = opts || {};
    const cacheKey = 'bars_' + code.toLowerCase();
    const cached = LS.get(cacheKey, null);
    const today = todayIso();
    const minCached = (opts.monthsBack || 6) >= 13 ? 200 : 60;
    if (cached && cached.savedDate === today && cached.bars && cached.bars.length >= minCached) return cached.bars;
    let bars = [];
    if (ex === 'otc') {
      try {
        const start = addDaysIso(today, -400);
        bars = parseFinmindBars(await finmind('TaiwanStockPrice', code, start, today));
      } catch (e) { bars = []; }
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
      for (let i = 0; i < missing.length; i += 4) {
        const chunk = missing.slice(i, i + 4);
        const results = await Promise.all(chunk.map(async m => {
          try { return await fetchMonthBars(code, ex, m); } catch (e) { return []; }
        }));
        results.forEach((r, j) => { if (r.length) have.set(chunk[j], r); });
        if (opts.onProgress) opts.onProgress(Math.min(i + 4, missing.length), missing.length);
        if (i + 4 < missing.length) await sleep(200);
      }
      bars = mergeBars(wanted.map(m => have.get(m) || []));
      if (bars.length < 60) {
        try {
          const fm = parseFinmindBars(await finmind('TaiwanStockPrice', code, addDaysIso(today, -400), today));
          if (fm.length > bars.length) bars = mergeBars([bars, fm]);
        } catch (e) { /* keep official */ }
      }
    }
    if (bars.length) LS.set(cacheKey, { savedDate: today, bars });
    else if (cached && cached.bars) bars = cached.bars;
    return bars;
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

  async function fetchIndexBars() {
    const cached = LS.get('bars_t00', null);
    const today = todayIso();
    if (cached && cached.savedDate === today && cached.bars && cached.bars.length > 60) return cached.bars;
    const curMonth = monthStartIso(today);
    const months = [];
    for (let i = 0; i < 13; i++) months.push(addMonthsIso(curMonth, -i));
    const lists = [];
    const volMaps = [];
    for (let i = 0; i < months.length; i += 4) {
      const chunk = months.slice(i, i + 4);
      const results = await Promise.all(chunk.map(async m => {
        try {
          const [hist, fmt] = await Promise.all([
            fetchJson('https://www.twse.com.tw/indicesReport/MI_5MINS_HIST?response=json&date=' + ymdOf(m)).catch(() => null),
            fetchJson('https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?response=json&date=' + ymdOf(m)).catch(() => null)
          ]);
          return { bars: hist ? parseTwseIndexHist(hist) : [], vols: fmt ? parseFmtqikVolumes(fmt) : {} };
        } catch (e) { return { bars: [], vols: {} }; }
      }));
      for (const r of results) { lists.push(r.bars); volMaps.push(r.vols); }
    }
    let bars = mergeBars(lists);
    const volAll = Object.assign({}, ...volMaps);
    bars = bars.map(b => volAll[b.date] ? Object.assign({}, b, { volumeShares: volAll[b.date] }) : b);
    if (bars.length) LS.set('bars_t00', { savedDate: today, bars });
    else if (cached && cached.bars) bars = cached.bars;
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
  async function fetchMinutes(symbol, prevClose) {
    const now = nowSec();
    const url = 'https://ws.api.cnyes.com/ws/api/v1/charting/history?symbol=' + symbol + '&resolution=1&from=' + (now - 4 * 86400) + '&to=' + now;
    try { return parseCnyesCharting(await fetchJson(url), prevClose); } catch (e) { return null; }
  }
  function fetchTwMinutes(code, ex, prevClose) {
    return fetchMinutes((ex === 'otc' ? 'OTC:' : 'TSE:') + code.toUpperCase() + ':STOCK', prevClose);
  }
  function fetchTaiexMinutes(prevClose) { return fetchMinutes('TSE:TSE01:INDEX', prevClose); }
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
  async function fetchT86Day(isoDate) {
    const url = 'https://www.twse.com.tw/rwd/zh/fund/T86?date=' + ymdOf(isoDate) + '&selectType=ALLBUT0999&response=json';
    return parseT86All(await fetchJson(url));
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
    const missing = tradingDates.filter(d => !byDate.has(d));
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
    const out = { market: null, stocks: [], date: null, otcNote: '上櫃融資資料源未開放跨站讀取，網頁版僅顯示上市融資' };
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
    const iBal = fields.findIndex(f => String(f).includes('借券賣出餘額') || String(f).includes('餘額'));
    for (const r of (root.data || [])) {
      const code = String(r[iCode >= 0 ? iCode : 0] || '').trim();
      if (!code) continue;
      rows[code] = { code, sblLots: Math.trunc(longNum(r[iBal >= 0 ? iBal : 8]) / 1000) };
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
  async function fetchBreadth() {
    try {
      return parseMiIndexBreadth(await fetchJson('https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?response=json&type=MS'));
    } catch (e) { return null; }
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
    const pct = {}, shares = {}, tiersSeen = {};
    let date = '';
    for (const o of arr) {
      if (!date) {
        for (const k of Object.keys(o)) if (k.includes('資料日期')) { date = String(o[k]).trim(); break; }
      }
      const tier = parseInt(String(o['持股分級'] || '').trim(), 10);
      if (!(tier in BIG_TIERS)) continue;
      const code = String(o['證券代號'] || '').trim().toUpperCase();
      if (!code) continue;
      const p = num(o['占集保庫存數比例%']);
      const s = longNum(o['股數']);
      if (p == null) continue;
      pct[code] = (pct[code] || 0) + p;
      shares[code] = (shares[code] || 0) + s;
      (tiersSeen[code] = tiersSeen[code] || new Set()).add(tier);
    }
    if (date.length !== 8) return null;
    const map = {};
    for (const code of Object.keys(tiersSeen)) {
      if (tiersSeen[code].size !== 4) continue;
      map[code] = { pct: pct[code], shares: shares[code], lots: Math.round(shares[code] / 1000) };
    }
    return Object.keys(map).length ? { date, map } : null;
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

  /** Holder changes: live OpenAPI (CORS:*) merged with the embedded portal snapshot. */
  async function fetchHolderChanges() {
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
    const changes = {};
    const pctNow = {};
    for (const [code, now] of Object.entries(latest.map)) {
      pctNow[code] = now.pct;
      const before = prev.map[code];
      if (!before) continue;
      changes[code] = { dPp: now.pct - before.pct, dLots: Math.round((now.shares - before.shares) / 1000), pctNow: now.pct, pctPrev: before.pct };
    }
    return { latestWeek: latest.date, prevWeek: prev.date, changes, pctNow, source,
      scopeFull: Object.keys(latest.map).length > 1000 };
  }

  function computeBigHolderRankings(changes, metaByCode, topN) {
    topN = topN || 30;
    const isStock = code => /^\d{4}$/.test(code);
    const rows = [];
    for (const [code, ch] of Object.entries(changes)) {
      if (!isStock(code)) continue;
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
      changePct: num(r['56']), prevClose, volume: null,
      epochSec: num(r['200007']) ? Math.trunc(num(r['200007'])) : null, source: '鉅亨美股' };
  }
  async function fetchUsQuote(item) {
    // item: {symbol, kind, yahooSymbol}
    if (item.kind === 'STOCK') {
      try { return await fetchUsQuoteCnyes(item.symbol); } catch (e) { return null; }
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
    const cached = LS.get(cacheKey, null);
    if (cached && cached.savedDate === todayIso() && cached.bars && cached.bars.length > 30) return cached.bars;
    let bars = [];
    try {
      const dataId = kind === 'STOCK' ? symbol.toUpperCase() : (yahooSymbol || symbol);
      bars = parseFinmindBars(await finmind('USStockPrice', dataId, addDaysIso(todayIso(), -730), todayIso()));
    } catch (e) { bars = []; }
    if (bars.length) LS.set(cacheKey, { savedDate: todayIso(), bars });
    else if (cached && cached.bars) bars = cached.bars;
    return bars;
  }

  // ---------- news (Cnyes attempt → FinMind per-stock → honest fallback) ----------
  const NEWS_TIER1 = ['CPI', '通膨', '消費者物價', 'FOMC', 'Fed', '聯準會', '升息', '降息', '非農', '就業報告', '央行', '黃仁勳', '輝達', '台積電法說', '台積電財報', '關稅', '重大訊息', '熔斷', '停牌'];
  const NEWS_TIER2 = ['台積電', '半導體', 'AI', '匯率', '台幣', '油價', '美股', '那斯達克'];
  function keywordHit(title, keyword) {
    if (!keyword) return false;
    const isLatin = [...keyword].every(ch => ch.charCodeAt(0) < 128);
    if (isLatin) {
      const esc = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp('(?<![A-Za-z])' + esc + '(?![A-Za-z])', 'i').test(title);
    }
    return title.includes(keyword);
  }
  function newsTierOf(title, tier1, tier2) {
    if (tier1.some(k => keywordHit(title, k))) return 1;
    if (tier2.some(k => keywordHit(title, k))) return 2;
    return 0;
  }
  function parseCnyesNews(json, tier1, tier2) {
    const items = (json && json.items && json.items.data) || (json && json.data) || [];
    const out = [];
    for (const it of items) {
      const title = String(it.title || '').trim();
      if (!title) continue;
      out.push({ title, source: '鉅亨網', epochSec: it.publishAt || it.publish_at || 0,
        url: it.newsId ? 'https://news.cnyes.com/news/id/' + it.newsId : (it.url || ''),
        tier: newsTierOf(title, tier1, tier2) });
    }
    return out;
  }
  function dedupeNews(items) {
    const keyOf = t => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const sorted = items.slice().sort((a, b) => b.epochSec - a.epochSec);
    const kept = [], keptKeys = [];
    for (const item of sorted) {
      const key = keyOf(item.title);
      if (!key) continue;
      const dup = keptKeys.some(k => {
        if (k === key) return true;
        const shorter = Math.min(k.length, key.length);
        let prefix = 0;
        while (prefix < shorter && k[prefix] === key[prefix]) prefix++;
        return prefix >= 12 && prefix >= shorter * 0.7;
      });
      if (!dup) { kept.push(item); keptKeys.push(key); }
    }
    return kept;
  }
  async function fetchNews(tier1, tier2, watchCodes) {
    tier1 = tier1 || NEWS_TIER1; tier2 = tier2 || NEWS_TIER2;
    const all = [];
    let sourceNote = '';
    try {
      all.push(...parseCnyesNews(await fetchJson('https://news.cnyes.com/api/v3/news/category/headline?limit=30', { timeoutMs: 8000 }), tier1, tier2));
      if (all.length) sourceNote = '鉅亨網頭條';
    } catch (e) { /* CORS-blocked; FinMind fallback */ }
    if (!all.length) {
      const codes = [...new Set(['2330', '2317', '2454', '2308'].concat(watchCodes || []))].slice(0, 8);
      const start = addDaysIso(todayIso(), -2);
      for (const code of codes) {
        try {
          const rows = await finmind('TaiwanStockNews', code, start, todayIso());
          for (const r of rows) {
            const title = String(r.title || '').trim();
            if (!title) continue;
            const epoch = r.date ? Math.floor(Date.parse(String(r.date).replace(' ', 'T') + '+08:00') / 1000) : 0;
            all.push({ title, source: String(r.source || 'FinMind'), epochSec: isNaN(epoch) ? 0 : epoch,
              url: String(r.link || ''), tier: newsTierOf(title, tier1, tier2) });
          }
        } catch (e) { /* next code */ }
        await sleep(150);
      }
      if (all.length) sourceNote = 'FinMind 個股新聞（權值股＋自選）';
    }
    return { items: dedupeNews(all), sourceNote };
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
    const events = [
      { epochSec: etEpoch(2027, 1, 13, 8, 30), nameZh: '美國 CPI（12月）', country: '美', stars: 3, forecast: '', previous: '', actual: '', ffTitle: 'CPI m/m' },
      { epochSec: etEpoch(2027, 1, 27, 14, 0), nameZh: 'FOMC 利率決議', country: '美', stars: 3, forecast: '', previous: '', actual: '', ffTitle: 'Federal Funds Rate' }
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
  async function fetchCalendar() {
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
    return { events: result.filter(e => e.epochSec >= cutoff).sort((a, b) => a.epochSec - b.epochSec),
      ffOk: ff.length > 0 };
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

  // ---------- trading calendar helpers ----------
  function tradingDatesFromBars(bars, count, uptoIso) {
    return bars.filter(b => !uptoIso || b.date <= uptoIso).slice(-count).map(b => b.date);
  }

  global.TwData = {
    LS, num, longNum, rocToIso, todayIso, nowSec, addDaysIso, ymdOf, dowMon1,
    fetchText, fetchJson, finmindUsable: () => finmindUsable,
    fetchQuotes, fetchCnyesQuotes, fetchMisQuotes, quoteChangePct, intradayAvgPrice, turnoverKey,
    misUsable: () => misUsable,
    fetchNameIndex, fetchTurnoverPool, loadSectors, sectorUniverse,
    fetchBars, fetchIndexBars, mergeBars,
    fetchMinutes, fetchTwMinutes, fetchTaiexMinutes, fetchTxfMinutes, fetchTxfQuote,
    fetchInstiSeries, cachedInstiSeries, fetchLatestInstiDay, fetchLatestTrust, fetchLatestBfi82u,
    fetchMarginSnapshot, fetchMarginStockFinmind, fetchLatestSbl, fetchBreadth,
    fetchFuturesLatest,
    fetchHolderChanges, computeBigHolderRankings, loadTdccSnapshot,
    fetchUsQuote, fetchUsBars,
    fetchNews, NEWS_TIER1, NEWS_TIER2, newsTierOf,
    fetchCalendar, fetchValuation, tradingDatesFromBars
  };
})(window);

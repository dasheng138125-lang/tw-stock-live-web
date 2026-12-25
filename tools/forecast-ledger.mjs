// Forecast self-verification loop (user 2026-12-24 00:16):
// 「預測漲或跌…每天確認預測是否正確，看準度，不準自己調整」
// + clarification: 個股也要檢查勝率，只看方向，不用精準趴數。
//
// Ledger: data/forecast-ledger.json — every post-close forecast for the
// index + a fixed 10-stock sample + that day's 精選 picks, recorded with
// date / up-probability / predicted close+range / params used. Next
// trading day after close, verify direction only (upProb>=50 vs actual
// up/down) — direction hit rate is the primary metric, magnitude is
// recorded for reference but never gated on.
//
// Self-adjustment procedure (tune, run weekly Fri):
//   1. Require >=20 verified index entries before any change (never
//      overfit a single day / tiny sample).
//   2. Grid k in {20,30,40,60,80} x weight variants, walk-forward:
//      index last 250d + pooled sample stocks last 120d each.
//   3. Ship new params to data/forecast-params.json ONLY if combined
//      direction hit rate improves >=2pp over current params AND
//      Brier is not worse. Otherwise keep and log the evaluation.
//   4. Every evaluation (kept or changed) is appended to
//      ledger.adjustments with evidence numbers.
//
// Modes: record | verify | tune | all | seed-tonight
// Run by .github/workflows/forecast-ledger.yml (14:10 verify,
// 17:10 record after snapshot refresh, Fri tune) and the daily
// 14:00 Muse cron (report). Idempotent: re-runs never duplicate.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const Forecast = require(path.join(ROOT, 'js/forecast.js'));

const LEDGER_PATH = path.join(ROOT, 'data/forecast-ledger.json');
const PARAMS_PATH = path.join(ROOT, 'data/forecast-params.json');
const CACHE_PATH = path.join(ROOT, 'data/forecast-bars-cache.json');
const INDEX_PATH = path.join(ROOT, 'data/index-bars.json');
const FEED_PATH = path.join(ROOT, 'data/live_feed.json');

// Fixed per-stock sample: large, liquid, Taiwan supply-chain core.
// Daily 精選 picks from the feed are added on top (cap 5).
export const SAMPLE = [
  ['2330', '台積電'], ['2454', '聯發科'], ['2317', '鴻海'], ['2382', '廣達'],
  ['2308', '台達電'], ['3034', '聯詠'], ['3231', '緯創'], ['2379', '瑞昱'],
  ['2603', '長榮'], ['2881', '富邦金'],
];

export function taipeiToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(now);
}
export function nextWeekday(iso) {
  const d = new Date(iso + 'T12:00:00Z');
  do { d.setUTCDate(d.getUTCDate() + 1); } while ([0, 6].includes(d.getUTCDay()));
  return d.toISOString().slice(0, 10);
}
const r2 = x => x == null ? null : Math.round(x * 100) / 100;

function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}
function writeJson(p, obj) { fs.writeFileSync(p, JSON.stringify(obj, null, 1) + '\n'); }

export function loadLedger() {
  return readJson(LEDGER_PATH, { version: 1, entries: [], adjustments: [], stats: null });
}
export function loadParams() {
  const p = readJson(PARAMS_PATH, null);
  return Forecast.normParams(p || undefined);
}

export function indexBars() {
  const d = readJson(INDEX_PATH, null);
  if (!d || !d.dates) return [];
  return d.dates.map((date, i) => ({
    date, open: d.o[i], high: d.h[i], low: d.l[i], close: d.c[i],
    volumeShares: d.v ? d.v[i] : 0,
  })).filter(b => b.close > 0);
}

// --- TWSE STOCK_DAY (listed stocks only; sample+picks are listed) ---
function rocToIso(s) {
  const m = String(s).match(/(\d+)\/(\d+)\/(\d+)/);
  if (!m) return null;
  return `${Number(m[1]) + 1911}-${m[2]}-${m[3]}`;
}
const num = s => { const v = parseFloat(String(s).replace(/,/g, '')); return Number.isFinite(v) ? v : null; };
export function parseStockDay(j) {
  const fields = (j && j.fields) || [];
  const ix = name => fields.findIndex(f => f.includes(name));
  const iDate = ix('日期'), iVol = ix('成交股數'), iOpen = ix('開盤'), iHigh = ix('最高'),
    iLow = ix('最低'), iClose = ix('收盤');
  const out = [];
  for (const r of (j && j.data) || []) {
    const date = rocToIso(r[iDate]); const close = num(r[iClose]);
    if (!date || close == null) continue;
    out.push({ date, open: num(r[iOpen]) ?? close, high: num(r[iHigh]) ?? close,
      low: num(r[iLow]) ?? close, close, volumeShares: iVol >= 0 ? (num(r[iVol]) || 0) : 0 });
  }
  return out;
}
async function fetchMonth(code, yyyymm) {
  const url = `https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=${yyyymm}01&stockNo=${code}&response=json`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(20000) });
      if (r.ok) return parseStockDay(await r.json());
    } catch { /* retry */ }
    await new Promise(res => setTimeout(res, 800 * (attempt + 1)));
  }
  return [];
}
function monthsBack(n, fromIso) {
  const [y, m] = fromIso.split('-').map(Number);
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    out.push(`${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}
// Bars cache: seed 13 months once per code, then refresh last 2 months.
export async function stockBars(code, today, cache) {
  let bars = cache[code] || [];
  const needSeed = bars.length < 200;
  const months = monthsBack(needSeed ? 13 : 2, today);
  const byDate = new Map(bars.map(b => [b.date, b]));
  for (const ym of months) {
    for (const b of await fetchMonth(code, ym)) byDate.set(b.date, b);
    await new Promise(res => setTimeout(res, 250));
  }
  bars = [...byDate.values()].sort((a, b) => a.date < b.date ? -1 : 1).slice(-320);
  cache[code] = bars;
  return bars;
}

// TXF night-session % vs day settlement (Cnyes, same fields as
// js/data.js fetchTxfQuote). Record runs 17:10 Taipei, night session
// (15:00-05:00) already live; guard the hour so a manual daytime run
// never mistakes the day-session change for the night move.
export async function fetchTxfNightPct(now = new Date()) {
  const hour = Number(new Intl.DateTimeFormat('en-GB',
    { timeZone: 'Asia/Taipei', hour: '2-digit', hour12: false }).format(now));
  if (!(hour >= 15 || hour < 5)) return null;
  try {
    const r = await fetch('https://ws.api.cnyes.com/ws/api/v1/quote/quotes/TWF:TXF:FUTURES',
      { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) return null;
    const j = await r.json();
    const row = Array.isArray(j && j.data) ? j.data[0] : j && j.data;
    if (!row) return null;
    const pct = num(row['56']);
    if (pct != null) return pct;
    const price = num(row['6']), settle = num(row['21']);
    return (price != null && settle) ? (price / settle - 1) * 100 : null;
  } catch { return null; }
}

export function makeEntry({ date, symbol, name, bars, params, nightPct = null }) {
  const last = bars[bars.length - 1];
  if (!last || last.date !== date) return null;
  const base = Forecast.forecast(bars, bars.length - 1, params);
  if (!base) return null;
  // Night blend (user 2026-12-24): record the ADJUSTED forecast the
  // page shows, plus nightPct/nightAdj/baseUpProb for audit. Snapshot
  // at record time (17:10); page keeps updating as night moves.
  const weight = symbol === 'TAIEX'
    ? Forecast.NIGHT_WEIGHT_INDEX : Forecast.NIGHT_WEIGHT_STOCK;
  const f = Forecast.nightAdjust(base, nightPct, { weight });
  return {
    id: `${date}|${symbol}`, date, targetDate: nextWeekday(date),
    symbol, name, close: r2(last.close),
    upProb: r2(f.upProb), avgRet: r2(f.avgRet),
    predClose: r2(f.candle.close), rangeLo: r2(f.candle.closeLo), rangeHi: r2(f.candle.closeHi),
    nightPct: f.night ? r2(f.night.pct) : null,
    nightAdj: f.night ? r2(f.night.adjRet) : null,
    baseUpProb: f.night ? r2(f.night.baseUpProb) : null,
    params: { k: params.k, weights: params.weights },
    actualClose: null, actualRet: null, hit: null, verifiedAt: null,
  };
}

// Direction-only verification: predicted up = upProb>=50.
export function verifyEntry(entry, actualClose, today) {
  if (actualClose == null || !(actualClose > 0)) return false;
  entry.actualClose = r2(actualClose);
  entry.actualRet = r2((actualClose / entry.close - 1) * 100);
  entry.hit = (entry.upProb >= 50) === (actualClose > entry.close);
  entry.verifiedAt = today;
  return true;
}

export function computeStats(entries) {
  const verified = entries.filter(e => e.hit != null)
    .sort((a, b) => a.targetDate < b.targetDate ? -1 : 1);
  const window = (list, n) => {
    const w = list.slice(-n);
    if (!w.length) return null;
    const hits = w.filter(e => e.hit).length;
    const ups = w.filter(e => e.actualRet > 0).length;
    return {
      n: w.length, hits,
      hitRate: r2(hits / w.length * 100),
      baseRate: r2(Math.max(ups, w.length - ups) / w.length * 100),
    };
  };
  const idx = verified.filter(e => e.symbol === 'TAIEX');
  const stk = verified.filter(e => e.symbol !== 'TAIEX');
  return {
    updatedAt: taipeiToday(),
    index: { last20: window(idx, 20), last60: window(idx, 60), all: window(idx, 1e9) },
    stocks: { last20: window(stk, 20), last60: window(stk, 60), all: window(stk, 1e9) },
    all: { last20: window(verified, 20), last60: window(verified, 60), all: window(verified, 1e9) },
    pending: entries.filter(e => e.hit == null).length,
  };
}

// feed.picks shape: { basisDate, picks: [{code,name}, ...] } (older
// shapes: {list:[...]} or a bare array). Never assume .slice exists —
// a shape mismatch crashed both 2026-12-24 Actions runs and the whole
// day's forecast went unrecorded.
export function picksFromFeed(feed) {
  const raw = (feed && feed.picks && (feed.picks.picks || feed.picks.list)) || (feed && feed.picks) || [];
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 5).map(p => [p && p.code, p && p.name])
    .filter(([c]) => c && /^\d{4}$/.test(c));
}

async function record(ledger, today) {
  const params = loadParams();
  const feed = readJson(FEED_PATH, {});
  const added = [];
  const has = id => ledger.entries.some(e => e.id === id);

  const nightPct = await fetchTxfNightPct();
  const ib = indexBars();
  const iLast = ib[ib.length - 1];
  // Record date: normally today, once the snapshot carries today's
  // close (17:10 run, after the 16:30 snapshot refresh) — never record
  // a stale-date forecast as today's. Catch-up: if the last trading
  // day went unrecorded (Actions crash) and its target session has not
  // traded yet (today is a holiday/weekend per feed.date still on the
  // last session), record it under its own date, stamped recordedAt.
  // Once the target session has traded, no backfill.
  let recordDate = null;
  if (iLast && iLast.date === today) recordDate = today;
  else if (iLast && iLast.date < today && feed.date === iLast.date &&
           today <= nextWeekday(iLast.date) && !has(`${iLast.date}|TAIEX`)) {
    recordDate = iLast.date;
  }
  if (!recordDate) return added;
  const stamp = e => { if (recordDate !== today) e.recordedAt = today; return e; };

  if (!has(`${recordDate}|TAIEX`)) {
    const e = makeEntry({ date: recordDate, symbol: 'TAIEX', name: '加權指數', bars: ib, params, nightPct });
    if (e) { ledger.entries.push(stamp(e)); added.push(e.id); }
  }

  const picks = picksFromFeed(feed);
  const symbols = [...new Map([...SAMPLE, ...picks]).entries()];
  const cache = readJson(CACHE_PATH, {});
  for (const [code, name] of symbols) {
    if (has(`${recordDate}|${code}`)) continue;
    const bars = await stockBars(code, today, cache);
    const e = makeEntry({ date: recordDate, symbol: code, name, bars, params, nightPct });
    if (e) { ledger.entries.push(stamp(e)); added.push(e.id); }
  }
  writeJson(CACHE_PATH, cache);
  return added;
}

async function verify(ledger, today) {
  const feed = readJson(FEED_PATH, {});
  const ib = indexBars();
  const indexCloseOn = date => {
    if (feed.date === date && feed.market?.taiex?.price) return feed.market.taiex.price;
    const b = ib.find(x => x.date === date);
    return b ? b.close : null;
  };
  const cache = readJson(CACHE_PATH, {});
  let cacheDirty = false;
  const done = [];
  for (const e of ledger.entries) {
    if (e.hit != null || e.targetDate > today) continue;
    let actual = null;
    if (e.symbol === 'TAIEX') {
      actual = indexCloseOn(e.targetDate);
      // Holiday target (e.g. forecast 12/24 -> target 12/25 休市):
      // retarget to the next index bar after the forecast date.
      if (actual == null && today > e.targetDate) {
        const nxt = ib.find(x => x.date > e.date);
        if (nxt && nxt.date <= today) { e.targetDate = nxt.date; actual = nxt.close; }
      }
    }
    else {
      if (feed.date === e.targetDate) {
        const row = (feed.pool || []).find(p => p.code === e.symbol);
        if (row) actual = row.price;
      }
      if (actual == null) {
        const bars = await stockBars(e.symbol, today, cache);
        cacheDirty = true;
        const b = bars.find(x => x.date === e.targetDate);
        if (b) actual = b.close;
        // Holiday: target was not a trading day — retarget to the
        // next bar after the forecast date once it exists.
        if (actual == null && today > e.targetDate) {
          const nxt = bars.find(x => x.date > e.date);
          if (nxt && nxt.date <= today) { e.targetDate = nxt.date; actual = nxt.close; }
        }
      }
    }
    if (verifyEntry(e, actual, today)) done.push(e.id);
  }
  if (cacheDirty) writeJson(CACHE_PATH, cache);
  return done;
}

// --- Self-adjustment: weekly walk-forward grid, ship only on clear win ---
const WEIGHT_VARIANTS = [
  null, // current
  [1, 1, 1, 1, 1, 1],          // equal
  [2.4, 0.8, 0.8, 0.5, 0.7, 0.7], // today-return heavier
  [1.6, 1.4, 1.4, 0.5, 0.7, 0.7], // MA-distance heavier
  [1.6, 0.8, 0.8, 1.2, 0.7, 0.7], // volume heavier
  [1.6, 0.8, 0.8, 0.5, 0.3, 1.4], // 5d-return heavier
];
export function evaluateParams(params, indexB, stockBarsList) {
  let hit = 0, total = 0, brier = 0;
  const bt = Forecast.backtest(indexB, 250, params);
  if (bt) { hit += bt.hitRate / 100 * bt.days; total += bt.days; brier += bt.brier * bt.days; }
  for (const bars of stockBarsList) {
    if (bars.length < 150) continue;
    const s = Forecast.backtest(bars, Math.min(120, bars.length - 90), params);
    if (s) { hit += s.hitRate / 100 * s.days; total += s.days; brier += s.brier * s.days; }
  }
  return total ? { hitRate: hit / total * 100, brier: brier / total, days: total } : null;
}
async function tune(ledger, today, force = false) {
  const verifiedIndex = ledger.entries.filter(e => e.symbol === 'TAIEX' && e.hit != null).length;
  const current = loadParams();
  if (!force && verifiedIndex < 20) {
    const log = { date: today, action: 'kept', reason: `verified index entries ${verifiedIndex} < 20, too early to tune`, params: current };
    ledger.adjustments.push(log);
    return log;
  }
  const cache = readJson(CACHE_PATH, {});
  const stockList = SAMPLE.map(([c]) => cache[c] || []);
  const ib = indexBars();
  const cur = evaluateParams(current, ib, stockList);
  let best = { params: current, ...cur };
  for (const k of [20, 30, 40, 60, 80]) {
    for (const w of WEIGHT_VARIANTS) {
      const p = Forecast.normParams({ k, weights: w || current.weights });
      const ev = evaluateParams(p, ib, stockList);
      if (ev && ev.hitRate > best.hitRate) best = { params: p, ...ev };
    }
  }
  const improve = best.hitRate - cur.hitRate;
  const ship = improve >= 2 && best.brier <= cur.brier + 1e-9 &&
    JSON.stringify(best.params) !== JSON.stringify(current);
  const log = {
    date: today, action: ship ? 'changed' : 'kept',
    reason: ship
      ? `walk-forward hit ${cur.hitRate.toFixed(1)}% -> ${best.hitRate.toFixed(1)}% (+${improve.toFixed(1)}pp), brier ${cur.brier.toFixed(3)} -> ${best.brier.toFixed(3)}`
      : `best grid hit ${best.hitRate.toFixed(1)}% vs current ${cur.hitRate.toFixed(1)}% (+${improve.toFixed(1)}pp < 2pp gate or brier worse)`,
    from: current, to: ship ? best.params : current,
    evidence: { current: cur, best: { hitRate: best.hitRate, brier: best.brier, days: best.days } },
  };
  if (ship) writeJson(PARAMS_PATH, { ...best.params, updatedAt: today, note: log.reason });
  ledger.adjustments.push(log);
  return log;
}

function seedTonight(ledger) {
  // 2026-12-23 post-close forecasts shown to the user that night.
  const seed = [
    { symbol: 'TAIEX', name: '加權指數', close: 37271.13, upProb: 57, avgRet: 0.05, predClose: 37320, rangeLo: 37137, rangeHi: 37485 },
    { symbol: '2330', name: '台積電', close: 2065, upProb: 48, avgRet: -0.21, predClose: 2065, rangeLo: 2042, rangeHi: 2084 },
    { symbol: '3023', name: '信邦', close: 315, upProb: 30, avgRet: -0.86, predClose: 312.05, rangeLo: 309.14, rangeHi: 316.17 },
  ];
  const added = [];
  for (const s of seed) {
    const id = `2026-12-23|${s.symbol}`;
    if (ledger.entries.some(e => e.id === id)) continue;
    ledger.entries.push({
      id, date: '2026-12-23', targetDate: '2026-12-24', ...s,
      params: Forecast.DEFAULT_PARAMS,
      actualClose: null, actualRet: null, hit: null, verifiedAt: null,
    });
    added.push(id);
  }
  return added;
}

async function main() {
  const mode = process.argv[2] || 'all';
  const today = taipeiToday();
  const ledger = loadLedger();
  const out = { mode, today };
  if (mode === 'seed-tonight') out.seeded = seedTonight(ledger);
  if (mode === 'verify' || mode === 'all') out.verified = await verify(ledger, today);
  if (mode === 'record' || mode === 'all') out.recorded = await record(ledger, today);
  if (mode === 'tune') out.tune = await tune(ledger, today, process.argv.includes('--force'));
  ledger.entries.sort((a, b) => a.id < b.id ? -1 : 1);
  ledger.stats = computeStats(ledger.entries);
  writeJson(LEDGER_PATH, ledger);
  if (!fs.existsSync(PARAMS_PATH)) {
    writeJson(PARAMS_PATH, { ...Forecast.DEFAULT_PARAMS, updatedAt: null, note: 'initial defaults' });
  }
  console.log(JSON.stringify(out, null, 1));
  console.log('stats', JSON.stringify(ledger.stats));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch(e => { console.error(e); process.exit(1); });
}

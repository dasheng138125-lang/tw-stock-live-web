// Loads the web app's pure-logic modules in Node with browser shims.
// Single source of truth: the exact same JS files the browser runs
// (indicators/score/verdict/paper/weeklypicks/livejudge/intradaysignals/
// tightwatch/data) — no divergent server reimplementation of rules.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Env overrides for GitHub Actions layout (2026-12-22 migration): the
// scanner lives in <repo>/server/ and the web root IS the repo root,
// so TW_WEB_DIR=<repo> TW_STATE_DIR=<repo>/server/state. Local VM
// layout (../web + ./state) stays the default for rollback.
export const WEB_DIR = process.env.TW_WEB_DIR
  ? path.resolve(process.env.TW_WEB_DIR)
  : path.resolve(HERE, '..', 'web');
export const STATE_DIR = process.env.TW_STATE_DIR
  ? path.resolve(process.env.TW_STATE_DIR)
  : path.join(HERE, 'state');
fs.mkdirSync(STATE_DIR, { recursive: true });

// ---- file-backed localStorage shim (data.js LS cache persists across runs)
const LS_FILE = path.join(STATE_DIR, 'ls_cache.json');
let lsMap = {};
try { lsMap = JSON.parse(fs.readFileSync(LS_FILE, 'utf8')) || {}; } catch (e) { lsMap = {}; }
let lsDirty = false;
const localStorageShim = {
  getItem(k) { return Object.prototype.hasOwnProperty.call(lsMap, k) ? lsMap[k] : null; },
  setItem(k, v) { lsMap[k] = String(v); lsDirty = true; },
  removeItem(k) { delete lsMap[k]; lsDirty = true; },
  clear() { lsMap = {}; lsDirty = true; },
  key(i) { return Object.keys(lsMap)[i] ?? null; },
  get length() { return Object.keys(lsMap).length; }
};
export function flushLocalStorage() {
  if (lsDirty) {
    const tmp = LS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(lsMap));
    fs.renameSync(tmp, LS_FILE);
    lsDirty = false;
  }
  flushIdb();
}

// ---- file-backed IndexedDB shim ----
// data.js caches daily bars in IndexedDB (LS fallback only when IDB
// read misses, and writes go to IDB + LS.remove). Node has no
// indexedDB, so IDB was permanently "broken" server-side and every
// tick refetched 6 months of bars for all ~200 pool stocks — the
// dominant tick cost (99–127s work ticks, 2026-12-22). This shim
// implements exactly the IDB subset data.js uses (open /
// onupgradeneeded / createObjectStore / transaction / get / put),
// persisted to state/idb_cache.json, so server cache behavior
// matches a warm browser: bars serve cache-first intraday and only
// the current month refetches after the official close publishes.
const IDB_FILE = path.join(STATE_DIR, 'idb_cache.json');
let idbMap = {};
try { idbMap = JSON.parse(fs.readFileSync(IDB_FILE, 'utf8')) || {}; } catch (e) { idbMap = {}; }
let idbDirty = false;
function flushIdb() {
  if (!idbDirty) return;
  const tmp = IDB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(idbMap));
  fs.renameSync(tmp, IDB_FILE);
  idbDirty = false;
}
function idbRequest(run) {
  const req = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
  setTimeout(() => {
    try { req.result = run(); if (req.onsuccess) req.onsuccess({ target: req }); }
    catch (e) { req.error = e; if (req.onerror) req.onerror({ target: req }); }
  }, 0);
  return req;
}
const idbDb = {
  createObjectStore() { return {}; },
  transaction() {
    const tx = { oncomplete: null, onerror: null, onabort: null,
      objectStore() {
        return {
          get(key) {
            return idbRequest(() => (Object.prototype.hasOwnProperty.call(idbMap, key) ? idbMap[key] : null));
          },
          put(value, key) {
            const req = idbRequest(() => { idbMap[key] = value; idbDirty = true; return key; });
            setTimeout(() => { if (tx.oncomplete) tx.oncomplete({ target: tx }); }, 0);
            return req;
          }
        };
      } };
    return tx;
  }
};
const indexedDbShim = {
  open() {
    const req = { result: idbDb, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
    setTimeout(() => {
      try {
        if (req.onupgradeneeded) req.onupgradeneeded({ target: req });
        if (req.onsuccess) req.onsuccess({ target: req });
      } catch (e) { req.error = e; if (req.onerror) req.onerror({ target: req }); }
    }, 0);
    return req;
  }
};

// ---- fetch shim: relative 'data/...' reads from the web repo on disk
const realFetch = globalThis.fetch;
async function shimFetch(url, opts) {
  const u = String(url);
  if (!/^https?:\/\//i.test(u)) {
    const rel = u.replace(/^\.?\//, '').split('?')[0];
    const file = path.join(WEB_DIR, rel);
    try {
      const text = fs.readFileSync(file, 'utf8');
      return { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text) };
    } catch (e) {
      return { ok: false, status: 404, text: async () => '', json: async () => { throw e; } };
    }
  }
  const headers = Object.assign({ 'User-Agent': 'Mozilla/5.0 (tw-stock-live server scanner)' }, (opts && opts.headers) || {});
  return realFetch(u, Object.assign({}, opts, { headers }));
}

globalThis.window = globalThis;
globalThis.localStorage = localStorageShim;
globalThis.fetch = shimFetch;
globalThis.indexedDB = indexedDbShim;

const MODULES = [
  'js/livejudge.js',      // TaipeiTime, PaperIntraday, LiveJudge
  'js/indicators.js',     // Indicators
  'js/score.js',          // ChipsVerdict, BullBear
  'js/verdict.js',        // TickSize, RiskReward, PatternVerdict
  'js/paper.js',          // PaperEngine, PaperCandidate, PaperScan, AlertScan, PositionAlerts
  'js/weeklypicks.js',    // WeeklyPicksEngine
  'js/intradaysignals.js',// IntradaySignals
  'js/tightwatch.js',     // TightWatch
  'js/data.js'            // TwData
];

export function loadEngines() {
  for (const rel of MODULES) {
    const code = fs.readFileSync(path.join(WEB_DIR, rel), 'utf8');
    // IIFEs attach to `window` param === globalThis here.
    new Function(code)();
  }
  const g = globalThis;
  const need = ['TaipeiTime', 'LiveJudge', 'PaperIntraday', 'Indicators', 'ChipsVerdict',
    'BullBear', 'PatternVerdict', 'TickSize', 'RiskReward', 'PaperEngine', 'PaperCandidate',
    'PaperScan', 'AlertScan', 'PositionAlerts', 'WeeklyPicksEngine', 'IntradaySignals',
    'TightWatch', 'TwData'];
  for (const n of need) if (!g[n]) throw new Error('engine module missing: ' + n);
  return {
    TT: g.TaipeiTime, D: g.TwData, LiveJudge: g.LiveJudge, PaperIntraday: g.PaperIntraday,
    Indicators: g.Indicators, ChipsVerdict: g.ChipsVerdict, BullBear: g.BullBear,
    PatternVerdict: g.PatternVerdict, TickSize: g.TickSize, RiskReward: g.RiskReward,
    PaperEngine: g.PaperEngine, PaperCandidate: g.PaperCandidate, PaperScan: g.PaperScan, PaperTech: g.PaperTech,
    AlertScan: g.AlertScan, PositionAlerts: g.PositionAlerts,
    WeeklyPicksEngine: g.WeeklyPicksEngine, IntradaySignals: g.IntradaySignals,
    TightWatch: g.TightWatch
  };
}

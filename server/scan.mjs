// Server-side sync scanner for 台股即時看盤 web.
// Runs the SAME engine modules as the browser (see loader.mjs) on a
// 5-minute slot grid and publishes data/live_feed.json to GitHub Pages,
// so every web device reads one shared, always-current result set.
//
// Fairness (unchanged from the in-page rules): penguin trades and
// 卡位提醒 only execute inside their slot window on prices seen then;
// missed slots are marked 未執行 and never backfilled. Intraday signal
// lists replay over the full day's minutes (deterministic observation).
//
// Usage: node scan.mjs --tick   (scheduler entry; self-decides due work)
//        node scan.mjs --once   (force one full pass now)
//        node scan.mjs --dry    (compute feed, do not publish/commit)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadEngines, flushLocalStorage, WEB_DIR, STATE_DIR } from './loader.mjs';
import { createPaperValidation } from './paper-validation.mjs';
import { processHeavyPush } from './line-heavy.mjs';
import { processWatchPush, fetchWatchlist } from './line-watch.mjs';
import { decidePenguinBreakout, trailingLevelOf, PENGUIN_RULE_VERSION } from './penguin-breakout.mjs';

const E = loadEngines();
const { TT, D } = E;
const PENGUIN_START = '2026-12-22';
const FEED_PATH = path.join(WEB_DIR, 'data', 'live_feed.json');
const STATE_PATH = path.join(STATE_DIR, 'server_state.json');
const LOCK_PATH = path.join(STATE_DIR, 'scan.lock');
const LOG_PATH = path.join(STATE_DIR, 'scan.log');
const RUN_BUDGET_MS = 320000; // Top200 pool (2026-12-21 scope update)
const runStart = Date.now();
const overBudget = () => Date.now() - runStart > RUN_BUDGET_MS;
// Phase timing (2026-12-22 tick profiling): mark(name) closes the
// previous phase; the tick-done log line carries the breakdown so
// slow slots are diagnosable from scan.log alone.
const phaseMarks = [];
let phaseLast = runStart, phaseName = 'boot';
function mark(next) {
  const now = Date.now();
  phaseMarks.push(phaseName + '=' + Math.round((now - phaseLast) / 100) / 10 + 's');
  phaseLast = now; phaseName = next;
}
const phaseSummary = () => { mark('end'); return phaseMarks.join(' '); };

function log(msg) {
  const line = new Date().toISOString() + ' ' + msg + '\n';
  try {
    fs.appendFileSync(LOG_PATH, line);
    const lines = fs.readFileSync(LOG_PATH, 'utf8').split('\n');
    if (lines.length > 2200) fs.writeFileSync(LOG_PATH, lines.slice(-2000).join('\n'));
  } catch (e) { /* log best-effort */ }
  console.log(line.trim());
}

// Forward paper validation (user 2026-12-22 「先紙上驗證一陣子」): A vs C
// strategies on live-seen data, 10 trading days, separate state file.
// Fed from buildSignalsByCode's fresh replay cache each tick.
const PV = createPaperValidation({
  statePath: path.join(STATE_DIR, 'paper-validation.json'),
  reportsDir: path.join(path.dirname(STATE_DIR), 'paper-reports'),
  summaryPath: path.join(WEB_DIR, 'data', 'paper_validation.json'),
  log
});
let paperCache = new Map();
let paperSummaryChanged = false;

// Server penguin starts 09:15 (user 2026-12-22 07:09 「伺服器企鵝改成9點15
// 開始操作」): decision scans every 5 min from 09:15, aligned with the
// 卡位 grid, extended to 13:30/52 slots (user 2026-12-24, from
// 2026-12-28; 12/25 closed); trade window 09:15–13:35 live-seen only.
// Server-only override — the shared PaperScan (09:30, 43 slots) still
// drives the web local penguin, and the APK penguin is untouched.
const serverPaperSlots = today => E.AlertScan.slotsForDate(today);
// Weekday market closures: no slots run, none marked 未執行.
// TWSE holiday schedule (2026-12-25 + full 2027 weekday closures,
// verified 2026-12-28 vs twse.com.tw/holidaySchedule). 2027-01-01 Fri
// closed, 2027-01-04 Mon first trading day. Mirror in js/app.js.
const MARKET_CLOSED_DATES = new Set(['2026-12-25','2027-01-01','2027-02-02','2027-02-03','2027-02-04','2027-02-05','2027-02-08','2027-02-09','2027-02-10','2027-03-01','2027-04-05','2027-04-06','2027-04-30','2027-06-09','2027-09-15','2027-09-28','2027-10-11','2027-10-25','2027-12-24','2027-12-31']);
const SERVER_TRADE_START_MIN = 555, SERVER_TRADE_END_MIN = 815;
const serverPaperLabel = s => E.AlertScan.slotLabel(s);
const serverPaperDeadline = s => E.AlertScan.slotDeadline(s);

// ---------- state ----------
function freshPenguin(today) {
  return { cash: E.PaperEngine.START_CASH, holdings: [], trades: [], weeklyReports: [],
    lastSettlementFriday: '', weekStartAssets: E.PaperEngine.START_CASH,
    lastDecisionDate: '', startedDate: today,
    ruleVersion: PENGUIN_RULE_VERSION, ruleSince: today };
}
function loadState() {
  let st = null;
  try { st = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')); } catch (e) { st = null; }
  if (!st || typeof st !== 'object') st = {};
  st.slots = st.slots || {};              // {date: {alert:{label:st}, paper:{label:st}}}
  st.alertsByDate = st.alertsByDate || {}; // {date: [alertRec]}
  st.picksArchive = st.picksArchive || [];
  st.penguin = st.penguin || null;
  st.lastFeedAt = st.lastFeedAt || 0;
  st.lastError = st.lastError || null;
  st.eveningRefreshDate = st.eveningRefreshDate || '';
  st.firstRunMinByDate = st.firstRunMinByDate || {};
  return st;
}
function saveState(st) {
  const tmp = STATE_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(st));
  fs.renameSync(tmp, STATE_PATH);
}
// Boot id distinguishes a lock orphaned by a VM crash/reboot (holder
// process is gone, pid may even be reused) from a live concurrent
// tick: after a reboot the first tick must run immediately, not wait
// out the lock TTL (2026-12-22 outage hardening).
function bootId() {
  try { return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); }
  catch (e) { return ''; }
}
function acquireLock() {
  try {
    const raw = fs.readFileSync(LOCK_PATH, 'utf8');
    const lk = JSON.parse(raw);
    const sameBoot = !lk.bootId || lk.bootId === bootId();
    if (sameBoot && Date.now() - lk.at < 7 * 60 * 1000 && lk.pid !== process.pid) return false;
  } catch (e) { /* no lock */ }
  fs.writeFileSync(LOCK_PATH, JSON.stringify({ pid: process.pid, at: Date.now(), bootId: bootId() }));
  return true;
}
function releaseLock() { try { fs.unlinkSync(LOCK_PATH); } catch (e) {} }

// ---------- time helpers (mirror app.js) ----------
const nowSec = () => D.nowSec();
const todayIso = () => D.todayIso();
function taipeiNowMinutes() {
  const p = TT.taipeiParts(nowSec());
  return p.h * 60 + p.mi;
}
const hmNow = () => TT.hms(nowSec()).slice(0, 5);
function addDaysIso(iso, n) {
  const p = iso.split('-').map(Number);
  const d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  d.setUTCDate(d.getUTCDate() + n);
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
}

// ---------- per-run caches ----------
const computedCache = new Map();
let quotes = {};
let pool = [];
let sectorInfo = new Map();
let industryMap = {};
let nameIndex = new Map();
const quoteOf = code => quotes[String(code).toLowerCase()] || null;
function metaOf(code) {
  const m = nameIndex.get(code) || nameIndex.get(String(code).toUpperCase());
  if (m) return m;
  const sec = sectorInfo.get(code);
  const p = pool.find(x => x.code === code);
  return { code, name: (p && p.name) || (sec ? sec.name || code : code), ex: (p && p.ex) || (sec ? sec.ex : 'tse') };
}

// Mirror of app.js ensureComputed (score basis = last completed close).
// In-flight dedupe so parallel candidate building never computes the
// same stock twice (2026-12-22 tick speedup).
const computedInflight = new Map();
async function ensureComputed(code, ex, opts = {}) {
  const key = String(code).toUpperCase();
  if (computedCache.has(key) && !opts.force) return computedCache.get(key);
  if (computedInflight.has(key) && !opts.force) return computedInflight.get(key);
  const p = ensureComputedInner(code, ex, opts);
  computedInflight.set(key, p);
  try { return await p; } finally { computedInflight.delete(key); }
}
async function ensureComputedInner(code, ex, opts = {}) {
  const key = String(code).toUpperCase();
  const bars = await D.fetchBars(code, ex, { monthsBack: opts.full ? 13 : 6 });
  const quote = quoteOf(code);
  const liveBars = E.LiveJudge.completedBars(bars);
  const ind = E.Indicators.compute(liveBars);
  let series = D.cachedInstiSeries(code);
  const needChips = !series || series.length < 10 ||
    (series.length && series[series.length - 1].date < (liveBars.length ? liveBars[liveBars.length - 1].date : ''));
  if (needChips && liveBars.length >= 25) {
    // 40 trading days (app requests 20 but warm devices accumulate more
    // via cache merge; a cold server must fetch deeper so 法人 streaks
    // and weekly sums match a warm device's series).
    const dates = D.tradingDatesFromBars(liveBars, 40);
    series = await D.fetchInstiSeries(code, ex, dates, { alsoCodes: opts.alsoCodes || [] });
  }
  let chips = null;
  if (series && series.length) {
    const volLotsByDate = {};
    for (const b of liveBars) volLotsByDate[b.date] = Math.floor(b.volumeShares / 1000);
    chips = E.ChipsVerdict.assess(series, volLotsByDate);
  }
  const score = E.BullBear.score(liveBars, ind, chips);
  const verdict = E.PatternVerdict.analyze(liveBars, ind, score, series, false, false);
  const out = { code, ex, bars, liveBars, ind, score, verdict, chips, series, quote,
    dataDate: liveBars.length ? liveBars[liveBars.length - 1].date : null };
  computedCache.set(key, out);
  return out;
}

async function refreshQuotes(extraPairs) {
  const pairs = [];
  const seen = new Set();
  const add = (code, ex) => {
    const k = String(code).toLowerCase();
    if (seen.has(k)) return;
    seen.add(k); pairs.push({ code, ex });
  };
  add('t00', 'tse'); add('o00', 'otc');
  for (const p of pool) add(p.code, p.ex);
  for (const p of (extraPairs || [])) add(p.code, p.ex);
  try {
    const r = await D.fetchQuotes(pairs);
    if (r && r.quotes) Object.assign(quotes, r.quotes);
  } catch (e) { log('refreshQuotes failed: ' + e.message); }
}

// Mirror of app.js computePicks (basis-day pinned pool + holder merge).
async function computePicks(st, force) {
  const W = E.WeeklyPicksEngine;
  const basisDay = W.latestBasisDay(todayIso(), taipeiNowMinutes());
  const fridayIso = addDaysIso(W.mondayOf(basisDay), 4);
  const existing = st.picksArchive.find(r => W.archiveDateOf(r) === basisDay);
  const holder = await D.fetchHolderChanges(force).catch(() => null);
  const holderLatestIso = holder ? D.rocToIso(holder.latestWeek) : '';
  if (!force && existing && (existing.computedFor === todayIso() || basisDay < todayIso())) {
    const holderStale = holderLatestIso && existing.holderLatestWeekIso && holderLatestIso > existing.holderLatestWeekIso;
    const saturdayMerge = D.dowMon1(todayIso()) >= 6 && holderStale;
    if (!saturdayMerge) return existing;
  }
  try { const p = await D.fetchTurnoverPool(); if (p && p.length) pool = p; } catch (e) { /* keep */ }
  const inputs = [];
  const failedPool = [];
  const buildInput = async p => {
    const sec = sectorInfo.get(p.code);
    const c = await ensureComputed(p.code, p.ex, { alsoCodes: pool.filter(x => x.ex === 'tse').map(x => ({ code: x.code })) });
    if (!c || !c.bars.length) return null;
    const holderRec = holder && holder.changes[p.code] ? holder.changes[p.code] : null;
    // Basis-consistency: picks are scored as of the basis close. On a
    // trading day fetchBars may include today's partial bar; a device
    // that computed on the weekend (bars ending at basis) would rank
    // differently. Truncate to <= basisDay so the server result equals
    // the weekend computation on any day.
    const basisBars = c.bars.filter(b => b.date <= basisDay);
    return W.inputOf(p.code, p.name, p.ex, sec ? sec.industry : '', sec ? sec.isTech : false,
      basisBars, c.series, holderRec, fridayIso);
  };
  // Parallel input building, pool order preserved (rank tie-breaks
  // must not depend on completion order).
  const built = new Array(pool.length).fill(null);
  {
    let cursor = 0;
    const worker = async () => {
      while (cursor < pool.length) {
        if (overBudget()) return;
        const i = cursor++;
        built[i] = await buildInput(pool[i]).catch(() => null);
      }
    };
    await Promise.all(Array.from({ length: 8 }, () => worker()));
  }
  built.forEach((input, i) => { if (input) inputs.push(input); else failedPool.push(pool[i]); });
  if (overBudget()) log('picks: over budget, partial inputs ' + inputs.length);
  for (const p of failedPool) {
    if (overBudget()) break;
    const input = await buildInput(p).catch(() => null);
    if (input) inputs.push(input);
  }
  const holderPrevIso = holder ? D.rocToIso(holder.prevWeek) : '';
  const result = W.rank(inputs, fridayIso, basisDay, Date.now(), pool.length, holderLatestIso, holderPrevIso);
  result.computedFor = todayIso();
  result.poolBasisDate = basisDay;
  result.inputsCount = inputs.length;
  st.picksArchive = W.archiveMerge(st.picksArchive, result);
  return result;
}

// Mirror of app.js buildCandidates + attachMinutesFor.
async function buildCandidates() {
  // Parallel scoring (8 workers), pool order preserved in both the
  // list and the candidates map: decide() iterates the map, so its
  // insertion order is part of decision determinism.
  const built = new Array(pool.length).fill(null);
  let cursor = 0;
  const worker = async () => {
    while (cursor < pool.length) {
      if (overBudget()) return;
      const i = cursor++;
      const p = pool[i];
      const q = quoteOf(p.code);
      if (!q || q.livePrice == null) continue;
      const c = await ensureComputed(p.code, p.ex).catch(() => null);
      if (!c || !c.bars.length) continue;
      const sec = sectorInfo.get(p.code);
      const cand = E.PaperCandidate.fromBars(p.code, p.name, q.livePrice, c.bars, q,
        sec ? { industry: sec.industry, isTech: sec.isTech } : null, c.chips, c.series);
      if (cand) { cand.industry = industryMap[p.code] || null; built[i] = cand; }
    }
  };
  await Promise.all(Array.from({ length: 8 }, () => worker()));
  const candidates = {};
  const list = [];
  for (const cand of built) if (cand) { candidates[cand.code] = cand; list.push(cand); }
  return { candidates, list };
}
async function attachMinutesFor(cands, alertSlotMin, heldCodes) {
  const PE = E.PaperEngine, A = E.PositionAlerts;
  const targets = cands.filter(c => PE.dailyQualifies(c) || PE.qualityDailyQualifies(c) || A.dailyPrefilter(c) ||
    (heldCodes && heldCodes.has(c.code)));
  const now = nowSec();
  const scanEpoch = alertSlotMin != null
    ? E.PaperIntraday.sessionStartEpoch(now) + (alertSlotMin - 540) * 60
    : now;
  let cursor = 0;
  async function worker() {
    while (cursor < targets.length) {
      if (overBudget()) return;
      const c = targets[cursor++];
      const ex = metaOf(c.code).ex;
      const mins = await D.fetchTwMinutes(c.code, ex, c.prevClose).catch(() => null);
      const signal = alertSlotMin != null
        ? E.PaperIntraday.computeAlert(mins ? mins.points : [], c.price, scanEpoch)
        : E.PaperIntraday.compute(mins ? mins.points : [], c.price, scanEpoch);
      Object.assign(c, E.PaperCandidate.attachIntraday(c, signal));
    }
  }
  await Promise.all(Array.from({ length: 10 }, () => worker()));
  return targets.length;
}

// ---------- slot bookkeeping ----------
function daySlots(st, today) {
  if (!st.slots[today]) st.slots[today] = { alert: {}, paper: {} };
  return st.slots[today];
}
function markMissed(st, today, nowMin) {
  const ds = daySlots(st, today);
  const epochMin = st.firstRunMinByDate[today] || 0;
  // Slots whose whole window passed before the server's first run today
  // are 未執行 (server was not running) — honest, never backfilled.
  for (const s of E.AlertScan.slotsForDate(today)) {
    const label = E.AlertScan.slotLabel(s);
    if (!ds.alert[label] && nowMin > E.AlertScan.slotDeadline(s)) ds.alert[label] = 'missed';
  }
  // Penguin slots before the server penguin's start date are NOT missed —
  // the penguin has not started yet (2026-12-21 user confusion: the grid
  // showed 43×未執行 on the day before launch). Clear any pre-start marks
  // and only start missing-marking from PENGUIN_START onward.
  if (today < PENGUIN_START) {
    ds.paper = {};
  } else {
    for (const s of serverPaperSlots(today)) {
      const label = serverPaperLabel(s);
      if (!ds.paper[label] && nowMin > serverPaperDeadline(s)) ds.paper[label] = 'missed';
    }
  }
  return epochMin;
}
// Per-slot grid for the web UI: done | missed | pending | running.
// Pre-start penguin slots are all 'pending' (not yet launched), never missed.
function slotGrid(st, today, kind) {
  const ds = daySlots(st, today);
  const nowMin = taipeiNowMinutes();
  const slots = kind === 'paper' ? serverPaperSlots(today) : E.AlertScan.slotsForDate(today);
  const preStart = kind === 'paper' && today < PENGUIN_START;
  return slots.map(s => {
    const label = E.AlertScan.slotLabel(s);
    let status = preStart ? 'pending' : (ds[kind][label] || 'pending');
    if (status !== 'done' && status !== 'missed' && status !== 'running') status = 'pending';
    return { slot: label, status };
  });
}
function gridSummary(grid) {
  let done = 0, missed = 0, pending = 0, lastDone = null, next = null;
  for (const g of grid) {
    if (g.status === 'done') { done++; lastDone = g.slot; }
    else if (g.status === 'missed') missed++;
    else { pending++; if (!next) next = g.slot; }
  }
  return { done, missed, pending, total: grid.length, lastDone, next };
}
function dueAlertSlot(st, today, nowMin) {
  const ds = daySlots(st, today);
  const slot = E.AlertScan.currentSlot(nowMin);
  if (slot == null || !E.AlertScan.slotsForDate(today).includes(slot)) return null;
  if (ds.alert[E.AlertScan.slotLabel(slot)]) return null;
  return slot;
}
function duePaperSlot(st, today, nowMin) {
  const ds = daySlots(st, today);
  if (nowMin < SERVER_TRADE_START_MIN || nowMin > SERVER_TRADE_END_MIN) return null;
  for (const s of serverPaperSlots(today)) {
    const label = serverPaperLabel(s);
    if (nowMin >= s && nowMin <= serverPaperDeadline(s) && !ds.paper[label]) return s;
  }
  return null;
}

// ---------- slot execution ----------
async function executeAlertSlot(st, today, slotMin, shared) {
  const ds = daySlots(st, today);
  const label = E.AlertScan.slotLabel(slotMin);
  ds.alert[label] = 'running'; saveState(st);
  try {
    await refreshQuotes();
    const { candidates, list } = await buildCandidates();
    const heldCodes = new Set((st.penguin ? st.penguin.holdings : []).map(h => h.code));
    await attachMinutesFor(list, shared ? null : slotMin, heldCodes);
    if (!shared && E.AlertScan.currentSlot(taipeiNowMinutes()) !== slotMin) {
      ds.alert[label] = 'missed'; saveState(st);
      log('alert slot ' + label + ' missed (overran window)');
      return { candidates, list, fresh: [] };
    }
    const exOf = {};
    for (const p of pool) exOf[p.code] = p.ex;
    const prev = st.alertsByDate[today] || [];
    const [todayAlerts, fresh] = E.PositionAlerts.evaluate(list, prev, heldCodes, today, label, hmNow(), exOf);
    st.alertsByDate[today] = todayAlerts;
    ds.alert[label] = 'done';
    log('alert slot ' + label + ' done scanned=' + list.length + ' fresh=' + fresh.length);
    return { candidates, list, fresh };
  } catch (e) {
    ds.alert[label] = 'missed';
    st.lastError = 'alert slot ' + label + ': ' + e.message;
    log('alert slot ' + label + ' failed: ' + e.message);
    return { candidates: {}, list: [], fresh: [] };
  } finally { saveState(st); }
}

async function executePaperSlot(st, today, slotMin) {
  const ds = daySlots(st, today);
  const label = serverPaperLabel(slotMin);
  ds.paper[label] = 'running'; saveState(st);
  try {
    await refreshQuotes();
    const { candidates, list } = await buildCandidates();
    const heldCodes = new Set(st.penguin.holdings.map(h => h.code));
    await attachMinutesFor(list, null, heldCodes);
    // Server penguin breakout rules (user 2026-12-26): the trade
    // decision needs this tick's heavy signals, which exist only
    // after buildFeed — it runs there (decidePenguinBreakout), not
    // in the slot. The slot still scans candidates + 卡位 alerts and
    // keeps the 09:15-13:30 grid honest. Local/APK penguins keep
    // the old 卡位 lanes (PaperEngine.decide default) untouched.
    ds.paper[label] = 'done';
    // Shared slot: alerts evaluate on the same candidates (app parity).
    const exOf = {};
    for (const p of pool) exOf[p.code] = p.ex;
    const held2 = new Set(st.penguin.holdings.map(h => h.code));
    const prev = st.alertsByDate[today] || [];
    const [todayAlerts, fresh] = E.PositionAlerts.evaluate(list, prev, held2, today, label, hmNow(), exOf);
    st.alertsByDate[today] = todayAlerts;
    ds.alert[label] = 'done';
    log('paper slot ' + label + ' done scanned=' + list.length + ' alerts=' + fresh.length);
    return { candidates, list };
  } catch (e) {
    ds.paper[label] = 'missed';
    st.lastError = 'paper slot ' + label + ': ' + e.message;
    log('paper slot ' + label + ' failed: ' + e.message);
    return { candidates: {}, list: [] };
  } finally { saveState(st); }
}

// ---------- signals replay (pool ∪ picks ∪ holdings) ----------
function sigRefs(code, cand) {
  if (cand && cand.ma10Price != null) {
    return { stop: E.TickSize.floor(cand.ma10Price),
      target: cand.rrTargetPrice != null ? E.TickSize.floor(cand.rrTargetPrice) : null,
      rr: cand.riskRewardRatio != null ? cand.riskRewardRatio : null };
  }
  const c = computedCache.get(String(code).toUpperCase());
  if (!c) return { stop: null, target: null, rr: null };
  const ma10 = c.ind ? (Array.isArray(c.ind.ma10) ? c.ind.ma10[c.ind.ma10.length - 1] : c.ind.ma10) : null;
  const adv = c.verdict ? c.verdict.priceAdvice : null;
  const tgt = adv ? (adv.targetPrice ?? adv.riskRewardTargetPrice) : null;
  return { stop: ma10 != null ? E.TickSize.floor(ma10) : null,
    target: tgt != null ? E.TickSize.floor(tgt) : null,
    rr: adv && adv.riskRewardRatio != null ? adv.riskRewardRatio : null };
}
function sessionWindow(points) {
  // Mirror app.js sessionWindow: today's session points + start epoch.
  if (!points.length) return { points: [], start: 0, dateIso: null };
  const dateIso = TT.taipeiDateIso(points[points.length - 1].epochSec);
  const start = E.PaperIntraday.sessionStartEpoch(points[points.length - 1].epochSec);
  return { points: points.filter(p => p.epochSec >= start), start, dateIso };
}
async function buildSignalsByCode(st, candidatesByCode) {
  const today = todayIso();
  const W = E.WeeklyPicksEngine;
  const basisDay = W.latestBasisDay(today, taipeiNowMinutes());
  const entry = st.picksArchive.find(x => W.archiveDateOf(x) === basisDay) ||
    (st.picksArchive.length ? st.picksArchive[st.picksArchive.length - 1] : null);
  const scope = new Map();
  for (const p of pool) scope.set(String(p.code).toUpperCase(), metaOf(p.code));
  if (entry && entry.picks) for (const p of entry.picks) scope.set(String(p.code).toUpperCase(), metaOf(p.code));
  if (st.penguin) for (const h of st.penguin.holdings) scope.set(String(h.code).toUpperCase(), metaOf(h.code));
  const out = {};
  paperCache = new Map();
  const now = nowSec();
  // Minutes fetch is the bottleneck at Top200 — run 8 workers in parallel.
  const entries = [...scope.entries()];
  let cursor = 0;
  async function worker() {
    while (cursor < entries.length) {
      const [code, meta] = entries[cursor++];
      if (overBudget()) { log('signals: over budget at ' + code); return; }
      await oneSignal(code, meta);
    }
  }
  async function oneSignal(code, meta) {
    const q = quoteOf(code);
    if (!q || q.prevClose == null) return;
    const mins = await D.fetchTwMinutes(code, meta.ex, q.prevClose).catch(() => null);
    if (!mins || !mins.points || mins.points.length < 6) return;
    const sess = sessionWindow(mins.points.filter(p => p.epochSec <= now));
    if (sess.points.length < 6 || sess.dateIso !== today) return;
    // prevClose opts enable the 盤整洗盤 range gate (2026-12-21 whipsaw
    // rule) — identical to the web call sites.
    // Feed signals include the 09:00–09:25 1-min early lane （開盤搶先）;
    // paper validation markers below replay WITHOUT it (rules frozen).
    // 攻擊量 gate denominator: yesterday's actual total lots.
    let prevDayVolumeLots = null, prevDayPct = null;
    try {
      const cc = computedCache.get(String(code).toUpperCase()) || await ensureComputed(code, meta.ex);
      const done = cc && cc.liveBars ? cc.liveBars.filter(b => b.date < sess.dateIso && b.close > 0) : [];
      const yBar = done.length ? done[done.length - 1] : null;
      if (yBar && yBar.volumeShares > 0) prevDayVolumeLots = yBar.volumeShares / 1000;
      // Yesterday's % move for 昨漲停/昨跌停 badge (user 2026-12-24).
      if (done.length >= 2 && done[done.length - 2].close > 0) {
        prevDayPct = Math.round((yBar.close / done[done.length - 2].close - 1) * 10000) / 100;
      }
    } catch (e) { /* gate inert without yesterday volume */ }
    const rawSignals = E.IntradaySignals.replay(sess.points, sess.start, { prevClose: q.prevClose, earlyLane: true, gapLane: true, prevDayVolumeLots });
    const rawSignalsC = E.IntradaySignals.replay(sess.points, sess.start, { prevClose: q.prevClose });
    // Paper validation strategy A replays the same minutes with MA
    // crosses disabled (pre-MA engine) — minutes fetch is shared, the
    // extra replay is pure CPU on already-fetched points.
    const rawSignalsA = E.IntradaySignals.replay(sess.points, sess.start, { prevClose: q.prevClose, maCross: false });
    const c = computedCache.get(code);
    const ma10 = c && c.ind ? (Array.isArray(c.ind.ma10) ? c.ind.ma10[c.ind.ma10.length - 1] : c.ind.ma10) : null;
    const refs = sigRefs(code, candidatesByCode ? candidatesByCode[code] : null);
    // Feed slimming (2026-12-23): desc dropped (client recomputes it
    // verbatim via IntradaySignals.describe in TwData.normalizeFeed);
    // long-tail floats rounded (ratios/pcts 3dp, prices 2dp) — display
    // precision unchanged, ~40% smaller feed with bars5 arrays below.
    const r3 = v => v == null || typeof v !== 'number' ? v : Math.round(v * 1000) / 1000;
    const signals = rawSignals.map(s => {
      const side = s.buy ? 'BUY' : 'SELL';
      // Spread the raw engine signal first so any engine fields (e.g.
      // whipsaw/盤整 quality flags) propagate to devices unchanged.
      const rec = Object.assign({}, s, { code, name: meta.name || code, side, type: s.type, epochSec: s.epochSec,
        time: TT.hms(s.epochSec).slice(0, 5), price: s.price, industry: industryMap[code] || null,
        stop: refs.stop, target: refs.target, rr: refs.rr, seen: false });
      for (const k of Object.keys(rec)) if (typeof rec[k] === 'number' && !Number.isInteger(rec[k])) rec[k] = r3(rec[k]);
      rec.id = 'sig|' + today + '|' + code + '|' + side + '|' + s.type + '|' + rec.time;
      return rec;
    });
    // Slim feed (2026-12-21 perf audit): `signals` already spreads the
    // raw engine signal, so shipping `rawSignals` too duplicated every
    // record; web tight-watch reads `signals` now. bars5 keeps the
    // full day (MA10-break replay needs the first qualifying pair)
    // but only the fields TightWatch reads — close/vwap/endEpoch —
    // rounded to 2dp. This roughly halves signalsByCode.
    const r2 = v => v == null ? null : Math.round(v * 100) / 100;
    const fullBars5 = E.IntradaySignals.aggregate(sess.points, sess.start);
    // 加重提醒 scope (user 2026-12-25): stamp 開口多 membership on
    // attack-breakout signals; heavy push only inside 開口多.
    // Bars miss lots vs quote total (auction/odd-lot): pass missing
    // lots + pace fraction as of last bar; engine spreads by pace.
    const cumBarVol = fullBars5.reduce((s, b) => s + (b.volume || 0), 0);
    const cumVolMissingLots = q.volumeLots > 0 ? Math.max(0, q.volumeLots - cumBarVol) : 0;
    const lastBar = fullBars5[fullBars5.length - 1];
    const cumVolMissingFrac = lastBar ? E.IntradaySignals.paceFractionAtMinute(Math.floor(((lastBar.endEpoch + 8 * 3600) % 86400) / 60)) : 1;
    for (const rec of signals) {
      if (!rec.attackBreakout) continue;
      const info = E.IntradaySignals.gapLongEntryInfo(fullBars5, rec.epochSec,
        { industry: industryMap[code] || null, prevDayVolumeLots, cumVolMissingLots, cumVolMissingFrac });
      rec.gapLong = info != null && E.IntradaySignals.isHeavyIndustry(industryMap[code] || null, code); // 2026-12-28: non-tech heavy allowed (金融/ETF still out)
      rec.gapLongEpochSec = info ? info.epochSec : null;
      rec.heavyVolRatio = info && info.projVolRatio != null ? Math.round(info.projVolRatio * 1000) / 1000 : null;
    }
    // Compact array bars [close, vwap, ma5, endEpoch, vol]; client
    // TwData.normalizeFeed restores objects (old feeds pass through).
    const bars5 = fullBars5
      .map(b => [r2(b.close), r2(b.vwap), r2(b.ma5), b.endEpoch, Math.round(b.volume || 0)]);
    paperCache.set(code, { name: meta.name || code, rr: refs.rr, bars5: fullBars5,
      markersA: rawSignalsA, markersC: rawSignalsC });
    // 1-min gap substitute before 09:24 / before first 4-min MA5
    // (user 2026-12-29): web 開口多 reads earlyGap until bars5 MA5 exists.
    const eg = E.IntradaySignals.earlyGapInfo(sess.points, sess.start, now);
    const earlyGap = eg ? { gapPct: Math.round(eg.gapPct * 1000) / 1000,
      ma5: r2(eg.ma5), vwap: r2(eg.vwap), rising: !!eg.rising, epochSec: eg.epochSec } : null;
    const g3 = E.IntradaySignals.gap3Info(sess.points, sess.start, now);
    const gap3 = g3 ? { gapPct: Math.round(g3.gapPct * 1000) / 1000, ma5: r2(g3.ma5), vwap: r2(g3.vwap), rising: !!g3.rising, epochSec: g3.epochSec } : null;
    // 2-min early-layout warning (2026-12-30); gap3 kept one release
    // for old cached clients.
    const g2 = E.IntradaySignals.gap2Info(sess.points, sess.start, now);
    const gap2 = g2 ? { gapPct: Math.round(g2.gapPct * 1000) / 1000, ma5: r2(g2.ma5), vwap: r2(g2.vwap), rising: !!g2.rising, epochSec: g2.epochSec } : null;
    out[code] = { code, name: meta.name || code, ex: meta.ex, industry: industryMap[code] || null, earlyGap, gap3, gap2,
      price: q.livePrice ?? q.price, prevClose: q.prevClose,
      score: c && c.score ? c.score.total : null,
      pattern: c && c.verdict ? c.verdict.pattern : '',
      // Desktop 量增% denominator/numerator (2026-12-23): yesterday
      // total lots + today lots so far; client projects intraday.
      prevDayVolumeLots: prevDayVolumeLots ? Math.round(prevDayVolumeLots) : null,
      prevDayPct,
      todayVolumeLots: q.volumeLots != null ? Math.round(q.volumeLots) : null,
      ma10Price: ma10 == null ? null : Math.round(ma10 * 100) / 100,
      trend: candidatesByCode && candidatesByCode[code] ? candidatesByCode[code].trend : null,
      ma10DistPct: candidatesByCode && candidatesByCode[code] && candidatesByCode[code].ma10DistPct != null
        ? Math.round(candidatesByCode[code].ma10DistPct * 1000) / 1000 : null,
      changePctToday: candidatesByCode && candidatesByCode[code] && candidatesByCode[code].changePctToday != null
        ? Math.round(candidatesByCode[code].changePctToday * 1000) / 1000 : null,
      signals, bars5 };
  }
  await Promise.all(Array.from({ length: 12 }, () => worker()));
  log('signals: covered ' + Object.keys(out).length + '/' + entries.length);
  return out;
}

// ---------- market score ----------
let indexBarsCache = null;
async function buildMarket() {
  try {
    const bars = indexBarsCache && indexBarsCache.length ? indexBarsCache : await D.fetchIndexBars();
    if (!bars || !bars.length) return null;
    const liveBars = E.LiveJudge.completedBars(bars);
    const ind = E.Indicators.compute(liveBars);
    const base = E.BullBear.scoreIndex(liveBars, ind);
    const pcts = [];
    for (const p of pool) {
      const q = quoteOf(p.code);
      if (!q) continue;
      const pct = D.quoteChangePct(q);
      if (pct != null) pcts.push(pct);
    }
    const breadth = pcts.length >= 20 ? pcts.filter(x => x > 0).length * 100 / pcts.length : null;
    let total = base.total, label = base.label;
    if (breadth != null) {
      total = Math.max(0, Math.min(100, Math.trunc(0.8 * base.total + 0.2 * breadth)));
      label = E.BullBear.labelOf(total);
    }
    const tq = quoteOf('t00');
    // 大盤風報比 (user 2026-12-22): same isIndex verdict as web;
    // live price re-prices the ratio intraday so the <2:1 pressure
    // alert can cross during the session.
    let indexRR = null;
    try {
      const v = E.PatternVerdict.analyze(liveBars, ind, base, null, false, true);
      const adv = v && v.priceAdvice;
      if (adv && adv.stopPrice && adv.riskRewardTargetPrice) {
        const price = tq ? (tq.livePrice ?? tq.price) : liveBars[liveBars.length - 1].close;
        const rr = price > adv.stopPrice
          ? (adv.riskRewardTargetPrice - price) / (price - adv.stopPrice) : 0;
        indexRR = { rr: Math.round(rr * 100) / 100, price,
          target: adv.riskRewardTargetPrice, targetKind: adv.riskRewardTargetKind,
          stop: adv.stopPrice, dataDate: liveBars[liveBars.length - 1].date };
      }
    } catch (e) { /* index RR optional in feed */ }
    return { score: total, label, baseTotal: base.total, breadthPct: breadth,
      dataDate: liveBars[liveBars.length - 1].date, indexRR,
      taiex: tq ? { price: tq.livePrice ?? tq.price, changePct: D.quoteChangePct(tq) } : null };
  } catch (e) { log('market score failed: ' + e.message); return null; }
}

// ---------- feed ----------
function slotSummary(st, today) {
  const alertGrid = slotGrid(st, today, 'alert');
  const paperGrid = slotGrid(st, today, 'paper');
  const aSum = gridSummary(alertGrid);
  const pSum = gridSummary(paperGrid);
  const toMap = grid => Object.fromEntries(grid.map(g => [g.slot, g.status]));
  return {
    // Backward-compatible summaries (done/missed/total + next), enriched
    // with pending/lastDone so the web can render execution state plainly.
    alert: { done: aSum.done, missed: aSum.missed, pending: aSum.pending, total: aSum.total,
      lastDone: aSum.lastDone, next: aSum.next },
    paper: { done: pSum.done, missed: pSum.missed, pending: pSum.pending, total: pSum.total,
      lastDone: pSum.lastDone, next: pSum.next },
    alertSlots: toMap(alertGrid), paperSlots: toMap(paperGrid),
    alertGrid, paperGrid,
    penguinStarted: today >= PENGUIN_START,
    lastRunHm: hmNow()
  };
}
function penguinFeed(st, today) {
  const paperGrid = slotGrid(st, today, 'paper');
  const pSum = gridSummary(paperGrid);
  if (today < PENGUIN_START || !st.penguin) {
    return { status: 'pending', startDate: PENGUIN_START, label: '伺服器企鵝（同步版）',
      note: '伺服器企鵝 ' + PENGUIN_START + ' 09:15 啟動（起始資金 NT$1,500,000）',
      scanGrid: paperGrid, scansDone: 0, scansMissed: 0, scansPending: pSum.pending,
      lastScan: null, nextScan: '09:15' };
  }
  const PE = E.PaperEngine;
  const prices = {};
  for (const h of st.penguin.holdings) {
    const q = quoteOf(h.code);
    if (q && q.price != null) prices[h.code] = q.price;
  }
  const assets = PE.totalAssets(st.penguin, prices);
  return { status: 'active', startDate: PENGUIN_START, label: '伺服器企鵝（同步版）',
    ruleVersion: PENGUIN_RULE_VERSION, ruleLabel: '突破買版',
    ruleSince: st.penguin.ruleSince || null,
    startedDate: st.penguin.startedDate, cash: st.penguin.cash, assets,
    cumPct: (assets / PE.START_CASH - 1) * 100,
    holdings: st.penguin.holdings.map(h => {
      const price = prices[h.code] ?? h.avgCost;
      const trail = trailingLevelOf(h);
      return Object.assign({}, h, { price, pnlPct: PE.holdingPnlPct(h, price),
        legacyRule: !!h.legacyRule || !h.rule,
        postEntryHigh: h.trailHigh != null ? h.trailHigh : null,
        trailingLevel: trail,
        trailDistPct: trail != null && price > 0 ? Math.round((price / trail - 1) * 10000) / 100 : null });
    }),
    trades: st.penguin.trades.slice(-60),
    tradesToday: PE.tradesDoneToday(st.penguin, today),
    buysToday: st.penguin.trades.filter(t => t.date === today && t.side === 'BUY' && !t.cancelled).length,
    weeklyReports: st.penguin.weeklyReports,
    scanGrid: paperGrid,
    scansDone: pSum.done, scansMissed: pSum.missed, scansPending: pSum.pending,
    lastScan: pSum.lastDone, nextScan: pSum.next };
}
// Low-R:R markers (web v1.1.32, user 2026-12-21 17:37): publish each
// pool stock's verdict PriceAdvice R:R so devices paint 「低」 tags on
// first load instead of waiting for local scoring (or a detail tap).
// Same verdict module + completed-bar basis as devices; rounded to
// 1dp; only stocks with a real advice ratio (>=25 bars) are included
// — absence means 資料不足/no advice, i.e. no tag.
function buildRRByCode(picksEntry) {
  const out = {};
  const add = code => {
    const key = String(code).toUpperCase();
    if (key in out) return;
    const c = computedCache.get(key);
    if (!c || !c.liveBars || c.liveBars.length < 25) return;
    const rr = E.RiskReward.adviceRatio(c.verdict ? c.verdict.priceAdvice : null);
    if (rr != null) out[key] = Math.round(rr * 10) / 10;
  };
  for (const p of pool) add(p.code);
  if (picksEntry && Array.isArray(picksEntry.picks)) for (const p of picksEntry.picks) add(p.code);
  return out;
}
// 主力買近兩日 (user 2026-12-30): server computes 三大法人合計買超
// (lots) over the last 2 published T86 days and ships it in the feed —
// client-side T86 fetches time out on slow TWSE responses and left
// 主力買 empty. Reused from the previous feed while insti2dDate is
// still the latest published day, so intraday ticks pay nothing;
// fetched after onSignals so LINE pushes are never delayed by it.
async function buildInsti2d(prev) {
  const fallback = prev && prev.insti2dByCode && Object.keys(prev.insti2dByCode).length
    ? { date: prev.insti2dDate || null, byCode: prev.insti2dByCode } : { date: null, byCode: {} };
  try {
    let exp = D.expectedInstiDate();
    while (D.dowMon1(exp) >= 6 || MARKET_CLOSED_DATES.has(exp)) exp = addDaysIso(exp, -1);
    if (fallback.date === exp) return fallback;
    const dates = [];
    let d = exp;
    while (dates.length < 2) {
      if (D.dowMon1(d) < 6 && !MARKET_CLOSED_DATES.has(d)) dates.unshift(d);
      d = addDaysIso(d, -1);
    }
    if (D.clearT86Negative) D.clearT86Negative(dates);
    const days = await Promise.all(dates.map(x => D.fetchT86Day(x).catch(() => null)));
    if (days.some(x => !x || !x.rows || !Object.keys(x.rows).length)) {
      log('insti2d: T86 incomplete for ' + dates.join(',') + ' — keeping previous');
      return fallback;
    }
    const byCode = {};
    for (const day of days) {
      for (const [code, row] of Object.entries(day.rows)) {
        byCode[code] = (byCode[code] || 0) + (row.totalLots || 0);
      }
    }
    log('insti2d: ' + dates.join('+') + ' codes=' + Object.keys(byCode).length);
    return { date: exp, byCode };
  } catch (e) { log('insti2d failed: ' + e.message); return fallback; }
}
async function buildFeed(st, candidatesByCode, onSignals) {
  const today = todayIso();
  const W = E.WeeklyPicksEngine;
  const basisDay = W.latestBasisDay(today, taipeiNowMinutes());
  const picksEntry = st.picksArchive.find(x => W.archiveDateOf(x) === basisDay) || null;
  mark('signals');
  let signalsByCode = await buildSignalsByCode(st, candidatesByCode);
  mark('feed-rest');
  let rrByCode = buildRRByCode(picksEntry);
  // Budget guard (2026-12-21 15:20): a picks-recompute tick exhausted the
  // time budget before signals ran, covered 0/200, and published an empty
  // signalsByCode over the good feed. A same-day previous feed with
  // materially fuller coverage wins over a starved rebuild.
  // General rule (user 2026-12-25): today has no data yet (holiday /
  // pre-open / starved tick) -> keep the previous trading day's cache,
  // labeled 前一交易日 on the client, for ALL rankings. Never publish
  // an empty today-dated feed over a fuller previous one (2026-12-25
  // holiday 09:01 wiped 開口多/空 to 0). Carry prev date/alerts/pool so
  // the label is honest; picks/market/penguin stay fresh.
  let carryPrev = null;
  let prevFeed = null;
  try {
    const prev = JSON.parse(fs.readFileSync(FEED_PATH, 'utf8'));
    prevFeed = prev;
    const prevAgeDays = prev && prev.date
      ? Math.round((Date.parse(today) - Date.parse(prev.date)) / 86400000) : 99;
    const prevN = prev && prevAgeDays >= 0 && prevAgeDays <= 7 && prev.signalsByCode
      ? Object.keys(prev.signalsByCode).length : 0;
    if (prevN > 0 && Object.keys(signalsByCode).length < prevN * 0.5) {
      log('signals: coverage ' + Object.keys(signalsByCode).length + ' < half of previous ' + prevN +
        ' (' + prev.date + ') — carrying previous trading day cache');
      signalsByCode = prev.signalsByCode;
      if (prev.date !== today) carryPrev = prev;
    }
    const prevRR = prev && prevAgeDays >= 0 && prevAgeDays <= 7 && prev.rrByCode ? Object.keys(prev.rrByCode).length : 0;
    if (prevRR > 0 && Object.keys(rrByCode).length < prevRR * 0.5) {
      log('rr: coverage ' + Object.keys(rrByCode).length + ' < half of previous ' + prevRR + ' — preserving previous rrByCode');
      rrByCode = prev.rrByCode;
    }
  } catch (e) { /* no previous feed: keep fresh build */ }
  // LINE latency (2026-12-28): signals are final here (carry guard
  // applied). Fire LINE heavy/watch NOW instead of after paper
  // validation + market build + publish — feed-rest measured
  // 1.2–16s in Actions and delayed every push by that much.
  if (onSignals) {
    try {
      await onSignals({ date: carryPrev ? carryPrev.date : today,
        prevSessionCarry: !!carryPrev, signalsByCode });
    } catch (e) { log('onSignals (LINE) failed: ' + e.message); }
  }
  // Paper validation consumes only this tick's fresh replay cache; a
  // starved tick that preserved the previous signalsByCode leaves the
  // cache partial/empty and simply processes nothing (gap accounting
  // happens on the next fresh tick). Finalization runs on post-close
  // ticks so the daily report exists well before the 15:30 brief.
  try {
    const prices = {};
    for (const p of pool) { const q = quoteOf(p.code); if (q && q.price != null) prices[p.code] = q.price; }
    const pvNow = nowSec();
    const pvRes = PV.processTick({ today, nowSec: pvNow, nowMin: taipeiNowMinutes(),
      sessionStartEpoch: E.PaperIntraday.sessionStartEpoch(pvNow), cache: paperCache, prices });
    paperSummaryChanged = pvRes.summaryChanged;
  } catch (e) { log('paper-validation failed: ' + e.message); paperSummaryChanged = false; }
  const market = await buildMarket();
  const insti2d = await buildInsti2d(prevFeed);
  const feed = {
    version: 1,
    generatedAt: nowSec(),
    generatedAtHm: hmNow(),
    date: carryPrev ? carryPrev.date : today,
    basisDate: carryPrev ? (carryPrev.basisDate || basisDay) : basisDay,
    prevSessionCarry: !!carryPrev,
    market,
    pool: carryPrev && Array.isArray(carryPrev.pool) && carryPrev.pool.length ? carryPrev.pool : pool.map(p => {
      const q = quoteOf(p.code);
      const c = computedCache.get(String(p.code).toUpperCase());
      return { code: p.code, name: p.name, ex: p.ex, industry: industryMap[p.code] || null,
        price: q ? (q.livePrice ?? q.price) : null,
        changePct: q ? D.quoteChangePct(q) : null,
        score: c && c.score ? c.score.total : null };
    }),
    picks: picksEntry,
    picksArchive: st.picksArchive.slice(-90),
    alerts: carryPrev && carryPrev.alerts ? carryPrev.alerts : { date: today, list: st.alertsByDate[today] || [] },
    signalsByCode,
    insti2dDate: insti2d.date,
    insti2dByCode: insti2d.byCode,
    rrByCode,
    penguin: penguinFeed(st, today),
    scanStatus: Object.assign(slotSummary(st, today),
      { lastRunAt: nowSec(), error: st.lastError || null, poolSize: pool.length })
  };
  return feed;
}
function publishFeed(feed, dry) {
  const json = JSON.stringify(feed);
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(FEED_PATH, 'utf8')); } catch (e) { prev = null; }
  const strip = f => { const c = Object.assign({}, f); delete c.generatedAt; delete c.generatedAtHm; if (c.scanStatus) c.scanStatus = Object.assign({}, c.scanStatus, { lastRunAt: 0 }); return JSON.stringify(c); };
  fs.writeFileSync(FEED_PATH, json);
  if (dry) { log('dry: feed written, not published'); return false; }
  // GitHub Actions mode: workflow commits feed + ledgers in one commit.
  if (process.env.TW_NO_PUBLISH === '1') { log('feed written ' + feed.generatedAtHm + ' (publish handled by workflow)'); return true; }
  if (prev && strip(prev) === strip(feed) && !paperSummaryChanged) { log('feed unchanged (except timestamp), skip commit'); return false; }
  try {
    execFileSync('git', ['add', 'data/live_feed.json', 'data/paper_validation.json'], { cwd: WEB_DIR, timeout: 30000 });
    execFileSync('git', ['commit', '-m', 'live feed ' + feed.date + ' ' + feed.generatedAtHm], { cwd: WEB_DIR, timeout: 30000 });
    execFileSync('git', ['push', 'origin', 'main'], { cwd: WEB_DIR, timeout: 60000 });
    log('feed published ' + feed.generatedAtHm);
    return true;
  } catch (e) {
    log('feed publish failed: ' + (e.stdout || '') + (e.stderr || e.message));
    return false;
  }
}

// ---------- main tick ----------
async function main() {
  const mode = process.argv[2] || '--tick';
  if (!acquireLock()) { log('another scan running, skip'); return; }
  const st = loadState();
  const today = todayIso();
  const nowMin = taipeiNowMinutes();
  const dow = D.dowMon1(today);
  if (!st.firstRunMinByDate[today]) st.firstRunMinByDate[today] = nowMin;
  try {
    // Reference data (cached on disk by data.js LS shim) — mirror app boot.
    try { pool = await D.fetchTurnoverPool(); } catch (e) { log('pool fetch failed: ' + e.message); }
    try {
      const [entries, universe, indMap] = await Promise.all([D.fetchNameIndex(), D.sectorUniverse(), D.loadIndustryMap()]);
      industryMap = indMap.industry || {};
      nameIndex = new Map();
      for (const e of entries) nameIndex.set(e.code, e);
      const tech = E.PaperTech.index(await D.loadSectors());
      sectorInfo = new Map();
      for (const [code, u] of Object.entries(universe)) {
        sectorInfo.set(code, { name: u.name, ex: u.ex, industry: u.industry, group: u.group, isTech: tech[code] ? tech[code].isTech : false });
      }
    } catch (e) { log('reference data failed: ' + e.message); }
    mark('prefetch');

    const tradingDay = dow < 6 && !MARKET_CLOSED_DATES.has(today); // holiday: no slots, no false 未執行
    let didWork = false;
    let candidatesByCode = {};
    // Warm the T86 day-cache for the pool (app boot parity) so per-stock
    // insti series are complete and consistent.
    try {
      // Intraday ticks skip insti prefetch (daily data, unchanged in
      // session) — it ran every tick and delayed LINE evaluation.
      if (nowMin >= 555 && nowMin <= 815) throw new Error('skip-intraday');
      const idxBars = await D.fetchIndexBars();
      indexBarsCache = idxBars;
      if (idxBars && idxBars.length) {
        await D.prefetchInstiForPool(pool.filter(p => p.ex === 'tse').map(p => p.code),
          idxBars.slice(-40).map(b => b.date)).catch(() => {});
      }
    } catch (e) { if (e.message !== 'skip-intraday') log('insti prefetch failed: ' + e.message); }
    mark('work');

    if (tradingDay) {
      markMissed(st, today, nowMin);
      // Penguin ledger init on/after start date.
      if (today >= PENGUIN_START && !st.penguin) {
        st.penguin = freshPenguin(today);
        log('server penguin initialized ' + today);
      }
      // Picks: compute when basis entry missing; recompute at 15:05 window
      // (basis flips to today after 15:00) and 21:05 evening refresh.
      const W = E.WeeklyPicksEngine;
      const basisDay = W.latestBasisDay(today, nowMin);
      const entry = st.picksArchive.find(x => W.archiveDateOf(x) === basisDay);
      const eveningDue = nowMin >= 21 * 60 + 5 && st.eveningRefreshDate !== today;
      if (!entry || eveningDue || mode === '--once') {
        await computePicks(st, eveningDue || mode === '--once');
        if (eveningDue) st.eveningRefreshDate = today;
        didWork = true;
        saveState(st);
      }
      // Slots.
      const penguinActive = today >= PENGUIN_START && !!st.penguin;
      const pSlot = penguinActive ? duePaperSlot(st, today, nowMin) : null;
      const aSlot = dueAlertSlot(st, today, nowMin);
      if (pSlot != null) {
        const r = await executePaperSlot(st, today, pSlot);
        candidatesByCode = r.candidates; didWork = true;
      } else if (aSlot != null) {
        const shared = aSlot >= E.AlertScan.FIRST_SHARED_SLOT;
        const r = await executeAlertSlot(st, today, aSlot, shared && !penguinActive ? false : shared);
        candidatesByCode = r.candidates; didWork = true;
      }
      // Weekly settlement (Friday after close) — mirror app behavior.
      if (penguinActive && st.penguin) {
        const PE = E.PaperEngine;
        const dowSun1 = dow % 7 + 1; // PaperEngine expects SUN=1..SAT=7
        const friday = PE.settlementDue(today, dowSun1, nowMin, st.penguin.lastSettlementFriday);
        if (friday) {
          await refreshQuotes();
          const prices = {};
          for (const h of st.penguin.holdings) { const q = quoteOf(h.code); if (q && q.price != null) prices[h.code] = q.price; }
          const report = PE.settle(st.penguin, friday, prices);
          st.penguin = PE.applySettlement(st.penguin, report);
          log('penguin weekly settlement done for ' + friday);
          didWork = true;
        }
      }
      // Feed refresh cadence: every tick in session if stale >4 min.
      const inSession = nowMin >= 540 && nowMin <= 820;
      // 2026-12-28 LINE latency: 240->90->40->10. Actions tick takes
      // only 9–15s and the workflow loop starts a tick every 30s, but
      // lastFeedAt is stamped at tick END, so at the next 30s start
      // stale is only ~15–21s — the 40s gate silently skipped every
      // other tick and LINE evaluated every 60s. 10s = every tick.
      const stale = nowSec() - (st.lastFeedAt || 0) > 10;
      // Evening deploy overlay: after a code deploy the published feed
      // still carries old-engine signals until 21:05; republish when
      // the feed is >30 min old so overlays (e.g. 開盤搶先 replay)
      // reach devices the same evening.
      const staleEvening = nowSec() - (st.lastFeedAt || 0) > 1800;
      if (didWork || (inSession && stale) || staleEvening || mode === '--once' || mode === '--dry') {
        if (!Object.keys(candidatesByCode).length) {
          await refreshQuotes();
          const r = await buildCandidates().catch(() => ({ candidates: {}, list: [] }));
          candidatesByCode = r.candidates;
        }
        // LINE 加重提醒 + 互動盯股 fire from inside buildFeed the
        // moment signals are final (see onSignals there), not after
        // publish. Live intraday triggers only, same-day feed only
        // (carryPrev/holiday never pushes), dedupe ledger in
        // server_state.json. Failure never breaks the scan.
        const lineEarly = async (sigFeed) => {
          if (mode === '--dry' || !inSession || sigFeed.date !== today || sigFeed.prevSessionCarry) return;
          try {
            await processHeavyPush({ feed: sigFeed, state: st, today, nowSec: nowSec(),
              env: process.env, log, persist: () => saveState(st) });
          } catch (e) { log('line-heavy failed: ' + e.message); }
          if (process.env.LINE_WATCH_URL && process.env.LINE_WATCH_KEY) {
            try {
              const watchlist = await fetchWatchlist({ env: process.env, today });
              await processWatchPush({ feed: sigFeed, state: st, today, nowSec: nowSec(),
                env: process.env, log, persist: () => saveState(st), watchlist });
            } catch (e) { log('line-watch failed: ' + e.message); }
          }
        };
        const feed = await buildFeed(st, candidatesByCode, lineEarly);
        // Server penguin breakout decision (2026-12-26): live session
        // only, today's feed only (carry/replay never trades), inside
        // the 09:15-13:35 trade window on prices seen this tick.
        if (mode !== '--dry' && penguinActive && feed.date === today && !feed.prevSessionCarry &&
            nowMin >= SERVER_TRADE_START_MIN && nowMin <= SERVER_TRADE_END_MIN) {
          try {
            const dec = decidePenguinBreakout({ penguin: st.penguin, feed,
              candidates: candidatesByCode, today, nowSec: nowSec(), nowHm: hmNow() });
            st.penguin = dec.penguin;
            if (dec.actions.length) {
              log('penguin breakout actions=' + dec.actions.map(a =>
                a.side + ' ' + a.code + ' ' + a.shares + '@' + a.price +
                (a.exitKind ? '(' + a.exitKind + ')' : '')).join(','));
            }
            if (dec.brake) log('penguin breakout daily brake on');
            feed.penguin = penguinFeed(st, today);
            saveState(st);
          } catch (e) { log('penguin breakout failed: ' + e.message); }
        }
        mark('publish');
        publishFeed(feed, mode === '--dry');
        // LINE heavy/watch already fired early inside buildFeed.
        mark('tail');
        st.lastFeedAt = nowSec();
        st.lastError = null;
        saveState(st);
      }
    } else {
      // Weekend: one picks refresh pass (Saturday 大戶 merge) + feed.
      if (mode === '--once' || nowSec() - (st.lastFeedAt || 0) > 3600) {
        await computePicks(st, false).catch(e => log('weekend picks failed: ' + e.message));
        await refreshQuotes();
        const feed = await buildFeed(st, {});
        publishFeed(feed, mode === '--dry');
        st.lastFeedAt = nowSec();
        saveState(st);
      }
    }
    flushLocalStorage();
    const elapsedS = Math.round((Date.now() - runStart) / 1000);
    log('tick done mode=' + mode + ' didWork=' + didWork + ' elapsed=' + elapsedS + 's' +
      (elapsedS > 2 ? ' phases[' + phaseSummary() + ']' : ''));
  } catch (e) {
    st.lastError = e.message;
    saveState(st);
    log('tick failed: ' + e.stack);
    process.exitCode = 1;
  } finally {
    releaseLock();
  }
}

main();

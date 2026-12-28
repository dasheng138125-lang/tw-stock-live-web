// Server penguin readiness: simulate a 2026-12-22 09:15 tick against
// fixture candidates and prove a trade would execute + slot bookkeeping.
// Also verifies pre-start grid semantics (pending, never missed).
// Server penguin starts 09:15 from 2026-12-22 (user 07:09); the shared
// PaperScan (09:30/43) still drives the local penguin — server grid is
// the AlertScan grid via scan.mjs serverPaperSlots (52 from 2026-12-28).
import fs from 'node:fs';
import { loadEngines } from '../loader.mjs';
const E = loadEngines();
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) pass++; else { fail++; console.log('FAIL', n); } };

const START = '2026-12-22';
// Fresh ledger exactly as scan.mjs freshPenguin() builds it.
const fresh = { cash: E.PaperEngine.START_CASH, holdings: [], trades: [], weeklyReports: [],
  lastSettlementFriday: '', weekStartAssets: E.PaperEngine.START_CASH,
  lastDecisionDate: '', startedDate: START };
ok(fresh.cash === 1500000, 'start cash NT$1.5M');

// Fixture candidate meeting every buy gate （卡位）: score 60, ma20Dist +1%,
// MACD turning, RSI 55, RR: price 100, ma10 97 (risk 3), target 115 (reward 15) = 5:1,
// intraday strengthening (above VWAP, slope up, higher lows).
const cand = { code: '9999', name: '測試科技', price: 100, score: 60, trend: 'BULL',
  ma20DistPct: 1.0, ma10DistPct: 3.0, ma10Price: 97, rrTargetPrice: 115,
  macdHist: 0.5, prevMacdHist: 0.2, rsi14: 55, changePctToday: 1.5, volRatio5v20: 1.2,
  isTech: true, sector: '半導體', verdictPattern: '站回轉強（卡位）',
  intradayReady: true, vwapDistPct: 0.8, vwapSlope30: 0.1, higherLows: true,
  openingRangeHigh: 99, limitUpPrice: 110 };
ok(E.PaperEngine.dailyQualifies(cand), 'fixture daily-qualifies');
ok(E.PaperEngine.riskRewardOk(cand), 'fixture RR >= 2:1');
ok(E.PaperEngine.intradayStrengthening(cand), 'fixture intraday strengthening');

// Simulated 09:15 slot: decide + apply (same calls executePaperSlot makes).
const actions = E.PaperEngine.decide(fresh, { '9999': cand }, START, true);
ok(actions.length === 1 && actions[0].side === 'BUY', 'simulated 09:15 tick produces BUY');
const after = E.PaperEngine.applyActions(fresh, actions, START, '09:15', { '9999': 60 });
ok(after.holdings.length === 1 && after.holdings[0].code === '9999', 'holding recorded');
ok(after.trades.length === 1 && after.trades[0].date === START, 'trade recorded with date');
ok(after.cash < 1500000, 'cash debited');
ok(E.PaperEngine.tradesDoneToday(after, START) === 1, 'tradesToday = 1');

// Server slot grid semantics mirrored from scan.mjs slotGrid() with
// serverPaperSlots (slotsForDate grid): pre-start all pending;
// on start date, 09:15 done after execution, later slots pending, a
// slot past deadline with no execution is missed (never backfilled).
const gridFor = (today, marks, nowMin) => E.AlertScan.slotsForDate(today).map(s => {
  const label = E.AlertScan.slotLabel(s);
  let status = today < START ? 'pending' : (marks[label] || 'pending');
  if (today >= START && status === 'pending' && nowMin > E.AlertScan.slotDeadline(s)) status = 'missed';
  return { slot: label, status };
});
const pre = gridFor('2026-12-21', { '09:15': 'missed' }, 900);
ok(pre.every(g => g.status === 'pending') && pre.length === 46 && pre[0].slot === '09:15', 'pre-start server grid: 46 pending from 09:15, 0 missed');
const day1 = gridFor(START, { '09:15': 'done' }, 557);
ok(day1[0].status === 'done' && day1[1].status === 'pending', 'start day: 09:15 done, 09:20 pending');
const late = gridFor(START, { '09:15': 'done' }, 575);
ok(late[1].status === 'missed', 'unexecuted past-deadline slot = missed (no backfill)');
// Local penguin grid unchanged (APK/web local still 09:30, 43 slots).
ok(E.PaperScan.SLOTS_MIN.length === 43 && E.PaperScan.SLOTS_MIN[0] === 570, 'local PaperScan unchanged 09:30/43');

// scan.mjs source carries the 09:15 server override + pre-start guard.
const scan = fs.readFileSync(new URL('../scan.mjs', import.meta.url), 'utf8');
ok(scan.includes('serverPaperSlots = today => E.AlertScan.slotsForDate(today)'), 'scan.mjs server paper slots = date grid');
ok(scan.includes("'2027-01-01'") && scan.includes("'2027-12-31'"), 'TWSE 2027 holiday guard');
ok(scan.includes('SERVER_TRADE_START_MIN = 555'), 'server trade window starts 09:15');
ok(scan.includes("nextScan: '09:15'"), 'pending penguin nextScan 09:15');
ok(scan.includes("if (today < PENGUIN_START)"), 'scan.mjs pre-start guard');
ok(scan.includes('scanGrid: paperGrid'), 'feed.penguin.scanGrid published');
ok(scan.includes('alertGrid, paperGrid'), 'scanStatus grids published');
ok(scan.includes('freshPenguin(today)'), 'penguin init on start date');
ok(scan.includes('paper-validation.json'), 'paper validation state wired');
console.log(`penguin-readiness-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

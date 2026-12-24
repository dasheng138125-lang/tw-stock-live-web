// Server scanner unit checks: slot idempotence, missed marking,
// penguin fairness (no backfill), tech gates — pure logic via engines.
import { loadEngines } from '../loader.mjs';
const E = loadEngines();
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) pass++; else { fail++; console.log('FAIL', n); } };

// Slot grids
ok(E.AlertScan.SLOTS_MIN.length === 52 && E.AlertScan.SLOTS_MIN[51] === 810, 'alert slots 52 to 13:30');
ok(E.AlertScan.slotsForDate('2026-12-25').length === 46, 'pre-extension/holiday grid 46');
ok(E.AlertScan.slotsForDate('2026-12-28').length === 52, 'extension from 12/28');
ok(E.AlertScan.SLOTS_MIN[0] === 555, 'alert starts 09:15');
ok(E.PaperScan.SLOTS_MIN.length === 43, 'paper slots 43');
ok(E.PaperScan.SLOTS_MIN[0] === 570, 'paper starts 09:30');
// Deadlines: slot executable only inside [slot, slot+4]
ok(E.AlertScan.currentSlot(556) === 555, '09:16 -> 09:15 slot');
ok(E.AlertScan.currentSlot(560) === 560, '09:20 -> 09:20 slot');
ok(E.AlertScan.currentSlot(554) === null, 'before 09:15 none');
ok(E.PaperScan.slotDeadline(570) === 574, 'paper deadline +4');
// Missed marking: executed set semantics
const exec = new Set(['09:15']);
const missed = E.AlertScan.missedSlots(600, exec, 0);
ok(missed.includes(560) && missed.includes(565) && !missed.includes(555), 'missed slots exclude executed');
// Tech gate
const gate = E.IntradaySignals.techGate(['2330', '2881', '00878'],
  c => ({ '2330': '半導體業', '2881': '金融保險' })[c] || null, E.PositionAlerts.TECH8);
ok(gate.tech.includes('2330') && !gate.tech.includes('2881'), 'tech gate filters finance');
ok(gate.missing.includes('00878'), 'missing industry counted');
// Penguin fairness: decide requires intraday; fresh state no trades outside window logic
const st = { cash: E.PaperEngine.START_CASH, holdings: [], trades: [], weeklyReports: [],
  lastSettlementFriday: '', weekStartAssets: E.PaperEngine.START_CASH, lastDecisionDate: '', startedDate: '2026-12-22' };
const acts = E.PaperEngine.decide(st, {}, '2026-12-22', true);
ok(Array.isArray(acts) && acts.length === 0, 'no candidates -> no trades');
// Settlement due Friday after 14:00 only
ok(E.PaperEngine.settlementDue('2026-12-25', 6, 13 * 60, '') === null, 'settlement not before 14:00 Fri');
ok(E.PaperEngine.settlementDue('2026-12-25', 6, 15 * 60, '') === '2026-12-25', 'settlement due Fri 15:00');
// Replay determinism: same minutes -> same signals (two-device convergence basis)
const start = E.PaperIntraday.sessionStartEpoch(Math.floor(Date.now() / 1000));
const pts = [];
let px = 100;
for (let i = 0; i < 60; i++) { px += (i % 7) - 3; pts.push({ epochSec: start + i * 60, open: px, high: px + 1, low: px - 1, close: px, volume: 100 + i * 10 }); }
const a = E.IntradaySignals.replay(pts, start).map(s => s.type + '@' + s.epochSec).join(',');
const b = E.IntradaySignals.replay(pts, start).map(s => s.type + '@' + s.epochSec).join(',');
ok(a === b, 'replay deterministic');
console.log(`server-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

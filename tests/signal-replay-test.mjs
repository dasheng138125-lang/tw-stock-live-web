// Signal replay cross-device convergence (user 2026-12-21 11:38: desktop
// vs phone web showed different 盤中訊號 lists). Signals are a deterministic
// function of the day's closed 5-min bars; replay recomputes the full-day
// set from all minutes so far and merges by signal id, so a device that
// opens at 11:30 reconstructs the identical list as one scanning since
// 09:15 — with toasts only for signals confirmed within the last 10 min.
import { createRequire } from 'module';
import { readFileSync } from 'fs';
const require = createRequire(import.meta.url);
const IS = require('../js/intradaysignals.js');
const TW = require('../js/tightwatch.js');

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra); }
}

// 2026-12-21 09:00 Taipei = 01:00 UTC
const START = Date.UTC(2026, 11, 21, 1, 0, 0) / 1000;
const NOW = START + 9120; // 11:32

// 5-min bar specs [close, volume]: sell 09:25, weak reversal buy ~09:35
// (withheld by the 2026-12-21 whipsaw guard: vol <2.5x), 爆量突破 10:05,
// 跌破均價線 11:05, weak reversal buy ~11:30 (also withheld).
const BARS = [
  [100, 1000], [100.2, 1000], [100.1, 1000], [100.3, 1000],
  [99.4, 2000],
  [100.4, 2500], [100.6, 2500],
  [100.8, 1200], [101.0, 1200], [101.2, 1300], [101.4, 1300], [101.6, 1400],
  [102.5, 5000],
  [102.2, 1200], [101.9, 1100], [101.7, 1100], [101.9, 1200], [102.2, 1300], [102.4, 1300], [102.6, 1400], [102.8, 1400],
  [102.5, 1500], [102.1, 1600], [101.7, 1800], [101.3, 2200],
  [101.0, 1800], [100.9, 1600], [101.1, 1500],
  [101.8, 2800], [102.2, 2800],
  [102.3, 1500]
];
function synthPoints(uptoSec) {
  const pts = [];
  BARS.forEach(([c, v], bi) => {
    for (let m = 0; m < 5; m++) {
      const t = START + bi * 300 + m * 60;
      if (t > uptoSec) return;
      pts.push({ epochSec: t, open: c, high: c * 1.001, low: c * 0.999, close: c, volume: v / 5 });
    }
  });
  return pts;
}
function toRecs(markers, code) {
  return markers.map(s => {
    const hh = String(Math.floor((s.epochSec - START) / 3600) + 9).padStart(2, '0');
    const mm = String(Math.floor(((s.epochSec - START) % 3600) / 60)).padStart(2, '0');
    const rec = { code, name: code, side: s.buy ? 'BUY' : 'SELL', type: s.type, epochSec: s.epochSec,
      time: hh + ':' + mm, price: s.price, desc: s.type, stop: 95, target: 110, rr: 2.5, seen: false };
    rec.id = 'sig|2026-12-21|' + code + '|' + rec.side + '|' + rec.type + '|' + rec.time;
    return rec;
  });
}
const ids = list => list.map(r => r.id).sort();

// --- Device A: scans at 09:35, 10:30, 11:32 (merging each time) ---
let aList = [];
const aNotifyAt = [];
for (const scanT of [START + 2100, START + 5400, NOW]) {
  const markers = IS.replay(synthPoints(scanT), START);
  const merged = IS.mergeSignals(aList, toRecs(markers, '6488'), scanT);
  aList = merged.list;
  aNotifyAt.push(merged.notify.map(r => r.id));
}
console.log('A signals:', aList.map(r => `${r.time} ${r.side} ${r.type}`).join(' | '));

// --- Device B: first opens at 11:32, single replay ---
const bMarkers = IS.replay(synthPoints(NOW), START);
const bMerged = IS.mergeSignals([], toRecs(bMarkers, '6488'), NOW);
const bList = bMerged.list;
console.log('B signals:', bList.map(r => `${r.time} ${r.side} ${r.type}`).join(' | '));

check('convergence: A and B identical signal id sets',
  JSON.stringify(ids(aList)) === JSON.stringify(ids(bList)),
  `A=${ids(aList)} B=${ids(bList)}`);
check('expected sell 09:25 present', bList.some(r => r.side === 'SELL' && r.time === '09:25'));
check('weak reversal buy 09:35 withheld by whipsaw guard', !bList.some(r => r.side === 'BUY' && r.time === '09:35'));
check('strong 爆量突破 buy 10:05 present', bList.some(r => r.side === 'BUY' && r.time === '10:05'));
check('weak reversal buy 11:30 withheld by whipsaw guard', !bList.some(r => r.side === 'BUY' && r.epochSec >= START + 7200));
check('at least 4 signals reconstructed', bList.length >= 4, 'n=' + bList.length);

// --- Notification gating: B must not burst stale toasts ---
check('B notify only within 10 min', bMerged.notify.every(r => NOW - r.epochSec <= 600),
  JSON.stringify(bMerged.notify.map(r => r.time)));
check('B notify empty at 11:32 (latest signal 11:05 is >10 min old)', bMerged.notify.length === 0,
  JSON.stringify(bMerged.notify.map(r => r.time)));
const bMerged1110 = IS.mergeSignals([], toRecs(bMarkers, '6488'), START + 8100);
check('B notify at 11:10 includes the 11:05 sell', bMerged1110.notify.some(r => r.time === '11:05'));
check('B fresh includes old signals silently',
  bMerged.fresh.some(r => r.time === '09:25') && !bMerged.notify.some(r => r.time === '09:25'));
check('A notified the 09:25 sell at its 09:35 scan',
  aNotifyAt[0].some(id => id.includes('09:25')));

// --- Dedupe stable across rescans + ack preservation ---
const again = IS.mergeSignals(bList, toRecs(IS.replay(synthPoints(NOW), START), '6488'), NOW);
check('rescan: no fresh, no notify', again.fresh.length === 0 && again.notify.length === 0);
const acked = bList.map(r => r.time === '09:25' ? { ...r, seen: true } : r);
const remerged = IS.mergeSignals(acked, toRecs(bMarkers, '6488'), NOW);
check('ack state preserved through merge', remerged.list.find(r => r.time === '09:25').seen === true);
check('list sorted by bar time', remerged.list.every((r, i, arr) => i === 0 || arr[i - 1].epochSec <= r.epochSec));

// --- Replay equals accumulated prefix computes (the old scan behavior) ---
const prefixUnion = new Map();
for (let k = 4; k <= 30; k++) {
  for (const m of IS.compute(synthPoints(START + k * 300), START)) {
    prefixUnion.set((m.buy ? 'B' : 'S') + '|' + m.type + '|' + m.epochSec, m);
  }
}
check('replay == union of per-scan computes',
  JSON.stringify([...prefixUnion.keys()].sort()) ===
  JSON.stringify(bMarkers.map(m => (m.buy ? 'B' : 'S') + '|' + m.type + '|' + m.epochSec).sort()));

// --- 緊盯 MA10 break is replay-based (late device still sees it) ---
const bars5 = [105, 104, 103, 99, 98, 102, 103].map((c, i) =>
  ({ close: c, vwap: 101, endEpoch: START + (i + 1) * 300 }));
const ev = TW.evaluate({ code: '2330', price: 103, prevClose: 104, score: 50, pattern: '', ma10Price: 100, bars5, signals: [] }, null, []);
const ma10Ev = ev.events.find(e => e.kind === 'ma10');
check('tight MA10: recovered break still fires', !!ma10Ev);
check('tight MA10: event time is the break bar (not now)', ma10Ev && ma10Ev.epochSec === START + 5 * 300,
  ma10Ev ? String(ma10Ev.epochSec - START) : 'none');
const belowBars = [99, 98, 97, 96].map((c, i) => ({ close: c, vwap: 98, endEpoch: START + (i + 1) * 300 }));
const ev2 = TW.evaluate({ code: '2330', price: 96, prevClose: 99, score: 50, pattern: '', ma10Price: 100, bars5: belowBars, signals: [] }, null, []);
check('tight MA10: all-day below does not fire', !ev2.events.some(e => e.kind === 'ma10'));

// --- Wiring / fairness invariants (static) ---
const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
check('app uses replay for signal scan', app.includes('IntradaySignals.replay(sess.points, sess.start, { prevClose: q.prevClose })'));
check('app merges by signal id', app.includes('IntradaySignals.mergeSignals(st.list, replayed, now)'));
check('scope includes tight codes', app.includes('...tightSet'));
check('picks scope pinned to basis day', app.includes('picksScopeCodes') && app.includes('latestBasisDay'));
check('computePicks refreshes dated pool', app.indexOf('fetchTurnoverPool') > app.indexOf('async function computePicks'));
check('refresh-cycle replay hook', app.includes('maybeReplaySignals()'));
check('card text states replay vs scan-time fairness',
  app.includes('訊號依當日分線重算，換裝置也一致；企鵝成交與卡位提醒仍以掃描當下為準'));
check('penguin missed-slot fairness untouched', app.includes("st: 'missed'") && app.includes('markMissedSlots'));
check('卡位 scan-time only untouched', app.includes('runAlertScan') && app.includes("log[today][slotLabel] = { st: 'missed'"));
check('sw v30', sw.includes('twstock-web-v35') && sw.includes('?v=35'));
check('about v1.1.21', app.includes('網頁版 v1.1.26') && app.includes('訊號跨裝置一致'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

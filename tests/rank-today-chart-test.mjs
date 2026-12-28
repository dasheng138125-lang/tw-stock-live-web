// Regression (2026-12-28 09:01): ranking rows showed live today
// prices over the PREVIOUS session's full-day chart. Feed was still
// prev-session carry (date 12/24, generated 08:58, first scan slot
// 09:15) and rankpreview entryFor used feed bars5 unconditionally.
// Fix: weekday >=09:00 Taipei + feed.date !== today -> fetch today's
// minutes directly; prev-session chart only pre-open/weekend/holiday.
import fs from 'node:fs'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const check = (n, c, x = '') => { c ? (pass++, console.log('PASS', n)) : (fail++, console.log('FAIL', n, x)); };

globalThis.window = globalThis;
globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
globalThis.document = {
  readyState: 'complete',
  createElement: () => ({ style: {}, textContent: '' }),
  head: { appendChild() {} },
  getElementById: () => null,
  addEventListener() {},
};
globalThis.MutationObserver = class { observe() {} };
const store = {};
globalThis.localStorage = {
  getItem: k => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = v; },
};
// Real TaipeiTime + IntradaySignals.
eval(fs.readFileSync(path.join(ROOT, 'js/livejudge.js'), 'utf8'));
globalThis.IntradaySignals = require('../js/intradaysignals.js');

// Clock control: rankpreview reads Date.now().
const realNow = Date.now;
let fakeNowMs = Date.UTC(2026, 11, 28, 1, 1, 0); // 12/28 Mon 09:01 Taipei
Date.now = () => fakeNowMs;

// Feed stub: prev-session carry 12/24 with full-day bars + signals.
const prevStart = Date.UTC(2026, 11, 24, 1, 0, 0) / 1000;
const prevBars = Array.from({ length: 60 }, (_, i) => ({
  close: 120 + i * 0.1, vwap: 121, ma5: 121, endEpoch: prevStart + (i + 1) * 240, vol: 100,
}));
let feedDate = '2026-12-24';
globalThis.fetch = async () => ({
  ok: true,
  json: async () => ({
    date: feedDate, prevSessionCarry: feedDate !== '2026-12-28',
    signalsByCode: {
      '3005': { code: '3005', price: 124, prevClose: 123, bars5: prevBars,
        signals: [{ buy: true, price: 122, epochSec: prevStart + 3600, type: '買點' }] },
    },
  }),
});
// Minutes stub: today's session points (09:00-09:20), price ~122.5.
let minutesDate = '2026-12-28';
globalThis.TwData = {
  normalizeFeed: f => f,
  fetchQuotes: async () => ({ quotes: { '3005': { price: 122.5, prevClose: 124 } } }),
  fetchTwMinutes: async () => {
    const [y, m, d] = minutesDate.split('-').map(Number);
    const start = Date.UTC(y, m - 1, d, 1, 0, 0) / 1000;
    return { points: Array.from({ length: 21 }, (_, i) => ({
      epochSec: start + i * 60, open: 122.5, high: 122.6, low: 122.4,
      close: 122.5, volume: 50,
    })) };
  },
};

eval(fs.readFileSync(path.join(ROOT, 'js/rankpreview.js'), 'utf8'));
const entryFor = globalThis.__rankEntryFor;
check('entryFor exposed', typeof entryFor === 'function');
check('tradingTodayIso 12/28 09:01', globalThis.__rankTradingTodayIso() === '2026-12-28',
  String(globalThis.__rankTradingTodayIso()));

// 1) Bug case: 09:01, feed prev-session -> today's minutes, not 12/24 bars.
let e = await entryFor('3005', 'tse');
check('09:01 prev-feed -> today entry', e && e.dateIso === '2026-12-28', e && e.dateIso);
check('today bars only (few, not 60 prev bars)', e && e.bars5.length > 0 && e.bars5.length < 10,
  e && String(e.bars5.length));
const todayStart = Date.UTC(2026, 11, 28, 1, 0, 0) / 1000;
check('bars epochs are today', e && e.bars5.every(b => b.endEpoch >= todayStart));
check('no yesterday signal dots', e && (e.signals || []).every(s => s.epochSec >= todayStart));
check('prevClose is 12/24 close from quote', e && e.prevClose === 124, e && String(e.prevClose));

// 2) Feed becomes today (09:15 scan): server entry wins again.
//    (memCache local entry TTL 60s; advance clock past it.)
feedDate = '2026-12-28';
fakeNowMs += 61000;
e = await entryFor('3005', 'tse');
check('feed today -> server entry', e && e.dateIso === '2026-12-28' && e.bars5.length === 60,
  e && (e.dateIso + '/' + e.bars5.length));

// 3) Holiday: weekday >=09:00, minutes latest = prev day, feed prev
//    -> prev-session server chart (display session), not blank.
feedDate = '2026-12-24'; minutesDate = '2026-12-24';
fakeNowMs = Date.UTC(2026, 11, 29, 2, 0, 0); // 12/29 Tue 10:00 Taipei
// fresh code to dodge memCache
globalThis.TwData.fetchQuotes = async () => ({ quotes: { '3006': { price: 10, prevClose: 10 } } });
e = await entryFor('3006', 'tse');
check('holiday -> prev-session entry shown', e && e.dateIso === '2026-12-24', e && e.dateIso);

Date.now = realNow;
console.log(`\n${pass} pass / ${fail} fail`);
process.exit(fail ? 1 : 0);

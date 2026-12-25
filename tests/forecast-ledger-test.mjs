// Forecast ledger loop: direction-only verify, rolling stats, tune gate.
import assert from 'node:assert';
import fs from 'node:fs';
import { verifyEntry, computeStats, nextWeekday, parseStockDay, makeEntry, evaluateParams, SAMPLE, picksFromFeed }
  from '../tools/forecast-ledger.mjs';

let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); pass++; };

// nextWeekday skips weekend
ok(nextWeekday('2026-12-23') === '2026-12-24', 'wed->thu');
ok(nextWeekday('2026-12-25') === '2026-12-28', 'fri->mon');

// direction-only verify
const e1 = { close: 100, upProb: 57 };
ok(verifyEntry(e1, 101, '2026-12-24') && e1.hit === true && e1.actualRet === 1, 'up hit');
const e2 = { close: 100, upProb: 30 };
ok(verifyEntry(e2, 99, '2026-12-24') && e2.hit === true, 'down hit');
const e3 = { close: 100, upProb: 48 };
ok(verifyEntry(e3, 103, '2026-12-24') && e3.hit === false, 'down call, up actual = miss');
ok(verifyEntry({ close: 100, upProb: 60 }, null, 'x') === false, 'no actual, no verify');

// rolling stats split index/stocks + base rate
const entries = [];
for (let i = 0; i < 25; i++) entries.push({ symbol: 'TAIEX', targetDate: `2026-12-${String(i + 1).padStart(2, '0')}`,
  hit: i % 2 === 0, actualRet: i % 3 === 0 ? -1 : 1 });
for (let i = 0; i < 10; i++) entries.push({ symbol: '2330', targetDate: '2026-12-24', hit: true, actualRet: 1 });
entries.push({ symbol: 'TAIEX', targetDate: '2026-12-28', hit: null, actualRet: null });
const st = computeStats(entries);
ok(st.index.last20.n === 20 && st.index.all.n === 25, 'index windows');
ok(st.stocks.all.hitRate === 100 && st.stocks.all.baseRate === 100, 'stocks stats');
ok(st.pending === 1, 'pending count');

// STOCK_DAY parse (ROC dates)
const bars = parseStockDay({ fields: ['日期', '成交股數', '成交金額', '開盤價', '最高價', '最低價', '收盤價'],
  data: [['115/12/23', '10,000', '1', '100', '105', '99', '104']] });
ok(bars[0].date === '2026-12-23' && bars[0].close === 104 && bars[0].volumeShares === 10000, 'parse');

// makeEntry requires last bar == forecast date (no stale recording)
const synth = Array.from({ length: 300 }, (_, i) => {
  const d = new Date(Date.UTC(2025, 0, 1 + i));
  const c = 100 + Math.sin(i / 9) * 5 + i * 0.02;
  return { date: d.toISOString().slice(0, 10), open: c, high: c * 1.01, low: c * 0.99, close: c, volumeShares: 1000 + i };
});
const lastDate = synth[synth.length - 1].date;
const entry = makeEntry({ date: lastDate, symbol: '2330', name: '台積電', bars: synth,
  params: { k: 40, weights: [1.6, 0.8, 0.8, 0.5, 0.7, 0.7] } });
ok(entry && entry.targetDate === nextWeekday(lastDate) && entry.upProb >= 0 && entry.upProb <= 100, 'entry');
ok(makeEntry({ date: '2020-01-01', symbol: '2330', name: 'x', bars: synth,
  params: { k: 40, weights: [1, 1, 1, 1, 1, 1] } }) === null, 'stale date refused');

// evaluateParams returns direction hit rate
const ev = evaluateParams({ k: 40, weights: [1.6, 0.8, 0.8, 0.5, 0.7, 0.7] }, synth, [synth]);
ok(ev && ev.days > 100 && ev.hitRate >= 0 && ev.hitRate <= 100, 'evaluate');

// seeded tonight entries present, pending verification 12/24
const ledger = JSON.parse(fs.readFileSync(new URL('../data/forecast-ledger.json', import.meta.url), 'utf8'));
const seed = ledger.entries.filter(e => e.date === '2026-12-23');
ok(seed.length >= 3 && seed.every(e => e.targetDate === '2026-12-24'), 'seed entries');
ok(seed.find(e => e.symbol === 'TAIEX').upProb === 57, 'index 57%');
ok(SAMPLE.length === 10, 'sample 10 stocks');

// picks parsing survives every feed shape (2026-12-24 crash regression)
ok(JSON.stringify(picksFromFeed({ picks: { picks: [{ code: '3051', name: '力特' }] } })) === '[["3051","力特"]]', 'picks.picks shape');
ok(picksFromFeed({ picks: { list: [{ code: '2330', name: '台積電' }] } }).length === 1, 'picks.list shape');
ok(picksFromFeed({ picks: [{ code: '2330', name: '台積電' }] }).length === 1, 'bare array shape');
ok(picksFromFeed({ picks: { basisDate: '2026-12-24' } }).length === 0, 'object without list -> empty, no crash');
ok(picksFromFeed({}).length === 0 && picksFromFeed(null).length === 0, 'missing feed -> empty');

console.log(`forecast-ledger-test ${pass}/${pass} pass`);

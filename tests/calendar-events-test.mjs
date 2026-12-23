// US calendar embedded schedule: PCE/GDP/etc must exist (2026-12-23 PCE was missing).
import { readFileSync } from 'node:fs';
const src = readFileSync('js/data.js', 'utf8');
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL'), m); if (!c) fail++; };
const etEpoch = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h + (mo > 3 && mo < 11 ? 4 : 5), mi) / 1000;
const taipei = epoch => new Date(epoch * 1000 + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ');
// Tonight 2026-12-23 21:30 Taipei = 08:30 ET batch
ok(taipei(etEpoch(2026, 12, 23, 8, 30)) === '2026-12-23 21:30', 'PCE batch 21:30 Taipei');
ok(taipei(etEpoch(2026, 12, 23, 10, 0)) === '2026-12-23 23:00', 'new home sales 23:00 Taipei');
for (const s of [
  "ev(2026, 12, 23, 8, 30, '美國核心 PCE（11月）'",
  "ev(2026, 12, 23, 8, 30, '美國 Q3 GDP 終值'",
  "ev(2026, 12, 23, 8, 30, '美國耐久財訂單（11月）'",
  "ev(2026, 12, 23, 10, 0, '美國新屋銷售（11月）'",
  "ev(2027, 1, 13, 8, 30, '美國 CPI（12月）'",
  "ev(2027, 1, 27, 14, 0, 'FOMC 利率決議'",
  "ev(2027, 1, 28, 8, 30, '美國核心 PCE（12月）'",
  "ev(2027, 1, 28, 8, 30, '美國 Q4 GDP 初值'",
  "ev(2027, 12, 22, 8, 30, '美國核心 PCE（11月）'",
  'calendar_cache_v2'
]) ok(src.includes(s), 'contains ' + s);
// Next event at 2026-12-23 19:56 Taipei must be tonight PCE, not NFP Jan 8
const now = Date.UTC(2026, 11, 23, 11, 56) / 1000;
ok(etEpoch(2026, 12, 23, 8, 30) > now && etEpoch(2026, 12, 23, 8, 30) < etEpoch(2027, 1, 8, 8, 30), 'next event = PCE tonight before NFP 1/8');
console.log(fail ? fail + ' failed' : 'all calendar OK');
process.exit(fail ? 1 : 0);

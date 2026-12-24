// Detail loading stuck (user 2026-12-25 01:22 高力 8996 個股資料載入中):
// TWSE month-by-month fetch + sequential retries stalled minutes.
// fetchBars now has an overall deadline: usable cache serves labeled
// _staleFallback, no-cache returns partial/empty instead of hanging.
// Run: node tests/detail-loading-fallback-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';
let pass = 0, fail = 0;
const check = (n, c) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', n); };

const bars = [];
for (let i = 0; i < 100; i++) {
  const d = new Date(Date.UTC(2026, 7, 3 + i));
  bars.push({ date: d.toISOString().slice(0, 10), open: 100, high: 101, low: 99, close: 100, volumeShares: 1000, isLive: false });
}
const store = { twweb_bars_8996: JSON.stringify({ savedDate: '2026-12-20', fetchedAtSec: 1, bars }) };
const sandbox = {
  console, setTimeout, clearTimeout, Promise, Date, Math, JSON, Map, Set, AbortController,
  localStorage: {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = v; },
    removeItem: k => { delete store[k]; },
  },
  fetch: () => new Promise(() => {}), // 證交所 hangs forever
};
sandbox.window = sandbox;
sandbox.TaipeiTime = {
  taipeiDateIso: () => '2026-12-25',
  taipeiParts: () => ({ h: 1, mi: 22, dow: 5 }),
  hms: () => '01:22:00',
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(new URL('../js/data.js', import.meta.url), 'utf8'), sandbox);
const D = sandbox.DataLayer || sandbox.TWData || Object.values(sandbox).find(v => v && v.fetchBars);
check('data layer loaded', !!D);

let t0 = Date.now();
const fb = await D.fetchBars('8996', 'tse', { monthsBack: 13, deadlineMs: 300 });
check('hanging TWSE + cache returns cache fast', Date.now() - t0 < 2000 && fb.length === 100);
check('fallback labeled stale with date', fb._staleFallback === true && fb._fallbackDate === bars[bars.length - 1].date);

t0 = Date.now();
const none = await D.fetchBars('2330', 'tse', { monthsBack: 13, deadlineMs: 300 });
check('hanging TWSE + no cache returns empty, not stuck', Date.now() - t0 < 2000 && Array.isArray(none) && none.length === 0);

const data = fs.readFileSync(new URL('../js/data.js', import.meta.url), 'utf8');
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
check('month fetch timeout 6s', data.includes("parseTwseStockDay(await fetchJson(url, { timeoutMs: 6000 }))"));
check('retry parallel capped 6', data.includes('stillMissing = missing.filter(m => !have.has(m)).slice(0, 6)') && data.includes('Promise.all(stillMissing.map'));
check('insti time-boxed 6s in ensureComputed', app.includes("rej(new Error('insti timeout')), 6000"));
check('openDetail 25s guard + retry button', app.includes("rej(new Error('detail timeout')), 25000") && app.includes('id="detail-retry"'));
check('stale cache banner labeled', app.includes('資料源逾時，顯示快取日K'));
console.log(pass + ' pass / ' + fail + ' fail');
process.exit(fail ? 1 : 0);

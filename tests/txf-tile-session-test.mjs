// TXF homepage tiles split by session (user 2026-12-23 16:00):
// 台指期近月 = day session 08:45-13:45 only; 電子盤 = night 15:00-05:00.
// Run: node tests/txf-tile-session-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';
let pass = 0, fail = 0;
const check = (n, c, x = '') => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, x); } };
const sandbox = { console, Math, Date, Intl, setTimeout, clearTimeout, AbortController, fetch: () => Promise.reject(new Error('offline')) };
sandbox.window = sandbox; sandbox.globalThis = sandbox;
sandbox.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(new URL('../js/livejudge.js', import.meta.url), 'utf8'), sandbox, { filename: 'livejudge.js' });
vm.runInContext(fs.readFileSync(new URL('../js/data.js', import.meta.url), 'utf8'), sandbox, { filename: 'data.js' });
const f = sandbox.TwData.txfTileQuotes;
check('txfTileQuotes exported', typeof f === 'function');
// Night live (2026-12-23 16:00 screenshot values): day tile must NOT be 37713
let r = f({ price: 37713, change: 349, changePct: 0.93, prevSettlement: 37364 }, '電子盤（夜盤）', {}, '2026-12-23');
check('night: day tile = day settlement 37364', r.day.price === 37364, JSON.stringify(r.day));
check('night: day change null (no fake)', r.day.change === null);
check('night: night tile live 37713', r.night.price === 37713 && r.night.live);
// Night with cached day close keeps its change
r = f({ price: 37713, change: 349, changePct: 0.93, prevSettlement: 37364 }, '電子盤（夜盤）',
  { day: { date: '2026-12-23', price: 37370, change: -1200, changePct: -3.11 } }, '2026-12-23');
check('night: cached day close+change', r.day.price === 37370 && r.day.change === -1200);
// Day live: day tile live, night tile = cached night close
r = f({ price: 37400, change: 36, changePct: 0.1, prevSettlement: 37364 }, '日盤',
  { night: { date: '2026-12-23', price: 37713, change: 349, changePct: 0.93 } }, '2026-12-24');
check('day: day tile live', r.day.price === 37400 && r.day.live);
check('day: night tile cached close', r.night.price === 37713 && !r.night.live);
// Break 13:45-15:00: day cached, night cached, no live leakage
r = f({ price: 37364, change: 0, changePct: 0, prevSettlement: 37364 }, '休市',
  { day: { date: '2026-12-23', price: 37370, change: -1200, changePct: -3.11 } }, '2026-12-23');
check('break: day tile cached close', r.day.price === 37370);

// Morning break 05:00-08:45 (user 2026-12-29 07:17 screenshot): tile
// showed stale cached night 37,988 while detail showed live 38,627.
// Quote epoch 04:59:58 Taipei = night close -> night tile = live quote.
r = f({ price: 38627, change: 644, changePct: 1.7, prevSettlement: 37983, epochSec: 1798491598 }, '休市',
  { night: { date: '2026-12-28', price: 37988, change: -299, changePct: -0.78 } }, '2026-12-29', 7 * 60 + 17);
check('morning: night tile = night close 38627 not stale cache', r.night.price === 38627 && r.night.changePct === 1.7, JSON.stringify(r.night));
check('morning: night tile not live', r.night.live === false);
check('morning: day tile = prev settlement 37983', r.day.price === 37983, JSON.stringify(r.day));
// Same without epochSec: clock fallback before 08:45 = night close
r = f({ price: 38627, change: 644, changePct: 1.7, prevSettlement: 37983 }, '休市',
  { night: { date: '2026-12-28', price: 37988, change: -299, changePct: -0.78 } }, '2026-12-29', 7 * 60 + 17);
check('morning no-epoch: night tile = 38627', r.night.price === 38627, JSON.stringify(r.night));
// Afternoon break with day-close epoch (13:44 Taipei 2026-12-28)
r = f({ price: 37983, change: -287, changePct: -0.75, prevSettlement: 38270, epochSec: 1798436640 }, '休市',
  { night: { date: '2026-12-27', price: 38000, change: 10, changePct: 0.03 } }, '2026-12-28', 14 * 60);
check('afternoon break: day tile = day close 37983', r.day.price === 37983 && r.day.live === false, JSON.stringify(r.day));
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
check('app caches per-session quotes', app.includes("txf_sessions_v1") && app.includes('setTxf'));
check('day tile labeled 日盤收盤 off-session', app.includes('日盤收盤'));
console.log(pass + ' pass / ' + fail + ' fail');
process.exit(fail ? 1 : 0);

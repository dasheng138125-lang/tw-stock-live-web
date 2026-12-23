// Calendar actuals: 2026-12-23 releases filled + auto-fill automation.
import { readFileSync } from 'node:fs';
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL'), m); if (!c) fail++; };
const doc = JSON.parse(readFileSync('data/calendar-actuals.json', 'utf8'));
const a = doc.actuals;
const base = '1798032600|'; // 2026-12-23 08:30 ET
ok(a[base + 'Core PCE Price Index m/m']?.actual === '年增 3.4%・月增 +0.2%', 'core PCE actual');
ok(a[base + 'PCE Price Index m/m']?.actual === '年增 3.8%・月增 +0.1%', 'PCE actual');
ok(a[base + 'Final GDP q/q']?.actual === '+4.3%', 'GDP actual');
ok(a[base + 'Durable Goods Orders m/m']?.actual === '-1.6%', 'durable actual');
ok(a[base + 'Personal Spending m/m']?.actual === '支出 +0.4%・所得 +0.3%', 'spending/income actual');
ok(a[base + 'Unemployment Claims']?.actual === '181K', 'claims actual');
ok(a['1798038000|New Home Sales']?.actual === '562K', 'new home sales actual');
const data = readFileSync('js/data.js', 'utf8');
ok(data.includes('applyPublishedActuals') && data.includes('data/calendar-actuals.json'), 'client merges published actuals');
const wf = readFileSync('.github/workflows/calendar-actuals.yml', 'utf8');
ok(wf.includes("cron: '5,35 12-20 * * 1-5'") && wf.includes('update-calendar-actuals.mjs'), 'auto-fill workflow every 30min release hours');
const tool = readFileSync('tools/update-calendar-actuals.mjs', 'utf8');
for (const s of ['PCEPILFE', 'CPIAUCSL', 'PAYEMS', 'DFEDTARU', 'ICSA', 'HSN1F'])
  ok(tool.includes(s), 'FRED series ' + s);
console.log(fail ? fail + ' failed' : 'all calendar-actuals OK');
process.exit(fail ? 1 : 0);

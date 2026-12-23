// US detail 分時 axis = regular session 09:30–16:00 ET (390 min),
// DST-aware Taipei labels (user 2026-12-23 23:41 QQQ photo squeezed
// right on TW 09:00 axis).
import fs from 'node:fs'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const check = (n, c, x = '') => { c ? (pass++, console.log('PASS', n)) : (fail++, console.log('FAIL', n, x)); };
globalThis.window = globalThis;
eval(fs.readFileSync(path.join(ROOT, 'js/chart.js'), 'utf8'));
const fn = globalThis.KChart.usSessionStartEpoch;
check('usSessionStartEpoch exposed', typeof fn === 'function');
const tpe = iso => Date.parse(iso + '+08:00') / 1000;
const tpeHm = epoch => new Date(epoch * 1000).toLocaleString('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
// Winter: 2026-12-23 23:41 Taipei (10:41 EST) -> start 22:30 Taipei
check('winter start 22:30 Taipei', fn(tpe('2026-12-23T23:41:00')) === tpe('2026-12-23T22:30:00'), tpeHm(fn(tpe('2026-12-23T23:41:00'))));
// Winter after midnight Taipei: 2026-12-24 03:00 (14:00 EST 12/23)
check('winter overnight start prev 22:30', fn(tpe('2026-12-24T03:00:00')) === tpe('2026-12-23T22:30:00'));
// Winter after close: 2026-12-24 10:00 Taipei (21:00 EST 12/23)
check('winter after-close latest session', fn(tpe('2026-12-24T10:00:00')) === tpe('2026-12-23T22:30:00'));
// Summer DST: 2026-07-15 22:00 Taipei (10:00 EDT) -> start 21:30
check('summer start 21:30 Taipei', fn(tpe('2026-07-15T22:00:00')) === tpe('2026-07-15T21:30:00'), tpeHm(fn(tpe('2026-07-15T22:00:00'))));
// Session length 390 -> end labels 05:00 winter / 04:00 summer
check('winter end 05:00', tpeHm(fn(tpe('2026-12-23T23:41:00')) + 390 * 60) === '05:00');
check('summer end 04:00', tpeHm(fn(tpe('2026-07-15T22:00:00')) + 390 * 60) === '04:00');
const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
check('app passes usSession', app.includes("usSession: true"));
const chart = fs.readFileSync(path.join(ROOT, 'js/chart.js'), 'utf8');
check('390 session minutes', chart.includes('opts.sessionMinutes = 390'));
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

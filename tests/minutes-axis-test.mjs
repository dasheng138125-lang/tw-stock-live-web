// Full-session intraday x-axis (original). Progressive axis tried
// 2026-12-23 morning (60 then 90-min floor) after user said early
// 1-min line looked invisible; user then said it felt too wide and
// asked to revert: 「改成全日軸好了就是最原版的，我比較習慣」
// (2026-12-23 09:46). Axis is fixed 270 min; longer spans (TXF
// night, US) pass through. Price line stays 1-min resolution.
// Run: node tests/minutes-axis-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra); }
}

const sandbox = { console, Math, Date, Intl };
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.devicePixelRatio = 1;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(new URL('../js/chart.js', import.meta.url), 'utf8'), sandbox, { filename: 'chart.js' });
const axis = sandbox.KChart && sandbox.KChart.axisMinutes;
check('axisMinutes exported', typeof axis === 'function');
if (axis) {
  check('09:05 (5 min elapsed) -> 270 full-day', axis(5) === 270, String(axis(5)));
  check('09:33 (33 min) -> 270', axis(33) === 270, String(axis(33)));
  check('10:30 (90) -> 270', axis(90) === 270, String(axis(90)));
  check('13:25 (265) -> 270', axis(265) === 270, String(axis(265)));
  check('completed session 270 -> 270', axis(270) === 270, String(axis(270)));
  check('TXF night long span passes through', axis(840) === 840, String(axis(840)));
  check('zero/empty -> 270', axis(0) === 270 && axis(NaN) === 270);
}
const chart = fs.readFileSync(new URL('../js/chart.js', import.meta.url), 'utf8');
check('drawMinutes uses axisMinutes', chart.includes('axisMinutes(Math.ceil'));
check('no progressive floor left', !chart.includes('Math.max(90,') && !chart.includes('Math.max(60,'));
check('data attrs stamped for verification', chart.includes('data-minutes-points') && chart.includes('data-axis-minutes'));

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

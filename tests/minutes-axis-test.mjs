// Progressive intraday x-axis (2026-12-23 user 09:33 台積電 screenshot:
// early 1-min line invisible). Data was resolution=1 (34 pts by 09:33)
// but the fixed 270-min axis compressed it into ~12% width, looking
// like sparse 5-min steps. Axis: 60-min floor, +30 steps, cap 270.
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
  check('09:05 (5 min elapsed) -> 60', axis(5) === 60, String(axis(5)));
  check('09:33 (33 min, user screenshot) -> 60', axis(33) === 60, String(axis(33)));
  check('09:55 (55) -> 60', axis(55) === 60, String(axis(55)));
  check('09:56 (56) -> 90', axis(56) === 90, String(axis(56)));
  check('11:00 (120) -> 150', axis(120) === 150, String(axis(120)));
  check('13:25 (265) -> 270', axis(265) === 270, String(axis(265)));
  check('completed session 270 -> 270', axis(270) === 270, String(axis(270)));
  check('TXF night long span passes through', axis(840) === 840, String(axis(840)));
  check('zero/empty -> 60', axis(0) === 60 && axis(NaN) === 60);
  // live edge never at right border before cap
  let ok = true;
  for (let e = 1; e < 265; e++) if (axis(e) <= e) ok = false;
  check('axis always ahead of live edge (pre-cap)', ok);
}
const chart = fs.readFileSync(new URL('../js/chart.js', import.meta.url), 'utf8');
check('drawMinutes uses axisMinutes (no fixed 270 floor)', chart.includes('axisMinutes(Math.ceil') && !chart.includes('Math.max(270, Math.ceil'));
check('data attrs stamped for verification', chart.includes('data-minutes-points') && chart.includes('data-axis-minutes'));

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

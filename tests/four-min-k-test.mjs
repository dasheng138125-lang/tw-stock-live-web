// 4-min K trial (user 2026-12-24 「直接改四分K試試」): shared engine
// BUCKET_SEC 240, labels 四分MA5, attack buckets 4-min, thresholds same.
import fs from 'node:fs'; import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const IS = require('../js/intradaysignals.js');
let pass = 0, fail = 0;
const check = (n, c, x = '') => { c ? (pass++, console.log('PASS', n)) : (fail++, console.log('FAIL', n, x)); };
const START = Date.UTC(2026, 11, 24, 1, 0, 0) / 1000;
check('BUCKET_SEC=240', IS.BUCKET_SEC === 240, String(IS.BUCKET_SEC));
const pts = [];
for (let m = 0; m < 40; m++) pts.push({ epochSec: START + m * 60, open: 100 + m, high: 100 + m, low: 100 + m, close: 100 + m, volume: 100 });
const bars = IS.aggregate(pts, START);
check('40 1-min pts -> 9 closed 4-min bars', bars.length === 9, String(bars.length));
check('bar ends every 240s', bars.every((b, i) => b.endEpoch === START + (i + 1) * 240));
check('ma5 = mean last 5 4-min closes', Math.abs(bars[4].ma5 - (103 + 107 + 111 + 115 + 119) / 5) < 1e-9, String(bars[4].ma5));
check('MA cross types renamed', IS.MA_CROSS_TYPES.join() === '四分MA站上均價線,四分MA跌破均價線');
for (const f of ['js/intradaysignals.js', 'js/chart.js', 'js/app.js', 'js/rankpreview.js', 'js/tightwatch.js']) {
  const s = fs.readFileSync(path.join(ROOT, f), 'utf8');
  check(f + ' no 五分MA/5分K label', !/五分MA|5分K|五分K/.test(s));
  check(f + ' has 四分 label', /四分|4分K/.test(s));
}
const chart = fs.readFileSync(path.join(ROOT, 'js/chart.js'), 'utf8');
check('attack buckets 240', chart.includes('/ 240)'));
const lj = fs.readFileSync(path.join(ROOT, 'js/livejudge.js'), 'utf8');
check('卡位 early buckets 240', lj.includes('/ 240)') && lj.includes('* 240;'));
const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
check('SW v112 + cache-bust', sw.includes('twstock-web-v112') && sw.includes('intradaysignals.js?v=63'));
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

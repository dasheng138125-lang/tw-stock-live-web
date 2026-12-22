// Marker chip layout (user 2026-12-23 「標記都擠在一起，不知道哪邊
// 是買哪邊是賣」): buy-family strictly below point, sell-family
// strictly above, no chip overlaps, legend reserved rect avoided.
// Run: node tests/marker-layout-test.mjs
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const IS = require('../js/intradaysignals.js');
let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra != null ? JSON.stringify(extra).slice(0, 400) : ''); }
};
// 華星光 12/22-like cluster on a 340x190 phone plot: 搶買/買/加碼買/
// 縮賣/觀察/縮賣/買 crowded in the morning spike + afternoon.
const A = (x, y, buy, w) => ({ x, y, buy, chipW: w || 30, chipH: 15 });
const anchors = [
  A(28, 120, true, 34),   // 搶買 09:19
  A(38, 55, true, 24),    // 買 09:25
  A(55, 62, true, 44),    // 加碼買 09:40
  A(72, 78, false, 34),   // 縮賣
  A(95, 85, false, 34),   // 觀察
  A(140, 92, false, 34),  // 縮賣
  A(150, 100, false, 24), // 賣
  A(300, 105, true, 24),  // 買 13:00
];
const reserved = [{ left: 0, top: 0, width: 72, height: 36 }];
const chips = IS.layoutMarkerChips(anchors, 340, 190, 9, 3, reserved);
const overlap = (a, b) => a.left < b.left + b.width && a.left + a.width > b.left &&
  a.top < b.top + b.height && a.top + a.height > b.top;
let anyOverlap = false;
for (let i = 0; i < chips.length; i++)
  for (let j = i + 1; j < chips.length; j++)
    if (overlap(chips[i], chips[j])) anyOverlap = true;
check('no chip overlaps in crowded cluster', !anyOverlap, chips);
check('buy chips below their points', anchors.every((a, i) => !a.buy || chips[i].top >= a.y - 1), chips);
check('sell chips above their points', anchors.every((a, i) => a.buy || chips[i].top + chips[i].height <= a.y + 1), chips);
check('chips avoid legend reserved rect', chips.every(c => !overlap(c, reserved[0])), chips);
check('chips inside plot vertically', chips.every(c => c.top >= 0 && c.top + c.height <= 190), chips);
// Edge points: sell at very top, buy at very bottom — beside
// fallback, never flipped to the wrong side.
const edge = IS.layoutMarkerChips([A(60, 6, false, 24), A(60, 184, true, 24)], 340, 190, 9, 3, []);
check('top sell chip beside/above point (not flipped below)', edge[0].top + edge[0].height / 2 <= 6 + 8, edge);
check('bottom buy chip beside/below point (not flipped above)', edge[1].top + edge[1].height / 2 >= 184 - 8, edge);
check('edge chips inside plot', edge.every(c => c.top >= 0 && c.top + c.height <= 190), edge);
// Dense same-side burst: 6 buys within 30px horizontally.
const burst = IS.layoutMarkerChips(
  Array.from({ length: 6 }, (_, i) => A(100 + i * 6, 80, true, 34)), 340, 190, 9, 3, []);
let burstOverlap = false;
for (let i = 0; i < burst.length; i++)
  for (let j = i + 1; j < burst.length; j++)
    if (overlap(burst[i], burst[j])) burstOverlap = true;
check('same-side burst de-overlapped', !burstOverlap, burst);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

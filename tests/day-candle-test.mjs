// Day-candle geometry test: loads js/chart.js with a canvas stub and asserts
// drawDayCandle body color/position + prev-close tick for real 2026-12-18
// values (2330: O2155 H2165 L2105 C2125, prevClose 2090 -> green body,
// whole candle above prev close) and a red-body case (4979: O283 H290
// L261 C270 -> green too; use 2357-style red: O767 H805 L765 C768 prev 767).
import fs from 'node:fs';

const calls = { fillRect: [], strokes: [], dashes: [] };
let curFill = null, curStroke = null;
const ctxStub = {
  setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
  stroke() { calls.strokes.push(curStroke); },
  fillRect(x, y, w, h) { calls.fillRect.push({ x, y, w, h, fill: curFill }); },
  setLineDash(d) { calls.dashes.push(d.slice()); },
  set fillStyle(v) { curFill = v; }, get fillStyle() { return curFill; },
  set strokeStyle(v) { curStroke = v; }, get strokeStyle() { return curStroke; },
  set lineWidth(v) {}, get lineWidth() { return 1; },
};
globalThis.window = globalThis;
globalThis.devicePixelRatio = 2;
const src = fs.readFileSync(new URL('../js/chart.js', import.meta.url), 'utf8');
eval(src);
const K = globalThis.KChart;
if (!K || !K.drawDayCandle) { console.error('FAIL: drawDayCandle missing'); process.exit(1); }

function mkCanvas(w, h) {
  return { clientWidth: w, clientHeight: h, width: 0, height: 0, getContext: () => ctxStub };
}
let pass = 0, fail = 0;
function check(name, cond) { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name); } }

// 2330 2026-12-18 real OHLC (TWSE STOCK_DAY): green body, prevClose below low
calls.fillRect.length = 0; calls.dashes.length = 0;
let ok = K.drawDayCandle(mkCanvas(22, 44), { o: 2155, h: 2165, l: 2105, c: 2125 }, 2090);
check('2330 draws', ok === true);
check('2330 one body', calls.fillRect.length === 1);
const b = calls.fillRect[0];
check('2330 green body (close<open)', b && b.fill === '#3FB950');
check('2330 body width ~14', b && b.w >= 6 && b.w <= 14);
// prev-close tick: dashed stroke present; body bottom (close 2125) above tick y for 2090.
// yOf with pad: hi=2165+pad, lo=2090-pad, pad=(2165-2090)*.08=6 -> hi=2171 lo=2084
// y(2125)=1.5+(2171-2125)/87*41=23.18 ; y(2090)=1.5+(2171-2090)/87*41=39.68
check('2330 prev-close dash drawn', calls.dashes.some(d => d.length === 2));
check('2330 body above prev-close tick', b && (b.y + b.h) < 39.7 && b.y > 1.5);

// Red body: close > open
calls.fillRect.length = 0;
ok = K.drawDayCandle(mkCanvas(22, 44), { o: 767, h: 805, l: 765, c: 768 }, 767);
check('red-case draws', ok === true);
check('red body (close>=open)', calls.fillRect[0] && calls.fillRect[0].fill === '#F85149');

// Degenerate: flat day (o=h=l=c=prevClose) still draws a tick body
calls.fillRect.length = 0;
ok = K.drawDayCandle(mkCanvas(22, 44), { o: 100, h: 100, l: 100, c: 100 }, 100);
check('flat day draws', ok === true && calls.fillRect.length === 1);

// Bad data rejected
check('null ohlc rejected', K.drawDayCandle(mkCanvas(22, 44), null, 100) === false);
check('zero open rejected', K.drawDayCandle(mkCanvas(22, 44), { o: 0, h: 10, l: 9, c: 10 }, 9) === false);
check('zero-size canvas rejected', K.drawDayCandle(mkCanvas(0, 44), { o: 10, h: 11, l: 9, c: 10 }, 9) === false);

// Limit-up style: open=low, close=high, prevClose far below -> body spans most of height
calls.fillRect.length = 0;
ok = K.drawDayCandle(mkCanvas(22, 44), { o: 100, h: 110, l: 100, c: 110 }, 100);
check('limit-up body tall', ok && calls.fillRect[0] && calls.fillRect[0].h > 20);

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

// Intraday line red/green segmentation vs prev close
// (user 2026-12-22 19:10 聯發科 2454: above yesterday red, below
// green, alternating within the day). Node-only.
// Run: node tests/minutes-line-color-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra); } };

const sandbox = { console, devicePixelRatio: 1 };
sandbox.window = sandbox; sandbox.globalThis = sandbox;
sandbox.TaipeiTime = { sessionStartEpoch: e => e - (e % 86400), hms: () => '09:00:00' };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/chart.js'), 'utf8'), sandbox, { filename: 'chart.js' });
const seg = sandbox.KChart.lineSegments;
const P = (t, c) => ({ epochSec: t, close: c, open: c, high: c, low: c, volume: 10 });

// 聯發科 2026-12-22 shape: prevClose 3830, morning above, afternoon below.
let s = seg([P(0, 3830), P(60, 3900), P(120, 3850), P(180, 3780), P(240, 3730)], 3830);
check('2454 morning red afternoon green = 2 segments', s.length === 2 && s[0].up && !s[1].up, JSON.stringify(s.map(x => x.up)));
check('crossing interpolated onto prevClose', Math.abs(s[0].pts[s[0].pts.length - 1].close - 3830) < 1e-9 &&
  Math.abs(s[0].pts[s[0].pts.length - 1].epochSec - (120 + 60 * 20 / 70)) < 1e-6);
check('segments share crossing point (no gap)', s[0].pts[s[0].pts.length - 1] === s[1].pts[0]);

// Alternating crossings.
s = seg([P(0, 105), P(60, 95), P(120, 105), P(180, 95)], 100);
check('alternating = 4 segments RGRG', s.length === 4 && s.map(x => x.up).join() === 'true,false,true,false');

// All above / all below / no prevClose / empty / single.
check('all above = 1 red', (() => { const r = seg([P(0, 110), P(60, 120)], 100); return r.length === 1 && r[0].up; })());
check('all below = 1 green', (() => { const r = seg([P(0, 90), P(60, 80)], 100); return r.length === 1 && !r[0].up; })());
check('no prevClose = 1 red run', (() => { const r = seg([P(0, 90), P(60, 80)], null); return r.length === 1 && r[0].up && r[0].pts.length === 2; })());
check('empty = []', seg([], 100).length === 0);
check('single below = green', (() => { const r = seg([P(0, 90)], 100); return r.length === 1 && !r[0].up; })());
check('exactly prevClose counts red', (() => { const r = seg([P(0, 100), P(60, 100)], 100); return r.length === 1 && r[0].up; })());

// drawMinutes stamps segment counts + strokes both colors.
function stubCanvas() {
  const strokes = [];
  const ctx = {
    fillStyle: '', strokeStyle: '', font: '', lineWidth: 1, globalAlpha: 1,
    setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
    stroke() { strokes.push(this.strokeStyle); }, fill() {}, closePath() {}, setLineDash() {}, roundRect() {},
    fillRect() {}, fillText() {}, measureText(t) { return { width: String(t).length * 6 }; },
  };
  const attrs = {};
  return { clientWidth: 360, clientHeight: 200, width: 0, height: 0, strokes, attrs,
    getContext: () => ctx, setAttribute(k, v) { attrs[k] = v; }, addEventListener() {} };
}
const base = 1797901200; // arbitrary session-ish epoch
sandbox.TaipeiTime.sessionStartEpoch = () => base;
const cv = stubCanvas();
sandbox.KChart.drawMinutes(cv, [P(base, 3830), P(base + 1800, 3900), P(base + 3600, 3850), P(base + 7200, 3780), P(base + 10800, 3730)], 3830, {});
check('drawMinutes stamps 2 segments / 1 up', cv.attrs['data-line-segments'] === '2' && cv.attrs['data-line-up-segments'] === '1', JSON.stringify(cv.attrs));
check('drawMinutes strokes red and green', cv.strokes.includes('#F85149') && cv.strokes.includes('#3FB950'), cv.strokes.join(','));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

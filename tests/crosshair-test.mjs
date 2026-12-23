// Broker-style crosshair (user 2026-12-23 15:51): vertical+horizontal,
// right-axis price badge, bottom date/time badge; touch drag scrubs,
// mouse hover moves, mouse drag pans. Node-only.
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const check = (n, c, x = '') => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, x); } };
const sandbox = { console, devicePixelRatio: 1 };
sandbox.window = sandbox; sandbox.globalThis = sandbox;
sandbox.TaipeiTime = { sessionStartEpoch: e => e - (e % 86400), hms: e => '09:' + String(Math.floor(e / 60) % 60).padStart(2, '0') + ':00' };
sandbox.Indicators = {
  sma: (a, n) => a.map((_, i) => i < n - 1 ? null : a.slice(i - n + 1, i + 1).reduce((s, v) => s + v, 0) / n),
  bollinger: a => ({ upper: a.map(v => v * 1.02), lower: a.map(v => v * 0.98) }),
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/chart.js'), 'utf8'), sandbox, { filename: 'chart.js' });

function stubCanvas(w = 390, h = 340) {
  const texts = [], listeners = {}, attrs = {};
  const ctx = { fillStyle: '', strokeStyle: '', font: '', lineWidth: 1, globalAlpha: 1,
    setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fill() {},
    closePath() {}, setLineDash() {}, roundRect() {}, fillRect() {}, strokeRect() {}, arc() {},
    fillText(t) { texts.push(String(t)); }, measureText(t) { return { width: String(t).length * 6 }; } };
  return { clientWidth: w, clientHeight: h, width: 0, height: 0, style: {}, texts, listeners, attrs,
    getContext: () => ctx, setAttribute(k, v) { attrs[k] = v; },
    addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
    setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }),
    fire(t, e) { (listeners[t] || []).forEach(fn => fn(e)); } };
}

// K-line: crosshair badges at selected (last) bar
const bars = Array.from({ length: 60 }, (_, i) => ({ date: '2026-11-' + String(1 + (i % 28)).padStart(2, '0'),
  open: 90 + i, high: 92 + i, low: 89 + i, close: 91 + i, volumeShares: 100000 }));
bars[59].date = '2026-12-23'; bars[59].close = 315;
let selectedBar = null;
const cv = stubCanvas();
const chart = sandbox.KChart.create(cv, { onSelect: b => { selectedBar = b; } });
chart.setData(bars, {});
check('K crosshair price badge = last close', cv.attrs['data-crosshair-price'] === '315.00' && cv.texts.includes('315.00'), JSON.stringify(cv.attrs));
check('K crosshair date badge', cv.attrs['data-crosshair-label'] === '2026-12-23' && cv.texts.includes('12/23'));

// mouse hover moves crosshair to earlier bar
cv.fire('pointermove', { pointerId: 9, pointerType: 'mouse', offsetX: 30, offsetY: 100 });
check('mouse hover selects earlier bar', selectedBar && selectedBar.close < 200, selectedBar && selectedBar.close);
check('hover crosshair badge follows', cv.attrs['data-crosshair-price'] === selectedBar.close.toFixed(2));

// touch drag scrubs (does not pan away)
const before = selectedBar.close;
cv.fire('pointerdown', { pointerId: 1, pointerType: 'touch', offsetX: 300, offsetY: 100 });
cv.fire('pointermove', { pointerId: 1, pointerType: 'touch', offsetX: 200, offsetY: 100 });
check('touch drag scrubs crosshair', selectedBar.close !== before && selectedBar.close > before, selectedBar.close);
cv.fire('pointerup', { pointerId: 1, pointerType: 'touch', offsetX: 200, offsetY: 100 });

// intraday: crosshair at nearest point + scrub interaction
const base = 1797901200;
sandbox.TaipeiTime.sessionStartEpoch = () => base;
const P = (t, c) => ({ epochSec: t, close: c, open: c, high: c, low: c, volume: 10 });
const pts = [P(base, 100), P(base + 3600, 110), P(base + 7200, 105), P(base + 10800, 120)];
const mc = stubCanvas(390, 220);
sandbox.KChart.drawMinutes(mc, pts, 100, { crosshairEpoch: base + 3700 });
check('minutes crosshair price badge = nearest close', mc.attrs['data-crosshair-price'] === '110.00', JSON.stringify(mc.attrs));
check('minutes crosshair time badge', !!mc.attrs['data-crosshair-label'] && mc.texts.includes(mc.attrs['data-crosshair-label']));
mc.fire('pointerdown', { pointerId: 2, pointerType: 'touch', offsetX: 340, offsetY: 80 });
check('minutes touch scrub moves crosshair', mc.attrs['data-crosshair-price'] === '120.00', mc.attrs['data-crosshair-price']);
mc.fire('pointermove', { pointerId: 2, pointerType: 'touch', offsetX: 20, offsetY: 80 });
check('minutes drag back to open', mc.attrs['data-crosshair-price'] === '100.00', mc.attrs['data-crosshair-price']);
mc.fire('pointerup', { pointerId: 2, pointerType: 'touch', offsetX: 20, offsetY: 80 });

console.log(`\n${pass} pass / ${fail} fail`);
process.exit(fail ? 1 : 0);

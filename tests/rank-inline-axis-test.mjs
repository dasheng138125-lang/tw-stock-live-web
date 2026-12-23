// Regression (2026-12-23 22:28): desktop inline mini charts empty
// post-close — sessionDayStart had an extra -8h, so every bar clamped
// to the right edge and all signal dots were filtered out. Loads the
// real rankpreview.js with DOM stubs and maps the real evening feed
// bars5/signals for 信邦 3023 / 亞翔 6139 through the chart x-scale,
// asserting path points spread across the box (not right-edge ticks).
import fs from 'node:fs'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const check = (n, c, x = '') => { c ? (pass++, console.log('PASS', n)) : (fail++, console.log('FAIL', n, x)); };

// Minimal DOM stubs so the IIFE runs in node.
globalThis.window = globalThis;
globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
globalThis.document = {
  readyState: 'complete',
  createElement: () => ({ style: {}, textContent: '' }),
  head: { appendChild() {} },
  getElementById: () => null,
  addEventListener() {},
};
globalThis.MutationObserver = class { observe() {} };
globalThis.localStorage = { getItem: () => null, setItem() {} };

eval(fs.readFileSync(path.join(ROOT, 'js/rankpreview.js'), 'utf8'));
const dayStartOf = globalThis.__rankInlineDayStart;
check('sessionDayStart exposed', typeof dayStartOf === 'function');

const feed = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/live_feed.json'), 'utf8'));
const W = 290, padL = 4, padR = 4; // chart half width cap (22:39)
for (const code of ['3023', '6139']) {
  const e = feed.signalsByCode[code];
  check(code + ' feed bars5 present', !!(e && e.bars5 && e.bars5.length >= 50),
    e ? String(e.bars5 && e.bars5.length) : 'missing');
  if (!e || !e.bars5.length) continue;
  const dayStart = dayStartOf(e.bars5[0].endEpoch);
  // 09:00 Taipei = 01:00 UTC on the session date.
  check(code + ' dayStart is 09:00 Taipei',
    new Date(dayStart * 1000).toISOString().slice(11, 19) === '01:00:00',
    new Date(dayStart * 1000).toISOString());
  const X = ep => padL + Math.min(270, Math.max(0, (ep - dayStart) / 60)) / 270 * (W - padL - padR);
  const xs = e.bars5.map(b => X(b.endEpoch));
  check(code + ' first bar near left edge', xs[0] < W * 0.1, 'x0=' + xs[0].toFixed(1));
  check(code + ' last bar near right edge', xs[xs.length - 1] > W * 0.9,
    'xLast=' + xs[xs.length - 1].toFixed(1));
  const spread = new Set(xs.map(x => Math.round(x / 10))).size;
  check(code + ' path points spread across box', spread >= 20, 'buckets=' + spread);
  const dots = (e.signals || []).filter(s =>
    s.epochSec >= dayStart && s.epochSec <= dayStart + 270 * 60 + 300);
  check(code + ' signal dots survive time filter', dots.length >= 3,
    dots.length + '/' + (e.signals || []).length);
  check(code + ' dots inside box', dots.every(s => X(s.epochSec) >= padL && X(s.epochSec) <= W - padR));
}
// Signal-points list ordering: chronological ascending (按時間順序),
// wash/observe included in time order; over 8 keeps latest 8.
const top = globalThis.__rankTopSignals;
check('topSignals exposed', typeof top === 'function');
const sample = [
  { buy: true, price: 13, epochSec: 4000, rangeBound: true },
  { buy: false, price: 12, epochSec: 3000 },
  { buy: true, price: 10, epochSec: 1000, rangeBound: true },
  { buy: true, price: 11, epochSec: 2000 },
];
const ordered = top(sample).map(s => s.price).join(',');
check('topSignals chronological ascending', ordered === '10,11,12,13', ordered);
const many = top(Array.from({length: 12}, (_, i) => ({ buy: true, price: i, epochSec: 100 + i })));
check('topSignals caps at latest 8, still ascending',
  many.length === 8 && many.map(s => s.price).join(',') === '4,5,6,7,8,9,10,11',
  many.map(s => s.price).join(','));
console.log(`\n${pass} pass / ${fail} fail`);
process.exit(fail ? 1 : 0);

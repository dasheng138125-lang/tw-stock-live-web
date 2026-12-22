// Volume subplot + 預估量 pace tests (user 2026-12-22 「加成交量上去」
// + 「新增預估量」). Node-only: stub canvas ctx records fillRects.
// Run: node tests/minutes-volume-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra); } };

const sandbox = { console, devicePixelRatio: 1 };
sandbox.window = sandbox; sandbox.globalThis = sandbox;
vm.createContext(sandbox);
for (const f of ['js/livejudge.js', 'js/chart.js']) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f });
}

function stubCanvas(w = 360, h = 180) {
  const rects = [], texts = [];
  const ctx = {
    fillStyle: '', strokeStyle: '', font: '', lineWidth: 1, globalAlpha: 1,
    setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
    stroke() {}, fill() {}, closePath() {}, setLineDash() {}, roundRect() {},
    fillRect(x, y, rw, rh) { rects.push({ x, y, w: rw, h: rh, color: this.fillStyle }); },
    fillText(t, x, y) { texts.push({ t: String(t), x, y }); },
    measureText(t) { return { width: String(t).length * 6 }; },
  };
  const attrs = {};
  return {
    clientWidth: w, clientHeight: h, width: 0, height: 0, style: {},
    getContext: () => ctx, addEventListener() {},
    setAttribute(k, v) { attrs[k] = v; }, getAttribute(k) { return attrs[k]; },
    _rects: rects, _texts: texts,
  };
}

// Session start: Tue 2026-12-22 09:00 Taipei = 01:00 UTC.
const start = Date.UTC(2026, 11, 22, 1, 0, 0) / 1000;
function pts(spec) {
  // spec: [minuteOffset, close, volume][]
  return spec.map(([m, c, v]) => ({
    epochSec: start + m * 60, open: c, high: c + 0.5, low: c - 0.5, close: c, volume: v,
  }));
}

// 1) bars drawn, gaps stay gaps, colors by direction vs prev close
{
  const c = stubCanvas();
  const points = pts([[0, 100, 500], [1, 101, 3000], [2, 101, 800], [5, 99, 2000], [6, 99.5, 0]]);
  sandbox.KChart.drawMinutes(c, points, 100, { sessionStart: start });
  check('vol bars count (zero-vol minute skipped)', c.getAttribute('data-vol-bars') === '4', c.getAttribute('data-vol-bars'));
  check('vol max stamped', c.getAttribute('data-vol-max') === '3000');
  const bars = c._rects.filter(r => r.h > 0 && r.y > 100);
  check('bars in bottom subplot', bars.length === 4 && bars.every(r => r.y + r.h <= 180 - 16 + 0.01), JSON.stringify(bars));
  check('up bar red', bars.some(r => String(r.color).includes('248,81,73')));
  check('down bar green', bars.some(r => String(r.color).includes('63,185,80')));
  check('flat bar gray', bars.some(r => String(r.color).includes('139,148,158')));
  check('max label 張', c._texts.some(t => t.t === '3000張'), JSON.stringify(c._texts.map(t => t.t)));
  check('tallest bar = max volume', Math.abs(Math.max(...bars.map(r => r.h)) - Math.round((180 - 8 - 16) * 0.20)) <= 1);
}

// 2) no volume data -> no subplot, price keeps full height
{
  const c = stubCanvas();
  sandbox.KChart.drawMinutes(c, pts([[0, 100, 0], [1, 101, 0], [2, 102, 0]]), 100, { sessionStart: start });
  check('no-volume: zero bars', c.getAttribute('data-vol-bars') === '0');
}

// 3) 萬 formatting + unit override
{
  const c = stubCanvas();
  sandbox.KChart.drawMinutes(c, pts([[0, 100, 37020], [1, 101, 100]]), 100, { sessionStart: start });
  check('萬 label', c._texts.some(t => t.t === '3.7萬張'), JSON.stringify(c._texts.map(t => t.t)));
  const c2 = stubCanvas();
  sandbox.KChart.drawMinutes(c2, pts([[0, 100, 37020]]), 100, { sessionStart: start, volUnit: '' });
  check('unit hidden for index', c2._texts.some(t => t.t === '3.7萬'));
}

// 4) 預估量 pace curve: same curve as verdict 量比 (one standard)
{
  const f = sandbox.LiveJudge.paceFractionAtMinute;
  check('pace 09:05 = 0.10', Math.abs(f(545) - 0.10) < 1e-9);
  check('pace 09:30 = 0.22', Math.abs(f(570) - 0.22) < 1e-9);
  check('pace 13:30 = 1 (converges to actual)', f(810) === 1);
  check('pace monotone', [540, 560, 600, 660, 720, 780, 810].every((m, i, a) => i === 0 || f(m) >= f(a[i - 1])));
  // 華邦電 2344 example: cum 20,000張 at 09:25 -> proj ≈ 20,000/0.19
  const proj = 20000 / f(565);
  check('09:25 projection sane', proj > 90000 && proj < 120000, String(Math.round(proj)));
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

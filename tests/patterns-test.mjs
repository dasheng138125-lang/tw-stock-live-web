// 形態學偵測 synthetic tests. Run: node tests/patterns-test.mjs
import fs from 'node:fs'; import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const P = require('../js/patterns.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
const idx = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const src = fs.readFileSync(path.join(ROOT, 'js/patterns.js'), 'utf8');
let pass = 0, fail = 0;
const check = (n, c, x = '') => { c ? (pass++, console.log('PASS', n)) : (fail++, console.log('FAIL', n, x)); };
// build bars from waypoints [index, price] linear interp + tiny noise
function gen(points, total) {
  const closes = [];
  for (let i = 0; i < total; i++) {
    let a = points[0], b = points[points.length - 1];
    for (let s = 0; s < points.length - 1; s++) {
      if (i >= points[s][0] && i <= points[s + 1][0]) { a = points[s]; b = points[s + 1]; break; }
    }
    const t = b[0] === a[0] ? 0 : (i - a[0]) / (b[0] - a[0]);
    closes.push(a[1] + (b[1] - a[1]) * t + Math.sin(i * 2.7) * 0.15);
  }
  return closes.map(c => ({ open: c, high: c * 1.002, low: c * 0.998, close: c }));
}
const has = (bars, name) => P.detect(bars).some(f => f.name === name);
const show = bars => JSON.stringify(P.detect(bars));
// 雙重底: down to 100, up 112, down 100.5, up 108
check('雙重底', has(gen([[0,120],[20,100],[35,112],[50,100.5],[62,108]], 63), '雙重底'),
  show(gen([[0,120],[20,100],[35,112],[50,100.5],[62,108]], 63)));
check('雙重頂', has(gen([[0,80],[20,100],[35,88],[50,99.5],[62,92]], 63), '雙重頂'));
check('三重底', has(gen([[0,120],[15,100],[25,110],[35,100.5],[45,110],[55,100.2],[65,107]], 66), '三重底'));
check('三重頂', has(gen([[0,80],[15,100],[25,90],[35,99.5],[45,90],[55,99.8],[65,93]], 66), '三重頂'));
check('頭肩底', has(gen([[0,118],[15,104],[25,112],[38,96],[48,112],[60,104.5],[70,110]], 71), '頭肩底'),
  show(gen([[0,118],[15,104],[25,112],[38,96],[48,112],[60,104.5],[70,110]], 71)));
check('頭肩頂', has(gen([[0,82],[15,96],[25,88],[38,104],[48,88],[60,95.5],[70,90]], 71), '頭肩頂'));
// 對稱三角: prior uptrend then converging
check('看漲三角', has(gen([[0,80],[25,110],[35,100],[45,108],[53,102],[60,106],[66,103.5],[72,105]], 73), '看漲三角'),
  show(gen([[0,80],[25,110],[35,100],[45,108],[53,102],[60,106],[66,103.5],[72,105]], 73)));
check('看跌三角', has(gen([[0,120],[25,90],[35,100],[45,92],[53,98],[60,94],[66,96.5],[72,95]], 73), '看跌三角'));
// 楔形
check('下降楔形', has(gen([[0,120],[15,104],[25,112],[38,100],[48,106],[58,98],[66,102]], 67), '下降楔形'),
  show(gen([[0,120],[15,104],[25,112],[38,100],[48,106],[58,98],[66,102]], 67)));
check('上升楔形', has(gen([[0,80],[15,96],[25,88],[38,100],[48,94],[58,102],[66,98]], 67), '上升楔形'));
// 旗形
check('牛旗', has(gen([[0,100],[20,102],[28,124],[38,120],[48,122]], 49), '牛旗'),
  show(gen([[0,100],[20,102],[28,124],[38,120],[48,122]], 49)));
check('熊旗', has(gen([[0,120],[20,118],[28,96],[38,100],[48,98]], 49), '熊旗'));
// 杯柄: U shape via many waypoints
const cupPts = [[0,100],[10,99],[24,88],[38,82],[52,88],[64,99],[70,95],[76,98]];
check('看漲杯柄', has(gen(cupPts, 77), '看漲杯柄'), show(gen(cupPts, 77)));
const invCup = cupPts.map(([i,p]) => [i, 200-p]);
check('看跌杯柄', has(gen(invCup, 77), '看跌杯柄'), show(gen(invCup, 77)));
// 圓弧: parabola
function parabola(dirSign) {
  const bars = [];
  for (let i = 0; i < 65; i++) {
    const x = (i / 64) * 2 - 1;
    const c = 100 + dirSign * 14 * x * x + Math.sin(i * 3.1) * 0.12;
    bars.push({ open: c, high: c * 1.002, low: c * 0.998, close: c });
  }
  return bars;
}
check('圓弧底', has(parabola(1), '圓弧底'), show(parabola(1)));
check('圓弧頂', has(parabola(-1), '圓弧頂'), show(parabola(-1)));
// 無形態: steady uptrend / random walk small
check('直線上升不誤報杯柄/圓弧底', !has(gen([[0,80],[60,120]], 61), '看漲杯柄'));
check('資料不足回空', P.detect(gen([[0,100],[10,101]], 11)).length === 0);
const r = P.detect(gen([[0,120],[20,100],[35,112],[50,100.5],[62,108]], 63));
check('輸出含相似度/狀態/突破價', r.length && r[0].sim >= 70 && r[0].status && r[0].level > 0, JSON.stringify(r));
check('最多2個', r.length <= 2);
// wiring
check('app.js 接形態行', app.includes('Patterns.detect') && app.includes('形態'));
check('index 載入 patterns.js', idx.includes('js/patterns.js'));
check('版本 v1.1.180', app.includes('v1.1.180'));
// 門檻70: imperfect double bottom (lows 3.4% apart, sim~64) must NOT show
const weak = gen([[0,120],[20,100],[35,112],[50,103.4],[62,108]], 63);
check('相似度<70不顯示(弱雙重底)', !has(weak, '雙重底'), show(weak));
check('門檻常數70', src.includes('MIN_SIM = 70'));
// 描繪點位: every shown pattern carries draw geometry (back-offset pts)
const dbl = P.detect(gen([[0,120],[20,100],[35,112],[50,100.5],[62,108]], 63));
check('描繪點位輸出', dbl.length && dbl[0].draw && dbl[0].draw.pts.length >= 3 &&
  dbl[0].draw.pts.every(q => q.back >= 0 && q.p > 0), JSON.stringify(dbl[0] && dbl[0].draw));
const chartSrc = fs.readFileSync(path.join(ROOT, 'js/chart.js'), 'utf8');
check('圖上描繪細線1.3半透明', chartSrc.includes('patternOverlay') && chartSrc.includes('lineWidth = 1.3') &&
  chartSrc.includes('data-pattern'));
check('app只在日K傳形態', app.includes("kPeriod === 'day' ? patternOverlayFor") &&
  app.includes("homePeriod === 'day' ? patternOverlayFor"));
// 未來投影: forming 圓弧底 -> 成立價=頸線, path ends at neckline
const arc = P.detect(parabola(1)).find(f => f.name === '圓弧底');
check('投影圓弧底形成中成立價=頸線', arc && arc.projection && !arc.projection.broken &&
  Math.abs(arc.projection.endPrice - arc.level) < 1e-9 &&
  Math.abs(arc.projection.confirmPrice - arc.level) < 1e-9 &&
  arc.projection.label.includes('成立價') &&
  arc.projection.pts[arc.projection.pts.length - 1].p === arc.level &&
  arc.projection.pts[0].fwd === 0 && arc.projection.pts.at(-1).fwd === arc.projection.futureBars,
  JSON.stringify(arc && arc.projection));
// 已突破雙重底: price just above neckline 112 -> 目標=頸線+高度(112-100=12)=124
const brk = P.detect(gen([[0,120],[20,100],[35,112],[50,100.5],[60,113.5]], 61))
  .find(f => f.name === '雙重底');
check('投影已突破目標=頸線+高度', brk && brk.projection.broken &&
  Math.abs(brk.projection.measuredTarget - (brk.level + brk.projection.height)) < 1e-9 &&
  brk.projection.endPrice >= brk.level + brk.projection.height - 1e-9 &&
  brk.projection.label.includes('目標'), JSON.stringify(brk));
// 看跌鏡像: 雙重頂形成中成立價=頸線, 投影向下
const bear = P.detect(gen([[0,80],[20,100],[35,88],[50,99.5],[62,92]], 63))
  .find(f => f.name === '雙重頂');
check('投影看跌鏡像向下至頸線', bear && bear.dir < 0 && !bear.projection.broken &&
  Math.abs(bear.projection.endPrice - bear.level) < 1e-9 &&
  bear.projection.pts.at(-1).p < bear.projection.pts[0].p, JSON.stringify(bear));
// chart future zone wiring
check('圖未來區+投影虛線接線', chartSrc.includes('data-future-zone') &&
  chartSrc.includes('data-pattern-projection') && chartSrc.includes('未來') &&
  chartSrc.includes('setLineDash([5, 4])'));
check('app註明投影非預測', app.includes('虛線投影為成立條件示意非預測'));
// 型態開關 (user 2026-12-27): persisted default on, gates overlay
// (drawing/projection/future zone) everywhere patternOverlayFor is
// used; text 形態 line stays.
check('型態開關按鈕+持久化預設開', app.includes('id="pattern-toggle"') &&
  app.includes("'型態：'") &&
  app.includes("LS.get('show_patterns', true) !== false") &&
  app.includes("LS.set('show_patterns', !showPatternsPref())"));
check('型態關閘門patternOverlayFor', app.includes('if (!showPatternsPref() || !window.Patterns'));
check('形態文字行保留', app.includes('function patternLineHtml(bars)') &&
  !/function patternLineHtml[\s\S]{0,200}showPatternsPref/.test(app));
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

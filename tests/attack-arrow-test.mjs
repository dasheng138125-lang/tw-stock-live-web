// Detail 分時走勢 attack volume = original yellow ▼ above volume
// bars (restored 2026-12-25), red ▲ only at 突破買: 1-min points
// aggregated to 4-min
// buckets, bucket vol >= 2.5x median of prior up-to-12 = attack;
// opening bucket never flagged.
import fs from 'node:fs'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const check = (n, c, x = '') => { c ? (pass++, console.log('PASS', n)) : (fail++, console.log('FAIL', n, x)); };
globalThis.window = globalThis;
eval(fs.readFileSync(path.join(ROOT, 'js/chart.js'), 'utf8'));
const fn = globalThis.KChart.attackVolBuckets;
check('attackVolBuckets exposed', typeof fn === 'function');
const start = 1700000000;
// bucket vols: auction 5000, baseline ~500 (5x100), spike 1500 at idx10, 750 after
const vols = [5000, 500, 550, 450, 525, 475, 500, 600, 425, 500, 1500, 750, 1300];
const pts = [];
vols.forEach((v, bi) => { for (let m = 0; m < 4; m++) pts.push({ epochSec: start + bi * 240 + m * 60, close: 100, volume: v / 4 }); });
const b = fn(pts, start);
check('bucket count', b.length === vols.length, String(b.length));
check('opening bucket never attack', b[0].attack === false);
check('early buckets not attack', b.slice(1, 5).every(x => !x.attack));
check('1500 vs median ~500 = attack', b[10].attack === true);
check('750 = not attack', b[11].attack === false);
check('1300 vs median ~512 = attack', b[12].attack === true);
check('maxEpoch inside bucket', b[10].maxEpoch >= start + 2400 && b[10].maxEpoch < start + 2640);
check('empty safe', fn([], start).length === 0 && fn(null, start).length === 0);
check('zero-vol safe', fn([{ epochSec: start, volume: 0 }], start).every(x => !x.attack));
const chart = fs.readFileSync(path.join(ROOT, 'js/chart.js'), 'utf8');
check('yellow arrow restored', chart.includes("'#ffd60a'") && chart.includes('data-attack-arrows'));
check('no wide red blocks detail', !chart.includes('rgba(255,45,32,0.95)') && !chart.includes('atkCols'));
// Feed regression: 12/24 bars5 vols -> attack buckets must exist
// for 大聯大3702 / 全球傳動4540 yellow-arrow verification.
const feed = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/live_feed.json'), 'utf8'));
const atkCount = code => fn(feed.signalsByCode[code].bars5.map((b, i) => ({ epochSec: start + i * 240, close: b[0], volume: b[4] })), start).filter(x => x.attack).length;
check('全球傳動4540 attack buckets >=1', atkCount('4540') >= 1, String(atkCount('4540')));
check('大聯大3702 attack buckets >=4', atkCount('3702') >= 4, String(atkCount('3702')));
// Behavior: drawMinutes paints yellow ▼ arrows, no wide red blocks.
{
  const rects = []; const attrs = {}; const fills = [];
  const ctx = { setTransform(){}, clearRect(){}, beginPath(){}, moveTo(){}, lineTo(){}, stroke(){}, fill(){ fills.push(this.fillStyle); }, closePath(){}, setLineDash(){}, roundRect(){}, arc(){}, fillText(){}, measureText: t => ({ width: String(t).length * 6 }),
    fillRect(x, y, w, h) { rects.push({ x, y, w, h, style: this.fillStyle }); } };
  const canvas = { clientWidth: 900, clientHeight: 320, width: 0, height: 0, style: {}, getContext: () => ctx, addEventListener(){}, setAttribute(k, v) { attrs[k] = v; }, getAttribute(k) { return attrs[k]; }, removeAttribute(k) { delete attrs[k]; } };
  globalThis.TaipeiTime = { sessionStartEpoch: () => start, hms: () => '09:00:00' };
  globalThis.KChart.drawMinutes(canvas, pts.map(p => ({ ...p, open: 100, high: 101, low: 99 })), 100, { sessionStart: start, sessionMinutes: 270, showMarkers: false });
  const yellows = fills.filter(f => f === '#ffd60a');
  check('drawMinutes yellow arrows drawn', yellows.length >= 2 && attrs['data-attack-arrows'] === String(yellows.length), JSON.stringify({yellows, attrs}));
  check('drawMinutes no wide red block', !rects.some(r => String(r.style).includes('255,45,32')), JSON.stringify(rects.filter(r=>r.w>=8)));
}
check('triangle = strict breakout (detail)', chart.includes('isBreakoutBuySignal(m)') && chart.includes('if (a.isBreakoutBuy)') && chart.includes('data-breakout-triangles'));
// Behavior: merged 突破買 （欣興型： type 站上均價線 + flag) draws
// triangle+chip; flip-merged （矽力型） draws neither.
{
  const attrs = {}; const texts = [];
  const ctx = { setTransform(){}, clearRect(){}, beginPath(){}, moveTo(){}, lineTo(){}, stroke(){}, fill(){}, closePath(){}, setLineDash(){}, roundRect(){}, arc(){}, fillText(t){ texts.push(t); }, measureText: t => ({ width: String(t).length * 6 }),
    fillRect(){} };
  const canvas = { clientWidth: 900, clientHeight: 320, width: 0, height: 0, style: {}, getContext: () => ctx, addEventListener(){}, setAttribute(k, v) { attrs[k] = v; }, getAttribute(k) { return attrs[k]; }, removeAttribute(k) { delete attrs[k]; } };
  globalThis.TaipeiTime = { sessionStartEpoch: () => start, hms: () => '09:00:00' };
  eval(fs.readFileSync(path.join(ROOT, 'js/intradaysignals.js'), 'utf8')); globalThis.IntradaySignals.layoutMarkerChips = anchors => anchors.map(a => ({ left: a.x, top: a.y + 9, width: a.chipW, height: a.chipH }));
  const markers = [
    { epochSec: start + 3600, price: 100, buy: true, type: '站上均價線', attackBreakout: true, attackNearHigh: false, attackVolRatio: 3, attackStreak: true },
    { epochSec: start + 7200, price: 100, buy: true, type: '開口翻多', attackBreakout: true, gapFlip: true },
    { epochSec: start + 9000, price: 100, buy: true, type: '攻擊量突破整理', attackBreakout: true, attackNearHigh: false, attackVolRatio: 3 },
    { epochSec: start + 9600, price: 100, buy: true, type: '攻擊量突破整理', attackBreakout: true, attackNearHigh: true, volMult: null, reason: '逼近整理高，量比—' },
  ];
  globalThis.KChart.drawMinutes(canvas, pts.map(p => ({ ...p, open: 100, high: 101, low: 99 })), 100, { sessionStart: start, sessionMinutes: 270, markers, showMa5: false });
  check('merged+exact triangles=2, flip excluded', attrs['data-breakout-triangles'] === '2', JSON.stringify(attrs));
  check('突破買 chip x2 + 翻多 chip x1', texts.filter(t => t === '突破買').length === 2 && texts.filter(t => t === '翻多').length === 1, JSON.stringify(texts));
}
const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
check('legend 黃▼=攻擊量', app.includes('黃▼=攻擊量'));
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

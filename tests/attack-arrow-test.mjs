// Detail 分時走勢 attack volume = red bars, red ▲ only at 突破買
// (user 2026-12-25 correction): 1-min points aggregated to 4-min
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
check('no yellow arrow', !chart.includes("'#ffd60a'") && !chart.includes('data-attack-arrows'));
check('attack bars solid red', chart.includes("isAtk ? 'rgba(248,81,73,0.98)'") && chart.includes('data-attack-bars'));
check('attack bucket wide bright-red column', chart.includes("'rgba(255,45,32,0.95)'") && chart.includes('data-attack-buckets'));
// Feed regression (user 2026-12-25 中磊5388 photo: attack red bars
// invisible): 12/24 bars5 vols -> attack buckets must exist.
const feed = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/live_feed.json'), 'utf8'));
const atkCount = code => fn(feed.signalsByCode[code].bars5.map((b, i) => ({ epochSec: start + i * 240, close: b[0], volume: b[4] })), start).filter(x => x.attack).length;
check('中磊5388 attack buckets >=6', atkCount('5388') >= 6, String(atkCount('5388')));
check('大聯大3702 attack buckets >=4', atkCount('3702') >= 4, String(atkCount('3702')));
// Behavior: drawMinutes paints a WIDE bright-red column (>=4px,
// >=45% vol pane) for an attack bucket, not just 2px 1-min bars.
{
  const rects = []; const attrs = {};
  const ctx = { setTransform(){}, clearRect(){}, beginPath(){}, moveTo(){}, lineTo(){}, stroke(){}, fill(){}, closePath(){}, setLineDash(){}, roundRect(){}, arc(){}, fillText(){}, measureText: t => ({ width: String(t).length * 6 }),
    fillRect(x, y, w, h) { rects.push({ x, y, w, h, style: this.fillStyle }); } };
  const canvas = { clientWidth: 900, clientHeight: 320, width: 0, height: 0, style: {}, getContext: () => ctx, addEventListener(){}, setAttribute(k, v) { attrs[k] = v; }, getAttribute(k) { return attrs[k]; }, removeAttribute(k) { delete attrs[k]; } };
  globalThis.TaipeiTime = { sessionStartEpoch: () => start, hms: () => '09:00:00' };
  globalThis.KChart.drawMinutes(canvas, pts.map(p => ({ ...p, open: 100, high: 101, low: 99 })), 100, { sessionStart: start, sessionMinutes: 270, showMarkers: false });
  const cols = rects.filter(r => r.style === 'rgba(255,45,32,0.95)');
  check('drawMinutes attack columns drawn', cols.length >= 2 && attrs['data-attack-buckets'] === String(cols.length), JSON.stringify(cols));
  check('attack column wide (>=8px desktop)', cols.every(r => r.w >= 8), JSON.stringify(cols.map(r => r.w)));
}
check('triangle only exact 突破買 type', chart.includes("m.type === '攻擊量突破整理'") && chart.includes('if (a.isBreakoutBuy)') && chart.includes('data-breakout-triangles'));
check('no triangle on merged flag (detail)', !chart.includes('if (a.m && a.m.attackBreakout)'));
const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
check('legend 紅量=攻擊量・▲=突破買', app.includes('紅量=攻擊量・▲=突破買'));
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

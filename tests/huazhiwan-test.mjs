// 花枝丸解盤 card data + wiring (user 2026-12-23)
import fs from 'fs';
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };
const d = JSON.parse(fs.readFileSync('data/huazhiwan.json', 'utf8'));
ok(/^\d{4}-\d{2}-\d{2}$/.test(d.date), 'date format');
ok(['明日重點', '下週重點'].includes(d.scope), 'scope label');
ok(Array.isArray(d.points) && d.points.length >= 3 && d.points.length <= 5, 'points 3-5');
ok(d.url.includes('youtube.com/watch'), 'video url');
ok(Array.isArray(d.levels) && d.levels.every(l => l.price > 0), 'levels numeric');
const app = fs.readFileSync('js/app.js', 'utf8');
ok(app.includes('loadHuazhiwan') && app.includes('data/huazhiwan.json'), 'app loads json');
ok(app.includes('keyLevels'), 'app passes keyLevels');
const chart = fs.readFileSync('js/chart.js', 'utf8');
ok(chart.includes('花枝丸') && chart.includes('keyLevels'), 'chart draws levels');
const html = fs.readFileSync('index.html', 'utf8');
ok(html.includes('huazhiwan-card'), 'card in html');
process.exit(fail ? 1 : 0);

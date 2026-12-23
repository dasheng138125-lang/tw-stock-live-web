// Top 卡位 banner removed (user 2026-12-24: 畫面簡潔, check penguin page);
// 卡位 list on penguin page, notifications and unread badge unchanged.
import fs from 'fs';
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };
const html = fs.readFileSync('index.html', 'utf8');
const app = fs.readFileSync('js/app.js', 'utf8');
const css = fs.readFileSync('css/app.css', 'utf8');
ok(!html.includes('alert-banner'), 'no banner element in html');
ok(!app.includes('alert-banner'), 'no banner wiring in app.js');
ok(!css.includes('alert-banner'), 'no banner css');
ok(app.includes("卡位提醒・僅科技股"), 'penguin-page 卡位 list kept');
ok(app.includes('alerts-box'), 'alerts list box kept');
ok(app.includes('updatePenguinBadge'), 'unread badge kept');
ok(app.includes("new Notification('卡位提醒"), 'push notifications kept');
process.exit(fail ? 1 : 0);

// 盤中訊號清單收合 (user 2026-12-25): detail signal list sorted
// newest -> oldest, collapsed shows latest 3 (newest on top),
// 展開全部（N）▾ in header right reveals the rest (still new->old),
// 收合▴ folds back; <=3 signals => no toggle. Long chip
// (🔔突破買・加重提醒) must not shrink under the description text.
import fs from 'fs';
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };
const app = fs.readFileSync('js/app.js', 'utf8');
const css = fs.readFileSync('css/app.css', 'utf8');
const sw = fs.readFileSync('sw.js', 'utf8');
const idx = fs.readFileSync('index.html', 'utf8');

ok(app.includes('signals.slice().reverse()'), 'list sorted newest to oldest');
ok(app.includes('sigRows.slice(0, 3)'), 'latest 3 rows shown collapsed');
ok(app.includes('sigRows.slice(3)'), 'remaining rows in extra box');
ok(app.includes("signals.length > 3"), 'toggle only when >3 signals');
ok(app.includes('展開全部（'), 'expand label with count');
ok(app.includes('收合▴'), 'collapse label');
ok(app.includes("class=\"sig-extra\""), 'extra container');
ok(app.includes('sigListExpandedKey'), 'expanded state keyed per stock');
ok(app.includes('listKey: d.code'), 'detail passes stock code as list key');
ok(css.includes('.sig-head { display: flex;'), 'header flex, toggle at right');
ok(css.includes('.sig-chip {') && css.includes('flex: 0 0 auto; min-width: 48px'), 'chip does not shrink under text');
ok(css.includes('.sig-desc { color: var(--text); flex: 1 1 auto; min-width: 0; }'), 'desc wraps in remaining width');
// version/cache-bust trio must move together (v1.1.154 lesson)
ok(app.includes('網頁版 v1.1.161'), 'about version v1.1.161');
ok(sw.includes("twstock-web-v170"), 'SW cache v170');
ok(idx.includes('js/app.js?v=135') && sw.includes('js/app.js?v=135'), 'app.js cache-bust v135 both places');
ok(idx.includes('css/app.css?v=106') && sw.includes('css/app.css?v=106'), 'css cache-bust v106 both places');
process.exit(fail ? 1 : 0);

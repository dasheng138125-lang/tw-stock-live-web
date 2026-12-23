// 大盤多空評分 breakdown collapsed (user 2026-12-24): circled rows
// （線型/量能/動能/廣度/評分依據/月線一行）hidden by default behind
// top-right 詳細 toggle; score/label/bar stay visible; detail-page
// score cards keep full breakdown; desktop alignment grid untouched.
import fs from 'fs';
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };
const app = fs.readFileSync('js/app.js', 'utf8');
const css = fs.readFileSync('css/app.css', 'utf8');

ok(app.includes("collapsible: true, open: marketScoreDetailOpen"), 'home market card collapsible');
ok(app.includes('score-detail-toggle'), '詳細 toggle button rendered');
ok(app.includes("open ? '收起' : '詳細'"), 'toggle label 詳細/收起');
ok(app.includes('class="score-detail\' + (open ? \'\' : \' hidden\')'), 'breakdown hidden by default');
ok(app.includes('extraHtml'), 'oneliner+note inside collapsible detail');
ok(app.includes("closest('.score-detail-toggle')"), 'toggle click handled, no index-detail nav');
ok(app.includes('marketScoreDetailOpen = !marketScoreDetailOpen'), 'toggle state flips and persists across re-render');
// score/label/bar outside the collapsible box (visible when collapsed)
const fn = app.slice(app.indexOf('function scoreCardHtml'), app.indexOf('// ---------- market score'));
ok(fn.indexOf('score-big') < fn.indexOf('class="score-detail'), 'score number before detail box');
ok(fn.indexOf('score-bar') < fn.indexOf('class="score-detail'), 'score bar before detail box');
// non-collapsible callers unchanged (detail pages show breakdown inline)
ok((app.match(/scoreCardHtml\(/g) || []).length >= 5, 'other score cards still call scoreCardHtml');
ok(fn.includes(': detail)'), 'non-collapsible renders detail inline');
// desktop alignment preserved
ok(css.includes('#home-chart-card { grid-column: 2; grid-row: 2 / span 2;'), 'desktop chart spans left stack');
ok(css.includes('.card-head-right'), 'head-right layout for 詳細 button');
process.exit(fail ? 1 : 0);

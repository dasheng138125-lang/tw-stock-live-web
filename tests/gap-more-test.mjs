// 開口排行 top-50 cutoff hid already-wide gaps with no way to reach them
// (信邦 3023 +3.55% ranked 92/92 on 2026-12-24). 更多 expands the rest.
import fs from 'fs';
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };
const app = fs.readFileSync('js/app.js', 'utf8');
const css = fs.readFileSync('css/app.css', 'utf8');
ok(app.includes('gapShowAll: false'), 'gapShowAll state defaults collapsed');
ok(app.includes('const gapLimit = S.gapShowAll ? list.length : 50'), 'limit 50 collapsed, all expanded');
ok(app.includes("id=\"gap-more-btn\""), '更多 button rendered when list > 50');
ok(app.includes('還有 '), 'button labels hidden count');
ok(app.includes('S.gapShowAll = !S.gapShowAll; renderRanking()'), 'button toggles + rerenders');
ok(app.includes('S.gapShowAll = false;\n    LS.set'), 'mode switch resets expansion');
ok(!app.includes('list.slice(0, 50)'), 'no hard top-50 slice left');
ok(css.includes('.gap-more-btn'), 'button styled');
process.exit(fail ? 1 : 0);

// Prev-day limit badge (user 2026-12-24 13:22): 昨漲停 deep red /
// 昨跌停 deep green in ranking, watch tiles, detail head; yesterday's
// candle deep-colored in mini + detail daily K.
import { readFileSync } from 'node:fs';
const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const chart = readFileSync(new URL('../js/chart.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../css/app.css', import.meta.url), 'utf8');
const scan = readFileSync(new URL('../server/scan.mjs', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
ok(app.includes('function prevDayPctOf'), 'prev day pct fn');
ok(app.includes('pct >= 9.5') && app.includes('昨漲停'), 'limit-up threshold+badge');
ok(app.includes('pct <= -9.5') && app.includes('昨跌停'), 'limit-down threshold+badge');
ok(app.includes('e.prevDayPct'), 'feed fallback');
ok(scan.includes('prevDayPct,'), 'server publishes prevDayPct');
ok(app.includes('s-prevlimit-slot') && app.includes('wt-prevlimit-slot'), 'ranking+watch slots');
ok(app.includes('detailVolumeBadgeHtml(d, q, c) + prevLimitBadgeHtml(d.code)'), 'detail head badge');
ok(css.includes('.prev-limit-badge.up { background:#8b0000'), 'deep red');
ok(css.includes('.prev-limit-badge.down { background:#004d1a'), 'deep green');
ok(chart.includes("LIMIT_UP = '#8B0000'") && chart.includes("LIMIT_DOWN = '#004D1A'"), 'deep candle colors');
ok((chart.match(/isLastDone && dayPct/g) || []).length >= 4, 'mini+main last-done candle');
// threshold math: 100 -> 109.9 limit-up, 100 -> 90.1 limit-down, 100->109 not
const pct = (a, b) => (a / b - 1) * 100;
ok(pct(109.9, 100) >= 9.5 && pct(90.1, 100) <= -9.5 && pct(109, 100) < 9.5, 'threshold math');
ok(chart.includes('drawPrevLimitArrow') && chart.includes("'#FF2D20'") && chart.includes("'#00C853'"), 'red up / green down arrow');
ok(!chart.includes("'#FFD60A'"), 'no yellow arrow');
ok(chart.includes('prevLimitArrowOf(bars)') && chart.includes('prevLimitArrowOf(all)'), 'detail+mini arrow');
ok(chart.includes("opts.prevLimit") && app.includes('prevLimit: pp'), 'ranking day-candle arrow');
ok(chart.includes("data-prev-limit-arrow"), 'arrow stamp');
ok(chart.includes("'down', 28)") && chart.includes("'up', 28)"), 'detail daily-K arrow moderate 28px');
ok(chart.includes('shaftHalf') && chart.includes('headHalf'), 'thick shaft+head arrow shape');
ok(chart.includes("ctx.strokeStyle = '#fff'") && chart.includes("ctx.strokeStyle = '#111'"), 'white+black outline');
ok(chart.includes("'down', 20)") && chart.includes("'down', 18)"), 'ranking mini/day arrows enlarged');
ok(chart.indexOf('const pla = prevLimitArrowOf(bars)') > chart.indexOf('// period high/low markers'), 'detail arrow drawn last on main pane');
console.log(`prev-limit ${pass}/${pass + fail} pass`);
process.exit(fail ? 1 : 0);
// red/green warning arrow (2026-12-24 13:45)

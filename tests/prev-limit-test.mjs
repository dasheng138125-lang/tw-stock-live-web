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
ok((chart.match(/isLimitBar && pla/g) || []).length >= 4, 'mini+main limit-bar candle');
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
ok(chart.includes('drawPrevLimitTriangle'), 'ranking small triangle only');
ok(!chart.includes("'down', 20)") && !chart.includes("'down', 18)"), 'no big arrow on ranking rows');
ok(chart.indexOf('const pla = plaMain') > chart.indexOf('// period high/low markers'), 'detail arrow drawn last on main pane');
// red/green warning arrow (2026-12-24 13:45)

// Behavioral: render detail chart with fake canvas (screenshot-equivalent).
// Regression 2026-12-24 13:57 光聖 6442: 昨跌停 -9.93%, post-close
// bridge bar (isPostClose) + forecast candle -> arrow must show green.
import vm from 'node:vm';
const ind = readFileSync(new URL('../js/indicators.js', import.meta.url), 'utf8');
function render(bars, forecast) {
  const fills = [];
  const ctx = new Proxy({}, { get: (t, k) => {
    if (k === 'measureText') return () => ({ width: 30 });
    if (k === 'fill') return () => fills.push(t.fillStyle);
    if (typeof t[k] !== 'undefined') return t[k];
    return () => {};
  }, set: (t, k, v) => { t[k] = v; return true; } });
  const attrs = {};
  const canvas = { clientWidth: 900, clientHeight: 420, width: 0, height: 0,
    getContext: () => ctx, setAttribute: (k, v) => { attrs[k] = v; },
    removeAttribute: k => { delete attrs[k]; }, addEventListener: () => {}, style: {} };
  const sandbox = { window: {}, console };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(ind, sandbox);
  vm.runInContext(chart, sandbox);
  const c = sandbox.KChart.create(canvas, {});
  c.setData(bars, { forecastCandle: forecast || null });
  return { attrs, fills };
}
const mk = (date, close, extra) => Object.assign({ date, open: close, high: close * 1.01, low: close * 0.99, close, volumeShares: 4000000 }, extra || {});
const base = [];
for (let i = 0; i < 40; i++) base.push(mk('2026-11-' + String(i % 28 + 1).padStart(2, '0'), 1000));
// 光聖-like: 12/22 close 902, 12/23 limit-down -9.93% -> 812.4, 12/24 close 893
const guangsheng = base.concat([mk('2026-12-22', 902), mk('2026-12-23', 812.4),
  mk('2026-12-24', 893, { isPostClose: true })]);
let r = render(guangsheng, { open: 893, high: 910, low: 880, close: 888.69, closeHi: 920, closeLo: 860 });
ok(r.attrs['data-prev-limit-arrow'] === 'down', 'post-close bridge: 昨跌停 arrow down (光聖 regression)');
ok(r.fills.includes('#00C853'), 'green arrow actually filled');
ok(r.attrs['data-prev-limit-bar-date'] === '2026-12-23', 'arrow on PREVIOUS day candle (limit day), not today');
ok(r.attrs['data-forecast-close'] != null, 'forecast candle coexists');
// official today landed (no flags)
r = render(guangsheng.map(b => { const c = { ...b }; delete c.isPostClose; return c; }), null);
ok(r.attrs['data-prev-limit-arrow'] === 'down', 'official today: 昨跌停 arrow down');
// intraday forming today
r = render(base.concat([mk('2026-12-22', 902), mk('2026-12-23', 812.4),
  mk('2026-12-24', 850, { isLive: true })]), null);
ok(r.attrs['data-prev-limit-arrow'] === 'down' && r.attrs['data-prev-limit-bar-date'] === '2026-12-23', 'intraday live: arrow on yesterday candle');
// pre-open: last bar is yesterday limit-up
r = render(base.map(b => mk(b.date, 800)).concat([mk('2026-12-22', 800), mk('2026-12-23', 879.3)]), null);
ok(r.attrs['data-prev-limit-arrow'] === 'up' && r.fills.includes('#FF2D20') && r.attrs['data-prev-limit-bar-date'] === '2026-12-23', 'pre-open 昨漲停 red arrow on that candle');
// no limit -> no arrow
r = render(base.concat([mk('2026-12-23', 1010), mk('2026-12-24', 1020, { isPostClose: true })]), null);
ok(!r.attrs['data-prev-limit-arrow'], 'no limit, no arrow');
console.log(`prev-limit behavioral done`);
console.log(`prev-limit ${pass}/${pass + fail} pass`);
process.exit(fail ? 1 : 0);

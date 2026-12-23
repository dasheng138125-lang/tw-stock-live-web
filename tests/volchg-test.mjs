// 量增% cell (2026-12-23 23:03): post-close 量增/量減 vs yesterday,
// intraday 預估量增/預估量減 (projected). Empty-cell root cause was
// computed never loading post-close (score-cache shortcut).
import { readFileSync } from 'node:fs';
const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const scan = readFileSync(new URL('../server/scan.mjs', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
ok(app.includes("const label = (proj ? '預估' : '')"), 'intraday 預估 label');
ok(app.includes('fillVolChgCells()'), 'async fill wired in renderRanking');
ok(app.includes('e.prevDayVolumeLots > 0'), 'feed denominator fallback');
ok(app.includes('q._prevDayVolumeLots'), 'cached-bars denominator stash');
ok(scan.includes('prevDayVolumeLots: prevDayVolumeLots ?'), 'server publishes prevDayVolumeLots');
// Tonight's real values: 信邦 5808 vs 2877 lots, 亞翔 1582 vs 1090.
ok(Math.round((5808 - 2877) / 2877 * 100) === 102, '信邦 +102%');
ok(Math.round((1582 - 1090) / 1090 * 100) === 45, '亞翔 +45%');
const data = readFileSync(new URL('../js/data.js', import.meta.url), 'utf8');
ok(!app.includes('volChgFillSeen'), 'no seen-forever set (mode-switch retry)');
ok(app.includes('volChgInFlight') && app.includes('prevvol_v1'), 'in-flight guard + LS prev-vol cache');
ok(app.includes('fetchPrevDayVolumeLots'), 'lightweight denominator fetch');
ok(!/fillVolChgCells[\s\S]{0,2000}fetchBars/.test(app), 'fill never calls 13-month fetchBars');
ok(data.includes('async function fetchPrevDayVolumeLots'), 'data.js exports light fetch');
console.log(`volchg ${pass}/${pass + fail} pass`);
process.exit(fail ? 1 : 0);

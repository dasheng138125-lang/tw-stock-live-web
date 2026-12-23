// Ranking in-place update (2026-12-23 optimization): 30s tick updates
// volatile cells only when mode+order unchanged; values come from the
// exact same formatters as stockRowHtml, so displayed numbers are
// identical to a full re-render. Order/mode change -> full render.
import { readFileSync } from 'node:fs';
const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
ok(app.includes('function updateRankingCellsInPlace'), 'in-place updater exists');
ok(app.includes("renderRanking({ inPlace: true })"), '30s tick uses in-place');
ok(app.includes("el.dataset.rankMode !== S.rankMode"), 'mode change forces full render');
ok(app.includes("rows[i].getAttribute('data-code') !== ordered[i].code"), 'order change forces full render');
ok(app.includes('rows.length !== ordered.length'), 'count change forces full render');
// Same value sources as stockRowHtml (identical displayed values).
for (const frag of ['Fmt.price(price)', 'Fmt.pct(pct)', 'chgClass(chg)']) {
  ok(app.split(frag).length >= 3, 'shared formatter used in both paths: ' + frag);
}
for (const frag of ['volChgHtml(', 'scoreBadgeHtml(', 'lowRRTagHtml(', "toFixed(2) + '%'"]) {
  ok(app.split(frag).length >= 3, 'shared cell builder used in both paths: ' + frag);
}
// Full-render path preserved for non-tick callers.
ok(app.includes('function renderRanking(opts)'), 'renderRanking opts');
ok((app.match(/bindStockRows\(el, ordered\)/g) || []).length === 2, 'full render binds rows (gap+normal)');
ok(app.includes('paintDayCandles(el)') && app.includes('MiniDaily.refresh(el)'), 'full render paints minis');
ok(app.includes('fillVolChgCells();'), 'volchg fill still runs after in-place');
console.log(`rank-inplace ${pass}/${pass + fail} pass`);
process.exit(fail ? 1 : 0);

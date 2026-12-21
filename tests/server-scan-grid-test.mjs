// Server scan visibility: penguin page separates server execution
// (scheduled, shared) from the local page-open grid; pre-start penguin
// slots render 待啟動 (never 未執行); stale feed shows 本機模式.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEngines } from '../../server/loader.mjs';
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) pass++; else { fail++; console.log('FAIL', n); } };

const app = fs.readFileSync(path.join(WEB, 'js/app.js'), 'utf8');
// Extract a top-level function source by name (brace matching).
function extract(name) {
  const start = app.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('missing ' + name);
  let depth = 0, i = app.indexOf('{', start);
  const bodyStart = i;
  for (; i < app.length; i++) {
    if (app[i] === '{') depth++;
    else if (app[i] === '}' && --depth === 0) break;
  }
  return app.slice(start, i + 1);
}
const E = loadEngines();
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
let fresh = true;
const S = { feed: null };
const sandbox = { esc, S, window: { PaperScan: E.PaperScan, AlertScan: E.AlertScan },
  feedFresh: () => fresh };
const src = ['serverGridCellsHtml', 'serverGridOf', 'gridCounts', 'serverScanHtml'].map(extract).join('\n');
const fn = new Function(...Object.keys(sandbox), src + '; return { serverScanHtml, gridCounts, serverGridOf };');
const api = fn(...Object.values(sandbox));

const grid = (slots, doneUpTo, missedUpTo) => slots.map((s, i) => ({
  slot: s, status: i < doneUpTo ? 'done' : i < missedUpTo ? 'missed' : 'pending' }));
const alertLabels = E.AlertScan.SLOTS_MIN.map(s => E.AlertScan.slotLabel(s));
const paperLabels = E.AlertScan.SLOTS_MIN.map(s => E.AlertScan.slotLabel(s)); // server penguin 09:15 grid (2026-12-22)

// 1) Today (2026-12-21): server alert scans ran from 12:25 (8 done, 38
// pre-deploy missed); penguin pending -> 待啟動， zero 未執行 for penguin.
S.feed = { generatedAtHm: '13:37', penguin: { status: 'pending', startDate: '2026-12-22' },
  scanStatus: { poolSize: 200, error: null,
    alertGrid: grid(alertLabels, 0, 38).map((g, i) => i >= 38 ? { slot: g.slot, status: 'done' } : g),
    paperGrid: paperLabels.map(s => ({ slot: s, status: 'pending' })) } };
let html = api.serverScanHtml();
ok(html.includes('伺服器掃描（定時執行・不需開頁面）'), 'server block title');
ok(html.includes('已執行 8/46'), 'alert executed 8/46');
ok(html.includes('上次執行 13:00'), 'alert last scan 13:00');
ok(html.includes('伺服器企鵝 2026-12-22 09:15 啟動'), 'pending start text');
ok(html.includes('待啟動'), 'pending mark shown');
const penguinSection = html.slice(html.indexOf('伺服器企鵝掃描'));
ok(!penguinSection.includes('未執行</span>') && !penguinSection.includes('未執行 '), 'pending penguin: no 未執行 cells');
ok((html.match(/✓<\/span>/g) || []).length === 8, 'exactly 8 checkmark cells');
// gridCounts sanity
const c = api.gridCounts(S.feed.scanStatus.alertGrid);
ok(c.done === 8 && c.missed === 38 && c.total === 46 && c.lastDone === '13:00', 'gridCounts alert');

// 2) Active penguin fixture: mixed grid renders counts + next slot.
S.feed = { generatedAtHm: '10:07', penguin: { status: 'active', startDate: '2026-12-22' },
  scanStatus: { poolSize: 200, error: null,
    alertGrid: grid(alertLabels, 11, 11), paperGrid: grid(paperLabels, 7, 8) } };
html = api.serverScanHtml();
ok(html.includes('已執行 7/46'), 'active penguin 7/46');
ok(html.includes('未執行 1 次'), 'active penguin missed counted');
ok(html.includes('下次 09:55'), 'active penguin next slot');

// 3) Stale / absent feed -> 本機模式 block.
fresh = false;
html = api.serverScanHtml();
ok(html.includes('伺服器資料未到・本機模式'), 'stale feed local-mode label');
fresh = true;

// 4) Wiring: local grid is local-only and labeled; server-active
// collapses local record under 本機企鵝（舊）.
const localFn = extract('scanGridHtml');
ok(!localFn.includes('paperSlots') && localFn.includes('scanLog()'), 'local grid uses local log only');
ok(app.includes('本機企鵝掃描（09:30–13:00・頁面開啟才執行）'), 'local grid relabeled');
ok(app.includes('本機企鵝（舊）掃描紀錄') && app.includes('<details'), 'server-active collapses local grid');
ok(app.includes('伺服器資料未到・本機模式'), 'feedStatusText local-mode wording');
ok(!app.includes('<h2>今日掃描（09:30–13:00）</h2>'), 'ambiguous 今日掃描 title gone');
// Version bump
const sw = fs.readFileSync(path.join(WEB, 'sw.js'), 'utf8');
ok(sw.includes('twstock-web-v43'), 'SW v43');
ok(app.includes('v1.1.34'), 'web v1.1.34');
console.log(`server-scan-grid-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

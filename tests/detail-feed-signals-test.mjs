// Detail-page signals must equal server feed signals (one stock,
// one truth). User 2026-12-26: 南電 8046 ranking row 突破買
// 10:48@442.5 but detail chart (local full-day recompute) showed
// ~11:52. Run: node tests/detail-feed-signals-test.mjs
import fs from 'node:fs'; import vm from 'node:vm'; import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const IS = require('../js/intradaysignals.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
let pass = 0, fail = 0;
const check = (n, c, x = '') => { c ? (pass++, console.log('PASS', n)) : (fail++, console.log('FAIL', n, x)); };

const feed = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/live_feed.json'), 'utf8'));
const codes = Object.keys(feed.signalsByCode);
const key = s => s.time + '@' + s.price;
const abKeys = sigs => sigs.filter(IS.isBreakoutBuySignal).map(key).sort();
// Ranking-row list (rankpreview topSignals): latest 8 with a price.
const rowKeys = sigs => sigs.filter(s => s.price != null)
  .slice().sort((a, b) => a.epochSec - b.epochSec).slice(-8).map(s => s.time + s.type + '@' + s.price);

let abMismatch = 0, listMismatch = 0, rowMismatch = 0, flipMarked = 0, phantomTrail = 0;
for (const code of codes) {
  const e = feed.signalsByCode[code];
  const detail = IS.detailFeedSignals(feed, code, feed.date);
  if (!detail) { abMismatch++; listMismatch++; continue; }
  if (JSON.stringify(abKeys(detail)) !== JSON.stringify(abKeys(e.signals))) abMismatch++;
  if (JSON.stringify(detail.map(s => s.time + s.type)) !==
      JSON.stringify(e.signals.slice().sort((a, b) => a.epochSec - b.epochSec).map(s => s.time + s.type))) listMismatch++;
  // Every ranking-row signal appears identically in the detail list.
  const detailSet = new Set(detail.map(s => s.time + s.type + '@' + s.price));
  if (!rowKeys(e.signals).every(k => detailSet.has(k))) rowMismatch++;
  // Flip-merged never counts as 突破買 (no ▲, no trailing anchor).
  if (detail.some(s => s.gapFlip && IS.isBreakoutBuySignal(s))) flipMarked++;
  if (!e.signals.some(IS.isBreakoutBuySignal) && detail.some(IS.isBreakoutBuySignal)) phantomTrail++;
}
check(`full pool ${codes.length} codes: detail 突破買 == feed 突破買`, abMismatch === 0, abMismatch);
check('full pool: detail signal list == feed signal list', listMismatch === 0, listMismatch);
check('full pool: ranking-row signals all in detail list, same time/price', rowMismatch === 0, rowMismatch);
check('full pool: flip-merged never marked 突破買', flipMarked === 0, flipMarked);
check('full pool: no feed 突破買 -> no detail 突破買/trailing', phantomTrail === 0, phantomTrail);

const expect = {
  '8046': ['10:48@442.5'], '3037': ['11:50@548'], '6415': [],
  '6139': ['11:28@594'], '8996': ['11:07@1160'], '2464': ['12:44@181'],
};
for (const [code, want] of Object.entries(expect)) {
  const got = abKeys(IS.detailFeedSignals(feed, code, feed.date) || []);
  check(`${code} detail 突破買 ${want.join(',') || '(none)'}`, JSON.stringify(got) === JSON.stringify(want), got.join(','));
}
// 南電: the 11:56 爆量突破 / 12:00 加碼買 stay non-突破買 in detail.
const nd = IS.detailFeedSignals(feed, '8046', feed.date);
check('8046 11:56/12:00 not 突破買',
  !nd.some(s => (s.time === '11:56' || s.time === '12:00') && IS.isBreakoutBuySignal(s)));

// Fallback gates: local recompute only when feed cannot speak.
check('date mismatch -> fallback', IS.detailFeedSignals(feed, '8046', '2026-12-28') === null);
check('code not in feed -> fallback', IS.detailFeedSignals(feed, '9999', feed.date) === null);
check('no feed -> fallback', IS.detailFeedSignals(null, '8046', feed.date) === null);

// Wiring: detail render prefers feed, both detail callers pass code.
check('app: feed signals preferred in renderMinutesWithSignals',
  app.includes('detailFeedSignals(S.feed, opts.detailCode, sess.dateIso)'));
check('app: detail + resize callers pass detailCode',
  (app.match(/detailCode: (d|S\.detail)\.code/g) || []).length === 2);

// Chart trailing anchor = feed 突破買 epoch (南電-like): post-breakout
// high 466.5 -> 457.17, anchored 10:48, not at the later surge.
const sandbox = { console, devicePixelRatio: 1 }; sandbox.window = sandbox; sandbox.globalThis = sandbox;
sandbox.TaipeiTime = { sessionStartEpoch: e => e, hms: () => '09:00:00' };
sandbox.IntradaySignals = { aggregate: pts => pts.map(p => ({ endEpoch: p.epochSec, ma5: p.close })),
  layoutMarkerChips: a => a.map(() => ({ left: 0, top: 0, width: 40, height: 15 })) };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/chart.js'), 'utf8'), sandbox);
const start = Date.UTC(2026, 11, 24, 1, 0, 0) / 1000;
const abEpoch = start + 108 * 60; // 10:48
const points = [[0, 448, 448.5], [108, 442.5, 443], [176, 450.5, 452], [240, 459.5, 466.5], [270, 459.5, 460]]
  .map(([m, c, h]) => ({ epochSec: start + m * 60, open: c, high: h, low: c - 1, close: c, volume: 100 }));
const attrs = {}, texts = [];
const ctx = { setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fill() {},
  closePath() {}, setLineDash() {}, roundRect() {}, fillRect() {}, arc() {},
  fillText(t) { texts.push(String(t)); }, measureText(t) { return { width: String(t).length * 6 }; } };
const canvas = { clientWidth: 900, clientHeight: 260, width: 0, height: 0, style: {}, getContext: () => ctx,
  addEventListener() {}, setAttribute(k, v) { attrs[k] = v; }, getAttribute(k) { return attrs[k]; },
  removeAttribute(k) { delete attrs[k]; } };
sandbox.KChart.drawMinutes(canvas, points, 445, { sessionStart: start, showMa5: true, markers: [
  { epochSec: abEpoch, price: 442.5, buy: true, attackBreakout: true, attackStreak: true, type: '攻擊量突破整理' },
  { epochSec: start + 176 * 60, price: 450.5, buy: true, type: '爆量突破' }] });
check('trailing anchored at feed 突破買 10:48', attrs['data-trailing-from'] === String(abEpoch), attrs['data-trailing-from']);
check('trailing = post-breakout high 466.5 -2% = 457.17',
  Math.abs(+attrs['data-trailing-stop'] - 457.17) < 1e-9, attrs['data-trailing-stop']);

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);

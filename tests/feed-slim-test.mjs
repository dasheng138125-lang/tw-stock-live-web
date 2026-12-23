// Feed slimming (2026-12-23 optimization): bars5 arrays + desc dropped
// + float rounding. Round-trip against the real published feed:
// slim -> TwData.normalizeFeed must restore identical bars, signal
// counts/ids, desc text and penguin ledger; size must drop >=30%.
import fs from 'node:fs';
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };

// Load engines the way the browser does (global IntradaySignals/TwData).
globalThis.window = globalThis;
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
eval(fs.readFileSync(new URL('../js/intradaysignals.js', import.meta.url), 'utf8'));
eval(fs.readFileSync(new URL('../js/data.js', import.meta.url), 'utf8'));
ok(typeof globalThis.TwData.normalizeFeed === 'function', 'normalizeFeed exported');

const before = JSON.parse(fs.readFileSync(new URL('../data/live_feed.json', import.meta.url), 'utf8'));
const r2 = v => v == null ? null : Math.round(v * 100) / 100;
const r3 = v => v == null || typeof v !== 'number' ? v : Math.round(v * 1000) / 1000;
// Mirror of server/scan.mjs slim transform.
const slim = JSON.parse(JSON.stringify(before));
for (const e of Object.values(slim.signalsByCode)) {
  e.bars5 = e.bars5.map(b => Array.isArray(b) ? b
    : [r2(b.close), r2(b.vwap), r2(b.ma5), b.endEpoch, Math.round(b.vol || 0)]);
  for (const s of e.signals) {
    delete s.desc;
    for (const k of Object.keys(s)) if (typeof s[k] === 'number' && !Number.isInteger(s[k])) s[k] = r3(s[k]);
  }
  if (e.ma10Price != null) e.ma10Price = r2(e.ma10Price);
}
const sizeBefore = Buffer.byteLength(JSON.stringify(before));
const sizeSlim = Buffer.byteLength(JSON.stringify(slim));
console.log('feed size', sizeBefore, '->', sizeSlim,
  '(' + Math.round((1 - sizeSlim / sizeBefore) * 100) + '% smaller)');
ok(sizeSlim < sizeBefore * 0.7, '>=30% smaller');

const restored = globalThis.TwData.normalizeFeed(JSON.parse(JSON.stringify(slim)));
const codesB = Object.keys(before.signalsByCode), codesR = Object.keys(restored.signalsByCode);
ok(codesB.length === codesR.length, 'same code count ' + codesR.length);
let sigB = 0, sigR = 0, barsB = 0, barsR = 0, descMismatch = 0, barMismatch = 0, idMismatch = 0;
for (const code of codesB) {
  const b = before.signalsByCode[code], r = restored.signalsByCode[code];
  sigB += b.signals.length; sigR += r.signals.length;
  barsB += b.bars5.length; barsR += r.bars5.length;
  b.signals.forEach((s, i) => {
    if (s.desc !== r.signals[i].desc) descMismatch++;
    if (s.id !== r.signals[i].id) idMismatch++;
  });
  b.bars5.forEach((bar, i) => {
    const rb = r.bars5[i];
    const ob = Array.isArray(bar) ? { close: bar[0], vwap: bar[1], ma5: bar[2], endEpoch: bar[3], vol: bar[4] } : bar;
    if (ob.close !== rb.close || ob.vwap !== rb.vwap || ob.ma5 !== rb.ma5 ||
        ob.endEpoch !== rb.endEpoch || (ob.vol || 0) !== (rb.vol || 0)) barMismatch++;
  });
}
ok(sigB === sigR && sigB > 0, 'signal count identical ' + sigR);
ok(barsB === barsR && barsB > 0, 'bars5 count identical ' + barsR);
ok(descMismatch === 0, 'desc recomputed verbatim (mismatch ' + descMismatch + ')');
ok(idMismatch === 0, 'signal ids identical');
ok(barMismatch === 0, 'bars restored identical (mismatch ' + barMismatch + ')');
ok(JSON.stringify(before.penguin) === JSON.stringify(restored.penguin), 'penguin ledger untouched');
ok(JSON.stringify(before.alerts) === JSON.stringify(restored.alerts), 'alerts untouched');
// Old-format feed passes through unchanged.
const passthrough = globalThis.TwData.normalizeFeed(JSON.parse(JSON.stringify(before)));
ok(JSON.stringify(passthrough.signalsByCode) === JSON.stringify(before.signalsByCode),
  'old object-format feed passes through');
// Wiring.
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const rp = fs.readFileSync(new URL('../js/rankpreview.js', import.meta.url), 'utf8');
const scan = fs.readFileSync(new URL('../server/scan.mjs', import.meta.url), 'utf8');
ok(app.includes('D.normalizeFeed(await r.json())'), 'app normalizes feed');
ok(rp.includes('normalizeFeed(raw)'), 'rankpreview normalizes feed');
ok(scan.includes('[r2(b.close), r2(b.vwap), r2(b.ma5), b.endEpoch'), 'server publishes array bars5');
ok(!scan.includes('desc: E.IntradaySignals.describe'), 'server drops desc');
console.log(`feed-slim ${pass}/${pass + fail} pass`);
process.exit(fail ? 1 : 0);

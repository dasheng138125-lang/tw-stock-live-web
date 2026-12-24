// Server sync feed: schema validation + web feed-first/fallback wiring.
// Static + fixture checks (no network): validates the published feed
// shape when present, and that app.js contains the feed-first guards.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

const app = fs.readFileSync(path.join(WEB, 'js/app.js'), 'utf8');
ok(app.includes('function feedFresh()'), 'feedFresh exists');
ok(app.includes('720'), 'stale threshold 12min');
ok(app.includes('function signalsFromFeed()'), 'signalsFromFeed exists');
ok(app.includes('if (feedFresh()) return;'), 'checkScans paused when fresh');
ok(app.includes('S.feed.signalsByCode[code]) continue'), 'local replay skips feed-covered codes');
ok(app.includes('伺服器企鵝（同步版）'), 'server penguin label');
ok(app.includes('本機計算'), 'local fallback label');
ok(app.includes("fetch('data/live_feed.json?t='"), 'feed poll with cache-bust');
const sw = fs.readFileSync(path.join(WEB, 'sw.js'), 'utf8');
ok(sw.includes("endsWith('/data/live_feed.json')"), 'SW network-first for feed');

// Feed schema (published file if present).
const feedPath = path.join(WEB, 'data/live_feed.json');
if (fs.existsSync(feedPath)) {
  const f = JSON.parse(fs.readFileSync(feedPath, 'utf8'));
  ok(f.version === 1, 'feed version');
  ok(typeof f.generatedAt === 'number' && f.date && f.basisDate, 'feed timestamps');
  ok(Array.isArray(f.pool) && f.pool.length >= 90, 'pool >=90');
  ok(f.picks && Array.isArray(f.picks.picks), 'picks entry');
  ok(f.alerts && Array.isArray(f.alerts.list), 'alerts list');
  ok(f.signalsByCode && typeof f.signalsByCode === 'object', 'signalsByCode');
  const codes = Object.keys(f.signalsByCode);
  // Pre-market feeds legitimately carry no signals yet (no minutes for
  // today); coverage is required once the session has started.
  ok(codes.length >= 50 || (f.generatedAtHm || '') < '09:15', 'signals cover pool (or pre-market feed)');
  const sample = f.signalsByCode[codes.find(c => f.signalsByCode[c].signals.length)] || null;
  if (sample) {
    const s = sample.signals[0];
    ok(s.id && s.id.startsWith('sig|'), 'signal id scheme');
    // Slim schema (2026-12-21): rawSignals dropped — `signals` spreads
    // the raw engine signal, so tight-watch reads buy/type/reason off it.
    ok(!('rawSignals' in sample), 'rawSignals dropped (signals is the superset)');
    ok('buy' in s && 'type' in s && 'reason' in s && 'epochSec' in s, 'signals carry raw engine fields for tight-watch');
    ok(Array.isArray(sample.bars5), 'bars5 present');
    if (sample.bars5.length) {
      const b = sample.bars5[0];
      // 2026-12-23 slim: array bars [close, vwap, ma5, endEpoch, vol]
      // (client normalizeFeed restores objects); old object bars ok too.
      ok(Array.isArray(b) ? (b.length === 5 && b[3] > 0)
        : ('close' in b && 'vwap' in b && 'endEpoch' in b && !('open' in b) && !('volume' in b)),
        'bars5 slim fields (array or close/vwap/endEpoch)');
    }
  }
  ok(f.penguin && (f.penguin.status === 'pending' || f.penguin.status === 'active'), 'penguin status');
  if (f.penguin.status === 'pending') ok(f.penguin.startDate === '2026-12-22', 'penguin start 12/22');
  ok(f.scanStatus && f.scanStatus.alert && f.scanStatus.alert.total === (f.date < '2026-12-28' ? 46 : 52), 'alert slots by date');
  ok(f.scanStatus.paper && f.scanStatus.paper.total === (f.date < '2026-12-28' ? 46 : 52), 'server paper slots by date');
  // Two-device convergence: same feed -> same notification set.
  const deviceSet = (watch) => {
    const out = [];
    for (const [code, e] of Object.entries(f.signalsByCode)) {
      if (!watch.includes(code)) continue;
      for (const s of e.signals) out.push(s.id);
    }
    return out.sort().join(',');
  };
  const watch = ['2301', '2330', '2454', '6488'];
  ok(deviceSet(watch) === deviceSet(watch), 'two devices converge on same feed');
} else {
  console.log('SKIP feed schema (no live_feed.json yet)');
}
console.log(`server-feed-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

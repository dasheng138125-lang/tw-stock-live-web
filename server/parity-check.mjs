import fs from 'node:fs';
import { loadEngines, flushLocalStorage } from './loader.mjs';
const E = loadEngines(); const { D, TT } = E;
const feed = JSON.parse(fs.readFileSync('../web/data/live_feed.json', 'utf8'));
for (const code of ['2412', '2301', '2330']) {
  const entry = feed.signalsByCode[code];
  if (!entry) { console.log(code, 'not in feed'); continue; }
  const mins = await D.fetchTwMinutes(code, entry.ex, entry.prevClose);
  const now = D.nowSec();
  const pts = mins.points.filter(p => p.epochSec <= feed.generatedAt);
  const start = E.PaperIntraday.sessionStartEpoch(feed.generatedAt);
  const sess = pts.filter(p => p.epochSec >= start);
  const replayed = E.IntradaySignals.replay(sess, start, { prevClose: entry.prevClose });
  const a = replayed.map(s => s.type + '@' + s.epochSec + ':' + (s.quality || '-')).join(',');
  // Feed `signals` spreads the raw engine signal (rawSignals dropped
  // 2026-12-21 slimming); type/epochSec/quality ride along unchanged.
  const b = (entry.signals || []).map(s => s.type + '@' + s.epochSec + ':' + (s.quality || '-')).join(',');
  console.log(code, a === b ? 'PARITY OK' : 'MISMATCH', '\n feed:', b, '\n repl:', a);
}
flushLocalStorage();

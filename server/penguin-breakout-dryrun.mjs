// Dry-run: simulate penguin breakout decisions over a saved feed
// (default data/live_feed.json, 12/24) tick by tick. No state file is
// written, no LINE message, performance NOT counted — this only
// proves the buy/sell list logic. Seen price at a tick = last bars5
// close at/before the tick; signals visible once their bar exists;
// gapLong catch-up emulated like line-heavy-dryrun. The saved feed
// has no trend field, so trend is assumed non-BEAR here (disclosed);
// every other gate uses real feed values (ma10Price is the feed's
// end-of-day value, an approximation).
// Usage: node server/penguin-breakout-dryrun.mjs [feedPath]
import fs from 'node:fs';
import path from 'node:path';
import { decidePenguinBreakout } from './penguin-breakout.mjs';
import { extractHeavy, heavyGateFailures } from './line-heavy.mjs';

const feedPath = process.argv[2] || path.join(process.cwd(), 'data', 'live_feed.json');
const full = JSON.parse(fs.readFileSync(feedPath, 'utf8'));
const date = full.date;
const anyRec = Object.values(full.signalsByCode).flatMap(e => e.signals || [])[0];
const dayStart = Math.floor((anyRec.epochSec + 8 * 3600) / 86400) * 86400 - 8 * 3600;
const hm = epoch => new Date((epoch + 8 * 3600) * 1000).toISOString().slice(11, 16);

let penguin = { cash: 1500000, holdings: [], trades: [], weeklyReports: [],
  startedDate: date, lastSettlementFriday: '', weekStartAssets: 1500000 };
const skipCounts = {};
for (let tick = dayStart + 9 * 3600 + 15 * 60; tick <= dayStart + 13 * 3600 + 30 * 60; tick += 120) {
  const signalsByCode = {}, candidates = {};
  for (const [code, entry] of Object.entries(full.signalsByCode)) {
    const bars = (entry.bars5 || []).filter(b => b[3] <= tick);
    if (!bars.length) continue;
    const price = bars[bars.length - 1][0];
    const signals = (entry.signals || []).filter(r => r.epochSec <= tick)
      .map(r => (r.attackBreakout && r.gapLong === true && (r.gapLongEpochSec || 0) > tick)
        ? Object.assign({}, r, { gapLong: false }) : r);
    signalsByCode[code] = Object.assign({}, entry, { price, signals });
    candidates[code] = { code, price, prevClose: entry.prevClose, ma10Price: entry.ma10Price,
      ma10DistPct: entry.ma10Price > 0 ? (price / entry.ma10Price - 1) * 100 : null,
      trend: 'SIDE', // assumed: saved feed carries no trend (see header)
      changePctToday: entry.prevClose > 0 ? (price / entry.prevClose - 1) * 100 : null,
      score: entry.score, riskRewardRatio: null };
  }
  const r = decidePenguinBreakout({ penguin, feed: { date, signalsByCode },
    candidates, today: date, nowSec: tick, nowHm: hm(tick) });
  penguin = r.penguin;
  for (const s of r.skipped) skipCounts[s.reason] = (skipCounts[s.reason] || 0) + 1;
}
const heavy = extractHeavy(full, { techOnly: true, requireStreak: true });
const heavyCodes = new Set(heavy.map(h => h.code));
console.log('feed', date, '| heavy records', heavy.length, '| heavy stocks', heavyCodes.size);
console.log('--- simulated trades (dry-run only, not performance) ---');
let auditFail = 0;
for (const t of penguin.trades) {
  let audit = '';
  if (t.side === 'BUY') {
    const entry = full.signalsByCode[t.code];
    const rec = (entry.signals || []).find(s => s.id === t.signalId);
    const fails = rec ? heavyGateFailures(rec, entry) : ['signal-not-found'];
    if (fails.length) { auditFail++; audit = ' ✗AUDIT ' + fails.join('+'); }
    else audit = ' ✓加重資格';
  }
  console.log(t.time, t.side, t.name, t.code, t.shares + '股 @' + t.price,
    t.side === 'BUY' ? '訊號 ' + t.signalTime + ' @' + t.signalPrice + ' 滑價 ' + t.slippagePct + '%'
      : t.exitLabel + ' 損益 ' + Math.round(t.pnl), audit);
}
console.log('holdings at close:', penguin.holdings.map(h =>
  h.name + ' ' + h.code + ' ' + h.shares + '股 成本' + h.avgCost.toFixed(2) +
  ' 高點' + h.trailHigh + ' 移動停利' + (h.trailHigh * 0.98).toFixed(2)).join(', ') || '空手');
console.log('cash', Math.round(penguin.cash), '| audit:', auditFail === 0 ? 'all buys heavy-eligible ✓' : auditFail + ' FAIL');
console.log('skip reasons (tick-level):', JSON.stringify(skipCounts));

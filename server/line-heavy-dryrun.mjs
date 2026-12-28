// Dry-run: simulate intraday scan ticks over a saved feed (default
// data/live_feed.json, 12/24) and list which LINE heavy pushes WOULD
// have fired — no real LINE message is sent (mock fetch).
// Every would-push row is audited gate-by-gate （加重名單內 + 突破買 +
// 量比>=0.9 + 科技/非金融非ETF/開口多）; blocked attack-breakouts are
// listed with the failing gate as proof they burn no quota.
// Usage: node server/line-heavy-dryrun.mjs [feedPath]
import fs from 'node:fs';
import path from 'node:path';
import { processHeavyPush, extractHeavy, heavyGateFailures } from './line-heavy.mjs';

const feedPath = process.argv[2] || path.join(process.cwd(), 'data', 'live_feed.json');
const full = JSON.parse(fs.readFileSync(feedPath, 'utf8'));
const date = full.date;
const anyRec = Object.values(full.signalsByCode).flatMap(e => e.signals || [])[0];
const dayStart = Math.floor((anyRec.epochSec + 8 * 3600) / 86400) * 86400 - 8 * 3600;
const hm = epoch => new Date((epoch + 8 * 3600) * 1000).toISOString().slice(11, 16);
const volPct = r => r == null ? '量比未知' : '量比 ' + r.toFixed(3) + ' (' + (r >= 1 ? '+' : '') + ((r - 1) * 100).toFixed(1) + '%)';

const state = {};
const pushed = [];
const fetchImpl = async (url, opts) => {
  pushed.push(JSON.parse(opts.body).messages[0].text);
  return { ok: true, status: 200 };
};
// Ticks every 2 min 09:02..13:32; a signal is visible once its
// breakout bar exists; before the 開口多 catch-up moment the live
// stamp is gapLong=false (emulated), so catch-up pushes fire then.
for (let tick = dayStart + 9 * 3600 + 120; tick <= dayStart + 13 * 3600 + 32 * 60; tick += 120) {
  const signalsByCode = {};
  for (const [code, entry] of Object.entries(full.signalsByCode)) {
    const mapped = (entry.signals || [])
      .filter(r => r.epochSec <= tick)
      .map(r => (r.attackBreakout && r.gapLong === true && (r.gapLongEpochSec || 0) > tick)
        ? Object.assign({}, r, { gapLong: false }) : r);
    if (mapped.length) signalsByCode[code] = Object.assign({}, entry, { signals: mapped });
  }
  await processHeavyPush({ feed: { date, signalsByCode }, state, today: date, nowSec: tick,
    env: { LINE_CHANNEL_ACCESS_TOKEN: 'dry', LINE_USER_ID: 'dry' }, fetchImpl, log: () => {} });
}
const day = state.lineHeavy.byDate[date];
const heavy = extractHeavy(full);
const sentCodes = Object.keys(day.sent);
console.log('feed date', date, '| heavy total', heavy.length, 'records | would push', pushed.length,
  '| capped', Object.keys(day.capped).length, '| stale', Object.keys(day.stale).length);
// Audit: every pushed stock must be in the heavy list with vol>=0.9.
let auditFail = 0;
const firstHeavyByCode = new Map();
for (const h of heavy) if (!firstHeavyByCode.has(h.code)) firstHeavyByCode.set(h.code, h);
sentCodes.sort((a, b) => firstHeavyByCode.get(a).triggerEpoch - firstHeavyByCode.get(b).triggerEpoch)
  .forEach((code, i) => {
  const h = firstHeavyByCode.get(code);
  const okRow = h && (h.heavyVolRatio == null || h.heavyVolRatio >= 0.9);
  if (!okRow) auditFail++;
  console.log((i + 1) + '. ' + h.name + ' ' + code + ' 突破買 ' + h.time + ' @' + h.price +
    ' 觸發 ' + hm(h.triggerEpoch) + ' ' + volPct(h.heavyVolRatio) + ' 分數 ' + h.score +
    (okRow ? ' ✓加重名單內' : ' ✗AUDIT FAIL'));
});
console.log('audit:', auditFail === 0 ? 'all pushed eligible ✓' : auditFail + ' FAIL');
console.log('capped by daily cap:', Object.entries(day.capped)
  .sort((a, b) => a[1] - b[1])
  .map(([c, e]) => { const h = firstHeavyByCode.get(c); return hm(e) + ' ' + c + ' ' + (h ? h.name + ' ' + volPct(h.heavyVolRatio) : ''); })
  .join(', '));
console.log('stale:', Object.keys(day.stale).join(', ') || 'none');
// Blocked proof: attack-breakout + streak records NOT in heavy list.
console.log('--- blocked (attack breakout but NOT heavy-eligible, never pushed) ---');
let blocked = 0;
for (const [code, entry] of Object.entries(full.signalsByCode)) {
  for (const r of entry.signals || []) {
    if (!r.attackBreakout || !r.attackStreak) continue;
    const fails = heavyGateFailures(r, entry);
    if (!fails.length) continue;
    blocked++;
    const fullDayRatio = entry.prevDayVolumeLots > 0 && entry.todayVolumeLots != null
      ? entry.todayVolumeLots / entry.prevDayVolumeLots : null;
    console.log('  ' + entry.name + ' ' + code + ' 突破買 ' + r.time + ' @' + r.price +
      ' 全日' + volPct(fullDayRatio) + ' 擋下: ' + fails.join('+'));
  }
}
console.log('blocked total', blocked);

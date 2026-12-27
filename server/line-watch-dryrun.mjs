// Dry-run 互動盯股 on saved feed: simulate user replying 3037 right
// after its 11:50 heavy trigger on 12/24, tick every 2 min to close,
// list would-push watch alerts. No real LINE message (mock fetch).
import fs from 'node:fs';
import path from 'node:path';
import { processWatchPush } from './line-watch.mjs';
import { emptyLedger } from './line-heavy.mjs';

const feedPath = process.argv[2] || path.join(process.cwd(), 'data', 'live_feed.json');
const code = process.argv[3] || '3037';
const full = JSON.parse(fs.readFileSync(feedPath, 'utf8'));
const entry = full.signalsByCode[code];
const bk = (entry.signals || []).find(s => s.attackBreakout && s.attackStreak)
  || (entry.signals || []).find(s => s.gapLong) || (entry.signals || [])[0];
// arg4 = reply HH:MM Taipei (for non-heavy 開口多股 simulation)
const replyArg = process.argv[4];
let replyEpoch = bk.epochSec + 120;
if (replyArg) {
  const [hh, mm] = replyArg.split(':').map(Number);
  const dayStart0 = Math.floor((bk.epochSec + 8 * 3600) / 86400) * 86400 - 8 * 3600;
  replyEpoch = dayStart0 + hh * 3600 + mm * 60;
}
const hm = e => new Date((e + 8 * 3600) * 1000).toISOString().slice(11, 16);
console.log('simulate reply', code, entry.name, 'at', hm(replyEpoch), '(anchor signal', bk.time, bk.type || '', '@' + bk.price + ')');
console.log('signals after reply:', (entry.signals || []).filter(s => s.epochSec > replyEpoch)
  .map(s => s.time + ' ' + s.type).join(' / ') || 'none');

const state = { lineHeavy: emptyLedger() };
state.lineHeavy.byDate[full.date] = { sent: { [code]: {} }, capped: {}, stale: {}, failed: {} };
const pushed = [];
const fetchImpl = async (url, opts) => { pushed.push(JSON.parse(opts.body).messages[0].text); return { ok: true, status: 200 }; };
const dayStart = Math.floor((bk.epochSec + 8 * 3600) / 86400) * 86400 - 8 * 3600;
for (let tick = replyEpoch; tick <= dayStart + 13 * 3600 + 32 * 60; tick += 120) {
  // entry.price as of tick: last bar close <= tick
  const bars = (entry.bars5 || []).filter(b => b[3] <= tick);
  const e2 = { ...entry, price: bars.length ? bars[bars.length - 1][0] : entry.price,
    signals: (entry.signals || []).filter(s => s.epochSec <= tick),
    bars5: bars };
  await processWatchPush({ feed: { date: full.date, signalsByCode: { [code]: e2 } },
    state, today: full.date, nowSec: tick,
    env: { LINE_CHANNEL_ACCESS_TOKEN: 'dry', LINE_USER_ID: 'dry' }, fetchImpl,
    watchlist: [{ code, sinceEpoch: replyEpoch }] });
}
console.log('would push', pushed.length, 'watch alert(s)');
for (const p of pushed) console.log('---\n' + p);
if (!pushed.length) console.log('(12/24 欣興突破後一路守住：無縮口賣、未觸移動停利，當日不會推 — 正確不耗額度）');

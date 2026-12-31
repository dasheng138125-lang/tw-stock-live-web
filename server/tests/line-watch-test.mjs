// 互動盯股 tests: triggers, dedupe, cap, heavy-only gate, message.
import { watchTriggers, trailingLevel, processWatchPush, formatWatchMessage, WATCH_DAILY_CAP, WATCH_MAX } from '../line-watch.mjs';
import { formatMessage, emptyLedger } from '../line-heavy.mjs';

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) pass++; else { fail++; console.log('FAIL', name); } };
const T0 = 1798084200; // 2026-12-24 11:50 Taipei-ish epoch base
const entry = {
  name: '欣興', price: 540,
  signals: [
    { epochSec: T0, time: '11:50', price: 548, attackBreakout: true, attackStreak: true, gapLong: true },
    { epochSec: T0 + 600, time: '12:00', price: 545, gapExit: true, reason: '開口縮小' },
    { epochSec: T0 + 1200, time: '12:10', price: 546, pullback: true, reason: '回檔觀察' },
  ],
  bars5: [[548, 540, 545, T0, 100], [560, 545, 550, T0 + 300, 100], [540, 545, 548, T0 + 900, 100]],
};

// trailing: post high 560 -> 548.8; price 540 touches
const tr = trailingLevel(entry);
ok('trailing level', Math.abs(tr.level - 548.8) < 0.01 && tr.postHigh === 560);

// triggers after reply at T0+60, tick at T0+660: gapExit + trailing, no pullback (default off)
let tg = watchTriggers({ entry, watch: { code: '3037', sinceEpoch: T0 + 60 }, nowSec: T0 + 660 });
ok('gapExit fires', tg.some(t => t.kind === 'gapExit'));
ok('trailing fires', tg.some(t => t.kind === 'trailing'));
ok('pullback off by default', !tg.some(t => t.kind === 'pullback'));
tg = watchTriggers({ entry, watch: { code: '3037', sinceEpoch: T0 + 60 }, nowSec: T0 + 1260, pullbackNotify: true });
ok('breakout stock pullback never (2026-12-27)', !tg.some(t => t.kind === 'pullback'));
// reply after the sell signal: no backfill
tg = watchTriggers({ entry: { ...entry, price: 560 }, watch: { code: '3037', sinceEpoch: T0 + 700 }, nowSec: T0 + 760 });
ok('no backfill before reply', tg.length === 0);
// stale sell (>15min) never pushes
tg = watchTriggers({ entry: { ...entry, price: 560 }, watch: { code: '3037', sinceEpoch: T0 }, nowSec: T0 + 2000 });
ok('stale gapExit skipped', !tg.some(t => t.kind === 'gapExit'));

// message format
ok('watch message', formatWatchMessage('欣興', '3037', { kind: 'gapExit', time: '12:00', price: 545, reason: 'x' })
  .includes('縮口賣訊號｜欣興 3037'));
ok('heavy msg no watch line by default', !formatMessage({ name: '欣興', code: '3037', time: '11:50', price: 548 }).includes('回覆股號'));
ok('heavy msg watch line when enabled', formatMessage({ name: '欣興', code: '3037', time: '11:50', price: 548 }, { watchEnabled: true })
  .includes('請回覆股號代碼：3037'));

// no-breakout: pullback+gapExit only, NO trailing (2026-12-27 user)
const nb = { name: '開口多股', price: 97,
  signals: [
    { epochSec: T0 + 300, time: '10:00', price: 99, pullback: true, reason: '回檔觀察' },
    { epochSec: T0 + 600, time: '10:05', price: 97, gapExit: true, reason: '縮口賣' },
  ],
  bars5: [[100, 99, 99, T0, 10], [102, 100, 100, T0 + 300, 10], [97, 100, 100, T0 + 600, 10]] };
ok('no-breakout trailingLevel null', trailingLevel(nb) === null);
let tgw = watchTriggers({ entry: nb, watch: { code: '2383', sinceEpoch: T0 }, nowSec: T0 + 660 });
ok('no-breakout pullback fires', tgw.some(t => t.kind === 'pullback'));
ok('no-breakout gapExit fires', tgw.some(t => t.kind === 'gapExit'));
ok('no-breakout NO trailing', !tgw.some(t => t.kind === 'trailing'));
// with breakout: pullback does NOT fire even if flag on
let tgb = watchTriggers({ entry, watch: { code: '3037', sinceEpoch: T0 + 60 }, nowSec: T0 + 1260, pullbackNotify: true });
ok('breakout pullback not pushed', !tgb.some(t => t.kind === 'pullback'));

// process: any code honored (2026-12-27) + dedupe + monthly ledger
const feed = { date: '2026-12-24', signalsByCode: { '3037': entry, '9999': entry } };
const state = { lineHeavy: emptyLedger() };
state.lineHeavy.byDate['2026-12-24'] = { sent: { '3037': {} }, capped: {}, stale: {}, failed: {} };
const pushed = [];
const fetchImpl = async (url, opts) => { pushed.push(JSON.parse(opts.body).messages[0].text); return { ok: true, status: 200 }; };
const env = { LINE_CHANNEL_ACCESS_TOKEN: 't', LINE_USER_ID: 'u' };
let r = await processWatchPush({ feed, state, today: '2026-12-24', nowSec: T0 + 660, env, fetchImpl,
  watchlist: [{ code: '3037', sinceEpoch: T0 + 60 }, { code: '9999', sinceEpoch: T0 }] });
ok('non-heavy code also honored (9999 same entry)', r.sent.length === 4 && pushed.length === 4);
ok('monthly ledger +4', state.lineHeavy.byMonth['2026-12'] === 4);
r = await processWatchPush({ feed, state, today: '2026-12-24', nowSec: T0 + 720, env, fetchImpl,
  watchlist: [{ code: '3037', sinceEpoch: T0 + 60 }] });
ok('dedupe same kind same day', r.sent.length === 0 && pushed.length === 4);
ok('cap constant', WATCH_DAILY_CAP === 5 && WATCH_MAX === 5);
// not in pool: recorded, no push, no quota
const st2 = { lineHeavy: emptyLedger() };
st2.lineHeavy.byDate['2026-12-24'] = { sent: {}, capped: {}, stale: {}, failed: {} };
let r2 = await processWatchPush({ feed, state: st2, today: '2026-12-24', nowSec: T0 + 660, env, fetchImpl,
  watchlist: [{ code: '1234', sinceEpoch: T0 }] });
ok('not-pool no push', r2.sent.length === 0 && r2.notPool.includes('1234') &&
  st2.lineWatch.byDate['2026-12-24'].notPool['1234'] > 0);
// watch list capped at 5 in scanner too
const many = Array.from({ length: 7 }, (_, i) => ({ code: '900' + i, sinceEpoch: T0 }));
let r3 = await processWatchPush({ feed, state: st2, today: '2026-12-24', nowSec: T0 + 660, env, fetchImpl, watchlist: many });
ok('scanner caps watchlist at 5', r3.notPool.length === 5);
// worker source: any code, cap, cancel
import fs from 'node:fs';
const wk = fs.readFileSync(new URL('../line-webhook-worker/worker.js', import.meta.url), 'utf8');
ok('worker any-code', !wk.includes('不在今日加重提醒名單，未加入') && wk.includes('任一檔都可以'));
ok('worker cap 5', wk.includes('WATCH_MAX = 5') && wk.includes('同時緊盯上限'));
ok('worker cancel kept', wk.includes('取消') && wk.includes('已取消關注'));
ok('worker not-pool note', wk.includes('不在今日掃描池'));


// watch works with NO heavy ledger (heavy push paused 2026-12-31):
// processWatchPush inits the shared quota ledger itself.
{
  const st3 = {};
  const before = pushed.length;
  const r4 = await processWatchPush({ feed, state: st3, today: '2026-12-24', nowSec: T0 + 660, env, fetchImpl,
    watchlist: [{ code: '3037', sinceEpoch: T0 + 60 }] });
  ok('watch sends without heavy ledger (paused-heavy mode)', r4.sent.length === 2 && pushed.length === before + 2 && !!st3.lineHeavy);
}
console.log(`line-watch-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

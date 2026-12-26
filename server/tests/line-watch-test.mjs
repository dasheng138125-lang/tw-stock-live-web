// 互動盯股 tests: triggers, dedupe, cap, heavy-only gate, message.
import { watchTriggers, trailingLevel, processWatchPush, formatWatchMessage, WATCH_DAILY_CAP } from '../line-watch.mjs';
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
ok('pullback on with flag', tg.some(t => t.kind === 'pullback'));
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

// process: heavy-sent gate + dedupe + monthly ledger
const feed = { date: '2026-12-24', signalsByCode: { '3037': entry, '9999': entry } };
const state = { lineHeavy: emptyLedger() };
state.lineHeavy.byDate['2026-12-24'] = { sent: { '3037': {} }, capped: {}, stale: {}, failed: {} };
const pushed = [];
const fetchImpl = async (url, opts) => { pushed.push(JSON.parse(opts.body).messages[0].text); return { ok: true, status: 200 }; };
const env = { LINE_CHANNEL_ACCESS_TOKEN: 't', LINE_USER_ID: 'u' };
let r = await processWatchPush({ feed, state, today: '2026-12-24', nowSec: T0 + 660, env, fetchImpl,
  watchlist: [{ code: '3037', sinceEpoch: T0 + 60 }, { code: '9999', sinceEpoch: T0 }] });
ok('pushes gapExit+trailing only for heavy stock', r.sent.length === 2 && pushed.length === 2);
ok('monthly ledger +2', state.lineHeavy.byMonth['2026-12'] === 2);
r = await processWatchPush({ feed, state, today: '2026-12-24', nowSec: T0 + 720, env, fetchImpl,
  watchlist: [{ code: '3037', sinceEpoch: T0 + 60 }] });
ok('dedupe same kind same day', r.sent.length === 0 && pushed.length === 2);
ok('cap constant', WATCH_DAILY_CAP === 5);

console.log(`line-watch-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

// LINE 加重提醒 push checks: dedupe, daily cap, replay/stale no-push,
// non-heavy no-push, message format + deep link, missing secrets safe
// skip, API failure retry discipline, monthly quota counting.
import { planPushes, processHeavyPush, LINE_HEAVY_PUSH_PAUSED, formatMessage, extractHeavy, emptyLedger, monthUsed, heavyGateFailures, isHeavyRecord, isTrueBreakout } from '../line-heavy.mjs';
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) pass++; else { fail++; console.log('FAIL', n); } };

const T0 = 1798070400; // fixed epoch base
function rec(code, over) {
  return Object.assign({ code, name: '股' + code, time: '10:00', price: 100, epochSec: T0,
    attackBreakout: true, attackStreak: true, gapLong: true, gapLongEpochSec: T0,
    heavyVolRatio: 1.1, industry: '半導體業', volMult: 3.2, ma5: 101, vwap: 100,
    reason: '攻擊量突破整理高點，量比 3.2×，連續攻擊量' }, over || {});
}
function feedOf(recs, date) {
  const signalsByCode = {};
  for (const r of recs) {
    if (!signalsByCode[r.code]) signalsByCode[r.code] = { code: r.code, name: r.name, industry: r.industry, score: 66, signals: [] };
    signalsByCode[r.code].signals.push(r);
  }
  return { date: date || '2026-12-28', signalsByCode };
}
const TODAY = '2026-12-28';

// extract: only full heavy predicate
{
  const f = feedOf([rec('2330'), rec('2881', { industry: '金融保險' }), rec('00878', { industry: '半導體業' }),
    rec('2317', { attackStreak: false }), rec('2454', { gapLong: false }),
    rec('3037', { heavyVolRatio: 0.85 }), rec('2359', { attackBreakout: false })]);
  const h = extractHeavy(f);
  // 2026-12-28: LINE dropped 連續攻擊量 and the gapLong wait —
  // single attack (2317) and gapLong=false but 開口>0 (2454,
  // ma5>vwap) both extracted; 金融/ETF/vol/no-breakout still out.
  ok(h.length === 3 && h.map(x => x.code).join() === '2317,2330,2454', 'breakout+開口>0+vol>=0.9 extracted, no streak/gapLong wait (金融/ETF out)');
  ok(isHeavyRecord(rec('2454', { gapLong: false }), null) === true, 'gapLong=false but 開口>0 eligible for LINE');
  ok(isHeavyRecord(rec('2454', { gapLong: false, ma5: 99, vwap: 100 }), null) === false, '開口<=0 excluded');
  ok(isHeavyRecord(rec('2454', { gapLong: false, gapPct: -0.1 }), null) === false, 'gapPct<=0 excluded');
  ok(extractHeavy(feedOf([rec('2454', { gapLong: false })]), { techOnly: true, requireStreak: true }).length === 0,
    'penguin still requires gapLong');
  ok(isHeavyRecord(rec('2317', { attackStreak: false }), null) === true, 'single attack-volume breakout eligible for LINE');
  ok(extractHeavy(feedOf([rec('2317', { attackStreak: false })]), { techOnly: true, requireStreak: true }).length === 0,
    'penguin requireStreak still excludes single attack');
  ok(heavyGateFailures(rec('2317', { attackStreak: false }), null).length === 0, 'no-streak passes all LINE gates');
  // user 2026-12-28: non-tech heavy breakout pushes LINE too (4540 電機機械);
  // penguin techOnly extract still excludes it.
  const nt = rec('4540', { name: '全球傳動', industry: '電機機械', heavyVolRatio: 3.082 });
  ok(isHeavyRecord(nt, null) === true, 'non-tech 4540 heavy-eligible for LINE');
  ok(extractHeavy(feedOf([nt])).length === 1, 'non-tech extracted for LINE');
  ok(extractHeavy(feedOf([nt]), { techOnly: true }).length === 0, 'penguin techOnly still excludes non-tech');
  ok(heavyGateFailures(nt, null).length === 0, 'non-tech passes all LINE gates');
  ok(planPushes({ feed: feedOf([nt]), ledger: emptyLedger(), today: TODAY, nowSec: T0 + 300 }).toSend.length === 1,
    'fresh non-tech heavy planned for LINE push');
  ok(isHeavyRecord(rec('2881', { industry: '金融保險' }), null) === false, 'financial still excluded');
  ok(isHeavyRecord(rec('0050', { industry: '半導體業' }), null) === false, 'ETF still excluded');
  ok(isHeavyRecord(rec('4540', { industry: null }), null) === false, 'unknown industry excluded');
}
// user 2026-12-28 （台虹 8039): LINE only on a REAL break of the
// consolidation high; gapStarting 「逼近整理高」 early trigger no push.
{
  const near = rec('8039', { name: '台虹', price: 118.5, consolHigh: 118.5, attackNearHigh: true,
    gapLong: false, heavyVolRatio: null, industry: '電子零組件業',
    reason: '開口擴大＋攻擊量逼近整理高點 118.50（近24分鐘整理 117.50–118.50），量比—，連續攻擊量' });
  ok(isTrueBreakout(near) === false && isHeavyRecord(near, null) === false, '台虹逼近整理高 not LINE-eligible');
  ok(extractHeavy(feedOf([near])).length === 0, '逼近整理高 not extracted for LINE');
  ok(planPushes({ feed: feedOf([near]), ledger: emptyLedger(), today: TODAY, nowSec: T0 + 60 }).toSend.length === 0,
    '逼近整理高 never planned for push');
  ok(heavyGateFailures(near, null).includes('逼近整理高未真正突破'), 'gate failure names 逼近未真正突破');
  // Old feed without the flag: reason wording decides.
  const nearOld = { ...near }; delete nearOld.attackNearHigh;
  ok(isHeavyRecord(nearOld, null) === false, 'old-feed 逼近 reason excluded');
  const realOld = rec('6213', { price: 412, consolHigh: 411, gapLong: false, heavyVolRatio: null,
    reason: '攻擊量突破整理高點 411.00，量比—' });
  ok(isTrueBreakout(realOld) === true && isHeavyRecord(realOld, null) === true, 'old-feed 真正突破 eligible');
  const real = rec('6213', { price: 412, consolHigh: 411, attackNearHigh: false, gapLong: false });
  ok(isHeavyRecord(real, null) === true, 'attackNearHigh=false eligible');
  // Penguin opts unchanged: near-high still extractable there.
  ok(extractHeavy(feedOf([{ ...near, gapLong: true }]), { techOnly: true, requireStreak: true }).length === 1,
    'penguin near-high handling unchanged');
}
// message format + deep link
{
  const m = formatMessage(extractHeavy(feedOf([rec('2359', { name: '所羅門', time: '10:24', price: 113.5 })]))[0]);
  ok(m.startsWith('🔴加重提醒｜所羅門 2359'), 'message header');
  ok(m.includes('10:24 @113.5') && m.includes('攻擊量 3.2 倍') && m.includes('開口 +1.00%') && m.includes('分數 66'), 'message fields');
  ok(m.includes('https://dasheng138125-lang.github.io/tw-stock-live-web/?code=2359'), 'message deep link');
}
// plan: fresh sends, stale marked, future waits, replay feed no-push
{
  const ledger = emptyLedger();
  const f = feedOf([rec('2330'), rec('2317', { epochSec: T0 - 3600, gapLongEpochSec: T0 - 3600 }),
    rec('2454', { epochSec: T0 + 3600, gapLongEpochSec: T0 + 3600 })]);
  const p = planPushes({ feed: f, ledger, today: TODAY, nowSec: T0 + 300 });
  ok(p.toSend.length === 1 && p.toSend[0].code === '2330', 'fresh trigger sends');
  ok(p.markStale.length === 1 && p.markStale[0].code === '2317', 'old trigger stale, not sent');
  const p2 = planPushes({ feed: feedOf([rec('2330')], '2026-12-24'), ledger, today: TODAY, nowSec: T0 + 300 });
  ok(p2.toSend.length === 0 && p2.reason === 'feed-not-today', 'prev-day replay feed never pushes');
}
// trigger = breakout bar (2026-12-28, no gapLong catch-up wait):
// breakout T0, gapLong catch-up T0+480 -> at T0+720 still fresh
// (12min), at T0+901 stale even though catch-up was recent.
{
  const ledger = emptyLedger();
  const f = feedOf([rec('3702', { epochSec: T0, gapLongEpochSec: T0 + 480 })]);
  const p = planPushes({ feed: f, ledger, today: TODAY, nowSec: T0 + 720 });
  ok(p.toSend.length === 1 && p.toSend[0].triggerEpoch === T0, 'breakout moment is the LINE trigger');
  const pLate = planPushes({ feed: f, ledger, today: TODAY, nowSec: T0 + 901 });
  ok(pLate.toSend.length === 0 && pLate.markStale.length === 1, 'breakout +15min stale (no catch-up extension)');
}
// dedupe + daily cap first-come
{
  const recs = [];
  for (let i = 0; i < 18; i++) recs.push(rec(String(3000 + i), { epochSec: T0 + i * 30, gapLongEpochSec: T0 + i * 30 }));
  recs.push(rec('3000', { epochSec: T0 + 900, gapLongEpochSec: T0 + 900, time: '10:15' })); // same stock again
  const ledger = emptyLedger();
  const p = planPushes({ feed: feedOf(recs), ledger, today: TODAY, nowSec: T0 + 510 });
  ok(p.toSend.length === 10, 'daily cap 10');
  ok(p.toSend[0].code === '3000' && p.toSend[9].code === '3009', 'first-triggered first');
  ok(p.markCapped.map(h => h.code).join() === '3010,3011,3012,3013,3014,3015,3016,3017', 'over-cap marked capped');
}
// process: sends once, second tick dedupes; quota counted
{
  const state = {};
  const sentTexts = [];
  const fetchImpl = async (url, opts) => { sentTexts.push(JSON.parse(opts.body).messages[0].text); return { ok: true, status: 200 }; };
  const env = { LINE_CHANNEL_ACCESS_TOKEN: 'x', LINE_USER_ID: 'y' };
  const f = feedOf([rec('2330')]);
  const r1 = await processHeavyPush({ feed: f, state, today: TODAY, nowSec: T0 + 120, env, fetchImpl, log: () => {}, paused: false });
  const r2 = await processHeavyPush({ feed: f, state, today: TODAY, nowSec: T0 + 240, env, fetchImpl, log: () => {}, paused: false });
  ok(r1.sent.join() === '2330' && r2.sent.length === 0 && sentTexts.length === 1, 'same stock once per day across ticks');
  ok(monthUsed(state.lineHeavy, TODAY) === 5, 'monthly quota counted (4 baseline + 1)');
  ok(monthUsed(emptyLedger(), '2026-12-25') === 4 && monthUsed(emptyLedger(), '2027-01-05') === 0, 'Dec baseline 4 test msgs, Jan resets');
}
// missing secrets: safe skip, no ledger mutation
{
  const state = {};
  const r = await processHeavyPush({ feed: feedOf([rec('2330')]), state, today: TODAY, nowSec: T0 + 120, env: {}, log: () => {}, paused: false });
  ok(r.skipped === 'no-secrets' && !state.lineHeavy, 'missing secrets skip without ledger change');
}
// API failure: recorded, no immediate retry, retry after gap, cap attempts
{
  const state = {};
  let calls = 0;
  const fetchImpl = async () => { calls++; return { ok: false, status: 500, text: async () => 'err' }; };
  const env = { LINE_CHANNEL_ACCESS_TOKEN: 'x', LINE_USER_ID: 'y' };
  const f = feedOf([rec('2330')]);
  await processHeavyPush({ feed: f, state, today: TODAY, nowSec: T0 + 60, env, fetchImpl, log: () => {}, paused: false });
  await processHeavyPush({ feed: f, state, today: TODAY, nowSec: T0 + 180, env, fetchImpl, log: () => {}, paused: false });
  ok(calls === 1, 'failure not retried next tick (no bombardment)');
  await processHeavyPush({ feed: f, state, today: TODAY, nowSec: T0 + 700, env, fetchImpl, log: () => {}, paused: false });
  ok(calls === 2, 'failure retried after 10min gap');
  await processHeavyPush({ feed: f, state, today: TODAY, nowSec: T0 + 1400, env, fetchImpl, log: () => {}, paused: false });
  await processHeavyPush({ feed: f, state, today: TODAY, nowSec: T0 + 1750, env, fetchImpl, log: () => {}, paused: false });
  ok(calls === 3, 'max 3 attempts then dropped');
  ok(!state.lineHeavy.byDate[TODAY].sent['2330'], 'failed never marked sent');
}
// Quota hard gates: 愛普-style 量縮逾10% must never push. 文曄-style
// gapLong=false but 開口>0 now pushes (2026-12-28 rule).
{
  const aipu = rec('6531', { name: '愛普*', gapLong: false, gapLongEpochSec: null, heavyVolRatio: 0.782 });
  const wunye = rec('3036', { name: '文曄', industry: '電子通路業', gapLong: false, gapLongEpochSec: null, heavyVolRatio: null });
  const ledger = emptyLedger();
  const p = planPushes({ feed: feedOf([aipu, wunye]), ledger, today: TODAY, nowSec: T0 + 300 });
  ok(p.toSend.length === 1 && p.toSend[0].code === '3036', '愛普量縮 blocked, 文曄開口>0 planned');
  ok(heavyGateFailures(aipu, null).some(s => s.includes('量縮逾10%')), '愛普 gate failure names 量縮逾10%');
  ok(heavyGateFailures(wunye, null).length === 0, '文曄 passes gates under 開口>0 rule');
  ok(heavyGateFailures(rec('2330'), null).length === 0, 'eligible record passes all gates');
  // Even if gapLong were stamped, vol ratio <0.9 alone blocks.
  const sneaky = rec('6531', { heavyVolRatio: 0.899 });
  ok(planPushes({ feed: feedOf([sneaky]), ledger: emptyLedger(), today: TODAY, nowSec: T0 + 300 }).toSend.length === 0,
    'vol ratio 0.899 blocks even with gapLong');
  const edge = rec('6531', { heavyVolRatio: 0.9 });
  ok(planPushes({ feed: feedOf([edge]), ledger: emptyLedger(), today: TODAY, nowSec: T0 + 300 }).toSend.length === 1,
    'vol ratio exactly 0.9 (量縮10%) passes');
}

// PAUSED 2026-12-31: default processHeavyPush sends nothing and
// mutates no ledger, even with secrets + a fresh heavy signal.
{
  ok(LINE_HEAVY_PUSH_PAUSED === true, 'heavy push paused by default (2026-12-31)');
  const state = {};
  let calls = 0;
  const fetchImpl = async () => { calls++; return { ok: true, status: 200 }; };
  const env = { LINE_CHANNEL_ACCESS_TOKEN: 'x', LINE_USER_ID: 'y' };
  const r = await processHeavyPush({ feed: feedOf([rec('2330')]), state, today: TODAY, nowSec: T0 + 120, env, fetchImpl, log: () => {} });
  ok(r.skipped === 'heavy-paused' && r.sent.length === 0 && calls === 0, 'paused: no LINE send at all');
  ok(!state.lineHeavy, 'paused: ledger untouched (no stale/capped marks, no backfill on resume)');
  const rEnv = await processHeavyPush({ feed: feedOf([rec('2330')]), state: {}, today: TODAY, nowSec: T0 + 120,
    env: { ...env, LINE_HEAVY_PUSH: '0' }, fetchImpl, log: () => {} });
  ok(rEnv.skipped === 'heavy-paused' && calls === 0, 'env LINE_HEAVY_PUSH=0 also pauses');
}
console.log('line-heavy: pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);

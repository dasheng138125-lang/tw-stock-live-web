// LINE 互動盯股 (design 2026-12-26, NOT yet enabled: no webhook
// receiver deployed). Flow: heavy push says「要買入請回覆股號代碼」,
// user replies code in LINE -> webhook worker stores watch -> scan
// tick polls watchlist -> 縮口賣 (gapExit true-sell) / 移動停利
// (post-突破買 high -2% touched) -> special LINE push.
// Quota: watch pushes are Push API = count toward 200/mo. Separate
// daily cap (default 5) so they never eat the heavy-alert 10; monthly
// quota shared ledger with line-heavy. Reply confirmations via Reply
// API are free (not counted) per LINE pricing docs.
// 縮賣口徑：12/24 起縮賣降級回檔觀察 (pullback) 不推；default here
// only true-sell gapExit （跌破均價線/開口翻負放量）. pullbackNotify
// flag exists but defaults OFF pending user confirmation.
// Watch expires at same-day close by default (intraday trade watch).

import { sendLine, monthUsed, emptyLedger, LINE_MONTHLY_QUOTA, SITE_URL } from './line-heavy.mjs';

export const WATCH_DAILY_CAP = 5;
export const WATCH_MAX = 5;
export const WATCH_FRESH_SEC = 900;
// 攻擊量 (2026-12-31 user: 緊盯股有攻擊量也通知): same engine
// definition — 4-min bar volume >= 2.5x median of prior 12 bars
// (IntradaySignals ATTACK_VOL_RATIO). Computed from feed bars5 so
// it fires even without a 突破買 signal. Dedupe code:attack in the
// ledger = once per stock per day, counts toward WATCH_DAILY_CAP.
export const WATCH_ATTACK_RATIO = 2.5;

function hhmmTaipei(epochSec) {
  const d = new Date((epochSec + 8 * 3600) * 1000);
  return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
}

// Earliest fresh attack-volume event after the watch started:
// a 突破買 signal (attack by construction) or a bars5 attack bar.
export function attackTrigger({ entry, watch, nowSec }) {
  let best = null;
  for (const s of entry.signals || []) {
    if (!s.attackBreakout) continue;
    if (s.epochSec <= watch.sinceEpoch || nowSec - s.epochSec > WATCH_FRESH_SEC) continue;
    const cand = { kind: 'attack', time: s.time || hhmmTaipei(s.epochSec), price: s.price,
      epochSec: s.epochSec, ratio: s.attackVolRatio != null ? s.attackVolRatio : null, breakout: true };
    if (!best || cand.epochSec < best.epochSec) best = cand;
  }
  const bars = entry.bars5 || [];
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]; // [close, vwap, ma5, endEpoch, vol]
    if (!b || i < 5 || !(b[4] > 0) || !isFinite(b[3])) continue;
    if (b[3] <= watch.sinceEpoch || nowSec - b[3] > WATCH_FRESH_SEC) continue;
    const prior = bars.slice(Math.max(1, i - 12), i).map(x => x[4]).filter(v => v > 0);
    if (prior.length < 4) continue;
    const sorted = prior.slice().sort((a, c) => a - c);
    const med = sorted[Math.floor(sorted.length / 2)];
    if (!(med > 0)) continue;
    const ratio = b[4] / med;
    if (ratio < WATCH_ATTACK_RATIO) continue;
    const cand = { kind: 'attack', time: hhmmTaipei(b[3]), price: b[0],
      epochSec: b[3], ratio: Math.round(ratio * 10) / 10, breakout: false };
    if (!best || cand.epochSec < best.epochSec) best = cand;
  }
  return best;
}

export function emptyWatchLedger() { return { byDate: {} }; }
function dayWatch(ledger, date) {
  if (!ledger.byDate[date]) ledger.byDate[date] = { sent: {}, watching: {} };
  const d = ledger.byDate[date];
  d.sent = d.sent || {}; d.watching = d.watching || {};
  return d;
}

// Trailing stop from feed bars5 closes (feed has no minute highs;
// chart uses highs — close-based trail is slightly lower/later,
// disclosed in message as 移動停利參考）.
export function trailingLevel(entry) {
  const bk = (entry.signals || []).filter(s => s.attackBreakout && isFinite(s.epochSec));
  if (!bk.length) return null; // 無突破買不通知移動停利 (2026-12-27 user)
  const last = bk.reduce((a, b) => (b.epochSec > a.epochSec ? b : a));
  let hi = last.price || -Infinity;
  for (const b of entry.bars5 || []) {
    // bars5: [close, vwap, ma5, epochSec, vol]
    if (b[3] >= last.epochSec && isFinite(b[0])) hi = Math.max(hi, b[0]);
  }
  if (!isFinite(hi)) return null;
  return { level: hi * 0.98, postHigh: hi, basis: 'breakout', breakoutEpoch: last.epochSec, breakoutPrice: last.price };
}

// Pure trigger check for one watched stock at one tick.
// watch = {code, sinceEpoch}; returns [{kind:'gapExit'|'pullback'|'trailing', ...}]
export function watchTriggers({ entry, watch, nowSec, pullbackNotify = false }) {
  const out = [];
  if (!entry) return out;
  // 2026-12-27 user rule: 無突破買 -> 只通知回檔觀察+縮口真賣，
  // 不通知移動停利；有突破買 -> 縮口真賣+移動停利，觀察不推.
  const hasBreakout = (entry.signals || []).some(x => x.attackBreakout);
  if (!hasBreakout) pullbackNotify = true;
  for (const s of entry.signals || []) {
    if (s.epochSec <= watch.sinceEpoch) continue;          // only after user replied
    if (nowSec - s.epochSec > WATCH_FRESH_SEC) continue;   // live only, no backfill
    if (s.gapExit) out.push({ kind: 'gapExit', time: s.time, price: s.price, epochSec: s.epochSec, reason: s.reason || '' });
    else if (pullbackNotify && !hasBreakout && s.pullback) out.push({ kind: 'pullback', time: s.time, price: s.price, epochSec: s.epochSec, reason: s.reason || '' });
  }
  const atk = attackTrigger({ entry, watch, nowSec });
  if (atk) out.push(atk);
  const tr = trailingLevel(entry);
  const price = entry.price;
  if (tr && price != null && price <= tr.level && watch.sinceEpoch >= tr.breakoutEpoch - 86400) {
    out.push({ kind: 'trailing', price, level: tr.level, postHigh: tr.postHigh, basis: 'breakout', epochSec: nowSec });
  }
  return out;
}

export function formatWatchMessage(name, code, t) {
  const head = t.kind === 'attack' ? '🔥攻擊量出現' : t.kind === 'trailing' ? '🟠移動停利觸發' : t.kind === 'pullback' ? '🟡縮口回檔觀察' : '🟢縮口賣訊號';
  const body = t.kind === 'attack'
    ? (t.time || '') + ' @' + t.price + '・攻擊量' + (t.ratio != null ? ' ' + Number(t.ratio).toFixed(1) + ' 倍' : '') +
      (t.breakout ? '・突破買' : '（4分量≥前12根中位2.5倍）')
    : t.kind === 'trailing'
    ? '現價 ' + t.price + ' 已觸及移動停利 ' + t.level.toFixed(2) + '（' +
'突破後高 ' + t.postHigh + ' -2%）'
    : (t.time || '') + ' @' + t.price + (t.reason ? '・' + t.reason : '');
  return head + '｜' + name + ' ' + code + '\n' + body + '\n' + SITE_URL + '?code=' + code +
    '\n虛擬訊號・非投資建議・買賣自己判斷';
}

// One tick. watchlist = [{code, sinceEpoch}] from webhook worker.
// 2026-12-27: ANY code honored (not only heavy-sent); max WATCH_MAX.
// Codes outside feed pool have no signals: recorded once in ledger
// (notPool) + logged; worker confirm already told user 掃描池為準,
// no quota spent on a not-pool push.
export async function processWatchPush({ feed, state, today, nowSec, env, fetchImpl, log, persist, watchlist }) {
  const say = log || (() => {});
  const token = env && env.LINE_CHANNEL_ACCESS_TOKEN;
  const userId = env && env.LINE_USER_ID;
  if (!token || !userId) return { skipped: 'no-secrets', sent: [] };
  if (!feed || feed.date !== today || !watchlist || !watchlist.length) return { skipped: 'no-watch', sent: [] };
  if (!state.lineWatch) state.lineWatch = emptyWatchLedger();
  // Watch must keep working while the heavy push is paused
  // (2026-12-31): init the shared monthly-quota ledger ourselves
  // instead of depending on processHeavyPush having run.
  if (!state.lineHeavy) state.lineHeavy = emptyLedger();
  state.lineHeavy.byMonth = state.lineHeavy.byMonth || {};
  const day = dayWatch(state.lineWatch, today);
  const sentToday = Object.keys(day.sent).length;
  let remaining = Math.min(WATCH_DAILY_CAP - sentToday,
    LINE_MONTHLY_QUOTA - monthUsed(state.lineHeavy, today));
  const sent = [];
  const notPool = [];
  for (const w of watchlist.slice(0, WATCH_MAX)) {
    const code = String(w.code);
    day.watching[code] = w.sinceEpoch;
    const entry = feed.signalsByCode && feed.signalsByCode[code];
    if (!entry) {
      day.notPool = day.notPool || {};
      if (!day.notPool[code]) { day.notPool[code] = nowSec; say('line-watch: ' + code + ' 不在掃描池，暫無訊號資料'); }
      notPool.push(code); continue;
    }
    const triggers = watchTriggers({ entry, watch: w, nowSec,
      pullbackNotify: env.LINE_WATCH_PULLBACK === '1' });
    for (const t of triggers) {
      const key = code + ':' + t.kind;
      if (day.sent[key]) continue;
      if (remaining <= 0) { say('line-watch: cap reached, skip ' + key); continue; }
      try {
        await sendLine(formatWatchMessage(entry.name || code, code, t), { token, userId, fetchImpl });
        day.sent[key] = { epochSec: t.epochSec, sentEpoch: nowSec, price: t.price };
        const month = today.slice(0, 7);
        state.lineHeavy.byMonth[month] = (state.lineHeavy.byMonth[month] || 0) + 1;
        remaining--; sent.push(key);
        say('line-watch: pushed ' + key);
        if (persist) persist();
      } catch (e) { say('line-watch: push failed ' + key + ': ' + e.message); }
    }
  }
  return { sent, notPool };
}

// Poll webhook worker for today's watchlist. env LINE_WATCH_URL +
// LINE_WATCH_KEY (shared bearer, set by user in both places).
export async function fetchWatchlist({ env, fetchImpl, today }) {
  if (!env || !env.LINE_WATCH_URL || !env.LINE_WATCH_KEY) return null;
  const doFetch = fetchImpl || fetch;
  const resp = await doFetch(env.LINE_WATCH_URL.replace(/\/$/, '') + '/watchlist?date=' + today,
    { headers: { Authorization: 'Bearer ' + env.LINE_WATCH_KEY } });
  if (!resp.ok) throw new Error('watchlist HTTP ' + resp.status);
  const j = await resp.json();
  return Array.isArray(j.watch) ? j.watch : [];
}

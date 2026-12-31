// LINE 加重提醒 push (user authorized 2026-12-25: OA「達達看盤」,
// formal heavy-alert wiring). Design fixed with the user:
//  - 突破買 (attackBreakout, itself an attack-volume breakout) +
//    開口>0 (MA above VWAP) + projected volume >= 0.9x yesterday.
//    User 2026-12-28: lifted tech-only gate, dropped 連續攻擊量,
//    then dropped the 開口多 gapLong (both-lines-rising) wait for
//    LINE (「突破買開口為正就推，不等兩線往上」); ETF/金融 still
//    excluded, industry must be known. Web 加重 label keeps
//    gapLong; penguin buys keep streak+tech+gapLong (opts).
//  - LINE only (user 2026-12-28, 台虹 8039): the breakout must be a
//    REAL break of the consolidation high at trigger time; the
//    gapStarting 「逼近整理高」 early trigger does NOT push. Web
//    突破買 markers/labels unchanged (near-high still marked), so
//    web may show 突破買 with no LINE — intended difference.
//  - Same stock once per day; daily cap 10 (user 2026-12-29: 15 on
//    2026-12-28 was a one-day test, back to 10), first-triggered first.
//  - Live triggers only: a signal first seen >15 min after its trigger
//    (replay / missed scan / scanner restart) is marked stale, never
//    pushed, never backfilled.
//  - Dedupe ledger lives in server_state.json (committed by the scan
//    workflow like the penguin ledger), so restarts never re-push.
//  - Monthly quota counted (free tier 200/mo; Dec-2026 baseline 4 test
//    messages already used before formal wiring).
//  - LINE API failure never breaks the scan/feed: errors are recorded,
//    retried at most 3 times >=10 min apart, then dropped for the day.
// Secrets come from env only (GitHub Actions secrets
// LINE_CHANNEL_ACCESS_TOKEN / LINE_USER_ID); missing secrets = safe
// no-op with NO ledger mutation (VM standby has no secrets and must
// not mark signals stale/capped for the Actions writer).

// PAUSED 2026-12-31 (user: 「Line的十則通知先暫緩，改成我輸入
// 股號代碼再做提醒就好了」): the automatic 10/day heavy push is
// off until the user asks to resume. Only the interactive watch
// (user replies a stock code in LINE -> line-watch sell alerts)
// stays live. Web 加重提醒 list and the server penguin are NOT
// affected (they read extractHeavy, not this push path). Resume =
// flip this to false (or set env LINE_HEAVY_PUSH=1 in the workflow).
export const LINE_HEAVY_PUSH_PAUSED = true;
export const LINE_DAILY_CAP = 10;
export const LINE_MONTHLY_QUOTA = 200;
export const LINE_FRESH_WINDOW_SEC = 900;      // live-trigger window
export const LINE_RETRY_WINDOW_SEC = 1800;     // failed sends may retry within 30 min of trigger
export const LINE_RETRY_GAP_SEC = 600;
export const LINE_MAX_ATTEMPTS = 3;
export const LINE_MONTH_BASELINE = { '2026-12': 4 }; // test pushes before formal wiring
export const SITE_URL = 'https://dasheng138125-lang.github.io/tw-stock-live-web/';

const TECH8 = new Set(['半導體業', '電腦及週邊設備業', '光電業', '通信網路業',
  '電子零組件業', '電子通路業', '資訊服務業', '其他電子業']);
export function isHeavyTech(industry, code) {
  return !/^00/.test(String(code || '')) && industry != null && TECH8.has(industry);
}
// LINE/web heavy industry gate (2026-12-28): non-tech allowed;
// 金融保險/ETF excluded, unknown industry excluded.
export function isHeavyIndustry(industry, code) {
  return !/^00/.test(String(code || '')) && industry != null && industry !== '金融保險';
}

// 開口>0 proof: gapPct, else ma5>vwap, else gapLong stamp (which
// implies positive gap). Unknown gap = not proven positive = out.
export function gapPositive(rec) {
  if (!rec) return false;
  if (rec.gapPct != null) return rec.gapPct > 0;
  if (rec.ma5 > 0 && rec.vwap > 0) return rec.ma5 > rec.vwap;
  return rec.gapLong === true;
}
// Real-break proof for LINE: engine flag attackNearHigh when
// present; older feeds fall back to the reason wording （逼近 vs
// 突破整理高點）, then price vs consolHigh. Unproven = not real.
export function isTrueBreakout(rec) {
  if (!rec || !rec.attackBreakout) return false;
  if (typeof rec.attackNearHigh === 'boolean') return !rec.attackNearHigh;
  const reason = String(rec.reason || '');
  if (reason.includes('逼近整理高')) return false;
  if (reason.includes('突破整理高')) return true;
  return rec.price > 0 && rec.consolHigh > 0 && rec.price > rec.consolHigh;
}
// LINE predicate: TRUE breakout + 開口>0 + vol, NO streak, NO
// gapLong wait (2026-12-28). opts.techOnly + opts.requireStreak:
// server penguin buys ONLY (penguin keeps tech-only, 連續攻擊量
// AND gapLong, and its near-high handling is unchanged; web 加重
// label keeps gapLong — LINE differs from both, see header).
export function isHeavyRecord(rec, entry, opts) {
  if (!rec || !rec.attackBreakout) return false;
  if (opts && (opts.techOnly || opts.requireStreak)) { if (rec.gapLong !== true) return false; }
  else if (!isTrueBreakout(rec) || !gapPositive(rec)) return false;
  if (opts && opts.requireStreak && !rec.attackStreak) return false;
  if (rec.heavyVolRatio != null && rec.heavyVolRatio < 0.9) return false;
  const industry = rec.industry || (entry && entry.industry) || null;
  return (opts && opts.techOnly) ? isHeavyTech(industry, rec.code)
    : isHeavyIndustry(industry, rec.code);
}

// Effective trigger moment. LINE: the breakout bar itself
// (2026-12-28, no gapLong catch-up wait). Penguin opts: later of
// breakout / 開口多 catch-up, as before.
export function triggerEpoch(rec, opts) {
  if (opts && (opts.techOnly || opts.requireStreak))
    return Math.max(rec.epochSec || 0, rec.gapLongEpochSec || 0);
  return rec.epochSec || 0;
}

export function extractHeavy(feed, opts) {
  const out = [];
  if (!feed || !feed.signalsByCode) return out;
  for (const code of Object.keys(feed.signalsByCode)) {
    const entry = feed.signalsByCode[code];
    for (const rec of (entry && entry.signals) || []) {
      if (!isHeavyRecord(rec, entry, opts)) continue;
      out.push({
        code: String(rec.code || code), name: rec.name || entry.name || code,
        time: rec.time, price: rec.price, epochSec: rec.epochSec,
        triggerEpoch: triggerEpoch(rec, opts), volMult: rec.volMult != null ? rec.volMult : null,
        reason: rec.reason || '', gapPct: rec.gapPct != null ? rec.gapPct
          : (rec.ma5 > 0 && rec.vwap > 0 ? (rec.ma5 / rec.vwap - 1) * 100 : null),
        score: entry.score != null ? entry.score : null, id: rec.id || null,
        heavyVolRatio: rec.heavyVolRatio != null ? rec.heavyVolRatio : null,
      });
    }
  }
  return out.sort((a, b) => a.triggerEpoch - b.triggerEpoch || a.code.localeCompare(b.code));
}

// Per-record eligibility audit (user 2026-12-25: quota is limited —
// push ONLY stocks inside the 加重提醒 list: 突破買 + 量縮<=10%/量增
// (proj vol >=0.9x incl. 30-min catch-up) + all heavy gates; anything
// failing one gate must never push or burn quota). Returns the list
// of failed gates; empty = eligible. extractHeavy uses the same
// predicate, this exists so dry-runs/tests can prove blocked cases.
export function heavyGateFailures(rec, entry) {
  const fails = [];
  if (!rec || !rec.attackBreakout) fails.push('無突破買');
  else if (!isTrueBreakout(rec)) fails.push('逼近整理高未真正突破');
  // 連續攻擊量 no longer a LINE gate (2026-12-28): one attack-volume
  // breakout suffices.
  if (!gapPositive(rec)) fails.push('開口非正');
  if (rec && rec.heavyVolRatio != null && rec.heavyVolRatio < 0.9) {
    fails.push('量縮逾10%(' + Math.round((rec.heavyVolRatio - 1) * 1000) / 10 + '%)');
  }
  const industry = rec && (rec.industry || (entry && entry.industry)) || null;
  if (rec && /^00/.test(String(rec.code || ''))) fails.push('ETF');
  else if (rec && industry === '金融保險') fails.push('金融股');
  else if (rec && industry == null) fails.push('產業未知');
  return fails;
}

export function emptyLedger() {
  return { byDate: {}, byMonth: {}, baseline: Object.assign({}, LINE_MONTH_BASELINE) };
}
function dayLedger(ledger, date) {
  if (!ledger.byDate[date]) ledger.byDate[date] = { sent: {}, capped: {}, stale: {}, failed: {} };
  const d = ledger.byDate[date];
  d.sent = d.sent || {}; d.capped = d.capped || {}; d.stale = d.stale || {}; d.failed = d.failed || {};
  return d;
}
export function monthUsed(ledger, date) {
  const month = String(date).slice(0, 7);
  return (ledger.baseline && ledger.baseline[month] || 0) + (ledger.byMonth[month] || 0);
}

// Plan one tick. Pure: does not mutate ledger. Returns candidates to
// send now (trigger order, cap applied) plus skip marks to record.
export function planPushes({ feed, ledger, today, nowSec }) {
  const result = { toSend: [], markStale: [], markCapped: [], reason: null };
  if (!feed || feed.date !== today) { result.reason = 'feed-not-today'; return result; }
  const day = (ledger.byDate && ledger.byDate[today]) || { sent: {}, capped: {}, stale: {}, failed: {} };
  const sentCount = Object.keys(day.sent || {}).length;
  let remaining = LINE_DAILY_CAP - sentCount;
  const quotaLeft = LINE_MONTHLY_QUOTA - monthUsed(ledger, today);
  remaining = Math.min(remaining, quotaLeft);
  const seenCode = new Set();
  for (const h of extractHeavy(feed)) {
    if (seenCode.has(h.code)) continue; // same stock: earliest trigger wins
    seenCode.add(h.code);
    if (day.sent[h.code] || day.capped[h.code] || day.stale[h.code]) continue;
    const fail = day.failed[h.code];
    if (fail) {
      if (fail.attempts >= LINE_MAX_ATTEMPTS) continue;
      if (nowSec < (fail.nextRetryEpoch || 0)) continue;
      if (nowSec - h.triggerEpoch > LINE_RETRY_WINDOW_SEC) { result.markStale.push(h); continue; }
    } else {
      if (h.triggerEpoch > nowSec + 120) continue; // clock skew guard: wait
      if (nowSec - h.triggerEpoch > LINE_FRESH_WINDOW_SEC) { result.markStale.push(h); continue; }
    }
    if (remaining <= 0) { result.markCapped.push(h); continue; }
    remaining--;
    result.toSend.push(h);
  }
  return result;
}

export function applyMarks(ledger, today, plan) {
  const day = dayLedger(ledger, today);
  for (const h of plan.markStale) day.stale[h.code] = h.triggerEpoch;
  for (const h of plan.markCapped) day.capped[h.code] = h.triggerEpoch;
}

export function formatMessage(h, opts = {}) {
  // Attack multiple: prefer the reason's 量比 (bar vs baseline as the
  // user reads it in the signal list); volMult on merged markers can
  // be <1 and would mislead. Unknown -> 攻擊量突破 wording (streak
  // no longer required, don't claim 連續）.
  let mult = null;
  if (h.reason) {
    const ms = [...String(h.reason).matchAll(/量比\s*([0-9.]+)×/g)].map(m => parseFloat(m[1]));
    if (ms.length) mult = Math.max(...ms);
  }
  if (mult == null && h.volMult != null && h.volMult >= 1.5) mult = h.volMult;
  const parts = [h.time + ' @' + (h.price != null ? Number(h.price).toFixed(2).replace(/\.?0+$/, '') : '—')];
  parts.push(mult != null ? '攻擊量 ' + mult.toFixed(1) + ' 倍' : '攻擊量突破');
  if (h.gapPct != null) parts.push('開口 ' + (h.gapPct >= 0 ? '+' : '') + h.gapPct.toFixed(2) + '%');
  if (h.score != null) parts.push('分數 ' + h.score);
  // 互動盯股 line only when webhook receiver is live (env flag);
  // inviting replies before then would strand the user.
  const watchLine = opts.watchEnabled
    ? '\n要買入並特別盯這檔，請回覆股號代碼：' + h.code + '（也可回覆任一代號緊盯）' : '';
  return '🔴加重提醒｜' + h.name + ' ' + h.code + '\n' + parts.join('・') + '\n' +
    SITE_URL + '?code=' + h.code + watchLine + '\n虛擬訊號・非投資建議';
}

export async function sendLine(text, { token, userId, fetchImpl }) {
  const doFetch = fetchImpl || fetch;
  const resp = await doFetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ to: userId, messages: [{ type: 'text', text }] }),
  });
  if (!resp.ok) {
    let detail = '';
    try { detail = (await resp.text()).slice(0, 200); } catch (e) { /* ignore */ }
    throw new Error('LINE API ' + resp.status + (detail ? ' ' + detail : ''));
  }
  return resp.status;
}

// One scan tick. state = server_state object (ledger at state.lineHeavy).
// persist() is called after every successful send / mark batch so a
// crash mid-tick cannot re-push. Never throws.
export async function processHeavyPush({ feed, state, today, nowSec, env, fetchImpl, log, persist, paused }) {
  const say = log || (() => {});
  // Paused (2026-12-31): no send, NO ledger mutation (signals are
  // not marked stale/capped, so resuming later starts clean and
  // nothing backfills — fresh-window rules still apply then).
  const isPaused = paused != null ? paused
    : (env && env.LINE_HEAVY_PUSH === '1') ? false
    : (env && env.LINE_HEAVY_PUSH === '0') ? true
    : LINE_HEAVY_PUSH_PAUSED;
  if (isPaused) { say('line-heavy: PAUSED (user 2026-12-31, watch-by-code only), no push'); return { skipped: 'heavy-paused', sent: [] }; }
  const token = env && env.LINE_CHANNEL_ACCESS_TOKEN;
  const userId = env && env.LINE_USER_ID;
  if (!token || !userId) { say('line-heavy: secrets missing, skip (no ledger change)'); return { skipped: 'no-secrets', sent: [] }; }
  if (!state.lineHeavy) state.lineHeavy = emptyLedger();
  const ledger = state.lineHeavy;
  ledger.byDate = ledger.byDate || {}; ledger.byMonth = ledger.byMonth || {};
  if (!ledger.baseline) ledger.baseline = Object.assign({}, LINE_MONTH_BASELINE);
  // Prune day ledgers older than 14 days (month counts kept).
  for (const d of Object.keys(ledger.byDate)) {
    if ((Date.parse(today) - Date.parse(d)) / 86400000 > 14) delete ledger.byDate[d];
  }
  const plan = planPushes({ feed, ledger, today, nowSec });
  if (plan.reason) { say('line-heavy: ' + plan.reason + ', no push'); return { skipped: plan.reason, sent: [] }; }
  if (plan.markStale.length || plan.markCapped.length) {
    applyMarks(ledger, today, plan);
    say('line-heavy: stale ' + plan.markStale.map(h => h.code).join(',') +
      ' capped ' + plan.markCapped.map(h => h.code).join(','));
    if (persist) persist();
  }
  const day = dayLedger(ledger, today);
  const sent = [];
  for (const h of plan.toSend) {
    try {
      await sendLine(formatMessage(h, { watchEnabled: !!(env && env.LINE_WATCH_URL) }),
        { token, userId, fetchImpl });
      day.sent[h.code] = { time: h.time, price: h.price, triggerEpoch: h.triggerEpoch, sentEpoch: nowSec };
      delete day.failed[h.code];
      const month = today.slice(0, 7);
      ledger.byMonth[month] = (ledger.byMonth[month] || 0) + 1;
      sent.push(h.code);
      say('line-heavy: pushed ' + h.code + ' ' + h.name + ' ' + h.time + ' @' + h.price +
        ' (today ' + Object.keys(day.sent).length + '/' + LINE_DAILY_CAP +
        ', month ' + monthUsed(ledger, today) + '/' + LINE_MONTHLY_QUOTA + ')');
      if (persist) persist();
    } catch (e) {
      const prev = day.failed[h.code] || { attempts: 0 };
      day.failed[h.code] = { attempts: prev.attempts + 1, lastEpoch: nowSec,
        nextRetryEpoch: nowSec + LINE_RETRY_GAP_SEC, error: String(e.message || e).slice(0, 200) };
      say('line-heavy: push failed ' + h.code + ' attempt ' + day.failed[h.code].attempts + ': ' + e.message);
      if (persist) persist();
    }
  }
  return { sent, stale: plan.markStale.map(h => h.code), capped: plan.markCapped.map(h => h.code) };
}

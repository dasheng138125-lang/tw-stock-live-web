// Intraday buy/sell markers — faithful JS port of APK IntradaySignals.kt
// (v1.5.6.42 + v1.5.6.43 hysteresis/opening guard + v1.5.6.51 early-cross
// fix). Pure: points in, markers out. Points: {epochSec, open, high, low,
// close, volume} ascending, one trading day. Signals confirm only on
// CLOSED 5-min bars, so markers never repaint.
//
// v51 fix (2026-12-21, 2301 crossed VWAP ~09:10 but no signal all morning):
// (a) volMult baseline excludes bar0 (opening auction volume dwarfed every
//     early bar, so the ≥1.2× gate was unreachable in the first ~30 min)
//     and needs only ≥1 prior bar (was ≥3, making first-15-min crosses
//     mathematically impossible — the cross event was missed forever);
// (b) 站上/跌破均價線 gain a hold-confirmation path: cross 1 bar ago +
//     second consecutive bar on the new side + VWAP slope turned + volume
//     ≥0.8× (not collapsing) confirms at the second bar — a cross whose
//     VWAP was still falling at the cross bar no longer vanishes;
// (c) 高檔量縮背離 push-volume tracking skips bar0 (2454 fired a false
//     divergence sell at 09:25 purely against opening volume);
// (d) hold-confirmed candidates pass the opening guard (two-bar
//     confirmation already serves the anti-whipsaw purpose).
//
// Quality gate (2026-12-21, 2412 whipsawed around VWAP all day with 9
// alternating signals in a 1.16% range — acting on them wastes time):
// (e) whipsaw guard: an opposite-direction signal <30 min after the
//     previous accepted signal needs volMult ≥2.5× AND the 5-min close
//     ≥0.3% beyond VWAP on the new side (replaces the old 20-min /
//     two-bar + ≥1.5× reversal rule);
// (f) range-bound suppression: while the day range so far is <1.5% of
//     prevClose AND price sits within ±0.3% of VWAP, VWAP-cross signals
//     （站上/跌破均價線、回測均價線守住） are 盤整洗盤 — still drawn
//     (dimmed) but notifyEligible=false, so they never enter 盤中訊號通知
//     or 緊盯通知. Breakout types notify in that context only when the
//     close is ≥0.3% beyond the prior day high/low (genuine range break).
// prevClose arrives via compute/replay opts ({prevClose}); without it
// the range gate stays inert (legacy callers/tests unchanged).
//
// Breakout upgrade (2026-12-21, 2317: the 09:45 站上均價線 cross at
// 222.50 was the real 卡位 entry but the range gate buried it — judged
// at candidate time the early day range is naturally small):
// (g) the range threshold is time-scaled by expected range so far:
//     <10:00 → 1.0%, 10:00–11:00 → 1.2%, ≥11:00 → 1.5% of prevClose
//     (1.0 not 0.8: on 2026-12-21 both 2317 and 2412 printed a natural
//     ~0.9% opening range by 09:20 — a 0.8 gate classified 2317's 09:20
//     washout sell as normal and skipped the upgrade path entirely);
// (h) follow-through upgrade: a range-classified VWAP-cross signal is
//     re-evaluated against later bars — if within 60 min a 5-min close
//     moves ≥1.0% in the signal direction from the signal price without
//     any intervening close back across VWAP, it upgrades to
//     quality='breakout-confirmed' (notifyEligible=true, normal marker);
//     the notification freshness window runs from the upgrade bar, the
//     original signal time/price stay on the marker. Non-upgraded range
//     signals stay dimmed/silent (2317's 09:20 sell had no follow-through).
//
// MA5×VWAP cross (user 2026-12-21 20:28 「用4分K的MA5做」 — compare the
// 5-min MA5 with 均價線 to find today's buy points):
// (i) MA5_5m = mean of the last 5 completed 5-min closes (aggregate
//     carries ma5 per bar). 四分MA站上均價線 fires when MA5 crosses from
//     ≤VWAP to >VWAP on a completed bar (needs a previous MA5, so the
//     earliest cross is the 09:30 bar); 四分MA跌破均價線 mirrors it. The
//     current close must also sit on the signal's side of VWAP (a buy
//     whose price already fell back below the average cost is not a buy).
// (j) same gates as the price crosses, with distances measured on MA5 vs
//     VWAP: whipsaw guard (opposite <30 min needs volMult ≥2.5× AND
//     |MA5−VWAP| ≥0.3%), range classification (time-scaled range gate +
//     |MA5−VWAP| ≤0.3% → 盤整洗盤）, follow-through upgrade (a close back
//     across VWAP for price crosses; MA5 back across VWAP aborts an MA
//     signal's upgrade watch), tech-only notifications, buy R:R<1
//     list-only downgrade, replay convergence, 緊盯 eligibility.
// Early lane 開盤搶先 (user 2026-12-22: 「前面的空窗期用一分K，後面
// 25分用四分K，這樣來輔佐」 — 4979 spiked 09:18–09:24, first 5-min
// buy only 09:25 @322 near the top): 1-min bars cover ONLY 09:00–09:25,
// then the 5-min engine takes over unchanged. Opt-in via
// {earlyLane:true} so paper validation A/C keep their exact rules.
// Triggers (first per side per day, closed 1-min bars):
//  - 開盤搶先・一分突破/跌破： close beyond the opening-range extreme
//    (minutes 3–10, skipping opening-auction noise) after 09:08, with
//    close and 1-min MA5 on the signal side of VWAP;
//  - 開盤搶先・一分MA守住： 1-min MA5 on the signal side of VWAP for 2
//    consecutive bars, close beyond VWAP and moving with the signal.
// Anti-chase gates: 3-min momentum ≥0.5%, last-3-min volume ≥0.8× the
// post-opening baseline (not collapsing), close ≤1.5% beyond VWAP,
// move vs prevClose within [0%, +4%] (buy) / [−4%, 0%] (sell) — a stock
// already +5% by 09:10 is chasing, not 卡位. Tuned on 2026-12-22
// Top200 replay (n=78, win 33%, avg +0.36% net, entry 0.60% cheaper
// than first 5-min buy; 4979 09:19 @304.5 vs 09:25 @322).
// Handoff: a same-side 5-min signal within 35 min after an early
// marker merges into it as 四分確認 (no double notify); opposite
// 5-min signals still stand (exit logic). Notification: attack
// volume + tech-only (mergeSignals; R:R gate removed 2026-12-23 —
// morning chances fleeting, R:R shown not gating), once/stock/day;
// early markers first seen >10 min after their bar are replay
// overlays — list/chart only, never toast, never count unread.
// 攻擊量 gate (user 2026-12-22 17:00 「搶買的觸發條件要除了是會飆
// 出來，還要今天的預估量是昨天的預估量的兩倍，這樣才是攻擊量」):
// an early BUY additionally requires projected full-day volume
// （預估量 = cumulative lots ÷ pace fraction at trigger time, same
// PACE_CURVE as LiveJudge/verdict 量比） ≥ 2× yesterday's ACTUAL
// total lots (opts.prevDayVolumeLots). Gate applies only when the
// caller supplies yesterday's volume (detail/server/app-scan do;
// index mode does not). Early SELL lane unchanged (display-only).
// Gap lane 開口擴大 (user 2026-12-22 22:59, 4979 vs 2313): the
// MA5−VWAP gap （開口） widening = trend strength. 4979's gap widened
// 09:35–09:45 to +3.2% (the buy point he wants, incl. a SECOND buy
// reminder while it keeps widening); 2313's gap peaked at +0.98% and
// flattened — its repeat buys (09:50/10:55/11:15) were washout churn,
// inefficient entries. Opt-in via {gapLane:true} so paper validation
// A/C keep their exact rules.
//  - 開口擴大・第二次買點： after the day's first buy (early 搶買
//    counts) with no intervening sell, gap ≥1.0% + two consecutive
//    widenings + new intraday gap high + close above VWAP fires once
//    per expansion leg; re-arms after gap contracts below 0.5% or a
//    sell signal. Push gates: tech scope (existing) + R:R ≥2:1
//    (notificationLevel); no 攻擊量 gate (that is early-lane only).
//  - Whipsaw suppression: a repeat buy whose gap is NOT expanding
//    (gap <0.4%, or not above its level 3 bars ago, or >0.05pp below
//    the intraday gap high) is downgraded gapFlat: gray chart marker,
//    list-only 開口未擴大・洗盤， never toasts/counts unread. First
//    buy of the day and pre-09:25 buys (no MA5 yet) are unchanged.
//  - 開口縮小・賣出提醒 (user 2026-12-22 23:02, 3706 神達： morning
//    gap widened to 1.23% 10:10, plateau ~0.8–1.0%, then contracted
//    12:05–12:15): after a qualifying expansion leg (gap ≥1.0% after
//    the first buy, long thesis intact), gap falling to ≤50% of the
//    leg peak and <0.8% with two consecutive narrowings (or MA5 back
//    below VWAP) fires one exit reminder per leg. 3706: 12:10 @71.6,
//    5 min before the 12:15 跌破均價線 sell @71.3; 4979: 10:15 @315
//    vs sell 11:20 @310. A sell signal first ends the leg silently.
//    Push policy: watchlist/holdings/精選/緊盯 only (exitScope flag
//    set by app paths); full-pool records list-only. Replay-labeled
//    when first seen late, like gapExpand.
// Tuned on 2026-12-22 Top200 replay: T=1.0% second-buys n=73 win18%
// avg −1.28% net (fade day — expansion entries chased the morning
// high; it is an add-on reminder, not a standalone entry), suppressed
// repeats n=222 win12% avg −1.15% vs kept repeats n=39 win21%
// avg −1.00%. 4979: second buy 09:40 @321.5 gap2.31%; 2313: none,
// 3 of 4 repeat buys suppressed. Single-day caveat applies.
// (k) confirmation merge: an MA cross within 30 min after a same-side
//     price cross （站上/跌破均價線、回測均價線守住） confirms that marker
//     instead of notifying twice — the price-cross marker gains
//     maConfirmedEpochSec/maConfirmedPrice and a 「四分MA確認」 reason
//     note; if the price cross was range-classified and the MA cross is
//     not, the marker upgrades to quality='ma-confirmed' and notifies
//     from the MA bar. With no recent price cross, the MA cross notifies
//     on its own. compute opts: {maCross:false} disables MA candidates
//     (pre-MA engine, used by the strategy backtest); {onlyMaCross:true}
//     generates MA candidates only (pure MA strategy backtest).
(function (global) {
  'use strict';
  const BUCKET_SEC = 240; // 4-min K trial (user 2026-12-24 「直接改四分K試試」; was 300)
  const MAX_PER_SIDE = 6;
  const DEDUPE_SEC = 900;
  const HYSTERESIS_SEC = 1200;
  const OPENING_GUARD_SEC = 900;
  const CONFIRM_VOL_MULT = 1.5;
  const PENDING_MAX_BARS = 6;
  const WHIPSAW_SEC = 1800;
  const WHIPSAW_VOL_MULT = 2.5;
  const WHIPSAW_VWAP_DIST = 0.003;
  const RANGE_PCT_MAX = 1.5;
  const RANGE_VWAP_DIST = 0.003;
  const BREAKOUT_BEYOND = 0.003;
  const UPGRADE_WINDOW_SEC = 3600;
  const UPGRADE_MOVE = 0.01;
  // Expected-range-by-time thresholds (g): the day range grows through
  // the session, so a fixed 1.5% gate over-suppresses morning crosses.
  function rangeThresholdPct(elapsedSec) {
    if (elapsedSec < 3600) return 1.0;
    if (elapsedSec < 7200) return 1.2;
    return RANGE_PCT_MAX;
  }
  function hmOf(epochSec, sessionStartEpoch) {
    const mins = 540 + Math.round((epochSec - sessionStartEpoch) / 60);
    const h = Math.floor(mins / 60), m = mins % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }
  const PRICE_CROSS_TYPES = ['站上均價線', '跌破均價線', '回測均價線守住'];
  const MA_CROSS_TYPES = ['四分MA站上均價線', '四分MA跌破均價線'];
  const VWAP_CROSS_TYPES = PRICE_CROSS_TYPES.concat(MA_CROSS_TYPES);
  const BREAKOUT_TYPES = ['開盤區間突破', '爆量突破', '跌破開盤低點'];
  const MA_CONFIRM_SEC = 1800;
  const EARLY_END_SEC = 25 * 60;      // lane closes 09:25, 5-min takes over
  const EARLY_HANDOFF_SEC = 35 * 60;  // 5-min confirm merge window
  const EARLY_TYPES = ['開盤搶先・一分突破', '開盤搶先・一分MA守住',
    '開盤搶先・一分跌破', '開盤搶先・一分MA失守'];
  const GAP_EXPAND_PCT = 1.0;    // 開口 ≥1.0% 才算擴大 (4979 3.2% vs 2313 0.98%)
  const GAP_REARM_PCT = 0.5;     // 開口收縮到 0.5% 以下重新待命
  const GAP_FLAT_MIN_PCT = 0.4;  // 重複買點開口 <0.4% = 未擴大
  const GAP_NEAR_HIGH_PP = 0.05; // 重複買點開口須在當日開口高點 0.05pp 內
  const GAP_EXPAND_TYPE = '開口擴大・第二次買點';
  const GAP_EXIT_TYPE = '開口縮小・賣出提醒';
  const GAP_WATCH_TYPE = '開口收窄觀察';
  const PULLBACK_TYPE = '回檔觀察'; // 縮賣降級 (user 2026-12-25: 突破回縮守均價線再上攻, 照縮賣賣飛)
  const GAP_WATCH_PEAK_FRAC = 0.7; // 開口縮到峰值 70% 以下先觀察 (list-only)
  const GAP_EXIT_PEAK_FRAC = 0.5; // 開口縮到峰值一半以下
  const GAP_EXIT_MAX_PCT = 0.8;   // 且開口 <0.8% 才算實質收縮
  // 開口翻多 (user 2026-12-24 11:28, 信邦 3023: gap -0.37% morning,
  // flipped +0.26% 09:56 then ran): gap 空->多 flip = pull into list.
  // Confirm: gap >= +0.2% in one bar, or 2 consecutive positive bars,
  // after a real negative excursion (<= -0.1%) — whipsaw around zero
  // never fires. Once per stock per day. Push: tech-only, R:R exempt
  // like 搶買 (early chance; 風報比低 label shown, assumption noted).
  const GAP_FLIP_TYPE = '開口翻多';
  const GAP_FLIP_NEG_PCT = -0.1;
  const GAP_FLIP_CONFIRM_PCT = 0.2;
  // 攻擊量突破整理 (user 2026-12-25 01:27, 文曄/正新/大聯大/穩懋/所羅門
  // 12/24: gray buy where he drew arrows — attack-volume bars below +
  // breakout of the consolidation high is THE entry, must notify hard,
  // not gray wash): attack bar = chart red-bar definition (bucket vol
  // >=2.5x median of prior up-to-12 buckets, opening bucket excluded,
  // >=4 priors); breakout = close > prior-6-bar (24min) consolidation
  // high by >=0.15%, consolidation range <=4%, close above VWAP.
  // Upgrades a same/adjacent-bar buy marker (clears gray) or creates
  // one. Push tech-only, R:R exempt like 搶買/翻多 (fleeting entry).
  // 連續攻擊量 (user 01:28): >=2 attack bars within last 3 bars =
  // attackStreak -> extra-heavy alert (sound/vibrate/red banner/repeat).
  const ATTACK_BREAKOUT_TYPE = '攻擊量突破整理';
  const ATTACK_VOL_RATIO = 2.5;
  const ATTACK_CONSOL_BARS = 6;
  const ATTACK_BREAK_BEYOND = 0.0015;
  const ATTACK_CONSOL_RANGE_MAX = 0.04;
  const ATTACK_COOLDOWN_BARS = 4;

  function fmtPrice(v) {
    if (v == null || !isFinite(v)) return '—';
    const a = Math.abs(v);
    const d = a >= 1000 ? 2 : a >= 100 ? 2 : a >= 10 ? 2 : 2;
    return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function fmtMult(m) { return m == null ? '量比—' : '量比 ' + m.toFixed(1) + '×'; }

  function aggregate(points, sessionStartEpoch, bucketSec) {
    const BSEC = bucketSec || BUCKET_SEC;
    const pts = (points || []).filter(p => p.close > 0 && p.epochSec >= sessionStartEpoch)
      .slice().sort((a, b) => a.epochSec - b.epochSec);
    if (!pts.length) return [];
    const lastEpoch = pts[pts.length - 1].epochSec;
    const buckets = new Map();
    for (const p of pts) {
      const idx = Math.floor((p.epochSec - sessionStartEpoch) / BSEC);
      if (!buckets.has(idx)) buckets.set(idx, []);
      buckets.get(idx).push(p);
    }
    const hasVolume = pts.some(p => p.volume > 0);
    const raw = [];
    let pv = 0, vv = 0, closeSum = 0, closeN = 0;
    const idxs = [...buckets.keys()].sort((a, b) => a - b);
    for (const idx of idxs) {
      const members = buckets.get(idx);
      const start = sessionStartEpoch + idx * BSEC;
      const end = start + BSEC;
      for (const m of members) {
        if (hasVolume) {
          if (m.volume > 0) { pv += ((m.high + m.low + m.close) / 3) * m.volume; vv += m.volume; }
        } else { closeSum += m.close; closeN++; }
      }
      if (end > lastEpoch + 1) continue; // bucket not closed yet
      const vwap = hasVolume && vv > 0 ? pv / vv : (!hasVolume && closeN > 0 ? closeSum / closeN : null);
      raw.push({
        startEpoch: start, endEpoch: end,
        open: members[0].close,
        high: Math.max(...members.map(m => m.high)),
        low: Math.min(...members.map(m => m.low)),
        close: members[members.length - 1].close,
        volume: members.reduce((s, m) => s + (m.volume || 0), 0),
        vwap, volMult: null
      });
    }
    return raw.map((b, i) => {
      // Baseline excludes bar0: opening-auction volume dwarfs later bars
      // and made early multiples systematically tiny (v51).
      const prior = raw.slice(Math.max(1, i - 12), i);
      let mult = null;
      if (prior.length >= 1) {
        const avg = prior.reduce((s, x) => s + x.volume, 0) / prior.length;
        if (avg > 0 && b.volume > 0) mult = b.volume / avg;
      }
      // MA5_5m: mean of the last 5 completed 5-min closes (user's
      // 2026-12-21 MA5×VWAP signal; null until 5 bars exist).
      let ma5 = null;
      if (i >= 4) {
        let s = 0;
        for (let j = i - 4; j <= i; j++) s += raw[j].close;
        ma5 = s / 5;
      }
      return Object.assign({}, b, { volMult: mult, ma5 });
    });
  }

  function strongConfirmed(bars, i, buy) {
    if (i < 1) return false;
    const b = bars[i], p = bars[i - 1];
    if (b.vwap == null || p.vwap == null) return false;
    const sideOk = buy ? (p.close > p.vwap && b.close > b.vwap) : (p.close < p.vwap && b.close < b.vwap);
    // Volume ≥1.5× on either confirmation bar (v51): a volume-led
    // reversal whose second bar fades still counts.
    return sideOk && Math.max(b.volMult || 0, p.volMult || 0) >= CONFIRM_VOL_MULT;
  }
  function reversalFailed(bars, i, pendingBuy) {
    if (i < 1) return false;
    const b = bars[i], p = bars[i - 1];
    if (b.vwap == null || p.vwap == null) return false;
    return pendingBuy ? (p.close < p.vwap && b.close < b.vwap) : (p.close > p.vwap && b.close > b.vwap);
  }
  function confirmNote(buy, mult) {
    return buy ? '；加強確認：連續兩根4分K站上均價線，' + fmtMult(mult)
               : '；加強確認：連續兩根4分K跌破均價線，' + fmtMult(mult);
  }
  // Directional distance beyond VWAP (fraction): positive = close is on
  // the signal's side of VWAP by that much.
  function vwapDist(b, buy) {
    if (!b || b.vwap == null || !(b.vwap > 0)) return null;
    return buy ? b.close / b.vwap - 1 : 1 - b.close / b.vwap;
  }
  // Same, measured on MA5 vs VWAP — the distance basis for MA-cross
  // signals (their thesis is the average line, not the last close).
  function maDist(b, buy) {
    if (!b || b.vwap == null || !(b.vwap > 0) || b.ma5 == null) return null;
    return buy ? b.ma5 / b.vwap - 1 : 1 - b.ma5 / b.vwap;
  }
  function signalDist(b, cand) {
    return cand && MA_CROSS_TYPES.includes(cand.type) ? maDist(b, cand.buy) : vwapDist(b, cand ? cand.buy : true);
  }
  // Whipsaw guard confirmation: heavy volume AND the signal line
  // decisively beyond VWAP (not a one-tick poke across the line). For
  // MA-cross candidates the distance is MA5 vs VWAP.
  function whipsawConfirmed(bars, i, buy, cand) {
    const b = bars[i];
    if (!b) return false;
    const d = cand ? signalDist(b, cand) : vwapDist(b, buy);
    return (b.volMult || 0) >= WHIPSAW_VOL_MULT && d != null && d >= WHIPSAW_VWAP_DIST;
  }
  function whipsawNote(bars, i, buy, cand) {
    const b = bars[i];
    const isMa = cand && MA_CROSS_TYPES.includes(cand.type);
    const d = cand ? signalDist(b, cand) : vwapDist(b, buy);
    return '；反轉加強確認：' + fmtMult(b.volMult) + '、' + (isMa ? 'MA5離均價線 ' : '收盤離均價線 ') +
      (d == null ? '—' : (d * 100).toFixed(2) + '%');
  }
  // Range-bound quality annotation, computed on the candidate's own bar:
  // day range so far (through bar i) vs prevClose, VWAP distance, and for
  // breakout types how far the close is beyond the prior day extreme.
  function annotateQuality(cand, bars, i, prevClose) {
    const b = bars[i];
    cand.notifyEligible = true;
    cand.quality = 'normal';
    if (prevClose == null || !(prevClose > 0) || !b) return cand;
    let hi = -Infinity, lo = Infinity, priorHigh = -Infinity, priorLow = Infinity;
    for (let j = 0; j <= i; j++) {
      if (bars[j].high > hi) hi = bars[j].high;
      if (bars[j].low < lo) lo = bars[j].low;
      if (j < i) {
        if (bars[j].high > priorHigh) priorHigh = bars[j].high;
        if (bars[j].low < priorLow) priorLow = bars[j].low;
      }
    }
    cand.rangePct = (hi - lo) / prevClose * 100;
    cand.dayHigh = hi;
    cand.dayLow = lo;
    cand.rangeThresholdPct = rangeThresholdPct(b.endEpoch - bars[0].startEpoch);
    const dClose = vwapDist(b, cand.buy);
    cand.vwapDistPct = dClose == null ? null : dClose * 100;
    // Range distance basis: price crosses use close vs VWAP; MA crosses
    // use MA5 vs VWAP (an MA hugging the average cost inside a narrow
    // day range is the same 盤整洗盤）.
    const d = signalDist(b, cand);
    if (MA_CROSS_TYPES.includes(cand.type)) {
      cand.ma5 = b.ma5;
      cand.vwap = b.vwap;
      cand.maVwapDistPct = d == null ? null : d * 100;
    }
    const rangeContext = cand.rangePct < cand.rangeThresholdPct && d != null && Math.abs(d) <= RANGE_VWAP_DIST;
    if (BREAKOUT_TYPES.includes(cand.type)) {
      const beyond = cand.buy
        ? (priorHigh > 0 && isFinite(priorHigh) ? b.close / priorHigh - 1 : null)
        : (priorLow > 0 && isFinite(priorLow) ? 1 - b.close / priorLow : null);
      cand.breakoutBeyondPct = beyond == null ? null : beyond * 100;
      cand.genuineBreakout = beyond != null && beyond >= BREAKOUT_BEYOND;
      cand.quality = 'breakout';
      if (rangeContext && !cand.genuineBreakout) {
        cand.rangeBound = true;
        cand.quality = 'range';
        cand.notifyEligible = false;
      }
    } else if (VWAP_CROSS_TYPES.includes(cand.type) && rangeContext) {
      cand.rangeBound = true;
      cand.quality = 'range';
      cand.notifyEligible = false;
    }
    return cand;
  }
  function finalizeReason(cand, extraNote) {
    return cand.reason + (extraNote || '') + (cand.rangeBound ? '；盤整區間・參考性低' : '');
  }

  // Follow-through upgrade (h): a range-classified VWAP-cross signal
  // that develops into a real move becomes the 卡位 point it always was.
  // Scan bars after the signal bar (≤60 min): the first close ≥1.0% in
  // the signal direction upgrades it, provided no intervening close fell
  // back across VWAP. Runs on every compute/replay, so a signal upgrades
  // the moment its confirming bar closes — never retroactively repainted
  // beyond that bar (the upgrade bar is part of the closed-bar record).
  function applyUpgrades(markers, bars, sessionStartEpoch) {
    for (const m of markers) {
      if (!m.rangeBound || !VWAP_CROSS_TYPES.includes(m.type)) continue;
      const sigIdx = bars.findIndex(b => b.endEpoch === m.epochSec);
      if (sigIdx < 0) continue;
      for (let j = sigIdx + 1; j < bars.length; j++) {
        const b = bars[j];
        if (b.endEpoch - m.epochSec > UPGRADE_WINDOW_SEC) break;
        if (b.vwap == null) continue;
        // Abort basis: price crosses die on a close back across VWAP;
        // MA crosses die when MA5 itself falls back across VWAP (their
        // thesis line), even if one close pokes across first.
        const wrongSide = MA_CROSS_TYPES.includes(m.type)
          ? (b.ma5 == null ? false : (m.buy ? b.ma5 < b.vwap : b.ma5 > b.vwap))
          : (m.buy ? b.close < b.vwap : b.close > b.vwap);
        if (wrongSide) break;
        const move = m.buy ? b.close / m.price - 1 : 1 - b.close / m.price;
        if (move >= UPGRADE_MOVE) {
          m.rangeBound = false;
          m.quality = 'breakout-confirmed';
          m.notifyEligible = true;
          m.upgradedEpochSec = b.endEpoch;
          m.upgradedPrice = b.close;
          m.reason = m.reason.replace(/；盤整區間・參考性低$/, '') +
            '；後續突破確認（卡位點 ' + hmOf(m.epochSec, sessionStartEpoch) + ' 價 ' + fmtPrice(m.price) + '）';
          break;
        }
      }
    }
    return markers;
  }

  function dedupeAndCap(markers) {
    const byKey = new Map();
    for (const m of markers) {
      const k = (m.buy ? 'B' : 'S') + '@' + m.epochSec;
      if (!byKey.has(k) || m.strength > byKey.get(k).strength) byKey.set(k, m);
    }
    const sorted = [...byKey.values()].sort((a, b) => a.epochSec - b.epochSec);
    const kept = [];
    for (const m of sorted) {
      const lastSame = [...kept].reverse().find(x => x.buy === m.buy);
      // Opening-range breaks are once-a-day structural events: never
      // merged away by an earlier same-side marker (v51).
      const structural = m.type === '開盤區間突破' || m.type === '跌破開盤低點';
      if (!structural && lastSame && m.epochSec - lastSame.epochSec < DEDUPE_SEC) continue;
      kept.push(m);
    }
    // Cap keeps notify-eligible markers ahead of range-bound ones so a
    // washout day cannot crowd a genuine breakout out of the chart.
    const capScore = m => (m.notifyEligible === false ? 0 : 1000) + (m.strength || 0);
    const cap = list => list.length <= MAX_PER_SIDE ? list
      : list.slice().sort((a, b) => capScore(b) - capScore(a)).slice(0, MAX_PER_SIDE);
    return cap(kept.filter(m => m.buy)).concat(cap(kept.filter(m => !m.buy)))
      .sort((a, b) => a.epochSec - b.epochSec);
  }

  // MA confirmation (k): attach an MA-cross to the price-cross marker it
  // confirms. `finalized` = the marker's reason already carries the
  // range suffix (post-acceptance merge); pre-finalize (same-bar merge)
  // finalizeReason adds the suffix afterwards.
  function applyMaConfirmation(marker, ma, sessionStartEpoch, finalized) {
    marker.maConfirmedEpochSec = ma.epochSec;
    marker.maConfirmedPrice = ma.price;
    marker.ma5 = ma.ma5;
    marker.vwap = ma.vwap;
    if (ma.maVwapDistPct != null) marker.maVwapDistPct = ma.maVwapDistPct;
    const suffix = '；盤整區間・參考性低';
    if (finalized && marker.reason.endsWith(suffix)) {
      marker.reason = marker.reason.slice(0, -suffix.length);
    }
    if (marker.rangeBound && !ma.rangeBound) {
      marker.rangeBound = false;
      marker.quality = 'ma-confirmed';
      marker.notifyEligible = true;
      marker.confirmedEpochSec = ma.epochSec;
    }
    if (!marker.reason.includes('四分MA確認')) {
      marker.reason += '；四分MA確認（' + hmOf(ma.epochSec, sessionStartEpoch) +
        ' MA5 ' + fmtPrice(ma.ma5) + '、均價線 ' + fmtPrice(ma.vwap) + '）';
    }
    if (finalized && marker.rangeBound) marker.reason += suffix;
    return marker;
  }
  // Merge MA-cross markers into a same-side price-cross marker accepted
  // within the prior 30 min with no opposite marker in between; the MA
  // marker then disappears (one notification, confirmed). MA crosses
  // with no such price cross stay standalone.
  function mergeMaConfirmations(markers, sessionStartEpoch) {
    const sorted = (markers || []).slice().sort((a, b) => a.epochSec - b.epochSec);
    const out = [];
    for (const m of sorted) {
      if (MA_CROSS_TYPES.includes(m.type)) {
        let target = null;
        for (let j = out.length - 1; j >= 0; j--) {
          const p = out[j];
          if (p.buy !== m.buy) break; // opposite marker in between: no confirm
          if (PRICE_CROSS_TYPES.includes(p.type) && m.epochSec - p.epochSec <= MA_CONFIRM_SEC) {
            target = p;
            break;
          }
        }
        if (target) {
          applyMaConfirmation(target, m, sessionStartEpoch, true);
          continue;
        }
      }
      out.push(m);
    }
    return out;
  }

  // 1-min early lane (09:00–09:25 only). Points are 1-min bars
  // (epochSec = bar time); only bars at/before 09:25 are read, so the
  // marker set is final once 09:25 passes and identical on every
  // device holding the same minutes (replay overlay = live result).
  // Volume pace curve — MUST stay in sync with LiveJudge.PACE_CURVE
  // (js/livejudge.js): one volume standard for 預估量/量比/攻擊量.
  const PACE_CURVE = [
    [540, 0.02], [545, 0.10], [555, 0.16], [570, 0.22], [600, 0.35],
    [630, 0.45], [660, 0.55], [690, 0.63], [720, 0.70], [750, 0.78],
    [780, 0.88], [805, 0.96], [810, 1.0]
  ];
  function paceFractionAtMinute(minuteOfDay) {
    if (minuteOfDay <= PACE_CURVE[0][0]) return PACE_CURVE[0][1];
    if (minuteOfDay >= PACE_CURVE[PACE_CURVE.length - 1][0]) return 1.0;
    for (let i = 1; i < PACE_CURVE.length; i++) {
      const [m1, f1] = PACE_CURVE[i];
      if (minuteOfDay <= m1) {
        const [m0, f0] = PACE_CURVE[i - 1];
        return f0 + (f1 - f0) * (minuteOfDay - m0) / (m1 - m0);
      }
    }
    return 1.0;
  }
  const EARLY_ATTACK_RATIO = 1.5;
  // 搶賣 removed (user 2026-12-22 18:07 「目前先把搶賣的功能先拿掉
  // 好了，我想專注在搶買的上面，因為我是做多派」): early lane is
  // BUY-only; flip this flag to re-enable the sell mirror. Normal
  // 5-min 賣點 are unaffected.
  const EARLY_SELL_ENABLED = false; // 預估量 ≥ 1.5× 昨日量 = 攻擊量 (user chose 1.5× to test, 2026-12-22 17:01, over his first 2×)

  function earlyMarkers(points, sessionStartEpoch, prevClose, prevDayVolumeLots, attackRatio) {
    const bars = (points || []).filter(p => p.close > 0 &&
      p.epochSec >= sessionStartEpoch && p.epochSec <= sessionStartEpoch + EARLY_END_SEC)
      .slice().sort((a, b) => a.epochSec - b.epochSec);
    if (bars.length < 6) return [];
    let pv = 0, vv = 0;
    const vw = [], ma = [], cumVol = [];
    bars.forEach((b, i) => {
      if (b.volume > 0) { pv += ((b.high + b.low + b.close) / 3) * b.volume; vv += b.volume; }
      cumVol.push(vv);
      vw.push(vv > 0 ? pv / vv : null);
      ma.push(i >= 4 ? bars.slice(i - 4, i + 1).reduce((s, x) => s + x.close, 0) / 5 : null);
    });
    const out = [];
    for (const buy of (EARLY_SELL_ENABLED ? [true, false] : [true])) {
      for (let i = 5; i < bars.length; i++) {
        const b = bars[i];
        if (vw[i] == null || ma[i] == null || ma[i - 1] == null || vw[i - 1] == null) continue;
        const rangeBars = bars.slice(3, Math.min(i, 11));
        if (!rangeBars.length) continue;
        const rangeExtreme = buy ? Math.max(...rangeBars.map(x => x.high))
                                 : Math.min(...rangeBars.map(x => x.low));
        const brk = i >= 8 && (buy
          ? (b.close > rangeExtreme && b.close > vw[i] && ma[i] > vw[i])
          : (b.close < rangeExtreme && b.close < vw[i] && ma[i] < vw[i]));
        const hold = buy
          ? (ma[i] > vw[i] && ma[i - 1] > vw[i - 1] && b.close > vw[i] && b.close > bars[i - 1].close)
          : (ma[i] < vw[i] && ma[i - 1] < vw[i - 1] && b.close < vw[i] && b.close < bars[i - 1].close);
        if (!brk && !hold) continue;
        const mom = buy ? b.close / bars[i - 3].close - 1 : 1 - b.close / bars[i - 3].close;
        if (mom < 0.005) continue;
        const last3 = bars.slice(i - 2, i + 1).reduce((s, x) => s + (x.volume || 0), 0) / 3;
        const base = bars.slice(3, Math.max(3, i - 2));
        const baseAvg = base.length ? base.reduce((s, x) => s + (x.volume || 0), 0) / base.length : 0;
        const volMult = baseAvg > 0 ? last3 / baseAvg : null;
        if (volMult == null || volMult < 0.8) continue;
        const dist = buy ? b.close / vw[i] - 1 : 1 - b.close / vw[i];
        if (dist > 0.015) continue; // anti-chase: already far beyond VWAP
        if (prevClose > 0) {
          const gain = buy ? b.close / prevClose - 1 : 1 - b.close / prevClose;
          if (gain < 0 || gain > 0.04) continue; // anti-chase gain cap
        }
        // 攻擊量 gate (buy only): projected full-day volume must be
        // ≥2× yesterday's actual total at trigger time.
        let projVolRatio = null;
        if (buy && prevDayVolumeLots > 0) {
          const minuteOfDay = 540 + (b.epochSec - sessionStartEpoch) / 60;
          const frac = paceFractionAtMinute(minuteOfDay);
          projVolRatio = frac > 0 ? (cumVol[i] / frac) / prevDayVolumeLots : null;
          if (projVolRatio == null || projVolRatio < (attackRatio != null ? attackRatio : EARLY_ATTACK_RATIO)) continue;
        }
        const type = brk ? (buy ? '開盤搶先・一分突破' : '開盤搶先・一分跌破')
                         : (buy ? '開盤搶先・一分MA守住' : '開盤搶先・一分MA失守');
        out.push({
          epochSec: b.epochSec, buy, type, early: true, price: b.close,
          volMult, projVolRatio, strength: 1.2 + Math.min(2, mom * 100),
          notifyEligible: true, quality: 'early',
          vwap: vw[i], ma5: ma[i],
          reason: (brk
            ? (buy ? '一分K突破開盤區間高點 ' : '一分K跌破開盤區間低點 ') + fmtPrice(rangeExtreme)
            : (buy ? '一分MA5站上均價線守住' : '一分MA5跌破均價線未收回')) +
            '，均價線 ' + fmtPrice(vw[i]) + '，3分鐘動能 ' + (mom * 100).toFixed(1) +
            '%，量比 ' + volMult.toFixed(1) + '×' +
            (projVolRatio != null ? '，預估量約昨日 ' + projVolRatio.toFixed(1) + ' 倍（攻擊量）' : '') +
            '（開盤搶先・1分K，09:25後以四分K確認）'
        });
        break; // first per side per day
      }
    }
    return out.sort((a, b) => a.epochSec - b.epochSec);
  }


  // 1-min gap substitute (user 2026-12-29 08:04): 4-min MA5 first
  // exists only at the 09:20 bar close, so before 09:24 (or until a
  // 4-min MA5 exists) 開口多 uses 1-min MA5 x VWAP. Both-lines-rising
  // mirrors the 4-min rule vs 3 minutes ago.
  const EARLY_GAP_END_SEC = 24 * 60; // 09:24
  function earlyGapInfo(points, sessionStartEpoch, nowSec) {
    if (nowSec != null && nowSec >= sessionStartEpoch + EARLY_GAP_END_SEC) return null;
    const bars = (points || []).filter(x => x.close > 0 &&
      x.epochSec >= sessionStartEpoch &&
      x.epochSec < sessionStartEpoch + EARLY_GAP_END_SEC &&
      (nowSec == null || x.epochSec <= nowSec))
      .slice().sort((a, b) => a.epochSec - b.epochSec);
    if (bars.length < 5) return null;
    let pv = 0, vv = 0; const vw = [], ma = [];
    bars.forEach((b, i) => {
      if (b.volume > 0) { pv += ((b.high + b.low + b.close) / 3) * b.volume; vv += b.volume; }
      vw.push(vv > 0 ? pv / vv : null);
      ma.push(i >= 4 ? bars.slice(i - 4, i + 1).reduce((t, x) => t + x.close, 0) / 5 : null);
    });
    const i = bars.length - 1;
    if (ma[i] == null || !(vw[i] > 0)) return null;
    let rising = false;
    for (let k = 3; k >= 1; k--) {
      if (i - k >= 0 && ma[i - k] != null && vw[i - k] > 0) {
        rising = ma[i] > ma[i - k] && vw[i] > vw[i - k]; break;
      }
    }
    return { gapPct: (ma[i] / vw[i] - 1) * 100, ma5: ma[i], vwap: vw[i],
      rising, epochSec: bars[i].epochSec, early1m: true };
  }

  // Early-layout warning (user 2026-12-30: 3-min plan -> 2-min so
  // trial users see it sooner; observation only). 2-min MA5 x VWAP
  // gap, both lines rising vs ~12 min ago (6 bars, same slope window
  // as the 4-min rule). Breakout/heavy confirmation stays 4-min;
  // this never feeds LINE/penguin/heavy.
  function gapWarnInfo(points, sessionStartEpoch, nowSec, bucketSec) {
    const bars = aggregate(points, sessionStartEpoch, bucketSec)
      .filter(b => nowSec == null || b.endEpoch <= nowSec + 1);
    const lookback = Math.max(1, Math.round(720 / bucketSec));
    for (let i = bars.length - 1; i >= 0; i--) {
      const b = bars[i];
      if (b.ma5 == null || !(b.vwap > 0)) continue;
      let rising = false;
      for (let k = lookback; k >= 1; k--) {
        const r = bars[i - k];
        if (r && r.ma5 != null && r.vwap > 0) { rising = b.ma5 > r.ma5 && b.vwap > r.vwap; break; }
      }
      return { gapPct: (b.ma5 / b.vwap - 1) * 100, ma5: b.ma5, vwap: b.vwap,
        rising, epochSec: b.endEpoch, earlyWarnMin: bucketSec / 60 };
    }
    return null;
  }
  function gap2Info(points, sessionStartEpoch, nowSec) {
    return gapWarnInfo(points, sessionStartEpoch, nowSec, 120);
  }
  // Kept for old cached clients/feeds; no longer used by the web UI.
  function gap3Info(points, sessionStartEpoch, nowSec) {
    return gapWarnInfo(points, sessionStartEpoch, nowSec, 180);
  }

  // Handoff at 09:25: a same-side 5-min signal within 35 min after an
  // early marker is its confirmation, not a second signal — merge it
  // into the early marker （四分確認 note, no double notify). Opposite
  // signals and later same-side signals stand on their own.
  function mergeEarlyHandoff(markers, sessionStartEpoch) {
    const sorted = (markers || []).slice().sort((a, b) => a.epochSec - b.epochSec);
    const out = [];
    for (const m of sorted) {
      if (!m.early) {
        const target = [...out].reverse().find(p => p.early && p.buy === m.buy &&
          m.epochSec - p.epochSec <= EARLY_HANDOFF_SEC && p.fiveConfirmedEpochSec == null);
        // An opposite marker between early and this one breaks the
        // confirmation chain (the early thesis already flipped).
        const flipped = target && out.some(p => p.buy !== m.buy &&
          p.epochSec > target.epochSec && p.epochSec < m.epochSec);
        if (target && !flipped) {
          target.fiveConfirmedEpochSec = m.epochSec;
          target.fiveConfirmedPrice = m.price;
          if (!target.reason.includes('四分確認')) {
            target.reason += '；四分確認（' + hmOf(m.epochSec, sessionStartEpoch) +
              ' ' + m.type + ' 價 ' + fmtPrice(m.price) + '）';
          }
          continue;
        }
      }
      out.push(m);
    }
    return out;
  }

  // Gap lane (see header): second-buy reminder on MA5−VWAP gap
  // expansion + downgrade of repeat buys while the gap is flat.
  // Deterministic on closed bars + accepted markers, so compute and
  // every replay prefix agree.

  function applyGapFlip(markers, bars) {
    const gap = bars.map(b => (b.ma5 != null && b.vwap > 0) ? (b.ma5 / b.vwap - 1) * 100 : null);
    let negMin = Infinity, posStreak = 0;
    for (let i = 0; i < bars.length; i++) {
      if (gap[i] == null) continue;
      if (gap[i] < negMin) negMin = gap[i];
      posStreak = gap[i] > 0 ? posStreak + 1 : 0;
      if (negMin > GAP_FLIP_NEG_PCT) continue;
      if (!(gap[i] >= GAP_FLIP_CONFIRM_PCT || (posStreak >= 2 && gap[i] > 0))) continue;
      const barEnd = bars[i].endEpoch;
      const note = '四分MA5與均價線開口由空翻多（最低 ' + negMin.toFixed(2) +
        '% → +' + gap[i].toFixed(2) + '%，MA5 ' + fmtPrice(bars[i].ma5) +
        '、均價線 ' + fmtPrice(bars[i].vwap) + '），趨勢翻多參考';
      const sameBar = (markers || []).find(m => m.buy && !m.early && m.epochSec === barEnd);
      if (sameBar) {
        sameBar.gapFlip = true; sameBar.gapPct = gap[i];
        if (!sameBar.reason.includes('開口由空翻多')) sameBar.reason += '；' + note;
        return markers;
      }
      return (markers || []).concat([{
        epochSec: barEnd, buy: true, type: GAP_FLIP_TYPE, gapFlip: true,
        price: bars[i].close, volMult: bars[i].volMult, strength: 2.0,
        notifyEligible: true, quality: 'gap-flip',
        ma5: bars[i].ma5, vwap: bars[i].vwap, gapPct: gap[i], gapNegMinPct: negMin,
        reason: note + '，' + fmtMult(bars[i].volMult)
      }]).sort((a, b) => a.epochSec - b.epochSec);
    }
    return markers;
  }

  function applyGapLane(markers, bars, sessionStartEpoch) {
    const gap = bars.map(b => (b.ma5 != null && b.vwap > 0) ? (b.ma5 / b.vwap - 1) * 100 : null);
    const barIdx = new Map(bars.map((b, i) => [b.endEpoch, i]));
    const sorted = (markers || []).slice().sort((a, b) => a.epochSec - b.epochSec);
    const firstBuy = sorted.find(m => m.buy && m.notifyEligible !== false);
    if (!firstBuy) return sorted;
    // Whipsaw suppression: repeat buys without an expanding gap.
    for (const m of sorted) {
      if (!m.buy || m === firstBuy || m.early || m.gapExpand || m.gapFlat || m.gapFlip) continue;
      const i = barIdx.get(m.epochSec);
      if (i == null || gap[i] == null) continue; // pre-09:25: no MA5, cannot judge
      let gmax = -Infinity;
      for (let j = 0; j <= i; j++) if (gap[j] != null && gap[j] > gmax) gmax = gap[j];
      const expanding = gap[i] >= GAP_FLAT_MIN_PCT &&
        (i < 3 || gap[i - 3] == null || gap[i] > gap[i - 3]) &&
        gap[i] >= gmax - GAP_NEAR_HIGH_PP;
      m.gapPct = gap[i];
      if (!expanding && !m.rangeBound) {
        m.gapFlat = true;
        m.quality = 'gap-flat';
        m.notifyEligible = false;
        if (!m.reason.includes('開口未擴大')) {
          m.reason += '；開口未擴大・洗盤（四分MA5與均價線開口 ' + gap[i].toFixed(2) + '%，重複買點效率低）';
        }
      }
    }
    // Second-buy reminders: one per expansion leg. Exit reminders:
    // one per leg when the gap contracts materially from its peak.
    let armed = true, legMax = -Infinity;
    let legActive = false, legPeak = -Infinity, exitFired = false, watchFired = false, pullbackFired = false;
    const extra = [];
    for (let i = 2; i < bars.length; i++) {
      if (gap[i] == null || gap[i - 1] == null || gap[i - 2] == null) continue;
      if (gap[i] > legMax) legMax = gap[i];
      if (!armed && gap[i] < GAP_REARM_PCT) armed = true;
      const barEnd = bars[i].endEpoch;
      if (barEnd <= firstBuy.epochSec) continue;
      // Long thesis must be intact: no sell after the latest buy.
      const lastBuy = [...sorted].reverse().find(m => m.buy && m.epochSec < barEnd);
      const sellSince = sorted.some(m => !m.buy && lastBuy && m.epochSec > lastBuy.epochSec && m.epochSec <= barEnd);
      // --- exit leg tracking ---
      if (sellSince) { legActive = false; exitFired = false; watchFired = false; pullbackFired = false; }
      else if (!legActive && gap[i] >= GAP_EXPAND_PCT) { legActive = true; legPeak = gap[i]; exitFired = false; watchFired = false; pullbackFired = false; }
      if (legActive) {
        if (gap[i] > legPeak) legPeak = gap[i];
        const narrowing = (gap[i] < gap[i - 1] && gap[i - 1] <= gap[i - 2]) || gap[i] <= 0;
        // Tier 1 開口收窄觀察 (list-only): first material retrace —
        // immediate alerts wash out 18% of the time (2026-12-22
        // replay), so this tier never pushes.
        if (!watchFired && narrowing && gap[i] < legPeak * GAP_WATCH_PEAK_FRAC) {
          watchFired = true;
          extra.push({
            epochSec: barEnd, buy: false, type: GAP_WATCH_TYPE, gapWatch: true,
            price: bars[i].close, volMult: bars[i].volMult, strength: 1.0,
            notifyEligible: false, quality: 'gap-watch',
            ma5: bars[i].ma5, vwap: bars[i].vwap, gapPct: gap[i], gapPeakPct: legPeak,
            reason: '四分MA5與均價線開口自峰值 ' + legPeak.toFixed(2) + '% 收窄至 ' +
              gap[i].toFixed(2) + '%，先觀察是否續縮（未確認賣出）'
          });
        }
        // Tier 2 confirmed exit: ≤50% of peak + <0.8% + narrowing +
        // price below MA5 (replay: 11% re-expand vs 18% immediate).
        const exitCond = narrowing && gap[i] <= legPeak * GAP_EXIT_PEAK_FRAC && gap[i] < GAP_EXIT_MAX_PCT &&
            (bars[i].close < bars[i].ma5 || gap[i] <= 0);
        // 縮賣降級: still above VWAP with positive gap = pullback
        // holding, not a sell (大聯大 2026-12-24). True sell only on
        // VWAP break, or death-cross gap<=0 with volume. Leg stays
        // active so a later real break still fires the exit.
        const trueExit = exitCond && (bars[i].close <= bars[i].vwap ||
          (gap[i] <= 0 && (bars[i].volMult || 0) >= CONFIRM_VOL_MULT));
        if (!exitFired && exitCond && !trueExit && !pullbackFired) {
          pullbackFired = true;
          extra.push({
            epochSec: barEnd, buy: false, type: PULLBACK_TYPE, gapWatch: true, pullback: true,
            price: bars[i].close, volMult: bars[i].volMult, strength: 1.0,
            notifyEligible: false, quality: 'pullback-watch',
            ma5: bars[i].ma5, vwap: bars[i].vwap, gapPct: gap[i], gapPeakPct: legPeak,
            reason: '開口自峰值 ' + legPeak.toFixed(2) + '% 收窄至 ' + gap[i].toFixed(2) +
              '%，但價守均價線 ' + fmtPrice(bars[i].vwap) + ' 之上、開口仍正，回檔觀察不賣（跌破均價線或開口翻負放量才賣）'
          });
        }
        if (!exitFired && trueExit) {
          exitFired = true;
          legActive = false;
          const note = '四分MA5與均價線開口自峰值 ' + legPeak.toFixed(2) + '% 縮小至 ' +
            gap[i].toFixed(2) + '%（MA5 ' + fmtPrice(bars[i].ma5) + '、均價線 ' +
            fmtPrice(bars[i].vwap) + '），趨勢轉弱賣出參考';
          const sameBarSell = sorted.find(m => !m.buy && m.epochSec === barEnd);
          if (sameBarSell) {
            sameBarSell.gapExit = true;
            sameBarSell.gapPct = gap[i];
            if (!sameBarSell.reason.includes('開口縮小')) sameBarSell.reason += '；' + note;
          } else {
            extra.push({
              epochSec: barEnd, buy: false, type: GAP_EXIT_TYPE, gapExit: true,
              price: bars[i].close, volMult: bars[i].volMult, strength: 2.0,
              notifyEligible: true, quality: 'gap-exit',
              ma5: bars[i].ma5, vwap: bars[i].vwap, gapPct: gap[i], gapPeakPct: legPeak,
              reason: note + '，' + fmtMult(bars[i].volMult)
            });
          }
        }
      }
      if (!armed) continue;
      if (sellSince) { armed = true; continue; }
      if (gap[i] >= GAP_EXPAND_PCT && gap[i] > gap[i - 1] && gap[i - 1] > gap[i - 2] &&
          gap[i] >= legMax - 1e-9 && bars[i].close > bars[i].vwap) {
        armed = false;
        const note = '四分MA5與均價線開口擴大至 ' + gap[i].toFixed(2) + '%（MA5 ' +
          fmtPrice(bars[i].ma5) + '、均價線 ' + fmtPrice(bars[i].vwap) + '），趨勢轉強加碼參考';
        // Same-bar ordinary buy: annotate it instead of a duplicate marker.
        const sameBar = sorted.find(m => m.buy && !m.early && m.epochSec === barEnd);
        if (sameBar) {
          sameBar.gapExpand = true;
          sameBar.gapPct = gap[i];
          if (!sameBar.reason.includes('開口擴大')) sameBar.reason += '；' + note;
          continue;
        }
        extra.push({
          epochSec: barEnd, buy: true, type: GAP_EXPAND_TYPE, gapExpand: true,
          price: bars[i].close, volMult: bars[i].volMult, strength: 2.2,
          notifyEligible: true, quality: 'gap-expand',
          ma5: bars[i].ma5, vwap: bars[i].vwap, gapPct: gap[i],
          reason: note + '，' + fmtMult(bars[i].volMult)
        });
      }
    }
    return sorted.concat(extra).sort((a, b) => a.epochSec - b.epochSec);
  }

  function attackVolRatioAt(bars, i) {
    const b = bars && bars[i];
    if (!b || i < 5 || !(b.volume > 0)) return null;
    const prior = bars.slice(Math.max(1, i - 12), i).map(x => x.volume).filter(v => v > 0);
    if (prior.length < 4) return null;
    const sorted = prior.slice().sort((a, c) => a - c);
    const med = sorted[Math.floor(sorted.length / 2)];
    return med > 0 ? (b.projVolume || b.volume) / med : null;
  }
  function attackBarFlags(bars) {
    return bars.map((b, i) => {
      const r = attackVolRatioAt(bars, i);
      return r != null && r >= ATTACK_VOL_RATIO;
    });
  }
  function applyAttackBreakout(markers, barsIn, points, sessionStartEpoch) {
    // Intrabar early trigger (user 2026-12-25 01:47, 盟立 at ceiling
    // too late): don't wait for the 4-min bucket to close. Append a
    // partial bar from the unclosed bucket (projected volume pace,
    // estimated MA5/VWAP) so the FIRST attack-volume bar fires as
    // soon as price approaches/breaks the range with gap positive+
    // widening; heavy 連續 alert still confirms on the second bar.
    let bars = barsIn;
    const pts = (points || []).filter(p => p.close > 0).slice().sort((a, b) => a.epochSec - b.epochSec);
    if (pts.length && barsIn.length && sessionStartEpoch != null) {
      const lastBar = barsIn[barsIn.length - 1];
      const partial = pts.filter(p => p.epochSec >= lastBar.endEpoch);
      if (partial.length) {
        const start = lastBar.endEpoch;
        const elapsedMin = Math.min(4, Math.max(1, partial.length));
        const cumVol = partial.reduce((sum, p) => sum + (p.volume || 0), 0);
        let pv = 0, vv = 0;
        for (const p of pts) if (p.volume > 0) { pv += ((p.high + p.low + p.close) / 3) * p.volume; vv += p.volume; }
        const close = partial[partial.length - 1].close;
        const prevCloses = barsIn.slice(-4).map(x => x.close);
        bars = barsIn.concat([{
          startEpoch: start, endEpoch: partial[partial.length - 1].epochSec,
          open: partial[0].close, high: Math.max(...partial.map(p => p.high)),
          low: Math.min(...partial.map(p => p.low)), close,
          volume: cumVol, projVolume: cumVol * 4 / elapsedMin,
          vwap: vv > 0 ? pv / vv : lastBar.vwap,
          ma5: prevCloses.length === 4 ? (prevCloses.reduce((a, c) => a + c, 0) + close) / 5 : null,
          volMult: null, partial: true
        }]);
      }
    }
    const attack = attackBarFlags(bars);
    const out = (markers || []).slice();
    let lastFireIdx = -Infinity;
    // First-per-leg only (user 2026-12-25 01:43, 創見 2451 had 3
    // 突破買 markers 12:16/12:32/12:48 same leg): after firing,
    // suppress later repeats (marker + alert) until the leg resets —
    // 2 consecutive bars with MA5 below VWAP and close at/below VWAP
    // (trend actually broken; a mere sell marker / dip is same leg).
    // A fresh leg later in the day (盟立 2464 10:24 then 12:48 after
    // midday MA5<VWAP 11:16-11:44) fires again; 創見 2451 repeats
    // 12:32/12:48 with MA5>VWAP throughout stay suppressed.
    let legFired = false, belowVwapRun = 0, legPeakGap = 0, gapCollapseRun = 0;
    for (let i = ATTACK_CONSOL_BARS; i < bars.length; i++) {
      const b = bars[i];
      if (legFired) {
        if (b.close > 0 && b.vwap != null && b.ma5 != null && b.ma5 < b.vwap && b.close <= b.vwap) belowVwapRun++;
        else belowVwapRun = 0;
        // Leg also ends when a mature gap collapses back near zero
        // （所羅門 2359: fired 10:24, gap peaked 2.0%, collapsed to
        // 0.01% 11:44, re-widened with attack volume 12:28 — a fresh
        // leg the below-VWAP reset never caught). Peak >=0.4% guard
        // keeps just-fired small-gap legs （文曄） from instant reset.
        const gNow = (b.ma5 != null && b.vwap > 0) ? (b.ma5 / b.vwap - 1) * 100 : null;
        if (gNow != null) legPeakGap = Math.max(legPeakGap, gNow);
        if (legPeakGap >= 0.4 && gNow != null && gNow < 0.2) gapCollapseRun++;
        else gapCollapseRun = 0;
        if (belowVwapRun >= 2 || gapCollapseRun >= 2) {
          legFired = false; belowVwapRun = 0; gapCollapseRun = 0; legPeakGap = 0;
        }
      }
      if (attack[i] && legFired && i - lastFireIdx > 0 && i - lastFireIdx < ATTACK_COOLDOWN_BARS) {
        const prev = out.filter(m => m.attackBreakout).pop();
        if (prev && !prev.attackStreak && b.close > (prev.consolHigh || 0)) {
          prev.attackStreak = true;
          prev.attackBars = (prev.attackBars || 1) + 1;
          if (!prev.reason.includes('連續攻擊量')) prev.reason += '，連續攻擊量';
        }
      }
      if (!(b.close > 0) || b.vwap == null || b.close <= b.vwap) continue;
      if (!attack[i] && !attack[i - 1]) continue;
      const consol = bars.slice(i - ATTACK_CONSOL_BARS, i);
      const hi = Math.max(...consol.map(x => x.high));
      const lo = Math.min(...consol.map(x => x.low));
      // Early trigger (盟立 2464 2026-12-24 12:45): gap just starts
      // widening + attack volume, price pressing the consolidation
      // high — alert at the start, not after the run.
      const gapOf = x => (x.ma5 != null && x.vwap > 0) ? (x.ma5 / x.vwap - 1) * 100 : null;
      const g0 = gapOf(b), g1 = gapOf(bars[i - 1]), g2 = gapOf(bars[i - 2]);
      const gapStarting = g0 != null && g1 != null && g2 != null &&
        g0 >= 0.15 && g0 > g1 && g1 >= g2 && b.close >= hi * 0.995;
      // Fresh-widening gate （緯穎 6669): a stale wide gap (gap >1%
      // for >30 min already) is late — no 突破買. Fresh = gap still
      // <1.5% or crossed 1% within the last ~30 min.
      const staleWide = g0 != null && g0 > 1.5 &&
        bars.slice(Math.max(0, i - 8), i).every(x => { const g = gapOf(x); return g != null && g > 1; });
      if (staleWide) continue;
      // Gap gate (user 2026-12-25 01:46, 精誠 6214 photo): 突破買
      // only when gap is positive (4min MA5 > VWAP) AND widening
      // (g0 > g1). Negative gap = still 空方開口, never 突破買 even
      // on attack-volume breakout (精誠 10:20 gap -1.33% blocked;
      // 定穎 3715 -0.15% at 11:56 delays to 12:00 +0.04% widening).
      if (!(g0 != null && g1 != null && g0 > 0 && g0 > g1)) continue;
      if (!(hi > 0) || (b.close <= hi * (1 + ATTACK_BREAK_BEYOND) && !gapStarting && !(b.partial && b.close > hi))) continue;
      if ((hi - lo) / b.close > ATTACK_CONSOL_RANGE_MAX) continue;
      const streak = [i - 2, i - 1, i, i + 1].filter(j => j >= 0 && j < bars.length && attack[j]).length;
      const attackRatioNow = attackVolRatioAt(bars, i);
      const attackRatioPrev = attackVolRatioAt(bars, i - 1);
      const attackVolRatio = Math.max(attackRatioNow || 0, attackRatioPrev || 0) || null;
      const note = (b.close <= hi * (1 + ATTACK_BREAK_BEYOND) ? '開口擴大＋攻擊量逼近整理高點 ' : '攻擊量突破整理高點 ') + fmtPrice(hi) + '（近' + (ATTACK_CONSOL_BARS * 4) +
        '分鐘整理 ' + fmtPrice(lo) + '–' + fmtPrice(hi) + '），' + fmtMult(attackVolRatio != null ? attackVolRatio : b.volMult) +
        (streak >= 2 ? '，連續攻擊量' : '');
      if (legFired) {
        // Same leg already fired: no repeat marker/alert (創見 rule).
        // Attack volume continuing after the breakout bar upgrades
        // the fired marker to 連續攻擊量 (heavy alert).
        if (attack[i]) {
          const prev = out.filter(m => m.attackBreakout).pop();
          if (prev && !prev.attackStreak) {
            prev.attackStreak = true;
            prev.attackBars = (prev.attackBars || 1) + 1;
            if (!prev.reason.includes('連續攻擊量')) prev.reason += '，連續攻擊量';
          }
        }
        continue;
      }
      // Intrabar refinement: marker at the FIRST minute inside the
      // bucket where price reached the range high area on attack pace,
      // not the bucket-close price (盟立 183 close vs ~181.5 cross).
      let fireEpoch = b.endEpoch, firePrice = b.close;
      const bucketPts = pts.filter(p => p.epochSec >= (b.startEpoch || b.endEpoch - BUCKET_SEC) && p.epochSec < (b.startEpoch || b.endEpoch - BUCKET_SEC) + BUCKET_SEC);
      let cum = 0;
      for (let k = 0; k < bucketPts.length; k++) {
        cum += bucketPts[k].volume || 0;
        const pace = cum * 4 / (k + 1);
        const prior = bars.slice(Math.max(1, i - 12), i).map(x => x.volume).filter(v => v > 0).sort((a, c) => a - c);
        const med = prior.length >= 4 ? prior[Math.floor(prior.length / 2)] : 0;
        if (bucketPts[k].close >= hi * 0.995 && med > 0 && pace >= ATTACK_VOL_RATIO * med) {
          fireEpoch = bucketPts[k].epochSec; firePrice = bucketPts[k].close; break;
        }
      }
      const near = out.filter(m => m.buy && Math.abs(m.epochSec - b.endEpoch) <= BUCKET_SEC)
        .sort((x, y) => Math.abs(x.epochSec - b.endEpoch) - Math.abs(y.epochSec - b.endEpoch))[0];
      lastFireIdx = i;
      legFired = true;
      belowVwapRun = 0; gapCollapseRun = 0; legPeakGap = Math.max(0, g0 || 0);
      // Explicit true-vs-near flag for LINE (user 2026-12-28: only a
      // real break of the consolidation high pushes; the gapStarting
      // 「逼近整理高」 early trigger stays a web 突破買 marker only).
      const attackNearHigh = !(b.close > hi);
      if (near) {
        if (fireEpoch < near.epochSec) { near.epochSec = fireEpoch; near.price = firePrice; }
        near.attackBreakout = true;
        near.attackNearHigh = attackNearHigh;
        near.attackVolRatio = attackVolRatio;
        near.attackBarNow = !!attack[i];
        if (near.volMult == null && attackVolRatio != null) near.volMult = attackVolRatio;
        near.attackStreak = streak >= 2;
        near.attackBars = streak;
        near.consolHigh = hi;
        near.rangeBound = false;
        near.gapFlat = false;
        near.notifyEligible = true;
        near.quality = 'attack-breakout';
        near.strength = Math.max(near.strength || 0, 3.0);
        near.reason = near.reason.replace(/；盤整區間・參考性低$/, '')
          .replace(/；開口未擴大・洗盤（[^）]*）$/, '');
        if (!near.reason.includes('攻擊量突破整理')) near.reason += '；' + note;
      } else {
        out.push({
          epochSec: fireEpoch, buy: true, type: ATTACK_BREAKOUT_TYPE,
          attackBreakout: true, attackNearHigh, attackVolRatio, attackBarNow: !!attack[i],
          attackStreak: streak >= 2, attackBars: streak,
          consolHigh: hi, price: firePrice, volMult: b.volMult != null ? b.volMult : attackVolRatio, strength: 3.0,
          notifyEligible: true, quality: 'attack-breakout',
          ma5: b.ma5, vwap: b.vwap, reason: note
        });
      }
    }
    // Suppress a sell marker immediately before an attack breakout
    // （欣興 3037 11:48 跌破均價線 sell, 11:50 突破買 spike): the dip
    // was the launch pad, not an exit. Gap-exit sells stay.
    const abEpochs = out.filter(m => m.attackBreakout).map(m => m.epochSec);
    const cleaned = out.filter(m => m.buy || m.gapExit || m.gapWatch || m.pullback ||
      !abEpochs.some(e => m.epochSec < e && e - m.epochSec <= 480));
    return cleaned.sort((a, b) => a.epochSec - b.epochSec);
  }

  function compute(points, sessionStartEpoch, opts) {
    const prevClose = opts == null ? null
      : (typeof opts === 'number' ? opts : (opts.prevClose != null ? opts.prevClose : null));
    const maCrossEnabled = !(opts && opts.maCross === false);
    const onlyMaCross = !!(opts && opts.onlyMaCross);
    const earlyLane = !!(opts && opts.earlyLane);
    const gapLane = !!(opts && opts.gapLane);
    const bars = aggregate(points, sessionStartEpoch);
    if (bars.length < 4) {
      // Before ~09:20 there are not enough closed 5-min bars; the
      // 1-min early lane is exactly the gap-filler for this window.
      return earlyLane ? earlyMarkers(points, sessionStartEpoch, prevClose, opts && opts.prevDayVolumeLots, opts && opts.attackRatio) : [];
    }
    const accepted = [];
    let pending = null;
    const orBars = bars.slice(0, 3);
    const orHigh = Math.max(...orBars.map(b => b.high));
    const orLow = Math.min(...orBars.map(b => b.low));
    let orBreakDone = false, orLowBreakDone = false;
    let pushHigh = -Infinity, pushVol = 0;

    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const prev = i > 0 ? bars[i - 1] : null;
      const vwap = b.vwap, prevVwap = prev ? prev.vwap : null;
      const priorHigh = i === 0 ? -Infinity : Math.max(...bars.slice(0, i).map(x => x.high));
      const priorLow = i === 0 ? Infinity : Math.min(...bars.slice(0, i).map(x => x.low));
      const mult = b.volMult;
      const cands = [];
      const M = (buy, type, reason, strength, confirmed2) =>
        ({ epochSec: b.endEpoch, buy, type, reason, price: b.close, volMult: mult, strength, confirmed2: !!confirmed2 });

      if (!onlyMaCross) {
      // ---- 買點 ----
      if (i >= 3 && !orBreakDone && b.close > orHigh && (mult || 0) >= 1.5) {
        orBreakDone = true;
        cands.push(M(true, '開盤區間突破', '突破開盤區間高點 ' + fmtPrice(orHigh) + '，' + fmtMult(mult), (mult || 1.5) + 1.0));
      }
      if (i >= 3 && (mult || 0) >= 3.0 && b.high > priorHigh && prev && b.close > prev.close) {
        cands.push(M(true, '爆量突破', '爆量創盤中新高，' + fmtMult(mult), (mult || 3.0) + 1.5));
      }
      if (prev && vwap != null && prevVwap != null && prev.close <= prevVwap && b.close > vwap && vwap > prevVwap && (mult || 0) >= 1.2) {
        cands.push(M(true, '站上均價線', '站上均價線 ' + fmtPrice(vwap) + ' 且均價線上揚，' + fmtMult(mult), (mult || 1.2) + 0.5));
      }
      // 站上均價線 hold-confirmation (v51): crossed on the previous bar
      // but slope/volume failed there; a second consecutive bar above
      // VWAP with the slope now up and volume not collapsing confirms.
      if (i >= 2 && vwap != null && prevVwap != null) {
        const b2 = bars[i - 2];
        const prevPathA = b2.vwap != null && b2.close <= b2.vwap && prev.close > prevVwap &&
          prevVwap > b2.vwap && (prev.volMult || 0) >= 1.2;
        if (!prevPathA && b2.vwap != null && b2.close <= b2.vwap &&
            prev.close > prevVwap && b.close > vwap && vwap > prevVwap && (mult || 0) >= 0.8) {
          cands.push(M(true, '站上均價線',
            '站上均價線 ' + fmtPrice(vwap) + ' 後連續兩根4分K守住且均價線上揚，' + fmtMult(mult),
            (mult || 0.8) + 0.5, true));
        }
      }
      if (prev && vwap != null && prevVwap != null && b.close > vwap && prev.close <= prevVwap) {
        let touchIdx = null;
        for (let j = Math.max(1, i - 3); j < i; j++) {
          const bj = bars[j];
          if (bj.vwap != null && bj.low <= bj.vwap * 1.002 && bj.close <= bj.vwap * 1.001) { touchIdx = j; break; }
        }
        if (touchIdx != null) {
          const before = touchIdx > 0 ? bars[touchIdx - 1] : null;
          const wasAbove = before && before.vwap != null && before.close > before.vwap;
          const pullLow = Math.min(...bars.slice(touchIdx, i).map(x => x.low));
          const swingFrom = Math.max(0, touchIdx - 7);
          const swingLow = touchIdx > swingFrom ? Math.min(...bars.slice(swingFrom, touchIdx).map(x => x.low)) : -Infinity;
          if (wasAbove && pullLow > swingLow) {
            cands.push(M(true, '回測均價線守住', '回測均價線守住（低點墊高）後收回均價線 ' + fmtPrice(vwap) + ' 上方', 1.0 + (mult || 0) * 0.2));
          }
        }
      }
      // ---- 賣點 ----
      if (i >= 3 && !orLowBreakDone && b.close < orLow) {
        orLowBreakDone = true;
        cands.push(M(false, '跌破開盤低點', '跌破開盤區間低點 ' + fmtPrice(orLow) + '，' + fmtMult(mult), (mult || 1.0) + 1.0));
      }
      if (i >= 3 && (mult || 0) >= 3.0 && b.low < priorLow && prev && b.close < prev.close) {
        cands.push(M(false, '爆量下殺', '爆量創盤中新低，' + fmtMult(mult), (mult || 3.0) + 1.5));
      }
      if (prev && vwap != null && prevVwap != null && prev.close >= prevVwap && b.close < vwap && (mult || 0) >= 1.2) {
        cands.push(M(false, '跌破均價線', '跌破均價線 ' + fmtPrice(vwap) + '，' + fmtMult(mult), (mult || 1.2) + 0.5));
      }
      // 跌破均價線 hold-confirmation (v51, mirror of the buy path).
      if (i >= 2 && vwap != null && prevVwap != null) {
        const b2 = bars[i - 2];
        const prevPathA = b2.vwap != null && b2.close >= b2.vwap && prev.close < prevVwap &&
          (prev.volMult || 0) >= 1.2;
        if (!prevPathA && b2.vwap != null && b2.close >= b2.vwap &&
            prev.close < prevVwap && b.close < vwap && (mult || 0) >= 0.8) {
          cands.push(M(false, '跌破均價線',
            '跌破均價線 ' + fmtPrice(vwap) + ' 後連續兩根4分K未收回，' + fmtMult(mult),
            (mult || 0.8) + 0.5, true));
        }
      }
      if (i >= 3 && b.high > priorHigh && pushVol > 0 && b.volume > 0 && b.volume < 0.5 * pushVol) {
        cands.push(M(false, '高檔量縮背離', '創盤中新高但量縮（' + fmtMult(mult) + '，不及前波推升量一半）', 1.2));
      }
      } // !onlyMaCross

      // ---- 四分MA5 × 均價線交叉 (i) ----
      // Cross needs a previous MA5, so the earliest MA signal is the
      // 09:30 bar (6th bar). The close must also be on the signal side.
      if (maCrossEnabled && i >= 5 && prev && b.ma5 != null && prev.ma5 != null &&
          vwap != null && prevVwap != null) {
        if (prev.ma5 <= prevVwap && b.ma5 > vwap && b.close > vwap) {
          const mc = M(true, '四分MA站上均價線',
            '四分MA5 ' + fmtPrice(b.ma5) + ' 站上均價線 ' + fmtPrice(vwap) + '，' + fmtMult(mult),
            1.0 + Math.min(2, Math.abs(maDist(b, true) || 0) * 100) + (mult || 0) * 0.2);
          mc.ma5 = b.ma5; mc.vwap = vwap;
          mc.maVwapDistPct = (maDist(b, true) || 0) * 100;
          cands.push(mc);
        }
        if (prev.ma5 >= prevVwap && b.ma5 < vwap && b.close < vwap) {
          const mc = M(false, '四分MA跌破均價線',
            '四分MA5 ' + fmtPrice(b.ma5) + ' 跌破均價線 ' + fmtPrice(vwap) + '，' + fmtMult(mult),
            1.0 + Math.min(2, Math.abs(maDist(b, false) || 0) * 100) + (mult || 0) * 0.2);
          mc.ma5 = b.ma5; mc.vwap = vwap;
          mc.maVwapDistPct = (maDist(b, false) || 0) * 100;
          cands.push(mc);
        }
      }

      // Opening guard: single-bar events in the first 15 min need ≥1.5×
      // volume; hold-confirmed (two-bar) candidates already carry the
      // anti-whipsaw confirmation and pass (v51).
      const guarded = b.endEpoch <= sessionStartEpoch + OPENING_GUARD_SEC
        ? cands.filter(c => (c.volMult || 0) >= CONFIRM_VOL_MULT || c.confirmed2) : cands;

      for (const c of guarded) annotateQuality(c, bars, i, prevClose);
      // Same-bar MA confirmation (k): a price cross and an MA cross on
      // the same bar/side merge into the price-cross candidate (the MA
      // cross is its confirmation, not a second signal).
      for (const side of [true, false]) {
        const maCand = guarded.find(c => c.buy === side && MA_CROSS_TYPES.includes(c.type));
        const priceCand = guarded.find(c => c.buy === side && PRICE_CROSS_TYPES.includes(c.type));
        if (maCand && priceCand) {
          applyMaConfirmation(priceCand, maCand, sessionStartEpoch, false);
          guarded.splice(guarded.indexOf(maCand), 1);
        }
      }
      const bySide = new Map();
      for (const c of guarded) {
        if (!bySide.has(c.buy) || c.strength > bySide.get(c.buy).strength) bySide.set(c.buy, c);
      }
      const collapsed = [...bySide.values()].sort((a, b2) => b2.strength - a.strength);
      // MA candidates dropped by the per-side collapse (a breakout won
      // the bar) can still confirm an earlier price cross — handled
      // after this bar's acceptance loop.
      const droppedMa = guarded.filter(c => MA_CROSS_TYPES.includes(c.type) && !collapsed.includes(c));
      let acceptedBuyThisBar = null;
      for (const cand of collapsed) {
        // MA confirmation of a whipsaw-pending price cross (k): the MA
        // cross does not replace the pending candidate — it confirms
        // it, and the pending price cross carries the confirmation when
        // the guard clears. Mirror: a price cross arriving while an MA
        // cross is pending absorbs that confirmation.
        if (pending && pending.buy === cand.buy &&
            MA_CROSS_TYPES.includes(cand.type) && PRICE_CROSS_TYPES.includes(pending.cand.type)) {
          applyMaConfirmation(pending.cand, cand, sessionStartEpoch, false);
          continue;
        }
        if (pending && pending.buy === cand.buy &&
            PRICE_CROSS_TYPES.includes(cand.type) && MA_CROSS_TYPES.includes(pending.cand.type)) {
          applyMaConfirmation(cand, pending.cand, sessionStartEpoch, false);
        }
        // Immediate MA confirmation (k): an MA cross confirming an
        // already-accepted price cross attaches to it now instead of
        // becoming a separate marker — otherwise the MA marker would
        // reset the whipsaw clock and block later opposite signals the
        // price cross alone would not have blocked (2301 2026-12-21:
        // MA sell 12:10 confirming the 11:55 price sell must not kill
        // the 12:25 price buy).
        if (MA_CROSS_TYPES.includes(cand.type)) {
          let target = null;
          for (let j = accepted.length - 1; j >= 0; j--) {
            const p = accepted[j];
            if (p.buy !== cand.buy) break;
            if (PRICE_CROSS_TYPES.includes(p.type) && cand.epochSec - p.epochSec <= MA_CONFIRM_SEC) {
              target = p;
              break;
            }
          }
          if (target) {
            applyMaConfirmation(target, cand, sessionStartEpoch, true);
            continue;
          }
        }
        const opp = [...accepted].reverse().find(x => x.buy !== cand.buy);
        // Whipsaw guard: an opposite signal <30 min after the previous
        // accepted signal must clear volMult ≥2.5× AND ≥0.3% beyond VWAP;
        // otherwise it waits as pending instead of flipping the marker.
        const within = opp && (cand.epochSec - opp.epochSec < WHIPSAW_SEC);
        if (!within) {
          accepted.push(Object.assign({}, cand, { reason: finalizeReason(cand) }));
          acceptedBuyThisBar = cand.buy; pending = null;
        } else if (whipsawConfirmed(bars, i, cand.buy, cand)) {
          accepted.push(Object.assign({}, cand, { reason: finalizeReason(cand, whipsawNote(bars, i, cand.buy, cand)) }));
          acceptedBuyThisBar = cand.buy;
          if (pending && pending.buy === cand.buy) pending = null;
        } else {
          pending = { buy: cand.buy, cand, sinceBarIdx: i };
        }
      }
      // Dropped MA candidates (breakout won their bar) still confirm an
      // earlier accepted price cross (2330 2026-12-21: MA cross 09:50
      // shared its bar with 開盤區間突破 and must confirm the 09:45
      // price cross, upgrading it at 09:50 instead of 10:15).
      for (const maCand of droppedMa) {
        let target = null;
        for (let j = accepted.length - 1; j >= 0; j--) {
          const p0 = accepted[j];
          if (p0.buy !== maCand.buy) break;
          if (PRICE_CROSS_TYPES.includes(p0.type) && maCand.epochSec - p0.epochSec <= MA_CONFIRM_SEC) {
            target = p0;
            break;
          }
        }
        if (target) applyMaConfirmation(target, maCand, sessionStartEpoch, true);
      }
      const p = pending;
      if (p && acceptedBuyThisBar !== p.buy) {
        const opp = [...accepted].reverse().find(x => x.buy !== p.buy);
        const dist = signalDist(b, p.cand);
        const windowPassed = opp && (b.endEpoch - opp.epochSec >= WHIPSAW_SEC) && dist != null && dist > 0;
        if (whipsawConfirmed(bars, i, p.buy, p.cand) || windowPassed) {
          // MA pending confirmations restate the reason with the
          // confirmation bar's MA5/VWAP (the cross-bar values are stale
          // by the time the guard clears).
          const baseCand = MA_CROSS_TYPES.includes(p.cand.type)
            ? Object.assign({}, p.cand, { reason: p.buy
                ? '四分MA5 ' + fmtPrice(b.ma5) + ' 站上均價線 ' + fmtPrice(b.vwap) + '，' + fmtMult(b.volMult)
                : '四分MA5 ' + fmtPrice(b.ma5) + ' 跌破均價線 ' + fmtPrice(b.vwap) + '，' + fmtMult(b.volMult) })
            : p.cand;
          const pushed = Object.assign({}, p.cand, {
            epochSec: b.endEpoch, price: b.close, volMult: b.volMult,
            reason: finalizeReason(baseCand, whipsawConfirmed(bars, i, p.buy, p.cand) ? whipsawNote(bars, i, p.buy, p.cand) : '')
          });
          if (MA_CROSS_TYPES.includes(pushed.type)) {
            pushed.ma5 = b.ma5; pushed.vwap = b.vwap;
            const md = maDist(b, pushed.buy);
            pushed.maVwapDistPct = md == null ? null : md * 100;
          }
          // A pending price cross confirmed by an MA cross becomes
          // actionable at this push bar, not at the earlier MA bar.
          if (pushed.quality === 'ma-confirmed') pushed.confirmedEpochSec = b.endEpoch;
          accepted.push(pushed);
          pending = null;
        } else if (i - p.sinceBarIdx > PENDING_MAX_BARS || reversalFailed(bars, i, p.buy)) {
          pending = null;
        }
      }
      // Push tracking skips bar0: opening-auction volume is not a
      // "push" any later bar can match (v51 false-divergence fix).
      if (i >= 1 && b.high > pushHigh) { pushHigh = b.high; pushVol = b.volume; }
    }
    // MA confirmation merge runs before follow-through upgrades: an MA
    // cross is itself a confirmation, so a range price cross it
    // confirms upgrades at the MA bar (not only after a later 1% move).
    const fiveMin = dedupeAndCap(applyUpgrades(
      mergeMaConfirmations(accepted, sessionStartEpoch), bars, sessionStartEpoch));
    const combined = !earlyLane ? fiveMin : mergeEarlyHandoff(
      earlyMarkers(points, sessionStartEpoch, prevClose, opts && opts.prevDayVolumeLots, opts && opts.attackRatio).concat(fiveMin), sessionStartEpoch);
    return gapLane ? applyAttackBreakout(applyGapLane(applyGapFlip(combined, bars), bars, sessionStartEpoch), bars, points, sessionStartEpoch) : combined;
  }

  // Marker chip layout (user 2026-12-23 「標記都擠在一起，不知道哪邊
  // 是買哪邊是賣」): buy-family chips （買/搶買/加碼買） strictly BELOW
  // the price point, sell-family （賣/縮賣/觀察） strictly ABOVE, so
  // side alone reads buy vs sell. Candidate positions (vertical
  // lanes away from the point × horizontal shifts, plus a beside-
  // the-point fallback for points at the plot edge) are scored:
  // chip overlap and wrong-side placement are near-forbidden,
  // reserved label rects （均價線/四分MA5 legend, 高/低 labels) are
  // avoided, then nearest to the anchor wins. Anchors/reserved are
  // in plot coordinates. Mirror: MinuteMath.layoutMarkerChips.
  function layoutMarkerChips(anchors, plotW, priceH, anchorGap, gap, reserved) {
    const placed = [];
    const overlapArea = (c, p, pad) => {
      const ox = Math.min(c.left + c.width + pad, p.left + p.width) - Math.max(c.left - pad, p.left);
      const oy = Math.min(c.top + c.height + pad, p.top + p.height) - Math.max(c.top - pad, p.top);
      return ox > 0 && oy > 0 ? ox * oy : 0;
    };
    for (const a of anchors) {
      const maxLeft = Math.max(0, plotW - a.chipW);
      const clampL = v => Math.min(Math.max(v, 0), maxLeft);
      const cands = [];
      const xShifts = [0, 0.65, -0.65, 1.3, -1.3, 2.0, -2.0, 2.8, -2.8];
      for (let lane = 0; lane <= 6; lane++) {
        const top = a.buy
          ? a.y + anchorGap + lane * (a.chipH + gap)
          : a.y - anchorGap - a.chipH - lane * (a.chipH + gap);
        for (const xs of xShifts) {
          cands.push({ left: clampL(a.x - a.chipW / 2 + xs * a.chipW), top, width: a.chipW, height: a.chipH, lane, beside: false });
        }
      }
      // Beside fallback: point at plot edge leaves no room on its
      // own side; chip sits level with the point (leader line
      // connects), never flipped to the opposite side.
      for (const dir of [1, -1]) {
        cands.push({ left: clampL(dir > 0 ? a.x + 10 : a.x - 10 - a.chipW), top: Math.min(Math.max(a.y - a.chipH / 2, 0), Math.max(0, priceH - a.chipH)), width: a.chipW, height: a.chipH, lane: 0, beside: true });
      }
      let best = null, bestScore = Infinity;
      for (const c of cands) {
        let score = c.lane * 10 + (c.beside ? 350 : 0);
        const dx = (c.left + c.width / 2) - a.x;
        const dy = (c.top + c.height / 2) - a.y;
        score += Math.hypot(dx, dy) * 0.6;
        for (const p of placed) score += overlapArea(c, p, gap) * 4;
        for (const r of (reserved || [])) score += overlapArea(c, r, 1) * 2;
        if (c.top < 0) score += 800 + (-c.top) * 20;
        if (c.top + c.height > priceH) score += 800 + (c.top + c.height - priceH) * 20;
        if (!c.beside) {
          if (a.buy && c.top + c.height <= a.y + 2) score += 5000; // buy chip above point
          if (!a.buy && c.top >= a.y - 2) score += 5000; // sell chip below point
        }
        if (score < bestScore) { bestScore = score; best = c; }
      }
      placed.push({ left: best.left, top: best.top, width: best.width, height: best.height });
    }
    return placed;
  }

  // Full-day replay (2026-12-21 cross-device convergence): signals are a
  // deterministic function of the day's closed 5-min bars, but a device
  // that only scans while its page is open accumulates a different subset
  // than one that scanned all morning (per-scan compute + type dedupe +
  // strength cap all depend on when scans ran). Replay recomputes over
  // every bar prefix and unions the markers, so any device holding the
  // same minutes reconstructs the identical signal set regardless of
  // when it opened. Prefix k = points up to bar k's end (compute() only
  // reads closed buckets, so the first point of bar k+1 merely closes
  // bar k without leaking its prices into bar k's VWAP).
  function replay(points, sessionStartEpoch, opts) {
    const bars = aggregate(points, sessionStartEpoch);
    if (bars.length < 4) {
      return (opts && opts.earlyLane)
        ? earlyMarkers(points, sessionStartEpoch,
            opts.prevClose != null ? opts.prevClose : null,
            opts.prevDayVolumeLots, opts.attackRatio) : [];
    }
    const pts = (points || []).filter(p => p.close > 0 && p.epochSec >= sessionStartEpoch)
      .slice().sort((a, b) => a.epochSec - b.epochSec);
    const byKey = new Map();
    for (let k = 4; k <= bars.length; k++) {
      const endK = bars[k - 1].endEpoch;
      const prefix = pts.filter(p => p.epochSec <= endK);
      for (const m of compute(prefix, sessionStartEpoch, opts)) {
        const key = (m.buy ? 'B' : 'S') + '|' + m.type + '|' + m.epochSec;
        const old = byKey.get(key);
        // A later prefix may upgrade a range signal (follow-through bar
        // now closed); the upgraded version replaces the range one so
        // every device converges on the confirmed 卡位 point.
        if (!old || (old.rangeBound && !m.rangeBound) ||
            (m.quality === 'breakout-confirmed' && old.quality !== 'breakout-confirmed') ||
            (m.quality === 'ma-confirmed' && old.quality !== 'ma-confirmed') ||
            (m.gapFlat && !old.gapFlat) || (m.gapExpand && !old.gapExpand) || (m.gapFlip && !old.gapFlip) ||
            (m.attackBreakout && !old.attackBreakout) || (m.attackStreak && !old.attackStreak) ||
            (m.maConfirmedEpochSec != null && old.maConfirmedEpochSec == null)) {
          byKey.set(key, m);
        }
      }
    }
    // Union-level MA merge (safety): a standalone MA marker from one
    // prefix and its price cross from another must still converge to
    // the single confirmed marker on every device. Early-lane markers
    // join here too (their 09:25 handoff merge runs last, so a 5-min
    // confirmation from any prefix folds into the early marker).
    let merged = mergeMaConfirmations(
      [...byKey.values()].sort((a, b) => a.epochSec - b.epochSec), sessionStartEpoch);
    if (opts && opts.earlyLane) {
      const early = earlyMarkers(points, sessionStartEpoch,
        opts.prevClose != null ? opts.prevClose : null,
        opts.prevDayVolumeLots, opts.attackRatio);
      // Prefer the prefix-computed early marker when present (it may
      // already carry the 四分確認 note); add any the prefixes missed
      // (early bars before the first 4-bar prefix closes).
      for (const e of early) {
        if (!merged.some(m => m.early && m.buy === e.buy)) merged.push(e);
      }
      merged = mergeEarlyHandoff(merged, sessionStartEpoch);
    }
    // Attack-breakout first-per-leg across prefix union: keep first,
    // suppress repeats until leg reset evidence (a marker with
    // MA5<VWAP after the fire, or >=90min later — compute() already
    // leg-suppresses on bars, this guards prefix union).
    let keptAttack = null, legReset = true;
    const deduped = merged.filter(m => {
      if (keptAttack && m.epochSec > keptAttack.epochSec &&
          ((m.ma5 != null && m.vwap != null && m.ma5 < m.vwap) ||
           m.epochSec - keptAttack.epochSec >= 90 * 60)) legReset = true;
      if (!m.attackBreakout) return true;
      if (keptAttack && !legReset) {
        if (m.attackStreak && !keptAttack.attackStreak) {
          keptAttack.attackStreak = true;
          if (!keptAttack.reason.includes('連續攻擊量')) keptAttack.reason += '，連續攻擊量';
        }
        return false;
      }
      keptAttack = m;
      legReset = false;
      return true;
    });
    // Same sell suppression as applyAttackBreakout, at union level
    // (prefixes before the breakout still carry the sell marker).
    const abEpochs = deduped.filter(m => m.attackBreakout).map(m => m.epochSec);
    return deduped.filter(m => m.buy || m.gapExit || m.gapWatch || m.pullback ||
      !abEpochs.some(e => m.epochSec < e && e - m.epochSec <= 480));
  }

  // Merge replayed signal records into the stored list by signal id
  // (date+code+side+type+barTime). Existing records keep their ack state;
  // reference fields (stop/target/rr/desc) refresh from the replay when
  // present. Notification gating: only signals confirmed within the last
  // `notifyWindowSec` (default 10 min) notify — older reconstructed
  // signals join the list silently so opening the page late never bursts
  // stale toasts (they still count as unacknowledged in the badge).
  // 盤中訊號通知 tech gate (user 2026-12-21): notification generation is
  // limited to 電子八大類 stocks, same official-industry gate as 卡位提醒
  // (PositionAlerts.TECH8 over data/industry_map.json). industryOf(code)
  // returns the official 產業別 or null; a missing industry is excluded
  // (never guessed) and reported in `missing` so the UI can note the
  // count. Only the notification pipeline is gated: detail-page markers
  // call compute() directly, and 緊盯 events come from TightWatch — both
  // stay ungated.
  function techGate(codes, industryOf, tech8) {
    const tech = [], missing = [];
    for (const code of codes || []) {
      const ind = industryOf ? industryOf(code) : null;
      if (!ind) missing.push(code);
      if (ind && tech8 && tech8.has(ind)) tech.push(code);
    }
    return { tech, missing };
  }

  const NOTIFY_WINDOW_SEC = 600;
  // Notification quality levels (2026-12-21 whipsaw/range gate):
  //  - 'range': 盤整洗盤 signal — never enters the notification list
  //    (merge drops it and removes a same-id legacy record);
  //  - 'lowRR': buy signal with R:R < 1:1 — list-only: shown dimmed
  //    marked 風報比低， excluded from badge/title counts, never toasts;
  //  - 'normal': full notification behavior. Sell signals are never
  //    R:R-downgraded.
  function recordRR(r) {
    if (!r) return null;
    if (r.rr != null) return r.rr;
    if (r.side === 'BUY' && r.price > 0 && r.stop > 0 && r.stop < r.price && r.target > r.price) {
      return (r.target - r.price) / (r.price - r.stop);
    }
    return null;
  }
  // 加重提醒 scope (user 2026-12-25): heavy alert ONLY for tech
  // stocks in the 開口多 list (ETF + 金融股 excluded) AND projected
  // volume >= 0.9x yesterday （量縮逾10%排除； 愛普 6531 -22% must
  // stay out). Recheck: entry scan covers trigger+30min, so a stock
  // whose projected volume catches up to >=0.9x within 30 min
  // （大聯大 case: 09:32 breakout, volume pace catches up minutes
  // later) fires the heavy alert at catch-up time, not before.
  // gapLong = heavy-eligible. Unknown prev-day volume cannot prove
  // 量縮， kept (same as ranking filter).
  const GAP_LONG_MIN_PCT = 0.2, HEAVY_MIN_VOL_RATIO = 0.9, GAP_LONG_ENTRY_WINDOW_SEC = 1800;
  // 開口多 both-lines-rising (user 2026-12-28 「MA比均價線高之外，兩個
  // 的走勢都要往上才是開口多，兩個都一起往下還叫開口多嗎」): the
  // 4-min MA (ma5) above VWAP is not enough — MA and VWAP must BOTH be
  // rising vs GAP_SLOPE_LOOKBACK bars ago (~12 min, avoids single-bar
  // noise, still intraday-timely; early session falls back to the
  // nearest comparable bar). Flat = not rising. Same definition in
  // data.js gapSlopeRisingOfBars (ranking/留單） — keep in sync.
  const GAP_SLOPE_LOOKBACK = 3;
  function gapLinesRising(bars, i) {
    const b = bars && bars[i];
    if (!b || b.ma5 == null || !(b.vwap > 0)) return false;
    for (let k = GAP_SLOPE_LOOKBACK; k >= 1; k--) {
      const r = bars[i - k];
      if (r && r.ma5 != null && r.vwap > 0) return b.ma5 > r.ma5 && b.vwap > r.vwap;
    }
    return false;
  }
  // 加重提醒 tech-only (user 2026-12-25): 電子八大類 only; ETF
  // (00xxxx codes) and 金融保險 never heavy, even if industry data
  // is missing/mislabeled.
  const HEAVY_TECH8 = new Set(['半導體業', '電腦及週邊設備業', '光電業', '通信網路業',
    '電子零組件業', '電子通路業', '資訊服務業', '其他電子業']);
  function isEtfCode(code) { return /^00/.test(String(code || '')); }
  function isHeavyTech(industry, code) {
    return !isEtfCode(code) && industry != null && HEAVY_TECH8.has(industry);
  }
  // 加重 industry gate (user 2026-12-28 「賴通知如果是突破加重突破買，
  // 不是科技股也可以」): LINE/web heavy no longer tech-only; 金融保險
  // and ETF still excluded (user did not lift those), industry must be
  // known so a financial can never slip through unlabeled. Server
  // penguin buys keep tech-only via isHeavyTech (unchanged).
  function isHeavyIndustry(industry, code) {
    return !isEtfCode(code) && industry != null && industry !== '金融保險';
  }
  // THE 加重提醒 predicate (user 2026-12-28 全球傳動 4540 + same-day
  // rule change: non-tech heavy breakout MAY push LINE). Every surface
  // that says 加重 (detail chip, penguin 🔔 list, title bell count,
  // sound/banner) must use this, identical to server/line-heavy.mjs
  // isHeavyRecord: 突破買 (一次攻擊量, user 2026-12-28 同步放寬,
  // 連續攻擊量 no longer required on web or LINE) + 開口多 gapLong (both-lines-
  // rising stamp, incl. 30-min catch-up via gapLongEntryInfo) +
  // 量比>=0.9 (unknown kept) + non-金融 non-ETF (tech NOT required).
  // Non-eligible = 突破買 only, never 加重.
  // STRICT 突破買名單 (user 2026-12-28 台積電 2330 13:04 逼近整理高
  // + 量比— was in 突破買/加重；「突破買一定要伴隨著是有攻擊量，且
  // 開口是MA跟均價線都往上，才會在這個名單內，這個名單是很謹慎
  // 的」+「只有突破買沒有攻擊量的，要放在開口多選單內」): ranking
  // + 加重 require ALL of 真正突破整理高 (not 逼近) + attack-volume
  // PROOF + gapLong （兩線往上 stamp). No proof = not in 突破買
  // 名單； it may still sit in 開口多 ranking on its own criteria.
  // Proof: stamped attackVolRatio>=2.5 (engine, vs prior-12 median);
  // legacy feed records (pre-stamp) need volMult>=2.5, a 量比>=2.5x
  // in the reason, or 連續攻擊量 — 量比—/unknown never proves attack.
  function hasAttackVolumeProof(rec) {
    if (!rec) return false;
    if (rec.attackVolRatio != null) return rec.attackVolRatio >= ATTACK_VOL_RATIO;
    if (rec.volMult != null && rec.volMult >= ATTACK_VOL_RATIO) return true;
    const reason = String(rec.reason || '');
    if (reason.includes('連續攻擊量')) return true;
    const ms = reason.match(/量比\s*([\d.]+)×/g) || [];
    return ms.some(m => parseFloat(m.replace(/[^\d.]/g, '')) >= ATTACK_VOL_RATIO);
  }
  function isTrueBreakoutBuy(rec) {
    if (!rec || !rec.attackBreakout || rec.gapFlip || rec.type === '開口翻多') return false;
    if (typeof rec.attackNearHigh === 'boolean') return !rec.attackNearHigh;
    const reason = String(rec.reason || '');
    return !reason.includes('逼近整理高') && reason.includes('突破整理高');
  }
  function isStrictBreakoutBuy(rec) {
    return isTrueBreakoutBuy(rec) && rec.gapLong === true && hasAttackVolumeProof(rec);
  }
  function isHeavyEligible(rec, industry) {
    if (!isStrictBreakoutBuy(rec)) return false;
    if (rec.heavyVolRatio != null && rec.heavyVolRatio < HEAVY_MIN_VOL_RATIO) return false;
    return isHeavyIndustry(industry != null ? industry : rec.industry, rec.code);
  }
  function gapLongEntryInfo(bars, epochSec, opts) {
    opts = opts || {};
    if (opts.industry === '金融保險') return null;
    const minVol = opts.minVolRatio != null ? opts.minVolRatio : HEAVY_MIN_VOL_RATIO;
    let cumVol = 0;
    const list = bars || [];
    for (let bi = 0; bi < list.length; bi++) {
      const b = list[bi];
      if (!b) continue;
      cumVol += b.volume || 0;
      if (b.endEpoch == null || b.endEpoch < epochSec - BUCKET_SEC) continue;
      if (b.endEpoch > epochSec + GAP_LONG_ENTRY_WINDOW_SEC) break;
      if (!(b.vwap > 0) || b.ma5 == null) continue;
      if ((b.ma5 / b.vwap - 1) * 100 < GAP_LONG_MIN_PCT) continue;
      if (!gapLinesRising(list, bi)) continue;
      let proj = null;
      if (opts.prevDayVolumeLots > 0) {
        const minute = Math.floor(((b.endEpoch + 8 * 3600) % 86400) / 60);
        const frac = paceFractionAtMinute(minute);
        // Minute bars miss lots vs the quote total (auction/odd-lot):
        // caller passes cumVolMissingLots accrued as of
        // cumVolMissingFrac (pace fraction then); missing lots are
        // spread by pace, so proj at the as-of bar equals the detail
        // 預估量 formula q.volumeLots/frac/prev exactly. (Uniform
        // cumVolScale understated early pace — 大聯大 09:48 proj
        // 0.887 vs pace-spread 0.913, wrongly excluded.)
        const missing = Math.max(0, opts.cumVolMissingLots || 0);
        const missingFrac = opts.cumVolMissingFrac > 0 ? opts.cumVolMissingFrac : 1;
        proj = frac > 0 ? ((cumVol + missing * frac / missingFrac) / frac) / opts.prevDayVolumeLots : null;
        if (proj != null && proj < minVol) continue;
      }
      return { epochSec: b.endEpoch, projVolRatio: proj };
    }
    return null;
  }
  function gapLongEntry(bars, epochSec, opts) {
    const info = gapLongEntryInfo(bars, epochSec, opts);
    return info ? info.epochSec : null;
  }
  function notificationLevel(r) {
    if (!r) return 'normal';
    // Attack breakout outranks wash suppression (大聯大 10:52 量比5.2x
    // was gray 開口未擴大 — never again). Heavy scope: outside 開口多
    // (gapLong === false, stamped by feed/local scan) = list-only.
    if (r.attackBreakout && r.side === 'BUY') return (r.tech === false || r.heavySuppress || r.gapLong === false || (r.heavyVolRatio != null && r.heavyVolRatio < HEAVY_MIN_VOL_RATIO) || isEtfCode(r.code) || (r.industry != null && !HEAVY_TECH8.has(r.industry))) ? 'lowRR' : 'normal';
    if (r.rangeBound || r.quality === 'range') return 'range';
    const rr = recordRR(r);
    // 開盤搶先 buys push with attack volume + tech ONLY. R:R gate
    // removed (user 2026-12-23 09:41 「這種搶買的風報比低也直接推給
    // 我，因為早上機會都是一閃即逝」; 中磊 5388 09:08 rr 0.71 was
    // list-only under the old ≥2:1 rule). R:R still shown in the
    // reason/label and the amber 低 marker stays. Missing/short
    // attack volume （預估量 ≥1.5×昨日量， projVolRatio at trigger)
    // or non-tech (tech===false, set by the feed pool pass) remain
    // list-only, never toast, never count unread. Early buys are
    // also exempt from the generic buy rr<1 downgrade below.
    if (r.early && r.side === 'BUY') {
      return (r.projVolRatio == null || r.projVolRatio < EARLY_ATTACK_RATIO ||
              r.tech === false) ? 'lowRR' : 'normal';
    }
    // 搶賣 removed (user 2026-12-22, long-only focus): early SELL
    // records (legacy stored / stale feed replay) are dropped from
    // the list entirely via the 'range' removal path.
    if (r.early && r.side === 'SELL' && !EARLY_SELL_ENABLED) return 'range';
    // Gap lane: 開口未擴大 repeat buys are list-only （洗盤）; 開口擴大
    // second buys push only with R:R ≥2:1 (tech scope is upstream).
    if (r.gapFlat) return 'lowRR';
    // 開口翻多 pushes tech-only, R:R exempt like 搶買 (flip is an early
    // chance; 風報比低 label still shown in list).
    if (r.gapFlip && r.side === 'BUY') return r.tech === false ? 'lowRR' : 'normal';
    // Gap signals push TECH-ONLY (user 2026-12-22 23:03 「訊號提醒的
    // 方向都僅限於科技股」): non-tech (tech===false, set by pool
    // paths) list-only, same gate as 卡位/搶買.
    if (r.gapExpand && r.side === 'BUY' && (r.tech === false || rr == null || rr < 2)) return 'lowRR';
    // 開口縮小 exit reminders push only for watch/holdings/精選/緊盯
    // (exitScope set by app paths); full-pool records are list-only.
    if (r.gapExit && (r.tech === false || r.exitScope !== true)) return 'lowRR';
    if (r.gapWatch) return 'lowRR'; // observation tier never pushes
    if (r.side === 'BUY' && rr != null && rr < 1) return 'lowRR';
    return 'normal';
  }
  function mergeSignals(existing, replayed, nowSec, notifyWindowSec) {
    const win = notifyWindowSec != null ? notifyWindowSec : NOTIFY_WINDOW_SEC;
    const byId = new Map();
    for (const r of (existing || [])) if (r && r.id) byId.set(r.id, r);
    const fresh = [], notify = [], removed = [];
    for (const r of (replayed || [])) {
      if (!r || !r.id) continue;
      const prev = byId.get(r.id);
      const level = notificationLevel(r);
      if (level === 'range') {
        // Range-bound signals stay on the detail chart only; a legacy
        // record created before this gate is cleaned out of the list.
        if (prev) { byId.delete(r.id); removed.push(prev); }
        continue;
      }
      r.lowRR = level === 'lowRR';
      r.countsUnread = level === 'normal';
      // Upgraded range signals notify from their confirmation bar, not
      // the (possibly much earlier) cross bar. MA-confirmed range
      // signals likewise notify from the MA bar (confirmedEpochSec).
      const freshAt = Math.max(r.epochSec || 0, r.upgradedEpochSec || 0, r.confirmedEpochSec || 0, r.gapLongEpochSec || 0) || r.epochSec;
      if (!prev) {
        // Early-lane replay overlay: an early marker first seen long
        // after its bar (e.g. tonight reviewing this morning) is for
        // inspection only — no toast, no unread count, labeled 回放.
        if ((r.early || r.gapExpand || r.gapExit || r.gapFlip || r.attackBreakout) && r.epochSec != null && nowSec - r.epochSec > win) {
          r.replay = true;
          r.countsUnread = false;
          if (r.desc && !r.desc.includes('回放')) r.desc += '・回放標記（非即時通知）';
        }
        byId.set(r.id, r);
        fresh.push(r);
        if (level === 'normal' && freshAt != null && nowSec - freshAt <= win) notify.push(r);
      } else {
        if (r.desc) prev.desc = r.desc;
        if (r.price != null) prev.price = r.price;
        if (r.stop != null) prev.stop = r.stop;
        if (r.target != null) prev.target = r.target;
        if (r.rr != null) prev.rr = r.rr;
        if (r.industry) prev.industry = r.industry;
        prev.rangeBound = false;
        prev.quality = r.quality || prev.quality || 'normal';
        prev.lowRR = level === 'lowRR';
        prev.countsUnread = prev.replay ? false : level === 'normal';
        if (r.early) prev.early = true;
        if (r.gapExpand) prev.gapExpand = true;
        if (r.gapExit) prev.gapExit = true;
        if (r.gapWatch) prev.gapWatch = true;
        if (r.gapFlip) prev.gapFlip = true;
        if (r.attackBreakout) { prev.attackBreakout = true; prev.gapFlat = false; }
        if (r.attackNearHigh != null) prev.attackNearHigh = r.attackNearHigh;
        if (r.attackVolRatio != null) prev.attackVolRatio = r.attackVolRatio;
        if (r.attackBarNow != null) prev.attackBarNow = r.attackBarNow;
        if (r.reason && r.attackBreakout) prev.reason = r.reason;
        const newlyGapLong = r.gapLong === true && prev.gapLong !== true;
        if (r.gapLong != null) prev.gapLong = r.gapLong;
        if (r.gapLongEpochSec != null) prev.gapLongEpochSec = r.gapLongEpochSec;
        if (r.heavyVolRatio !== undefined) prev.heavyVolRatio = r.heavyVolRatio;
        if (r.exitScope != null) prev.exitScope = r.exitScope;
        if (r.gapFlat) prev.gapFlat = true;
        if (r.gapPct != null) prev.gapPct = r.gapPct;
        if (r.projVolRatio != null) prev.projVolRatio = r.projVolRatio;
        if (r.tech != null) prev.tech = r.tech;
        if (r.fiveConfirmedEpochSec != null) prev.fiveConfirmedEpochSec = r.fiveConfirmedEpochSec;
        if (r.fiveConfirmedPrice != null) prev.fiveConfirmedPrice = r.fiveConfirmedPrice;
        if (prev.epochSec == null && r.epochSec != null) prev.epochSec = r.epochSec;
        const newlyStreak = r.attackStreak && !prev.attackStreak;
        if (r.attackStreak) prev.attackStreak = true;
        const newlyUpgraded = r.upgradedEpochSec != null && prev.upgradedEpochSec == null;
        if (r.upgradedEpochSec != null) prev.upgradedEpochSec = r.upgradedEpochSec;
        if (r.upgradedPrice != null) prev.upgradedPrice = r.upgradedPrice;
        // MA confirmation fields ride along silently: an already-listed
        // normal price cross gaining 四分MA確認 must not toast twice.
        if (r.maConfirmedEpochSec != null) prev.maConfirmedEpochSec = r.maConfirmedEpochSec;
        if (r.maConfirmedPrice != null) prev.maConfirmedPrice = r.maConfirmedPrice;
        if (r.ma5 != null) prev.ma5 = r.ma5;
        if (r.vwap != null) prev.vwap = r.vwap;
        if (r.maVwapDistPct != null) prev.maVwapDistPct = r.maVwapDistPct;
        if (r.confirmedEpochSec != null) prev.confirmedEpochSec = r.confirmedEpochSec;
        if (newlyUpgraded && level === 'normal' && nowSec - r.upgradedEpochSec <= win) {
          fresh.push(prev);
          notify.push(prev);
        } else if (newlyStreak && level === 'normal' && nowSec - (r.epochSec || 0) <= win + BUCKET_SEC) {
          fresh.push(prev);
          notify.push(prev);
        } else if (newlyGapLong && prev.attackStreak && level === 'normal' &&
            nowSec - (r.gapLongEpochSec || r.epochSec || 0) <= win + BUCKET_SEC) {
          // Heavy alert fires when the stock enters 開口多 (entry can
          // lag the breakout bar by minutes), not before.
          fresh.push(prev);
          notify.push(prev);
        }
      }
    }
    const list = [...byId.values()].sort((a, b) =>
      ((a.epochSec || 0) - (b.epochSec || 0)) || String(a.id).localeCompare(String(b.id)));
    return { list, fresh, notify, removed };
  }

  // One stock, one truth (user 2026-12-26 南電 8046): ranking rows,
  // 突破買排行, 加重提醒, LINE and the penguin all read the server
  // feed signals (causal replay: each signal as first seen live).
  // The detail page used to recompute locally with compute() over
  // the full day — hindsight rewrites history (南電 feed 突破買
  // 10:48@442.5 vanished locally, a ~11:52 one appeared instead).
  // Detail markers/list/trailing anchor must therefore come from
  // the feed whenever the feed is displayed, the stock is in it,
  // and the chart session is the feed's date. Returns null when
  // local recompute is the fallback (no feed / stock not in feed /
  // different session date on screen).
  function detailFeedSignals(feed, code, sessDateIso) {
    if (!feed || !feed.signalsByCode || !code || !sessDateIso) return null;
    if (feed.date !== sessDateIso) return null;
    const e = feed.signalsByCode[String(code).toUpperCase()];
    if (!e || !Array.isArray(e.signals)) return null;
    return e.signals.filter(s => s && isFinite(s.epochSec))
      .slice().sort((a, b) => a.epochSec - b.epochSec);
  }
  function isBreakoutBuySignal(s) {
    // Chart ▲: true break + attack proof (gapLong is a LIST gate,
    // applied by isStrictBreakoutBuy for ranking/加重）.
    return isTrueBreakoutBuy(s) && hasAttackVolumeProof(s);
  }

  function describe(m, indexMode, hm) {
    const side = indexMode ? (m.buy ? '轉強' : '轉弱') : (m.buy ? '買點' : '賣點');
    return hm + ' ' + side + '・' + m.type + '・價 ' + fmtPrice(m.price) + '・' + m.reason;
  }

  const api = { BUCKET_SEC, compute, replay, mergeSignals, techGate, notificationLevel, recordRR, NOTIFY_WINDOW_SEC, aggregate, gapLongEntry, gapLongEntryInfo, gapLinesRising, GAP_SLOPE_LOOKBACK, isHeavyTech, isHeavyIndustry, isHeavyEligible, isStrictBreakoutBuy, isTrueBreakoutBuy, hasAttackVolumeProof, attackVolRatioAt, isEtfCode, HEAVY_TECH8, GAP_LONG_MIN_PCT, HEAVY_MIN_VOL_RATIO, GAP_LONG_ENTRY_WINDOW_SEC, dedupeAndCap, mergeMaConfirmations, mergeEarlyHandoff, earlyMarkers, earlyGapInfo, gap3Info, gap2Info, EARLY_GAP_END_SEC, applyGapLane, applyGapFlip, applyAttackBreakout, attackBarFlags, layoutMarkerChips, describe, detailFeedSignals, isBreakoutBuySignal, fmtPrice, fmtMult, paceFractionAtMinute, EARLY_ATTACK_RATIO, EARLY_SELL_ENABLED,
    WHIPSAW_SEC, WHIPSAW_VOL_MULT, WHIPSAW_VWAP_DIST, RANGE_PCT_MAX, RANGE_VWAP_DIST, BREAKOUT_BEYOND, UPGRADE_WINDOW_SEC, UPGRADE_MOVE, MA_CONFIRM_SEC, EARLY_END_SEC, EARLY_HANDOFF_SEC, EARLY_TYPES, GAP_EXPAND_PCT, GAP_REARM_PCT, GAP_FLAT_MIN_PCT, GAP_NEAR_HIGH_PP, GAP_EXPAND_TYPE, GAP_EXIT_TYPE, GAP_WATCH_TYPE, PULLBACK_TYPE, GAP_FLIP_TYPE, GAP_FLIP_NEG_PCT, GAP_FLIP_CONFIRM_PCT, ATTACK_BREAKOUT_TYPE, ATTACK_VOL_RATIO, ATTACK_CONSOL_BARS, GAP_WATCH_PEAK_FRAC, GAP_EXIT_PEAK_FRAC, GAP_EXIT_MAX_PCT, rangeThresholdPct, VWAP_CROSS_TYPES, PRICE_CROSS_TYPES, MA_CROSS_TYPES, BREAKOUT_TYPES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.IntradaySignals = api;
})(typeof window !== 'undefined' ? window : globalThis);

// Faithful JS port of WeeklyPicks.kt engine (v1.5.6.39 daily basis + archive + follow-through).
(function (global) {
  'use strict';
  const fmtPrice = v => v == null ? '--' : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmt1 = v => v.toFixed(1);
  const fmt2 = v => v.toFixed(2);
  const pts = v => Math.abs(v - Math.trunc(v)) < 0.05 ? String(Math.trunc(v)) : fmt1(v);
  const signedLots = v => (v >= 0 ? '+' : '') + v.toLocaleString('en-US') + '張';
  const mmDd = iso => iso && iso.length === 10 ? iso.substring(5, 7) + '/' + iso.substring(8, 10) : iso;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  const MAX_PICKS = 5, MIN_SCORE = 55, MAX_MA10_DIST_PCT = 12.0, HARD_STOP_PCT = 6.0;
  const ELIGIBLE_PATTERNS = ['站回轉強（卡位）', '強勢啟動', '強勢續抱區'];
  const DISCIPLINE_LINE = '出場紀律：收盤跌破十日線就走，不凹單';
  const DISCLAIMER = '虛擬精選・非投資建議，買不買自己判斷';

  function parseIso(iso) {
    const p = iso.split('-').map(Number);
    return new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  }
  function toIso(d) {
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  }
  function addDays(iso, n) { const d = parseIso(iso); d.setUTCDate(d.getUTCDate() + n); return toIso(d); }
  function dowOf(iso) { const js = parseIso(iso).getUTCDay(); return js === 0 ? 7 : js; } // Mon=1..Sun=7
  function mondayOf(iso) { return addDays(iso, -(dowOf(iso) - 1)); }

  function latestBasisDay(todayIso, nowMinutes) {
    const dow = dowOf(todayIso);
    if (dow === 6) return addDays(todayIso, -1);
    if (dow === 7) return addDays(todayIso, -2);
    if (dow === 1) return nowMinutes >= 15 * 60 ? todayIso : addDays(todayIso, -3);
    return nowMinutes >= 15 * 60 ? todayIso : addDays(todayIso, -1);
  }

  function weeklyStats(bars, fridayIso) {
    const monday = mondayOf(fridayIso);
    const upto = bars.filter(b => b.date <= fridayIso);
    if (upto.length < 30) return null;
    const last = upto[upto.length - 1];
    if (last.date < monday) return null;
    const byMonday = new Map();
    for (const b of upto) {
      const m = mondayOf(b.date);
      if (!byMonday.has(m)) byMonday.set(m, []);
      byMonday.get(m).push(b);
    }
    const mondays = [...byMonday.keys()].sort();
    const curMonday = mondays[mondays.length - 1];
    if (curMonday !== monday) return null;
    const weekBars = byMonday.get(monday);
    const prevMonday = mondays.length >= 2 ? mondays[mondays.length - 2] : null;
    const prevBars = prevMonday ? byMonday.get(prevMonday) : null;
    const prevClose = prevBars && prevBars.length ? prevBars[prevBars.length - 1].close : null;
    const weeklyChange = (prevClose != null && prevClose > 0) ? (last.close / prevClose - 1.0) * 100.0 : null;
    const weekAvgVol = weekBars.reduce((a, b) => a + b.volumeShares, 0) / weekBars.length;
    const prevAvgVol = prevBars && prevBars.length ? prevBars.reduce((a, b) => a + b.volumeShares, 0) / prevBars.length : null;
    const volChange = (prevAvgVol != null && prevAvgVol > 0) ? (weekAvgVol / prevAvgVol - 1.0) * 100.0 : null;
    const weeklyCloses = mondays.map(m => { const arr = byMonday.get(m); return arr && arr.length ? arr[arr.length - 1].close : null; }).filter(v => v != null);
    let aboveMa5 = false;
    if (weeklyCloses.length >= 5) {
      const ma5 = weeklyCloses.slice(-5).reduce((a, b) => a + b, 0) / 5;
      aboveMa5 = last.close > ma5;
    }
    return { basisClose: last.close, basisDate: last.date, weeklyChangePct: weeklyChange, weekVolChangePct: volChange, weeklyAboveMa5: aboveMa5 };
  }

  function inputOf(code, name, ex, sector, isTech, bars, series, holder, fridayIso) {
    const mondayIso = mondayOf(fridayIso);
    const upto = bars.filter(b => b.date <= fridayIso);
    const stats = weeklyStats(upto, fridayIso);
    if (!stats || upto.length < 30) return null;
    const ind = global.Indicators.compute(upto);
    const weekSeries = series ? series.filter(s => s.date <= fridayIso) : null;
    let assessment = null;
    if (weekSeries) {
      const volLotsByDate = {};
      for (const b of upto) volLotsByDate[b.date] = Math.floor(b.volumeShares / 1000);
      assessment = global.ChipsVerdict.assess(weekSeries, volLotsByDate);
    }
    const score = global.BullBear.score(upto, ind, assessment);
    let verdict;
    try { verdict = global.PatternVerdict.analyze(upto, ind, score, weekSeries, false, false); }
    catch (e) { return null; }
    if (!verdict.sufficient) return null;
    const advice = verdict.priceAdvice;
    const trendComp = score.components.find(c => c.name === '線型趨勢');
    const trendPts = trendComp ? trendComp.earned : 0.0;
    const weekEntries = weekSeries ? weekSeries.filter(s => s.date >= mondayIso && s.date <= fridayIso) : [];
    const weekNetFt = weekEntries.length ? weekEntries.reduce((a, s) => a + s.foreignLots + s.trustLots, 0) : null;
    let weekShare = null;
    if (weekNetFt != null) {
      const dates = new Set(weekEntries.map(s => s.date));
      const volLots = upto.filter(b => dates.has(b.date)).reduce((a, b) => a + Math.floor(b.volumeShares / 1000), 0);
      weekShare = volLots > 0 ? weekNetFt * 100.0 / volLots : null;
    }
    const prevClose = upto.length >= 2 ? upto[upto.length - 2].close : 0.0;
    const limit = global.PaperEngine.limitUpPrice(prevClose);
    const basisLimitUp = limit > 0 && stats.basisClose >= limit - 1e-6;
    const rrRatio = (advice && advice.confirmedVolumeBreakout && advice.breakoutRiskRewardRatio != null)
      ? advice.breakoutRiskRewardRatio : (advice ? advice.riskRewardRatio : null);
    return {
      code, name, ex, sector, isTech,
      basisClose: stats.basisClose, weeklyChangePct: stats.weeklyChangePct,
      weekVolChangePct: stats.weekVolChangePct, weeklyAboveMa5: stats.weeklyAboveMa5,
      scoreTotal: score.total, trendPts,
      verdictPattern: verdict.pattern, ratingLevel: verdict.ratingLevel, rating: verdict.rating,
      volumePhrase: verdict.volumePhrase,
      ma10DistPct: (ind.ma10 != null && ind.ma10 > 0) ? (stats.basisClose / ind.ma10 - 1.0) * 100.0 : null,
      adviceCategory: advice ? advice.category : '',
      rrGatePassed: !!(advice && advice.riskRewardGatePassed),
      rrRatio,
      stopPrice: advice ? advice.stopPrice : null,
      stopLabel: advice ? advice.stopLabel : null,
      ma10Price: (ind.ma10 != null && ind.ma10 > 0) ? ind.ma10 : null,
      targetPrice: advice ? (advice.targetPrice ?? advice.riskRewardTargetPrice) : null,
      targetKind: advice ? (advice.targetKind ?? advice.riskRewardTargetKind) : null,
      breakoutTargetPrice: advice ? advice.breakoutTargetPrice : null,
      entryPrice2To1: advice ? advice.entryPrice2To1 : null,
      confirmedBreakout: !!(advice && advice.confirmedVolumeBreakout),
      chipsTier: assessment ? assessment.tier : '',
      chipsPhrase: assessment ? assessment.phrase : '',
      weekNetFtLots: weekNetFt, weekSharePct: weekShare,
      foreignBuyStreak: assessment && assessment.foreign ? assessment.foreign.buyStreak : 0,
      trustBuyStreak: assessment && assessment.trust ? assessment.trust.buyStreak : 0,
      holderDPp: holder ? holder.dPp : null,
      holderDLots: holder ? holder.dLots : null,
      basisLimitUp, basisDate: stats.basisDate
    };
  }

  function linePoints(input) {
    const base = clamp(input.trendPts, 0.0, 40.0) / 40.0 * 32.0;
    const stateBonus = input.verdictPattern === '強勢啟動' ? 4.0
      : input.verdictPattern === '站回轉強（卡位）' ? 3.0
      : input.verdictPattern === '強勢續抱區' ? 2.0 : 0.0;
    const weeklyBonus = input.weeklyAboveMa5 ? 4.0 : 0.0;
    return Math.min(40.0, base + stateBonus + weeklyBonus);
  }

  function chipsPoints(input) {
    const share = input.weekSharePct ?? 0.0;
    const base = share >= 15.0 ? 20.0 : share >= 8.0 ? 17.0 : share >= 4.0 ? 14.0 : share >= 1.5 ? 11.0 : share >= 0.0 ? 8.0 : 0.0;
    const tierBonus = input.chipsTier === 'STRONG' ? 5.0 : input.chipsTier === 'BUY' ? 3.0 : input.chipsTier === 'IN' ? 2.0 : 0.0;
    return Math.min(25.0, base + tierBonus);
  }

  function holderPoints(input) {
    const d = input.holderDPp;
    if (d == null) return 7.0;
    if (d >= 1.0) return 15.0;
    if (d >= 0.5) return 13.0;
    if (d >= 0.2) return 11.0;
    if (d >= 0.05) return 9.0;
    if (d >= 0.0) return 7.5;
    if (d >= -0.2) return 6.0;
    if (d >= -0.5) return 4.0;
    return 2.0;
  }

  function volumePoints(input) {
    const chg = input.weekVolChangePct;
    const base = chg == null ? 4.0 : chg >= 50.0 ? 12.0 : chg >= 25.0 ? 10.0 : chg >= 10.0 ? 8.0 : chg >= 0.0 ? 6.0 : chg >= -15.0 ? 4.0 : 2.0;
    let bonus = input.volumePhrase === '爆量上攻' ? 8.0
      : input.volumePhrase === '價漲量增' ? 6.0
      : input.volumePhrase === '量能平穩' ? 3.0
      : (input.volumePhrase === '量縮整理' || input.volumePhrase === '量縮止跌觀察') ? 2.0
      : input.volumePhrase === '量能資料不足' ? 2.0 : 0.0;
    if (input.verdictPattern === '強勢啟動') bonus = Math.max(bonus, 6.0);
    return Math.min(20.0, base + bonus);
  }

  function rejectReasons(input) {
    const out = [];
    if (!input.isTech) out.push('非科技股');
    if (!ELIGIBLE_PATTERNS.includes(input.verdictPattern)) out.push('線型未達強勢（' + input.verdictPattern + '）');
    if (input.ratingLevel < 1) out.push('評比未達中性偏好');
    if (input.scoreTotal < MIN_SCORE) out.push('評分未達55');
    if (!input.rrGatePassed || input.rrRatio == null || input.rrRatio < global.RiskReward.MIN_RATIO - 1e-9) out.push('風險報酬比未達2:1');
    const d10 = input.ma10DistPct;
    if (d10 == null || d10 > MAX_MA10_DIST_PCT) out.push('距十日線乖離過大');
    if (input.basisLimitUp) out.push('當日漲停鎖住');
    const net = input.weekNetFtLots;
    if (net == null) out.push('法人週資料不足');
    else if (net < 0) out.push('法人本週賣超');
    if (input.chipsTier === 'SELL' || input.chipsTier === 'SELL_BOTH') out.push('法人賣壓');
    return out;
  }

  function reasonBullets(input) {
    const scored = [];
    const chipsText = (input.chipsTier === 'STRONG' && input.chipsPhrase) ? input.chipsPhrase
      : input.trustBuyStreak >= 3 ? '投信連買' + input.trustBuyStreak + '天'
      : input.foreignBuyStreak >= 3 ? '外資連買' + input.foreignBuyStreak + '天' : '';
    const shareText = (input.weekSharePct != null && input.weekSharePct >= 1.5) ? '本週法人買超占量 ' + fmt1(input.weekSharePct) + '%' : '';
    const chipsBullet = [chipsText, shareText].filter(s => s).join('・');
    if (chipsBullet) scored.push([chipsPoints(input) / 25.0, chipsBullet]);
    const d = input.holderDPp;
    if (d != null && d >= 0.05) {
      const lots = input.holderDLots != null ? '（大戶 ' + signedLots(input.holderDLots) + '）' : '';
      scored.push([holderPoints(input) / 15.0, '大戶比率 +' + fmt2(d) + ' 個百分點' + lots]);
    }
    const volParts = [];
    if (input.weekVolChangePct != null && input.weekVolChangePct >= 10.0) volParts.push('週量增 ' + fmt1(input.weekVolChangePct) + '%');
    if (input.volumePhrase === '爆量上攻' || input.volumePhrase === '價漲量增') volParts.push(input.volumePhrase);
    if (volParts.length) scored.push([volumePoints(input) / 20.0, volParts.join('・')]);
    const lineText = input.verdictPattern === '強勢啟動' ? '帶量突破前高，強勢啟動'
      : input.verdictPattern === '站回轉強（卡位）' ? '站回十日線轉強（卡位）'
      : input.verdictPattern === '強勢續抱區' ? '十日線之上強勢續抱' : '';
    const weeklyText = input.weeklyAboveMa5 ? '週K站上週MA5' : '';
    const lineBullet = [lineText, weeklyText].filter(s => s).join('・');
    if (lineBullet) scored.push([linePoints(input) / 40.0, lineBullet]);
    return scored.sort((a, b) => b[0] - a[0]).slice(0, 3).map(x => x[1]);
  }

  function evaluate(input) {
    const rejects = rejectReasons(input);
    const line = linePoints(input), chips = chipsPoints(input), holder = holderPoints(input), volume = volumePoints(input);
    return { eligible: rejects.length === 0, rejectReasons: rejects, linePts: line, chipsPts: chips,
      holderPts: holder, volumePts: volume, composite: line + chips + holder + volume, reasons: reasonBullets(input) };
  }

  function tradePlan(input) {
    const close = input.basisClose;
    let entry = '進場建議（虛擬）：';
    entry += input.confirmedBreakout ? '帶量突破確認，' + fmtPrice(close) + ' 附近可留意買進'
      : input.adviceCategory === 'BUY' ? fmtPrice(close) + ' 附近可留意買進'
      : fmtPrice(close) + ' 附近可留意卡位';
    if (input.entryPrice2To1 != null && input.entryPrice2To1 < close) entry += '；回檔至 ' + fmtPrice(input.entryPrice2To1) + ' 以下風險報酬比更佳';
    const stopLabelText = input.stopLabel === '月線-3%' ? '月線-3%（卡位失敗線）' : '十日線';
    const hardStop = close * (1.0 - HARD_STOP_PCT / 100.0);
    const stop = '止損出場：收盤跌破' + stopLabelText + ' ' + fmtPrice(input.stopPrice) + ' 出場（老王一條線）；硬止損參考 −' + fmt1(HARD_STOP_PCT) + '%（約 ' + fmtPrice(hardStop) + '）';
    const t1 = input.targetPrice, t2 = input.breakoutTargetPrice;
    let target = '停利出場：';
    if (input.confirmedBreakout && t2 != null) target += '突破目標 ' + fmtPrice(t2) + '；沿十日線抱，漲不動/破線再走';
    else if (t1 != null) {
      target += '第一停利 ' + fmtPrice(t1);
      if (input.targetKind && input.targetKind !== '+15%') target += '（' + input.targetKind + '）';
      target += (t2 != null && t2 > t1) ? '；帶量突破續抱，第二目標 ' + fmtPrice(t2) : '；帶量突破續抱';
      target += '；沿十日線抱，漲不動/破線再走';
    } else target += '沿十日線抱，漲不動/破線再走';
    target += '；漲多量縮背離（距十日線 +18% 以上）獲利了結';
    const rr = '風險報酬比：約 ' + (input.rrRatio != null ? global.RiskReward.format(input.rrRatio) : '--') + '（報酬是二、風險是一，已達 2:1 門檻）';
    return { entryLine: entry, stopLine: stop, targetLine: target, rrLine: rr };
  }

  function rank(inputs, fridayIso, basisDate, computedMs, universeCount, holderLatestWeekIso, holderPrevWeekIso) {
    const evaluated = inputs.map(i => [i, evaluate(i)]);
    const eligible = evaluated.filter(x => x[1].eligible)
      .sort((a, b) => (b[1].composite - a[1].composite) || (b[0].scoreTotal - a[0].scoreTotal) || (a[0].code < b[0].code ? -1 : 1));
    const picks = eligible.slice(0, MAX_PICKS).map((pair, i) => {
      const input = pair[0], ev = pair[1];
      const plan = tradePlan(input);
      return { rank: i + 1, code: input.code, name: input.name, ex: input.ex, sector: input.sector,
        basisClose: input.basisClose, weeklyChangePct: input.weeklyChangePct,
        composite: ev.composite, linePts: ev.linePts, chipsPts: ev.chipsPts, holderPts: ev.holderPts,
        volumePts: ev.volumePts, holderMissing: input.holderDPp == null,
        verdictPattern: input.verdictPattern, rating: input.rating, scoreTotal: input.scoreTotal,
        reasons: ev.reasons, entryLine: plan.entryLine, stopLine: plan.stopLine,
        targetLine: plan.targetLine, rrLine: plan.rrLine, rrRatio: input.rrRatio,
        stopPrice: input.stopPrice, targetPrice: input.targetPrice,
        breakoutTargetPrice: input.breakoutTargetPrice, entryPrice2To1: input.entryPrice2To1 };
    });
    const note = (basisDate && basisDate < fridayIso) ? mmDd(fridayIso) + ' 無交易資料，以 ' + mmDd(basisDate) + ' 資料計算' : '';
    return { weekMonIso: mondayOf(fridayIso), weekFriIso: fridayIso, basisDate, computedMs,
      universeCount, techCount: inputs.filter(i => i.isTech).length, eligibleCount: eligible.length,
      picks, note, holderLatestWeekIso: holderLatestWeekIso || '', holderPrevWeekIso: holderPrevWeekIso || '' };
  }

  function archiveDateOf(r) { return r.basisDate || r.weekFriIso; }
  function holderLabel(r) {
    if (!r.holderLatestWeekIso) return '大戶資料不足';
    if (!r.holderPrevWeekIso) return '大戶資料週 ' + mmDd(r.holderLatestWeekIso);
    return '大戶資料週 ' + mmDd(r.holderPrevWeekIso) + '–' + mmDd(r.holderLatestWeekIso);
  }
  function weekLabel(r) {
    const computedIso = global.TaipeiTime.taipeiDateIso(Math.floor(r.computedMs / 1000));
    return '資料截至 ' + mmDd(archiveDateOf(r)) + '・' + holderLabel(r) + '・' + mmDd(computedIso) + ' 計算';
  }

  function followThrough(entryClose, stopPrice, target1, target2, barsAfter) {
    const sorted = barsAfter.slice().sort((a, b) => a.date < b.date ? -1 : 1);
    if (!sorted.length || entryClose <= 0) return { status: '—', triggerDate: null, lastClose: null, pctVsEntry: null, hasData: false };
    let status = '續抱中', trigger = null;
    for (const b of sorted) {
      if (target2 != null && b.close >= target2) { status = '已達第二目標'; trigger = b.date; }
      else if (target1 != null && b.close >= target1) { status = '已達第一停利'; trigger = b.date; }
      else if (stopPrice != null && b.close < stopPrice) { status = '已跌破止損'; trigger = b.date; }
      if (trigger != null) break;
    }
    const lastClose = sorted[sorted.length - 1].close;
    return { status, triggerDate: trigger, lastClose, pctVsEntry: (lastClose / entryClose - 1.0) * 100.0, hasData: true };
  }

  function followLine(pick, ft) {
    if (!ft.hasData) return '後續：—（次一交易日起追蹤）';
    const pct = ft.pctVsEntry != null ? ((ft.pctVsEntry > 0 ? '+' : '') + ft.pctVsEntry.toFixed(2) + '%') : '--';
    const trig = ft.triggerDate ? '（' + mmDd(ft.triggerDate) + '）' : '';
    return '後續（虛擬追蹤）：' + fmtPrice(ft.lastClose) + '（' + pct + '）・' + ft.status + trig;
  }

  const ARCHIVE_KEEP_DAYS = 90;
  function archiveMerge(existing, r) {
    const byDate = new Map();
    for (const e of existing) byDate.set(archiveDateOf(e), e);
    byDate.set(archiveDateOf(r), r);
    const sorted = [...byDate.values()].sort((a, b) => archiveDateOf(a) < archiveDateOf(b) ? 1 : -1);
    if (!sorted.length) return sorted;
    const cutoff = addDays(archiveDateOf(sorted[0]), -ARCHIVE_KEEP_DAYS);
    return sorted.filter(e => archiveDateOf(e) >= cutoff);
  }
  function archiveDates(archive) {
    return [...new Set(archive.map(archiveDateOf))].sort().reverse();
  }
  function neighborDate(dates, current, dir) {
    const sorted = dates.slice().sort().reverse();
    const idx = sorted.indexOf(current);
    if (idx < 0) return null;
    const target = dir < 0 ? idx + 1 : idx - 1;
    return sorted[target] ?? null;
  }

  global.WeeklyPicksEngine = { MAX_PICKS, latestBasisDay, weeklyStats, inputOf, evaluate, rank,
    followThrough, followLine, archiveMerge, archiveDates, neighborDate, archiveDateOf,
    holderLabel, weekLabel, mondayOf, mmDd, pts, DISCIPLINE_LINE, DISCLAIMER };
})(window);

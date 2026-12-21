// Faithful JS port of PatternVerdict.kt (老王一條線 verdict + PriceAdvice + RiskReward).
(function (global) {
  'use strict';
  const fmtPrice = v => v == null ? '--' : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmt1 = v => v == null ? '--' : v.toFixed(1);
  const fmt2 = v => v.toFixed(2);
  const signed = v => (v >= 0 ? '+' : '') + v.toFixed(1);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // TWSE/TPEx minimum price increments (APK v1.5.6.42 audit J2):
  // stop/target/entry floored to a tradable tick; R:R uses floored levels.
  const TickSize = {
    tickOf(price) {
      if (price < 10.0) return 0.01;
      if (price < 50.0) return 0.05;
      if (price < 100.0) return 0.1;
      if (price < 500.0) return 0.5;
      if (price < 1000.0) return 1.0;
      return 5.0;
    },
    floor(price) {
      if (price == null || price <= 0) return price;
      const tick = TickSize.tickOf(price);
      const units = Math.floor(price / tick + 1e-9);
      return Math.round(units * tick * 100.0) / 100.0;
    }
  };

  const RiskReward = {
    MIN_RATIO: 2.0,
    ratio(price, stop, target) {
      if (stop == null || target == null || price <= 0 || stop <= 0) return null;
      if (stop >= price || target <= price) return null;
      return (target - price) / (price - stop);
    },
    entryFor2To1(stop, target) {
      if (stop == null || target == null || stop <= 0 || target <= stop) return null;
      return (target + 2.0 * stop) / 3.0;
    },
    measuredMoveTarget(priorHigh, priorLow) {
      if (priorHigh == null || priorLow == null || priorHigh <= 0 || priorLow <= 0) return null;
      if (priorLow >= priorHigh) return null;
      return Math.min(priorHigh + (priorHigh - priorLow), priorHigh * 1.25);
    },
    passes(ratio) { return ratio != null && ratio >= 2.0 - 1e-9; },
    isLow(ratio) { return ratio != null && ratio < 2.0 - 1e-9; },
    adviceRatio(advice) { return advice && advice.riskRewardRatio != null ? advice.riskRewardRatio : null; },
    lowAdviceRatio(advice) { const r = RiskReward.adviceRatio(advice); return RiskReward.isLow(r) ? r : null; },
    format(ratio) { return ratio.toFixed(1) + ':1'; }
  };

  const MIN_BARS = 25;
  function ratingOf(level) {
    return { 2: '好', 1: '中性偏好', '-1': '中性偏空', '-2': '壞' }[level] || '中性';
  }

  function stateNote(pattern, ma10, ma20, dist10, breakoutWeakVol) {
    switch (pattern) {
      case '強勢啟動': return '帶量突破或跳空三陽，領頭羊型態：強勢股啟動看領頭的，不看落後的。十日線（' + fmtPrice(ma10) + '）之上強勢區，破線再走。';
      case '強勢續抱區': return '股價在十日線之上、十日線上揚：強勢延續，不用有賺就跑，漲不動（破十日線）再走。回測十日線不破都是續看。' + (breakoutWeakVol ? '今天突破前高但量縮，突破先打折，等量能補上確認。' : '');
      case '強勢漲多': return '還在十日線之上，但乖離 ' + fmt1(dist10) + '% 太大：強勢沒變，位置太高，等回測十日線再評估，不追高。';
      case '站回轉強（卡位）': return '跌破十日線一段時間後站回來，月線附近轉強：這是卡位的位置，守住十日線續看，跌回去就先退。';
      case '短線休息': return '五日線破了，但十日線（' + fmtPrice(ma10) + '）還守著：短線休息，先別慌，十日線破了才算轉弱。';
      case '強勢整理': return '十日線還在月線之上但走平：強勢整理中，守住十日線等它再轉上。';
      case '轉強觀察': return '股價站上十日線，但十日線還在月線（' + fmtPrice(ma20) + '）下方：轉強的初期，等十日線轉上穿月線比較穩。';
      case '破線轉弱': return '股價跌破十日線：強勢結束的訊號，先退場觀察，等站回十日線再說。月線（' + fmtPrice(ma20) + '）還在下方當支撐。';
      case '空方破線': return '十日線和月線都破：空方區，不要逆勢接刀，等站回十日線止穩再評估。';
      case '均線糾結': return '十日線和月線靠得很近又走平：多空沒分出方向，等帶量表態再跟。';
      default: return '先看十日線守不守得住。';
    }
  }

  function analyze(bars, ind, scoreObj, chips, chipsPending, isIndex) {
    const ma10 = ind.ma10, ma20 = ind.ma20;
    if (bars.length < MIN_BARS || ma10 == null || ma20 == null || ma10 <= 0 || ma20 <= 0) {
      return { pattern: '資料不足', rating: '中性', ratingLevel: 0,
        lineOpportunity: '觀察：資料不足，先看價格就好',
        chipsPhrase: isIndex ? null : '籌碼資料不足', volumePhrase: '量能資料不足',
        sections: [{ title: '線型', basis: '日K僅 ' + bars.length + ' 根，十日線/月線尚未形成',
          notes: [{ name: '資料不足', detail: '日K只有 ' + bars.length + ' 根，十日線和月線還算不出來，線型先不評比。' }] }],
        combineLine: '綜合：資料不足，先不評比', sufficient: false,
        baseRatingLevel: 0, chipsAdj: 0, volumeAdj: 0, volRatio: null, ma10, priceAdvice: null };
    }
    const n = bars.length;
    const price = bars[n - 1].close;
    const ma5 = ind.ma5, ma60 = ind.ma60;
    const closes = bars.map(b => b.close);
    const ma10s = global.Indicators.sma(closes, 10);
    const ma20s = global.Indicators.sma(closes, 20);
    const ma10Ago3 = n >= 4 ? ma10s[n - 4] : null;
    const ma10Rising = ma10Ago3 != null && ma10 > ma10Ago3;
    const ma10Flat = ma10Ago3 != null && Math.abs(ma10 - ma10Ago3) / ma10 <= 0.003;
    const dist5 = (ma5 != null && ma5 > 0) ? (price / ma5 - 1.0) * 100.0 : null;
    const dist10 = (price / ma10 - 1.0) * 100.0;
    const dist20 = (price / ma20 - 1.0) * 100.0;
    const dist60 = (ma60 != null && ma60 > 0) ? (price / ma60 - 1.0) * 100.0 : null;
    const aboveMA10 = price >= ma10;
    const aboveMA5 = ma5 == null || price >= ma5;
    const aboveMA20 = price >= ma20;
    const prior = bars.slice(0, -1).slice(-20);
    const priorHigh20 = prior.length ? Math.max(...prior.map(b => b.high)) : null;
    const priorLow20 = prior.length ? Math.min(...prior.map(b => b.low)) : null;
    const breakout = priorHigh20 != null && price > priorHigh20;
    const breakdown = priorLow20 != null && price < priorLow20;
    const vols = bars.map(b => b.volumeShares);
    const prior20Vols = vols.slice(0, -1).slice(-20);
    const avg20Prior = prior20Vols.length ? prior20Vols.reduce((a, b) => a + b, 0) / prior20Vols.length : 0;
    const volRatio = avg20Prior > 0 ? vols[vols.length - 1] / avg20Prior : null;
    const avg5 = vols.slice(-5).reduce((a, b) => a + b, 0) / Math.min(5, vols.length);
    const avg20Incl = vols.slice(-20).reduce((a, b) => a + b, 0) / Math.min(20, vols.length);
    const volTrend = avg20Incl > 0 ? avg5 / avg20Incl : null;
    const dir3 = n >= 4 ? (price / closes[n - 4] - 1.0) * 100.0 : 0.0;
    // 價漲/價跌 = today's direction (close vs previous close);
    // dir3 above stays display-only (3日漲跌 in the basis line).
    const dayChg = n >= 2 && closes[n - 2] > 0 ? (price / closes[n - 2] - 1.0) * 100.0 : null;
    const up3 = dayChg != null && dayChg > 0.3, down3 = dayChg != null && dayChg < -0.3;
    const nearLow = priorLow20 != null && priorLow20 > 0 && price <= priorLow20 * 1.05;
    const downDay = n >= 2 && price < closes[n - 2];
    const gapUp = n >= 2 && bars[n - 1].low > bars[n - 2].high;
    let threeYang = n >= 4;
    if (threeYang) for (let i = n - 3; i < n; i++) {
      if (!(bars[i].close > bars[i - 1].close && bars[i].close > bars[i].open)) { threeYang = false; break; }
    }
    let reclaimedMA10 = false, crossedMA20Up = false;
    for (let i = Math.max(1, n - 3); i < n; i++) {
      const m0 = ma10s[i - 1], m1 = ma10s[i];
      if (m0 != null && m1 != null && bars[i - 1].close < m0 && bars[i].close >= m1) reclaimedMA10 = true;
      const w0 = ma20s[i - 1], w1 = ma20s[i];
      if (w0 != null && w1 != null && bars[i - 1].close < w0 && bars[i].close >= w1) crossedMA20Up = true;
    }
    let belowRunBefore = 0;
    if (aboveMA10) {
      let i = n - 1;
      while (i >= 0 && ma10s[i] != null && bars[i].close >= ma10s[i]) i--;
      while (i >= 0 && ma10s[i] != null && bars[i].close < ma10s[i]) { belowRunBefore++; i--; }
    }
    const tangled = Math.abs(ma10 - ma20) / ma20 <= 0.02 && ma10Flat;
    const extended = dist10 > 12.0 || (ind.rsi14 != null && ind.rsi14 > 75.0);
    const strongLaunch = aboveMA10 && ((breakout && volRatio != null && volRatio >= 1.5) || (gapUp && threeYang));
    const breakoutWeakVol = aboveMA10 && breakout && !strongLaunch;
    const reclaim = aboveMA10 && reclaimedMA10 && belowRunBefore >= 5 && (dist20 >= -3.0 && dist20 <= 4.0 || crossedMA20Up);

    let state;
    if (strongLaunch) state = { pattern: '強勢啟動', base: 2, opportunity: '帶量突破，領頭羊型態；十日線（約 ' + fmtPrice(ma10) + '）之上強勢區' };
    else if (reclaim) state = { pattern: '站回轉強（卡位）', base: 1, opportunity: '站回十日線，轉強卡位；守住十日線（約 ' + fmtPrice(ma10) + '）續看' };
    else if (aboveMA10 && ma10 > ma20 && extended) state = { pattern: '強勢漲多', base: 1, opportunity: '漲多乖離大，等回測十日線（約 ' + fmtPrice(ma10) + '）再評估' };
    else if (aboveMA10 && ma10 > ma20 && ma10Rising) state = { pattern: '強勢續抱區', base: 2, opportunity: breakoutWeakVol ? '突破量縮，待量能確認；回測十日線（約 ' + fmtPrice(ma10) + '）不破續看' : '十日線之上，漲不動再走；回測十日線（約 ' + fmtPrice(ma10) + '）不破續看' };
    else if (!aboveMA5 && aboveMA10) state = { pattern: '短線休息', base: 0, opportunity: '五日線破了先別慌，十日線（約 ' + fmtPrice(ma10) + '）還守著' };
    else if (aboveMA10 && ma10 > ma20) state = { pattern: '強勢整理', base: 1, opportunity: '十日線走平，守住十日線（約 ' + fmtPrice(ma10) + '）等再轉上' };
    else if (aboveMA10 && tangled) state = { pattern: '均線糾結', base: 0, opportunity: '均線糾結，等帶量表態方向' };
    else if (aboveMA10) state = { pattern: '轉強觀察', base: 0, opportunity: '站上十日線，十日線還在月線下；等十日線轉上（月線約 ' + fmtPrice(ma20) + '）' };
    else if (!aboveMA10 && aboveMA20) state = { pattern: '破線轉弱', base: -1, opportunity: '破十日線了，等站回十日線（約 ' + fmtPrice(ma10) + '）再說' };
    else if (!aboveMA10 && !aboveMA20) state = { pattern: '空方破線', base: -2, opportunity: '十日線、月線都破，空方區；等站回十日線止穩' };
    else state = { pattern: '均線糾結', base: 0, opportunity: '均線糾結，等帶量表態方向' };

    const strongState = ['強勢啟動', '強勢續抱區', '強勢漲多', '站回轉強（卡位）', '強勢整理'].includes(state.pattern);
    const brokenState = ['破線轉弱', '空方破線'].includes(state.pattern);

    let volState;
    if (volRatio == null) volState = '量能資料不足';
    else if (volRatio >= 2.5 && downDay) volState = '爆量下殺';
    else if (volRatio >= 2.5) volState = '爆量上攻';
    else if (volRatio < 0.5) volState = '量能窒息';
    else if (up3 && volRatio >= 1.2) volState = '價漲量增';
    else if (up3 && volRatio < 0.8) volState = '量價背離';
    else if (down3 && volRatio >= 1.2) volState = '價跌量增';
    else if (down3 && volRatio < 0.8 && nearLow) volState = '量縮止跌觀察';
    else if (down3 && volRatio < 0.8) volState = '量縮整理';
    else volState = '量能平穩';
    let volumeAdj = 0;
    if (volState === '量價背離' && strongState) volumeAdj = -1;
    if (volState === '價跌量增' && (brokenState || state.pattern === '短線休息')) volumeAdj = -1;
    if (volState === '量縮止跌觀察' && state.pattern === '空方破線') volumeAdj = 1;

    let chipsAssessment = null;
    if (!isIndex && chips != null) {
      const volLotsByDate = {};
      for (const b of bars) volLotsByDate[b.date] = Math.floor(b.volumeShares / 1000);
      chipsAssessment = global.ChipsVerdict.assess(chips, volLotsByDate);
    }
    let chipsAdj = 0;
    let chipsPhrase = isIndex ? null
      : chipsAssessment != null ? chipsAssessment.phrase
      : chipsPending ? '籌碼載入中' : '籌碼資料不足';
    if (chipsAssessment != null) {
      if (chipsAssessment.tier === 'STRONG' && state.pattern === '站回轉強（卡位）') chipsAdj = 1;
      if ((chipsAssessment.tier === 'SELL' || chipsAssessment.tier === 'SELL_BOTH') && brokenState) chipsAdj = -1;
      const buyTier = ['STRONG', 'BUY', 'IN'].includes(chipsAssessment.tier);
      if (!aboveMA10 && buyTier) chipsPhrase = chipsAssessment.phrase + '（法人低接中）';
    }

    let final = state.base + clamp(chipsAdj + volumeAdj, -1, 1);
    const fullConfirm = chipsAssessment && chipsAssessment.tier === 'STRONG' && volState === '價漲量增' && state.base >= 1;
    if (fullConfirm) final = Math.max(final, 2);
    if (volState === '爆量下殺') final = -2;
    if (volState === '量能窒息') final = Math.min(final, 0);
    final = clamp(final, -2, 2);
    const rating = ratingOf(final);

    const chipsDesc = isIndex ? '籌碼不適用'
      : chipsAssessment == null ? (chipsPending ? '籌碼載入中' : '籌碼資料不足')
      : chipsAdj > 0 ? '籌碼' + chipsAssessment.phrase + '（+1）'
      : chipsAdj < 0 ? '籌碼' + chipsAssessment.phrase + '（-1）'
      : '籌碼' + chipsAssessment.phrase;
    const volDesc = volState === '爆量下殺' ? '量能爆量下殺（強制壞）'
      : (volState === '量能窒息' && final < state.base) ? '量能量能窒息（封頂中性）'
      : volumeAdj > 0 ? '量能' + volState + '（+1）'
      : volumeAdj < 0 ? '量能' + volState + '（-1）'
      : fullConfirm ? '量能價漲量增（確認）'
      : '量能' + volState;
    const combineLine = isIndex
      ? '綜合：線型' + ratingOf(state.base) + '＋' + volDesc + ' → 評比 ' + rating
      : '綜合：線型' + ratingOf(state.base) + '＋' + chipsDesc + '＋' + volDesc + ' → 評比 ' + rating;

    let lineBasis = '';
    if (dist5 != null) lineBasis += '距五日線 ' + signed(dist5) + '%・';
    lineBasis += '距十日線 ' + signed(dist10) + '%・距月線 ' + signed(dist20) + '%';
    if (dist60 != null) lineBasis += '・距季線 ' + signed(dist60) + '%';
    lineBasis += '・十日線' + (ma10Rising ? '上揚' : ma10Flat ? '走平' : '下彎');
    lineBasis += '・評分 ' + scoreObj.total;
    lineBasis += '・MACD ' + (ind.macdCross === '黃金交叉' ? '黃金交叉' : ind.macdCross === '死亡交叉' ? '死亡交叉' : ind.macdHist == null ? '--' : ind.macdHist > 0 ? '柱在上方' : ind.macdHist < 0 ? '柱在下方' : '持平');
    lineBasis += '・KD ' + (ind.kdCross === '黃金交叉' ? '黃金交叉' : ind.kdCross === '死亡交叉' ? '死亡交叉' : ind.k == null ? '--' : 'K' + fmt1(ind.k));

    const lineNotes = [];
    lineNotes.push({ name: '一條線判讀（十日線）', detail: '強勢股看十日線：股價在十日線（' + fmtPrice(ma10) + '）之上是強勢區，漲不動（破線）再走；五日線是短線休息線，破五日線先看十日線守不守得住；十日線破了就是轉弱。月線（' + fmtPrice(ma20) + '）太遠，只當波段支撐。' });
    lineNotes.push({ name: state.pattern, detail: stateNote(state.pattern, ma10, ma20, dist10, breakoutWeakVol) });
    if (breakout) lineNotes.push({ name: '突破前高', detail: '收盤 ' + fmtPrice(price) + ' 突破近 20 日高點 ' + fmtPrice(priorHigh20) + ((volRatio != null && volRatio >= 1.5) ? '，而且量比 ' + fmt2(volRatio) + ' 是帶量突破。' : '，但量比 ' + (volRatio != null ? fmt2(volRatio) : '--') + ' 不足 1.5，突破要等量能確認。') });
    if (breakdown) lineNotes.push({ name: '跌破前低', detail: '收盤 ' + fmtPrice(price) + ' 跌破近 20 日低點 ' + fmtPrice(priorLow20) + '，下方支撐失守。' });
    if (gapUp) lineNotes.push({ name: '跳空缺口', detail: '今天低點 ' + fmtPrice(bars[n - 1].low) + ' 高於昨天高點 ' + fmtPrice(bars[n - 2].high) + '，跳空向上，買盤積極；缺口回補前偏強。' });
    if (threeYang) lineNotes.push({ name: '三陽開泰', detail: '連續三天收紅且收盤一天比一天高，短線買盤連續表態。' });
    if (ma60 != null && ma20 < ma60 && aboveMA20) lineNotes.push({ name: '季線壓力', detail: '股價已站上月線，但季線（' + fmtPrice(ma60) + '）還在上方，是波段壓力；十日線先守住，季線慢慢消化。' });
    if (extended && aboveMA10) lineNotes.push({ name: '乖離過大', detail: '股價高出十日線 ' + fmt1(dist10) + '%' + (ind.rsi14 != null ? '、RSI ' + fmt1(ind.rsi14) : '') + '，短線漲多，等回測十日線比較不追高。' });

    let volBasis = '量比 ' + (volRatio != null ? fmt2(volRatio) : '--') + '（今日量/前20日均量）';
    if (volTrend != null) volBasis += '・量能趨勢 ' + fmt2(volTrend) + '（5日均/20日均，' + (volTrend >= 1.2 ? '增溫' : volTrend <= 0.8 ? '萎縮' : '平穩') + '）';
    volBasis += '・3日漲跌 ' + signed(dir3) + '%';
    const volNotes = [{ name: volState, detail: {
      '價漲量增': '股價漲、成交量也放大，買盤跟得上，漲勢比較健康。',
      '量價背離': '股價漲但量縮（價漲量縮）：漲勢沒有量能支撐，追高要小心，先降一級看。',
      '價跌量增': '股價跌、成交量放大：賣壓在出貨，破線又帶量，弱勢確認。',
      '量縮整理': '股價跌但量縮：賣壓在減少，先整理，不急著看空。',
      '量縮止跌觀察': '股價跌到近 20 日低點附近且量縮：賣的人變少了，有止跌跡象，先觀察站回十日線。',
      '爆量上攻': '量比 2.5 倍以上且收漲：爆量上攻，買盤搶進；高檔爆量也要留意過熱。',
      '爆量下殺': '量比 2.5 倍以上且收跌：爆量下殺，賣壓失控，評比直接列壞。',
      '量能窒息': '量比不到 0.5：沒人參與，突破也不可靠，評比最高只給中性。',
      '量能資料不足': '成交量資料不足，量能先不判讀。'
    }[volState] || '量能平穩，價格和量能沒有明顯背離。' }];

    const sections = [{ title: '線型', basis: lineBasis, notes: lineNotes }];
    if (!isIndex) {
      if (chipsAssessment != null) sections.push({ title: '籌碼', basis: chipsAssessment.basis, notes: chipsAssessment.notes });
      else sections.push({ title: '籌碼', basis: chipsPending ? '法人資料載入中' : '籌碼資料不足',
        notes: [{ name: '籌碼', detail: chipsPending ? '三大法人資料載入中，載入後會自動更新評比。' : '三大法人資料抓不到，籌碼先不評比，不用猜的。' }] });
    }
    sections.push({ title: '量能', basis: volBasis, notes: volNotes });

    const advice = priceAdvice(state.pattern, final, rating, price, ma10, ma20, ma60, dist10, ind.rsi14,
      priorHigh20, priorLow20, breakout, volRatio, volState,
      chipsAssessment ? chipsAssessment.tier : null, chipsPhrase, scoreObj.total, isIndex);
    sections.push({ title: '價位建議（虛擬）', basis: advice.basis, notes: advice.notes });

    return { pattern: state.pattern, rating, ratingLevel: final, lineOpportunity: state.opportunity,
      chipsPhrase, volumePhrase: volState, sections, combineLine, sufficient: true,
      baseRatingLevel: state.base, chipsAdj, volumeAdj, volRatio, ma10, priceAdvice: advice };
  }

  function priceAdvice(pattern, ratingLevel, rating, price, ma10, ma20, ma60, dist10, rsi, priorHigh20, priorLow20, breakout, volRatio, volState, chipsTier, chipsPhrase, scoreTotal, isIndex) {
    const pos = isIndex ? '此點位' : '此價位';
    const distWord = isIndex ? '距目前點位' : '距現價';
    const broken = ['破線轉弱', '空方破線'].includes(pattern);
    const positionState = pattern === '站回轉強（卡位）';
    let stopPrice = ma10, stopLabel = '十日線';
    if (positionState) {
      const ma20Stop = ma20 * 0.97;
      if (ma20Stop > ma10) { stopPrice = ma20Stop; stopLabel = '月線-3%'; }
    }
    // v1.5.6.42 (audit J2): floor to a tradable tick; every downstream
    // distance/ratio uses the floored level.
    if (!isIndex) stopPrice = TickSize.floor(stopPrice);
    const stopDist = price > 0 ? (stopPrice / price - 1.0) * 100.0 : null;
    const downside = stopDist != null ? -stopDist : 0.0;
    let category;
    if (pattern === '強勢啟動' || pattern === '強勢續抱區') category = (ratingLevel >= 2 && dist10 <= 8.0) ? 'BUY' : 'WAIT';
    else if (pattern === '站回轉強（卡位）') category = 'POSITION';
    else if (pattern === '強勢漲多') category = 'NOCHASE';
    else if (broken) category = 'NOBUY';
    else category = 'WAIT';
    if (volState === '爆量下殺') category = 'NOBUY';
    const notes = [];
    let downgradeNote = null, upgradeNote = null;
    if (!broken && category !== 'NOBUY' && downside > 10.0) category = 'NOCHASE';
    const sellPressure = chipsTier === 'SELL' || chipsTier === 'SELL_BOTH';
    if ((category === 'BUY' || category === 'POSITION') && (volState === '量價背離' || sellPressure)) {
      category = 'WAIT';
      downgradeNote = volState === '量價背離' ? '量價背離，先降為觀察' : '法人賣壓，先降為觀察';
    }
    const fullConfirm = chipsTier === 'STRONG' && volState === '價漲量增';
    if (category === 'WAIT' && pattern === '強勢續抱區' && fullConfirm && downside <= 10.0) {
      category = 'BUY';
      upgradeNote = '雙認養＋價漲量增確認';
    }

    const confirmedVolumeBreakout = breakout && volRatio != null && volRatio >= 1.5;
    const stopValid = price > 0 && stopPrice < price;
    const resistanceCands = [];
    if (priorHigh20 != null && priorHigh20 > price) resistanceCands.push([priorHigh20, '前高']);
    if (ma60 != null && ma60 > price) resistanceCands.push([ma60, '季線壓力']);
    const nearResistance = resistanceCands.length ? resistanceCands.reduce((a, b) => b[0] < a[0] ? b : a) : null;
    const nearResistanceDist = nearResistance ? (nearResistance[0] / price - 1.0) * 100.0 : null;
    const priorHighDist = priorHigh20 != null ? (priorHigh20 / price - 1.0) * 100.0 : null;
    const breakoutTargetRaw = RiskReward.measuredMoveTarget(priorHigh20, priorLow20);
    const breakoutTargetPrice = breakoutTargetRaw == null ? null : (isIndex ? breakoutTargetRaw : TickSize.floor(breakoutTargetRaw));
    const breakoutRiskRewardRatio = stopValid ? RiskReward.ratio(price, stopPrice, breakoutTargetPrice) : null;
    let firstTargetPrice, firstTargetKind;
    if (breakout && breakoutTargetPrice != null) { firstTargetPrice = breakoutTargetPrice; firstTargetKind = '突破目標'; }
    else if (nearResistance && nearResistanceDist != null && nearResistanceDist <= 20.0) { firstTargetPrice = nearResistance[0]; firstTargetKind = nearResistance[1]; }
    else { firstTargetPrice = price * 1.15; firstTargetKind = '+15%'; }
    const firstTargetFloored = isIndex ? firstTargetPrice : TickSize.floor(firstTargetPrice);
    const riskRewardRatio = stopValid ? RiskReward.ratio(price, stopPrice, firstTargetFloored) : null;
    const entryRaw = stopValid ? RiskReward.entryFor2To1(stopPrice, firstTargetFloored) : null;
    const entryPrice2To1 = entryRaw == null ? null : (isIndex ? entryRaw : TickSize.floor(entryRaw));
    const breakoutPath = !breakout && priorHigh20 != null && priorHighDist != null &&
      priorHighDist >= 0.0 && priorHighDist <= 3.0 && ['強勢啟動', '站回轉強（卡位）'].includes(pattern) &&
      breakoutTargetPrice != null && breakoutRiskRewardRatio != null;
    const twoStageTarget = !breakout && nearResistance && nearResistance[1] === '前高' &&
      nearResistanceDist != null && nearResistanceDist >= 0.0 && nearResistanceDist <= 3.0 && breakoutTargetPrice != null;
    let riskRewardDowngrade = false, riskRewardGatePassed = false;
    if (category === 'BUY' || category === 'POSITION') {
      riskRewardGatePassed = breakout
        ? (confirmedVolumeBreakout && RiskReward.passes(breakoutRiskRewardRatio))
        : RiskReward.passes(riskRewardRatio);
      if (!riskRewardGatePassed) { category = 'WAIT'; riskRewardDowngrade = true; }
    }

    const rrText = riskRewardRatio != null ? RiskReward.format(riskRewardRatio) : null;
    const entryText = entryPrice2To1 != null
      ? (isIndex ? '等回檔至約 ' + fmtPrice(entryPrice2To1) + ' 以下再評估，風險報酬比才達 2:1'
                 : '等回檔至約 ' + fmtPrice(entryPrice2To1) + ' 以下（十日線附近）卡位，風險報酬比才達 2:1')
      : null;
    const breakoutText = (breakoutPath && priorHigh20 != null && breakoutTargetPrice != null && breakoutRiskRewardRatio != null)
      ? '；若帶量突破 ' + fmtPrice(priorHigh20) + '，目標上移至 ' + fmtPrice(breakoutTargetPrice) + '，風險報酬比約 ' + RiskReward.format(breakoutRiskRewardRatio)
      : '';
    let suggestion;
    if (riskRewardDowngrade && breakout && !confirmedVolumeBreakout) {
      suggestion = pos + '先觀察：突破量縮待帶量確認' +
        (rrText ? '（突破目標風險報酬比約 ' + rrText + '）' : '') +
        (entryText ? '；' + entryText : '') +
        ((breakoutTargetPrice != null && breakoutRiskRewardRatio != null)
          ? '；量能補上確認後，目標 ' + fmtPrice(breakoutTargetPrice) + '，風險報酬比約 ' + RiskReward.format(breakoutRiskRewardRatio) : '');
    } else if (riskRewardDowngrade && breakout) {
      suggestion = pos + '先觀察：距十日線乖離大、風險報酬比不足（約 ' + (rrText || '--') + '）' + (entryText ? '；' + entryText : '');
    } else if (riskRewardDowngrade) {
      suggestion = pos + '先觀察：風險報酬比不足（約 ' + (rrText || '--') + '）' + (entryText ? '；' + entryText : '') + breakoutText;
    } else if (category === 'BUY' && confirmedVolumeBreakout && breakoutTargetPrice != null) {
      suggestion = pos + '可留意買進（虛擬建議，帶量突破）；跌破十日線（約 ' + fmtPrice(ma10) + '）轉弱；突破目標 ' + fmtPrice(breakoutTargetPrice) + (upgradeNote ? '（' + upgradeNote + '）' : '');
    } else if (category === 'BUY') {
      suggestion = pos + '可留意買進（虛擬建議）；跌破十日線（約 ' + fmtPrice(ma10) + '）轉弱' + (upgradeNote ? '（' + upgradeNote + '）' : '');
    } else if (category === 'POSITION') {
      suggestion = pos + '可留意卡位（虛擬建議）；守住十日線（約 ' + fmtPrice(ma10) + '）續看';
    } else if (category === 'NOCHASE') {
      suggestion = pos + '不建議追價，等回測十日線（約 ' + fmtPrice(ma10) + '）';
    } else if (category === 'NOBUY') {
      suggestion = volState === '爆量下殺' ? pos + '不建議買，爆量下殺先避開'
        : pattern === '空方破線' ? pos + '不建議買，空方區等止穩'
        : pos + '不建議買，等站回十日線（約 ' + fmtPrice(ma10) + '）';
    } else {
      suggestion = pos + '先觀察，等十日線轉上再評估' + (downgradeNote ? '（' + downgradeNote + '）' : '');
    }

    let stopLine = null, effStop = null, effStopLabel = null, effStopDist = null;
    if (category !== 'NOBUY' && stopDist != null && stopPrice < price) {
      effStop = stopPrice; effStopLabel = stopLabel; effStopDist = stopDist;
      const prefix = category === 'WAIT' ? '若買進，止損參考：' : '止損參考：';
      const labelText = stopLabel === '月線-3%' ? '月線-3%（卡位失敗線）' : '十日線';
      stopLine = prefix + '收盤跌破' + labelText + ' ' + fmtPrice(stopPrice) + '（' + distWord + ' ' + signed(stopDist) + '%）';
      if (downside > 10.0) stopLine += '；止損距離大，追價風險高';
      else if (downside > 8.0) stopLine += '；止損距離偏大';
    }

    let targetLine = null, targetPrice = null, targetKind = null;
    if (category !== 'NOBUY') {
      const prefix = category === 'WAIT' ? '若買進，停利參考：' : '停利參考：';
      if (breakout) {
        targetKind = '突破續抱';
        targetLine = prefix + '已突破前高，沿十日線續抱，漲不動（破十日線）再走' +
          (breakoutTargetPrice != null ? '；突破目標 ' + fmtPrice(breakoutTargetPrice) + '（' + distWord + ' ' + signed((breakoutTargetPrice / price - 1.0) * 100.0) + '%）' : '');
      } else if (twoStageTarget && priorHigh20 != null && breakoutTargetPrice != null && nearResistanceDist != null) {
        targetPrice = isIndex ? priorHigh20 : TickSize.floor(priorHigh20); targetKind = '前高';
        targetLine = prefix + '第一停利：前高 ' + fmtPrice(targetPrice) + '（' + distWord + ' ' + signed(nearResistanceDist) + '%）；帶量突破續抱，第二目標 ' + fmtPrice(breakoutTargetPrice);
      } else if (nearResistance && nearResistanceDist != null && nearResistanceDist <= 20.0) {
        targetPrice = isIndex ? nearResistance[0] : TickSize.floor(nearResistance[0]); targetKind = nearResistance[1];
        targetLine = prefix + nearResistance[1] + ' ' + fmtPrice(targetPrice) + '（' + distWord + ' ' + signed((targetPrice / price - 1.0) * 100.0) + '%）先看，帶量突破續抱';
      } else if (positionState || category === 'POSITION' || firstTargetKind === '+15%') {
        targetPrice = isIndex ? price * 1.15 : TickSize.floor(price * 1.15); targetKind = '+15%';
        targetLine = prefix + '先看 +15%（約 ' + fmtPrice(targetPrice) + '），帶量突破續抱';
      } else {
        targetKind = '突破續抱';
        targetLine = prefix + '上方無明顯壓力，沿十日線續抱，漲不動（破十日線）再走';
      }
    }

    const riskRewardLine = (category !== 'NOBUY' && riskRewardRatio != null)
      ? '風險報酬比：約 ' + RiskReward.format(riskRewardRatio) +
        (breakout && confirmedVolumeBreakout ? '（突破目標計）' : breakout ? '（突破目標計，待帶量確認）' : firstTargetKind === '+15%' ? '（+15%參考目標計）' : '')
      : null;

    let basis = '狀態 ' + pattern + '・評比 ' + rating + '・距十日線 ' + signed(dist10) + '%';
    basis += '・評分 ' + scoreTotal + '・量能 ' + volState;
    basis += isIndex ? '・籌碼不適用' : '・籌碼 ' + (chipsPhrase || '資料不足');
    if (rsi != null) basis += '・RSI ' + fmt1(rsi);
    if (category !== 'NOBUY' && riskRewardRatio != null) {
      basis += '・風險報酬比 ' + RiskReward.format(riskRewardRatio);
      basis += '（目標 ' + firstTargetKind + ' ' + fmtPrice(firstTargetFloored) + '）';
      if (entryPrice2To1 != null) basis += '・2:1卡位價 ' + fmtPrice(entryPrice2To1);
      if (breakoutTargetPrice != null) basis += '・突破目標 ' + fmtPrice(breakoutTargetPrice);
    }
    notes.push({ name: '價位建議怎麼判讀', detail: '依線型狀態判讀：強勢啟動/續抱且評比好、距十日線不遠 → 可留意買進；站回轉強 → 可留意卡位；漲多或止損距離超過 10% → 不建議追價；整理/休息 → 先觀察；破線 → 不建議買。量價背離或法人賣壓會把可留意降為觀察；雙認養＋價漲量增只在卡位/續抱時升級，破線永遠不升級。最後還要過風險報酬比門檻（見下）：報酬不到風險的兩倍，可留意一律降為先觀察。' });
    notes.push({ name: '風險報酬比（2:1門檻）', detail: '風險報酬比＝（停利目標－現價）÷（現價－止損價）：上方第一目標（前高/季線壓力，20%內沒有就用 +15% 參考；已突破前高用突破目標）能賺的空間，除以跌到止損要賠的空間。可留意買進/卡位要求風險報酬比至少 2:1（報酬是二、風險是一）；不到 2:1 就降為先觀察，並給 2:1 卡位價＝（目標＋2×止損）÷3，等回檔到那個價位以下再卡位，風險報酬比才達標。前高在 3% 內時停利分兩段：第一停利看前高，帶量突破後第二目標＝前高＋（前高－近20日低點）（上限前高×1.25）；只有已確認帶量突破（量比≥1.5）才能用第二目標通過門檻，突破量縮先觀察等量能確認。' });
    if (category !== 'NOBUY') {
      notes.push({ name: '止損參考（老王一條線）', detail: '止損看收盤：收盤跌破' + (effStopLabel || '十日線') + '才算，盤中影線跌破不算。' +
        (effStopLabel === '月線-3%' ? '卡位狀態用月線-3%（卡位失敗線）和十日線較緊的那條，跌回去就代表卡位失敗。' : '十日線是強勢股的防守線。') +
        '十日線每天上移，止損跟著十日線上移——漲不動再走，不用有賺就跑。止損參考每天重算。' });
      notes.push({ name: '停利參考', detail: '停利不是到價必賣：前高或季線壓力先看，帶量突破就續抱；真正出場的訊號是收盤跌破十日線。' +
        (targetKind === '+15%' ? '上方 20% 內沒有明顯壓力時，先以 +15% 當參考目標計算風險報酬比。' : '') });
    } else {
      notes.push({ name: '為什麼沒有止損/停利', detail: '不建議買的狀態不給止損和停利參考——沒有部位要管，風險報酬比也無從計算；先等站回十日線（約 ' + fmtPrice(ma10) + '）止穩再評估。' });
    }
    notes.push({ name: '虛擬建議・非投資建議', detail: '價位建議、止損、停利和風險報酬比都是虛擬參考，依上面寫明的規則機械判讀；買不買、買多少，自己判斷。' });

    return { category, suggestion, stopLine, targetLine,
      stopPrice: effStop, stopLabel: effStopLabel, stopDistPct: effStopDist,
      targetPrice, targetKind, basis, notes,
      riskRewardRatio: category === 'NOBUY' ? null : riskRewardRatio,
      riskRewardLine,
      riskRewardTargetPrice: category === 'NOBUY' ? null : firstTargetFloored,
      riskRewardTargetKind: category === 'NOBUY' ? null : firstTargetKind,
      entryPrice2To1: category === 'NOBUY' ? null : entryPrice2To1,
      breakoutTargetPrice, breakoutRiskRewardRatio, riskRewardGatePassed, confirmedVolumeBreakout };
  }

  global.RiskReward = RiskReward;
  global.TickSize = TickSize;
  global.PatternVerdict = { analyze };
})(window);

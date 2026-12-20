// Faithful JS port of Score.kt (老王式多空評分 v1.5.6.26) + ChipsVerdict.kt.
(function (global) {
  'use strict';
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const fmt1 = v => v == null ? '--' : v.toFixed(1);
  const fmt2 = v => v.toFixed(2);
  const fmtSigned = v => (v >= 0 ? '+' : '') + v.toFixed(1);

  // ---------- ChipsVerdict ----------
  function chipsAssess(series, volumeLotsByDate) {
    if (!series || series.length < 3) {
      return { tier: 'INSUFFICIENT', phrase: '籌碼資料不足', foreign: null, trust: null,
        dataDate: series && series.length ? series[series.length - 1].date : '',
        basis: '法人日資料僅 ' + (series ? series.length : 0) + ' 天，無法判讀認養',
        notes: [{ name: '籌碼資料不足', detail: '三大法人日資料還沒抓齊（需要至少 3 個交易日），籌碼先不評比，不用猜的。' }] };
    }
    const last10 = series.slice(-10);
    const foreign = chipsSide('外資', last10.map(d => d.foreignLots), last10, volumeLotsByDate);
    const trust = chipsSide('投信', last10.map(d => d.trustLots), last10, volumeLotsByDate);
    const dataDate = last10[last10.length - 1].date;
    let tier;
    if (foreign.level >= 2 && trust.level >= 2) tier = 'STRONG';
    else if (foreign.level === 3 || trust.level === 3) tier = 'STRONG';
    else if ((foreign.level >= 1 && trust.level === -1) || (trust.level >= 1 && foreign.level === -1)) tier = 'MIXED';
    else if (foreign.level === 2 || trust.level === 2) tier = 'BUY';
    else if (foreign.level === 1 || trust.level === 1) tier = 'IN';
    else if (foreign.level === -1 && trust.level === -1) tier = 'SELL_BOTH';
    else if (foreign.level === -1 || trust.level === -1) tier = 'SELL';
    else tier = 'NEUTRAL';
    const phrase = chipsPhraseOf(tier, foreign, trust);
    let basis = '外資' + chipsStreakText(foreign) + '・5日累計 ' + chipsSigned(foreign.cum5) + '張';
    if (foreign.sharePct != null) basis += '（占量 ' + fmt1(foreign.sharePct) + '%）';
    basis += '・投信' + chipsStreakText(trust) + '・5日累計 ' + chipsSigned(trust.cum5) + '張';
    if (trust.sharePct != null) basis += '（占量 ' + fmt1(trust.sharePct) + '%）';
    basis += '・資料日 ' + dataDate.replace(/-/g, '/');
    if (series.length < 10) basis += '（僅 ' + series.length + ' 日資料）';
    const notes = [];
    notes.push({ name: '籌碼判讀', detail: {
      STRONG: (foreign.level >= 2 && trust.level >= 2)
        ? '外資和投信都在連續買超（雙認養）：法人用真金白銀表態，籌碼偏多，強勢股有法人撐腰比較走得遠。'
        : '有一方法人連買且買超占成交量比重高（強力認養）：籌碼明顯偏多。',
      BUY: '法人連買 5 天以上（認養）：籌碼偏多，跌下來通常有人接。',
      IN: '法人連買 3 天以上（買盤進駐）：籌碼開始轉多，還沒到認養的程度。',
      SELL_BOTH: '外資和投信同步連賣（法人同步賣壓）：籌碼偏空，反彈容易被法人倒貨壓住。',
      SELL: '法人連賣 3 天以上（賣壓）：籌碼偏空，先等賣壓減輕。',
      MIXED: '外資和投信方向相反：一邊買、一邊賣，籌碼沒有共識，先看股價線型表態。',
      NEUTRAL: '法人買賣沒有連續性（無明顯方向）：籌碼中性，強弱先看線型和量能。',
      INSUFFICIENT: '法人資料不足，先不判讀籌碼。'
    }[tier] });
    notes.push({ name: '外資', detail: chipsSideDetail(foreign) });
    notes.push({ name: '投信', detail: chipsSideDetail(trust) });
    if (series.length < 10) notes.push({ name: '資料天數', detail: '目前只抓到 ' + series.length + ' 個交易日的法人資料（有幾天抓取失敗或尚未公布），連買連賣以現有天數計算，資料補齊後會自動更新。' });
    return { tier, phrase, foreign, trust, dataDate, basis, notes };
  }

  function chipsSide(name, lots, days, volumeLotsByDate) {
    let buyStreak = 0, sellStreak = 0;
    for (let i = lots.length - 1; i >= 0; i--) {
      const v = lots[i];
      if (v > 0 && sellStreak === 0) buyStreak++;
      else if (v < 0 && buyStreak === 0) sellStreak++;
      else break;
    }
    const last5 = lots.slice(-5);
    const cum5 = last5.reduce((a, b) => a + b, 0);
    const vol5 = days.slice(-5).reduce((a, d) => a + (volumeLotsByDate[d.date] || 0), 0);
    const share = vol5 > 0 ? cum5 * 100.0 / vol5 : null;
    let level;
    if (buyStreak >= 5 && cum5 > 0 && share != null && share >= 15.0) level = 3;
    else if (buyStreak >= 5 && cum5 > 0) level = 2;
    else if (buyStreak >= 3 && cum5 > 0) level = 1;
    else if (sellStreak >= 3) level = -1;
    else level = 0;
    return { name, buyStreak, sellStreak, cum5, sharePct: share, level };
  }

  function chipsSidePhrase(s) {
    switch (s.level) {
      case 3: return s.name + '強力認養';
      case 2: return s.name + '認養';
      case 1: return s.name === '外資' ? '外資買盤進駐' : '投信進駐';
      case -1: return s.name + '連賣' + s.sellStreak + '天';
      default: return '';
    }
  }

  function chipsPhraseOf(tier, f, t) {
    switch (tier) {
      case 'STRONG': return (f.level >= 2 && t.level >= 2) ? '外資投信雙認養' : chipsSidePhrase(f.level === 3 ? f : t);
      case 'BUY': case 'IN': {
        const parts = [chipsSidePhrase(f), chipsSidePhrase(t)].filter(s => s);
        return (f.level === 1 && t.level === 1) ? '法人買盤進駐' : parts.join('、');
      }
      case 'SELL_BOTH': return '法人同步賣壓';
      case 'SELL': return chipsSidePhrase(f.level === -1 ? f : t);
      case 'MIXED': return [chipsSidePhrase(f), chipsSidePhrase(t)].filter(s => s).join('、');
      case 'NEUTRAL': return '法人無明顯方向';
      default: return '籌碼資料不足';
    }
  }

  function chipsStreakText(s) {
    if (s.buyStreak > 0) return '連買' + s.buyStreak + '天';
    if (s.sellStreak > 0) return '連賣' + s.sellStreak + '天';
    return '今日' + (s.cum5 >= 0 ? '買超' : '賣超');
  }

  function chipsSideDetail(s) {
    const streak = s.buyStreak > 0 ? '連續買超 ' + s.buyStreak + ' 天'
      : s.sellStreak > 0 ? '連續賣超 ' + s.sellStreak + ' 天' : '沒有連續買賣';
    const share = s.sharePct != null ? '，5 日買賣超占同期成交量 ' + fmt1(s.sharePct) + '%' : '';
    const verdict = { 3: '強力認養（連買且買超占量 15% 以上）', 2: '認養（連買 5 天以上）',
      1: '買盤進駐（連買 3 天以上）', '-1': '賣壓（連賣 3 天以上）', 0: '無明顯方向' }[s.level];
    return s.name + '：' + streak + '，5 日累計 ' + chipsSigned(s.cum5) + ' 張' + share + ' → ' + verdict + '。';
  }

  function chipsSigned(v) { return v >= 0 ? '+' + v : '' + v; }

  // ---------- BullBear score ----------
  function labelOf(total) {
    if (total >= 70) return '偏多';
    if (total >= 55) return '中性偏多';
    if (total >= 45) return '中性';
    if (total >= 30) return '中性偏空';
    return '偏空';
  }

  function macdPoints(ind) {
    const dif = ind.dif, sig = ind.macdSignal, hist = ind.macdHist;
    if (dif == null || sig == null || hist == null) return 4.0;
    const hist0 = ind.prevHist;
    if (ind.macdCross === '黃金交叉') return 8.0;
    if (ind.macdCross === '死亡交叉') return 0.5;
    if (dif > sig && hist0 != null && hist > hist0) return 7.0;
    if (dif > sig) return 5.5;
    if (dif < sig && hist0 != null && hist > hist0) return 3.5;
    if (dif < sig) return 1.5;
    return 4.0;
  }

  function kdPoints(ind) {
    const k = ind.k;
    if (k == null) return 3.0;
    const d = ind.d;
    if (ind.kdCross === '黃金交叉') return 6.0;
    if (ind.kdCross === '死亡交叉') return 1.0;
    if (k > 85.0) return 2.5;
    if (d != null && k > d && k >= 50.0) return 5.0;
    if (d != null && k > d) return 4.0;
    if (k < 20.0 && ind.prevK != null && k > ind.prevK) return 3.5;
    if (d != null && k < d) return 2.0;
    return 3.0;
  }

  function rsiPoints(r) {
    if (r == null) return 2.0;
    if (r > 75.0) return 1.0;
    if (r >= 65.0) return 3.0;
    if (r >= 45.0) return 4.0;
    if (r >= 35.0) return 2.5;
    if (r >= 25.0) return 1.5;
    return 2.0;
  }

  function computeParts(bars, ind) {
    const n = bars.length;
    const price = bars[n - 1].close;
    const closes = bars.map(b => b.close);
    const ma10 = ind.ma10;
    let ma10Pts;
    if (ma10 != null && ma10 > 0) {
      const dist = (price / ma10 - 1.0) * 100.0;
      ma10Pts = dist >= 0 ? 10.0 + Math.min(dist, 8.0) / 8.0 * 6.0 : 10.0 - Math.min(-dist, 5.0) / 5.0 * 10.0;
    } else ma10Pts = 8.0;
    const ma10s = global.Indicators.sma(closes, 10);
    const ma10Ago5 = n >= 6 ? ma10s[n - 6] : null;
    let slopePts;
    if (ma10 != null && ma10 > 0 && ma10Ago5 != null && ma10Ago5 > 0) {
      const slope = (ma10 / ma10Ago5 - 1.0) * 100.0;
      slopePts = slope >= 0.3 ? 6.0 : slope >= 0.0 ? 4.5 : slope >= -0.3 ? 2.5 : 0.5;
    } else slopePts = 3.0;
    const alignCheck = (a, b, pts) => (a == null || b == null) ? pts / 2.0 : (a > b ? pts : 0.0);
    const alignPts = alignCheck(ma10, ind.ma20, 3.0) + alignCheck(ind.ma20, ind.ma60, 3.0) +
      alignCheck(ind.ma5, ma10, 2.0) + alignCheck(price, ind.ma20, 2.0);
    const ma5Pts = ind.ma5 == null ? 2.0 : price >= ind.ma5 ? 4.0 : (ma10 != null && price >= ma10) ? 2.0 : 0.5;
    let ma60Pts;
    if (ind.ma60 != null && ind.ma60 > 0) {
      const dist = (price / ind.ma60 - 1.0) * 100.0;
      ma60Pts = 4.0 * (0.5 + 0.5 * clamp(dist / 12.0, -1.0, 1.0));
    } else ma60Pts = 2.0;
    const trendPts = clamp(ma10Pts + slopePts + alignPts + ma5Pts + ma60Pts, 0.0, 40.0);
    const aboveMa10 = ma10 != null && price >= ma10;
    const trendPhrase = ma10 == null ? '十日線資料不足'
      : (aboveMa10 && ind.ma5 != null && price < ind.ma5) ? '股價破五日線、守十日線（強勢區短線休息）'
      : aboveMa10 ? '股價站在十日線之上（強勢區）' : '股價跌破十日線（轉弱）';
    let trendReason = trendPhrase;
    if (ma10 != null) {
      const dist = (price / ma10 - 1.0) * 100.0;
      trendReason += '，距十日線 ' + fmtSigned(dist) + '%';
      trendReason += slopePts >= 4.5 ? '，十日線向上' : slopePts >= 2.5 ? '，十日線走平' : '，十日線向下';
    }
    trendReason += alignPts >= 8.0 ? '，均線排列偏強。' : alignPts >= 5.0 ? '，均線排列中性。' : '，均線排列偏弱。';
    trendReason += '老王看強勢股就看十日線：站上是強勢區，跌破先轉弱看待。';

    const vols = bars.map(b => b.volumeShares);
    const prior20Vols = vols.slice(0, -1).slice(-20);
    const avg20Prior = prior20Vols.length ? prior20Vols.reduce((a, b) => a + b, 0) / prior20Vols.length : 0;
    const volRatio = avg20Prior > 0 ? vols[vols.length - 1] / avg20Prior : null;
    // 價漲/價跌 = today's direction (close vs previous close);
    // |chg| <= 0.3% is flat. (Was 3-day direction before v1.1.7:
    // a hard down day still read 價漲量增 when the 3-day window
    // was net positive — 景碩 3189 2026-12-18.)
    const dayChg = n >= 2 && closes[n - 2] > 0 ? (price / closes[n - 2] - 1.0) * 100.0 : null;
    const up3 = dayChg != null && dayChg > 0.3, down3 = dayChg != null && dayChg < -0.3;
    const prior = bars.slice(0, -1).slice(-20);
    const priorHigh20 = prior.length ? Math.max(...prior.map(b => b.high)) : null;
    const priorLow20 = prior.length ? Math.min(...prior.map(b => b.low)) : null;
    const breakout = priorHigh20 != null && price > priorHigh20;
    const nearLow = priorLow20 != null && priorLow20 > 0 && price <= priorLow20 * 1.05;
    const downDay = n >= 2 && price < closes[n - 2];
    let volumeState;
    if (volRatio == null) volumeState = '量能資料不足';
    else if (breakout && volRatio >= 1.5) volumeState = '帶量突破前高';
    else if (volRatio >= 2.5 && downDay) volumeState = '爆量下殺';
    else if (volRatio >= 2.5) volumeState = '爆量上攻';
    else if (volRatio < 0.5) volumeState = '量能窒息';
    else if (up3 && volRatio >= 1.2) volumeState = '價漲量增';
    else if (up3 && volRatio < 0.8) volumeState = '量價背離';
    else if (down3 && volRatio >= 1.2) volumeState = '價跌量增';
    else if (down3 && volRatio < 0.8 && nearLow) volumeState = '量縮止跌觀察';
    else if (down3 && volRatio < 0.8) volumeState = '量縮整理';
    else volumeState = '量能平穩';
    const volumePts = { '帶量突破前高': 20.0, '爆量上攻': 17.0, '價漲量增': 16.0, '量縮止跌觀察': 11.0,
      '量能平穩': 11.0, '量縮整理': 9.0, '量價背離': 7.0, '量能窒息': 5.0, '價跌量增': 4.0, '爆量下殺': 0.0 }[volumeState] ?? 10.0;
    let volumeReason = {
      '帶量突破前高': '帶量突破前高：量價一起表態，老王最看重的強勢訊號。',
      '爆量上攻': '爆量上攻：買盤搶進，但高檔爆量也要留意過熱。',
      '價漲量增': '價漲量增：漲勢有量能支撐，比較健康。',
      '量縮止跌觀察': '量縮止跌觀察：低檔量縮，賣壓減輕，先觀察止跌。',
      '量能平穩': '量能平穩：價格和量能沒有明顯背離。',
      '量縮整理': '量縮整理：下跌量縮，賣壓不重，但還沒表態。',
      '量價背離': '量價背離：股價漲但量縮，漲勢沒有量能支撐，追高要小心。',
      '量能窒息': '量能窒息：沒人參與，突破也不可靠。',
      '價跌量增': '價跌量增：下跌帶量，賣壓還在。',
      '爆量下殺': '爆量下殺：賣壓失控，先避開。'
    }[volumeState] || '成交量資料不足，量能以中性計。';
    if (volRatio != null) volumeReason += '量比 ' + fmt2(volRatio) + '（今日量/前20日均量）。';

    const macdPts = macdPoints(ind), kdPts = kdPoints(ind), rsiPts = rsiPoints(ind.rsi14);
    const gapUp = n >= 2 && bars[n - 1].low > bars[n - 2].high;
    let threeYang = n >= 4;
    if (threeYang) for (let i = n - 3; i < n; i++) {
      if (!(bars[i].close > bars[i - 1].close && bars[i].close > bars[i].open)) { threeYang = false; break; }
    }
    const patternPts = (threeYang ? 1.0 : 0.0) + (gapUp ? 1.0 : 0.0);
    const momentumPts = clamp(macdPts + kdPts + rsiPts + patternPts, 0.0, 20.0);
    let momentumReason = ind.macdHist == null ? '趨勢方向資料不足'
      : ind.macdCross === '黃金交叉' ? '趨勢剛轉向上（MACD 黃金交叉）'
      : ind.macdCross === '死亡交叉' ? '趨勢剛轉向下（MACD 死亡交叉）'
      : ind.macdHist > 0 ? '趨勢方向向上（MACD 柱在上方）'
      : ind.macdHist < 0 ? '趨勢方向向下（MACD 柱在下方）' : '趨勢方向不明';
    const r = ind.rsi14;
    momentumReason += r == null ? '；買賣力道資料不足'
      : r > 75 ? '；買盤過熱（RSI ' + fmt1(r) + '），短線容易回檔'
      : r >= 65 ? '；買盤偏熱（RSI ' + fmt1(r) + '）'
      : r >= 45 ? '；買賣力道健康（RSI ' + fmt1(r) + '）'
      : r >= 35 ? '；買賣力道中性（RSI ' + fmt1(r) + '）'
      : r >= 25 ? '；賣壓偏重（RSI ' + fmt1(r) + '）'
      : '；賣得太兇（RSI ' + fmt1(r) + '），有機會反彈但也可能續跌';
    momentumReason += ind.k == null ? '；短線溫度資料不足'
      : ind.kdCross === '黃金交叉' ? '；短線溫度剛轉強（KD 黃金交叉）'
      : ind.kdCross === '死亡交叉' ? '；短線溫度剛轉弱（KD 死亡交叉）'
      : ind.k > 80 ? '；短線偏熱（KD ' + fmt1(ind.k) + '）'
      : ind.k < 20 ? '；短線偏冷（KD ' + fmt1(ind.k) + '）'
      : '；短線溫度正常（KD ' + fmt1(ind.k) + '）';
    if (threeYang) momentumReason += '；三陽開泰（連三日收紅走高）';
    if (gapUp) momentumReason += '；向上跳空缺口';
    momentumReason += '。';

    return { trendPts, trendReason, trendPhrase, volumePts, volumeReason, volumeState, momentumPts, momentumReason };
  }

  function chipsPoints(chips) {
    switch (chips && chips.tier) {
      case 'STRONG': return 20.0;
      case 'BUY': return 17.0;
      case 'IN': return 14.0;
      case 'SELL': return 5.0;
      case 'SELL_BOTH': return 1.0;
      default: return 10.0;
    }
  }

  function score(bars, ind, chips) {
    if (!bars.length) {
      return { total: 50, label: '中性', verdict: '資料不足，先以中性看待。',
        components: [{ name: '資料', earned: 0, max: 0, reason: '尚無歷史資料，無法計算評分。' }], simplified: true };
    }
    const parts = computeParts(bars, ind);
    const components = [
      { name: '線型趨勢', earned: parts.trendPts, max: 40.0, reason: parts.trendReason },
      { name: '量能', earned: parts.volumePts, max: 20.0, reason: parts.volumeReason },
      { name: '籌碼', earned: chipsPoints(chips), max: 20.0,
        reason: (!chips || chips.tier === 'INSUFFICIENT')
          ? '籌碼資料不足，以中性計（法人資料補齊後自動更新，不用猜的）。'
          : chips.phrase + '。' + chips.basis + '。老王看籌碼：法人連買認養的股票，跌下來通常有人接。' },
      { name: '動能', earned: parts.momentumPts, max: 20.0, reason: parts.momentumReason }
    ];
    const total = Math.round(clamp(components.reduce((a, c) => a + c.earned, 0), 0.0, 100.0));
    const label = labelOf(total);
    const chipsPhrase = (!chips || chips.tier === 'INSUFFICIENT') ? '資料不足以中性計' : chips.phrase;
    const verdict = '目前' + label + '。' + parts.trendPhrase + '，量能' + parts.volumeState + '，籌碼' + chipsPhrase + '。';
    return { total, label, verdict, components, simplified: false };
  }

  function scoreIndex(bars, ind) {
    if (!bars.length) return score(bars, ind, null);
    const parts = computeParts(bars, ind);
    const k = 100.0 / 80.0;
    const components = [
      { name: '線型趨勢', earned: parts.trendPts * k, max: 50.0, reason: parts.trendReason },
      { name: '量能', earned: parts.volumePts * k, max: 25.0, reason: parts.volumeReason },
      { name: '動能', earned: parts.momentumPts * k, max: 25.0, reason: parts.momentumReason }
    ];
    const total = Math.round(clamp(components.reduce((a, c) => a + c.earned, 0), 0.0, 100.0));
    const label = labelOf(total);
    const verdict = '目前' + label + '。' + parts.trendPhrase + '，量能' + parts.volumeState + '。（指數無個股籌碼，評分以線型、量能、動能換算）';
    return { total, label, verdict, components, simplified: false };
  }

  global.ChipsVerdict = { assess: chipsAssess };
  global.BullBear = { score, scoreIndex, labelOf };
})(window);

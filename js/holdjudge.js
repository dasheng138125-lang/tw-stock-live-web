// 留單判斷 (user 2026-12-26): for 突破買 / 開口多 stocks only —
// review ~3 months of daily bars and judge whether holding overnight
// （留單） looks advisable. Pure: inputs in, verdict out. Virtual
// reference only, not investment advice.
//
// Hard flaws -> 不建議留單 (any one):
//   below MA10; bearish pattern （空方破線/破線轉弱/BEAR);
//   >=4 upper-shadow days in last 10; today volume ratio >=3 （爆量）;
//   >+8% above MA10; today gain >=8% （追高）.
// 建議留單 (all): above MA10, <=+6% above it, volume ratio 1.0-2.5
//   （量增沒爆量）, non-bearish improving pattern, upper shadows <4.
// Otherwise 謹慎留單 with the weakest point as the reason.
// Upper-shadow day: (high - max(open,close)) > |close-open| AND
//   upper shadow > 1.5% of close.
(function (global) {
  'use strict';
  const BEARISH = ['空方破線', '破線轉弱', 'BEAR', '空方', '走空'];
  const IMPROVING = ['強勢啟動', '站回轉強', '強勢續抱', '強勢整理', '轉強觀察', '短線休息', '強勢漲多', '均線糾結'];
  function isBearishPattern(p) { return !!p && BEARISH.some(x => String(p).includes(x)); }
  function isImprovingPattern(p) { return !!p && IMPROVING.some(x => String(p).includes(x)); }
  function upperShadowCount(bars, n, pct) {
    if (!Array.isArray(bars) || !bars.length) return null;
    const last = bars.slice(-(n || 10));
    let cnt = 0, seen = 0;
    for (const b of last) {
      if (!b || !(b.close > 0) || !(b.high > 0)) continue;
      seen++;
      const open = b.open > 0 ? b.open : b.close;
      const shadow = b.high - Math.max(open, b.close);
      const body = Math.abs(b.close - open);
      if (shadow > body && shadow / b.close * 100 > (pct != null ? pct : 1.5)) cnt++;
    }
    return seen ? cnt : null;
  }
  function trend20Pct(bars) {
    if (!Array.isArray(bars) || bars.length < 21) return null;
    const a = bars[bars.length - 21].close, b = bars[bars.length - 1].close;
    return a > 0 && b > 0 ? (b / a - 1) * 100 : null;
  }
  // input: {price, ma10, pattern, volRatio, changePct, upperShadow10, trend20Pct}
  function judge(inp) {
    inp = inp || {};
    const price = inp.price, ma10 = inp.ma10;
    const dist = price > 0 && ma10 > 0 ? (price / ma10 - 1) * 100 : null;
    const above = dist != null ? dist >= 0 : null;
    const bearish = isBearishPattern(inp.pattern);
    const upper = inp.upperShadow10 != null ? inp.upperShadow10 : null;
    const vol = inp.volRatio != null && isFinite(inp.volRatio) ? inp.volRatio : null;
    const chg = inp.changePct != null && isFinite(inp.changePct) ? inp.changePct : null;
    const hard = [];
    if (above === false) hard.push('破十日線');
    if (bearish) hard.push('線型走空');
    if (upper != null && upper >= 4) hard.push('近10日上影線' + upper + '次');
    if (vol != null && vol >= 3) hard.push('今日爆量');
    if (dist != null && dist > 8.0001) hard.push('距十日線+' + dist.toFixed(1) + '%偏遠');
    if (chg != null && chg >= 8) hard.push('今日漲幅' + chg.toFixed(1) + '%追高');
    if (hard.length) return { level: 'no', label: '不建議留單', reason: hard.slice(0, 2).join('・'), dist10Pct: dist };
    const improving = isImprovingPattern(inp.pattern) && !bearish;
    if (above === true && dist <= 6 && vol != null && vol >= 1 && vol <= 2.5 &&
        improving && upper != null && upper < 4) {
      return { level: 'yes', label: '建議留單', reason: '站上十日線・量增・線型轉優', dist10Pct: dist };
    }
    // 謹慎: weakest point first.
    let reason = '線型待確認';
    if (above == null || inp.pattern == null) reason = '資料不足';
    else if (upper != null && upper >= 3) reason = '近10日上影線' + upper + '次偏多';
    else if (dist != null && dist > 6) reason = '距十日線+' + dist.toFixed(1) + '%偏遠';
    else if (vol != null && vol < 1) reason = '今日量縮';
    else if (vol != null && vol > 2.5) reason = '今日量增偏大';
    else if (vol == null) reason = '量能待確認';
    else if (!improving) reason = '線型未轉優';
    else if (upper == null) reason = '上影線資料不足';
    else if (inp.trend20Pct != null && inp.trend20Pct < 0) reason = '近20日趨勢偏弱';
    return { level: 'caution', label: '謹慎留單', reason, dist10Pct: dist };
  }
  // 大盤留單 (user 2026-12-26): same ○/△/✕ language for the index.
  // Inputs from ~3 months of TAIEX daily bars + today. Index scale:
  // MA5乖離 >+3% is already chasing; upper shadows count at >0.6%.
  // 不建議： below MA5+MA10, bearish alignment below MA5, 價跌量增
  // 殺盤 (chg<=-1 & vol>=1.2x), MA5乖離>+3%, upper shadows >=3.
  // 建議： above MA5 + up today + 量增 (vol>=5日均） + non-bearish
  // alignment. Otherwise 謹慎 with the weakest points. Score 0-100
  // is a transparent sum, shown beside the symbol.
  function indexInputsFromBars(bars) {
    if (!Array.isArray(bars) || bars.length < 21) return null;
    const last = bars[bars.length - 1], prev = bars[bars.length - 2];
    if (!(last.close > 0) || !(prev.close > 0)) return null;
    const ma = n => bars.slice(-n).reduce((s, b) => s + b.close, 0) / n;
    const volOf = b => (b.volumeShares > 0 ? b.volumeShares : (b.volume || 0));
    const prevVol5 = bars.slice(-6, -1).reduce((s, b) => s + volOf(b), 0) / 5;
    return {
      price: last.close, ma5: ma(5), ma10: ma(10), ma20: ma(20),
      changePct: (last.close / prev.close - 1) * 100,
      volRatio: volOf(last) > 0 && prevVol5 > 0 ? volOf(last) / prevVol5 : null,
      upperShadow10: upperShadowCount(bars, 10, 0.6),
      trend20Pct: trend20Pct(bars),
    };
  }
  function judgeIndex(inp) {
    inp = inp || {};
    const { price, ma5, ma10, ma20 } = inp;
    if (!(price > 0) || !(ma5 > 0) || !(ma10 > 0)) {
      return { level: 'caution', label: '謹慎留單', reason: '資料不足', score: null };
    }
    const dist5 = (price / ma5 - 1) * 100;
    const above5 = price >= ma5, above10 = price >= ma10;
    const bearAlign = ma20 > 0 && ma5 < ma10 && ma10 < ma20;
    const vol = inp.volRatio != null && isFinite(inp.volRatio) ? inp.volRatio : null;
    const chg = inp.changePct != null && isFinite(inp.changePct) ? inp.changePct : null;
    const upper = inp.upperShadow10 != null ? inp.upperShadow10 : null;
    let score = 50 + (above5 ? 15 : -15) + (above10 ? 10 : -10) +
      (chg != null ? Math.max(-10, Math.min(10, chg * 3)) : 0) +
      (vol != null ? (vol >= 1 ? 8 : -8) : 0) + (bearAlign ? -7 : 0) +
      (upper != null && upper >= 2 ? -5 : 0);
    score = Math.max(0, Math.min(100, Math.round(score)));
    const hard = [];
    if (!above5 && !above10) hard.push('破五日線・十日線下方');
    else if (bearAlign && !above5) hard.push('均線空頭排列・破五日線');
    if (chg != null && chg <= -1 && vol != null && vol >= 1.2) hard.push('價跌量增殺盤');
    if (dist5 > 3.0001) hard.push('乖離五日線+' + dist5.toFixed(1) + '%偏大');
    if (upper != null && upper >= 3) hard.push('近10日上影線' + upper + '次');
    if (hard.length) return { level: 'no', label: '不建議留單', reason: hard.slice(0, 2).join('・'), score, dist5Pct: dist5 };
    if (above5 && chg != null && chg > 0 && vol != null && vol >= 1 && !bearAlign) {
      return { level: 'yes', label: '建議留單', reason: '站上五日線・價漲量增' + (above10 ? '・站上十日線' : ''), score, dist5Pct: dist5 };
    }
    const weak = [];
    if (!above5) weak.push('破五日線');
    if (chg != null && chg > 0 && vol != null && vol < 1) weak.push('量縮反彈');
    else if (chg != null && chg < 0) weak.push('今日收跌');
    if (!above10) weak.push('十日線下方');
    if (bearAlign) weak.push('均線空頭排列');
    if (upper != null && upper >= 2) weak.push('近10日上影線' + upper + '次偏多');
    if (vol == null) weak.push('量能待確認');
    if (!weak.length) weak.push(inp.trend20Pct != null && inp.trend20Pct < 0 ? '近20日趨勢偏弱' : '線型待確認');
    return { level: 'caution', label: '謹慎留單', reason: weak.slice(0, 2).join('・'), score, dist5Pct: dist5 };
  }
  const api = { judge, judgeIndex, indexInputsFromBars, upperShadowCount, trend20Pct, isBearishPattern, isImprovingPattern };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.HoldJudge = api;
})(typeof window !== 'undefined' ? window : globalThis);

// Faithful JS port of Indicators.kt (台股即時看盤 v1.5.6.40).
// DayBar: {date:'yyyy-MM-dd', open, high, low, close, volumeShares, isLive}
(function (global) {
  'use strict';

  function sma(values, n) {
    const out = new Array(values.length).fill(null);
    let sum = 0;
    for (let i = 0; i < values.length; i++) {
      sum += values[i];
      if (i >= n) sum -= values[i - n];
      out[i] = i >= n - 1 ? sum / n : null;
    }
    return out;
  }

  function ema(values, n) {
    const out = new Array(values.length).fill(null);
    if (values.length < n) return out;
    const k = 2.0 / (n + 1);
    let prev = 0;
    for (let i = 0; i < values.length; i++) {
      if (i < n - 1) {
        out[i] = null;
      } else if (i === n - 1) {
        let s = 0;
        for (let j = 0; j < n; j++) s += values[j];
        prev = s / n;
        out[i] = prev;
      } else {
        prev = values[i] * k + prev * (1 - k);
        out[i] = prev;
      }
    }
    return out;
  }


  // Rolling N-trading-day low (近十低, user 2027-01-02): min daily low of
  // the last n bars, optionally excluding one date (today's forming bar
  // intraday, so a break below it is a meaningful stop reference; after
  // the close today rolls into the window). Returns {low,date,count,from,to}.
  function rollingLow(bars, n, excludeDate) {
    const rows = (bars || []).filter(b => b && b.date && b.low > 0 && b.date !== excludeDate);
    const win = rows.slice(-(n || 10));
    if (!win.length) return null;
    let best = win[0];
    for (const b of win) if (b.low < best.low) best = b;
    return { low: best.low, date: best.date, count: win.length,
      from: win[0].date, to: win[win.length - 1].date };
  }

  function kd(bars) {
    const ks = new Array(bars.length).fill(null);
    const ds = new Array(bars.length).fill(null);
    let prevK = 50.0, prevD = 50.0;
    for (let i = 0; i < bars.length; i++) {
      if (i < 8) continue;
      let hh = -Infinity, ll = Infinity;
      for (let j = i - 8; j <= i; j++) {
        hh = Math.max(hh, bars[j].high);
        ll = Math.min(ll, bars[j].low);
      }
      const rsv = hh > ll ? (bars[i].close - ll) / (hh - ll) * 100.0 : 50.0;
      const k = prevK * 2.0 / 3.0 + rsv / 3.0;
      const d = prevD * 2.0 / 3.0 + k / 3.0;
      ks[i] = k; ds[i] = d;
      prevK = k; prevD = d;
    }
    return { ks, ds };
  }

  function rsi(closes, period) {
    period = period || 14;
    const out = new Array(closes.length).fill(null);
    if (closes.length <= period) return out;
    let avgGain = 0, avgLoss = 0;
    for (let i = 1; i <= period; i++) {
      const chg = closes[i] - closes[i - 1];
      if (chg > 0) avgGain += chg; else avgLoss -= chg;
    }
    avgGain /= period; avgLoss /= period;
    for (let i = 0; i < closes.length; i++) {
      if (i < period) continue;
      if (i > period) {
        const chg = closes[i] - closes[i - 1];
        const gain = chg > 0 ? chg : 0;
        const loss = chg < 0 ? -chg : 0;
        avgGain = (avgGain * (period - 1) + gain) / period;
        avgLoss = (avgLoss * (period - 1) + loss) / period;
      }
      out[i] = (avgLoss === 0 && avgGain === 0) ? 50.0
        : avgLoss === 0 ? 100.0
        : 100.0 - 100.0 / (1.0 + avgGain / avgLoss);
    }
    return out;
  }

  function bollinger(closes, n, k) {
    n = n || 20; k = k || 2.0;
    const upper = new Array(closes.length).fill(null);
    const mid = new Array(closes.length).fill(null);
    const lower = new Array(closes.length).fill(null);
    let sum = 0, sumSq = 0;
    for (let i = 0; i < closes.length; i++) {
      sum += closes[i];
      sumSq += closes[i] * closes[i];
      if (i >= n) {
        sum -= closes[i - n];
        sumSq -= closes[i - n] * closes[i - n];
      }
      if (i >= n - 1) {
        const mean = sum / n;
        const variance = Math.max(0, sumSq / n - mean * mean);
        const sd = Math.sqrt(variance);
        mid[i] = mean;
        upper[i] = mean + k * sd;
        lower[i] = mean - k * sd;
      }
    }
    return { upper, mid, lower };
  }

  function macd(closes) {
    const e12 = ema(closes, 12);
    const e26 = ema(closes, 26);
    const dif = closes.map((_, i) => (e12[i] != null && e26[i] != null) ? e12[i] - e26[i] : null);
    const signal = new Array(closes.length).fill(null);
    const hist = new Array(closes.length).fill(null);
    const k = 2.0 / (9 + 1);
    let prevSignal = null, seedSum = 0, seedCount = 0;
    for (let i = 0; i < closes.length; i++) {
      const d = dif[i];
      if (d == null) continue;
      if (prevSignal == null) {
        seedSum += d; seedCount++;
        if (seedCount < 9) continue;
        prevSignal = seedSum / 9.0;
      } else {
        prevSignal = d * k + prevSignal * (1 - k);
      }
      signal[i] = prevSignal;
      hist[i] = d - prevSignal;
    }
    return { dif, signal, hist };
  }

  function crossState(a, b, goldenLabel, deathLabel) {
    const n = a.length;
    if (n < 2) return '資料不足';
    const a1 = a[n - 1], b1 = b[n - 1], a0 = a[n - 2], b0 = b[n - 2];
    if (a1 == null || b1 == null || a0 == null || b0 == null) return '資料不足';
    if (a0 <= b0 && a1 > b1) return goldenLabel;
    if (a0 >= b0 && a1 < b1) return deathLabel;
    if (a1 > b1) return '上方運行';
    if (a1 < b1) return '下方運行';
    return '持平';
  }

  function compute(bars) {
    if (!bars.length) {
      return { ma5: null, ma10: null, ma20: null, ma60: null, k: null, d: null, kdCross: '資料不足',
        rsi14: null, rsiZone: '資料不足', dif: null, macdSignal: null, macdHist: null, macdCross: '資料不足',
        high52: null, low52: null, fromHighPct: null, fromLowPct: null,
        summary: '資料不足，無法計算技術指標。', prevK: null, prevDif: null, prevSignal: null, prevHist: null };
    }
    const closes = bars.map(b => b.close);
    const ma5s = sma(closes, 5), ma10s = sma(closes, 10), ma20s = sma(closes, 20), ma60s = sma(closes, 60);
    const { ks, ds } = kd(bars);
    const rsis = rsi(closes, 14);
    const m = macd(closes);
    const price = closes[closes.length - 1];
    const last = s => s[s.length - 1];
    const ma5 = last(ma5s), ma10 = last(ma10s), ma20 = last(ma20s), ma60 = last(ma60s);
    const k = last(ks), d = last(ds);
    const rsiV = last(rsis);
    const kdCross = crossState(ks, ds, '黃金交叉', '死亡交叉');
    const macdCross = crossState(m.dif, m.signal, '黃金交叉', '死亡交叉');
    const rsiZone = rsiV == null ? '資料不足'
      : rsiV > 70 ? '超買區' : rsiV < 30 ? '超賣區' : rsiV >= 60 ? '中性偏強' : rsiV <= 40 ? '中性偏弱' : '中性';
    const high52 = Math.max(...bars.map(b => b.high));
    const low52 = Math.min(...bars.map(b => b.low));
    const fromHigh = high52 > 0 ? (price - high52) / high52 * 100.0 : null;
    const fromLow = low52 > 0 ? (price - low52) / low52 * 100.0 : null;
    let sb = '';
    if (ma5 != null && ma10 != null && ma20 != null && ma60 != null) {
      if (price > ma5 && ma5 > ma10 && ma10 > ma20 && ma20 > ma60) sb += '均線呈多頭排列（現價 > MA5 > MA10 > MA20 > MA60）。';
      else if (price < ma5 && ma5 < ma10 && ma10 < ma20 && ma20 < ma60) sb += '均線呈空頭排列（現價 < MA5 < MA10 < MA20 < MA60）。';
      else sb += '均線交錯糾結，方向尚未一致。';
    }
    if (ma20 != null) sb += price >= ma20 ? '現價站上月線（MA20）。' : '現價跌破月線（MA20）。';
    if (ma60 != null) sb += price >= ma60 ? '季線（MA60）之上。' : '季線（MA60）之下。';
    if (k != null && d != null) {
      sb += 'KD ' + kdCross;
      sb += k > 80 ? '，K 值進入超買區。' : k < 20 ? '，K 值進入超賣區。' : '。';
    }
    if (rsiV != null) sb += 'RSI14 為 ' + rsiV.toFixed(1) + '，屬' + rsiZone + '。';
    const hist = last(m.hist);
    if (hist != null) sb += 'MACD ' + macdCross + '，柱狀體為' + (hist >= 0 ? '正' : '負') + '值。';
    if (!sb) sb = '資料不足，無法計算技術指標。';
    const prevOf = s => s.length >= 2 ? s[s.length - 2] : null;
    return { ma5, ma10, ma20, ma60, k, d, kdCross, rsi14: rsiV, rsiZone,
      dif: last(m.dif), macdSignal: last(m.signal), macdHist: hist, macdCross,
      high52, low52, fromHighPct: fromHigh, fromLowPct: fromLow, summary: sb,
      prevK: prevOf(ks), prevDif: prevOf(m.dif), prevSignal: prevOf(m.signal), prevHist: prevOf(m.hist) };
  }

  function weekKey(date) {
    const p = date.split('-').map(Number);
    const cal = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    const dow = cal.getUTCDay() + 1; // Sun=1..Sat=7
    const offset = (dow + 5) % 7;
    cal.setUTCDate(cal.getUTCDate() - offset);
    const mm = String(cal.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(cal.getUTCDate()).padStart(2, '0');
    return cal.getUTCFullYear() + '-' + mm + '-' + dd;
  }

  function aggregate(bars, keyOf) {
    const out = [];
    let curKey = null, cur = null;
    for (const b of bars) {
      const key = keyOf(b.date);
      if (cur == null || key !== curKey) {
        if (cur != null) out.push(cur);
        curKey = key;
        cur = Object.assign({}, b);
      } else {
        cur = { date: b.date, open: cur.open, high: Math.max(cur.high, b.high),
          low: Math.min(cur.low, b.low), close: b.close,
          volumeShares: cur.volumeShares + b.volumeShares, isLive: b.isLive };
      }
    }
    if (cur != null) out.push(cur);
    return out;
  }

  global.Indicators = {
    sma, ema, kd, rsi, bollinger, macd, compute, rollingLow,
    aggregateWeekly: bars => aggregate(bars, weekKey),
    aggregateMonthly: bars => aggregate(bars, d => d.substring(0, 7))
  };
})(window);

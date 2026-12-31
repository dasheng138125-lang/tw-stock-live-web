// Canvas K-line chart mirroring the APK detail chart: ~60 bars default,
// MA5/10/20/60 + Bollinger(20,2σ), period high/low markers, OHLC readout,
// subplots （成交量/MACD/KD/RSI/法人/大戶持股比率）, pinch/wheel zoom, drag pan,
// double-tap reset, amber stop/target lines. Taiwan colors: up=red, down=green.
(function (global) {
  'use strict';
  const UP = '#F85149', DOWN = '#3FB950', FLAT = '#C9D1D9';
  const LIMIT_UP = '#8B0000', LIMIT_DOWN = '#004D1A'; // prev-day limit candle (user 2026-12-24)
  const MA_COLORS = { ma5: '#F2CC60', ma10: '#58a6ff', ma20: '#bc8cff', ma60: '#8b949e' };
  const BOLL_COLOR = 'rgba(34,211,238,0.55)';
  const AMBER = '#E8C766';
  const GRID = 'rgba(139,148,158,0.18)';
  const TEXT = '#8b949e';

  function fmtP(v) {
    if (v == null) return '--';
    return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  // Prev-day limit warning arrow (user 2026-12-24 13:28 big arrow on
  // today's candle; 13:45 color by direction, not both yellow):
  // prev limit-up = red ▲ below today, prev limit-down = green ▼ above.
  function drawPrevLimitArrow(ctx, x, y, dir, size) {
    // Thick shaft+head outline arrow pointing at today's candle
    // (user 2026-12-24 13:51 標的不清楚要像我標的這樣；13:52
    // 不用那麼誇張大，有標出來清楚就好 -> moderate size, clear
    // white+black outline). Tip at (x, y); size = total height.
    const s2 = size || 20;
    const headH = s2 * 0.55, headHalf = s2 * 0.42, shaftHalf = s2 * 0.16;
    const sgn = dir === 'down' ? -1 : 1; // tail extends away from tip
    const yTail = y + sgn * s2, yHead = y + sgn * headH;
    ctx.save();
    ctx.shadowColor = dir === 'down' ? 'rgba(0,200,83,0.9)' : 'rgba(255,45,32,0.9)'; ctx.shadowBlur = 6;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - headHalf, yHead);
    ctx.lineTo(x - shaftHalf, yHead);
    ctx.lineTo(x - shaftHalf, yTail);
    ctx.lineTo(x + shaftHalf, yTail);
    ctx.lineTo(x + shaftHalf, yHead);
    ctx.lineTo(x + headHalf, yHead);
    ctx.closePath();
    ctx.fillStyle = dir === 'down' ? '#00C853' : '#FF2D20'; ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(3, s2 * 0.16); ctx.stroke();
    ctx.strokeStyle = '#111'; ctx.lineWidth = Math.max(1.5, s2 * 0.07); ctx.stroke();
    ctx.restore();
  }
  // Ranking rows: small triangle only (user 2026-12-24 13:58:
  // big arrow on ranking today-candle too much; detail chart keeps
  // the arrow). Tip at (x,y), ~11px, red ▲ up / green ▼ down.
  function drawPrevLimitTriangle(ctx, x, y, dir) {
    const hgt = 11, half = 6;
    const yBase = dir === 'down' ? y - hgt : y + hgt;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x, y); ctx.lineTo(x - half, yBase); ctx.lineTo(x + half, yBase);
    ctx.closePath();
    ctx.fillStyle = dir === 'down' ? '#00C853' : '#FF2D20'; ctx.fill();
    ctx.strokeStyle = '#111'; ctx.lineWidth = 1; ctx.stroke();
    ctx.restore();
  }
  // Which bar carries the arrow + direction. Must match the
  // 昨漲停/昨跌停 badge (app.js prevDayPctOf: the bar BEFORE the
  // quote day). Bug 2026-12-24 13:57 （光聖 6442, 昨跌停 -9.93%):
  // post-close today's bridge bar is isPostClose, NOT isLive, so
  // "last completed bar" was TODAY and yesterday's limit vanished
  // exactly post-close. Cases:
  //  - intraday: last bar isLive (today forming) -> yesterday is
  //    the last completed bar.
  //  - post-close / official today landed: last bar is today ->
  //    yesterday is second-last. If only today itself was limit
  //    (pre-open: last bar IS yesterday), that bar is yesterday.
  // Arrow marks the PREVIOUS day candle itself (the limit day),
  // not today (user 2026-12-24 14:01: 「箭頭是要標注在前一天，
  // 前一天才是跌停」).
  // Returns {idx, dir, limitIdx} or null.
  function prevLimitArrowOf(bars) {
    if (!bars || bars.length < 2) return null;
    const last = bars.length - 1;
    const dirOf = i => {
      if (i < 1 || !(bars[i - 1].close > 0)) return null;
      const pct = (bars[i].close / bars[i - 1].close - 1) * 100;
      return pct <= -9.5 ? 'down' : pct >= 9.5 ? 'up' : null;
    };
    if (bars[last].isLive) {
      const dir = dirOf(last - 1);
      return dir ? { idx: last - 1, dir, limitIdx: last - 1 } : null;
    }
    const yDir = dirOf(last - 1);
    if (yDir) return { idx: last - 1, dir: yDir, limitIdx: last - 1 };
    const tDir = dirOf(last);
    return tDir ? { idx: last, dir: tDir, limitIdx: last } : null;
  }

  // Broker-style crosshair (user 2026-12-23 15:51: 「別人的APP都是
  // 用十字線標，這樣比較好對價格，我只有一條直線」): vertical +
  // horizontal through the selected point, price badge on the right
  // axis, date/time badge on the bottom axis.
  function drawCrosshair(ctx, o) {
    const { x, y, w, h, padL, padR, padT, priceText, labelText } = o;
    ctx.strokeStyle = 'rgba(230,237,243,0.55)'; ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, h - 16); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w, y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#e6edf3';
    ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill();
    ctx.font = 'bold 10px sans-serif';
    // price badge in the right axis gutter
    const bw = padR - 2, bh = 14;
    const by = Math.max(padT, Math.min(y - bh / 2, h - 16 - bh));
    ctx.beginPath(); ctx.roundRect(w - padR + 1, by, bw, bh, 3); ctx.fill();
    ctx.fillStyle = '#0d1117';
    ctx.fillText(priceText, w - padR + 1 + Math.max(2, (bw - ctx.measureText(priceText).width) / 2), by + 10.5);
    // date/time badge on the bottom axis
    const lw = ctx.measureText(labelText).width + 10;
    const lx = Math.max(padL, Math.min(x - lw / 2, w - padR - lw));
    ctx.fillStyle = '#e6edf3';
    ctx.beginPath(); ctx.roundRect(lx, h - 15, lw, 13, 3); ctx.fill();
    ctx.fillStyle = '#0d1117';
    ctx.fillText(labelText, lx + 5, h - 5);
  }

  // 日K買賣點 (user 2026-12-25 試做): causal markers on daily bars,
  // 老王十日線 idiom. Buy: 回十日 (uptrend pullback holds MA10 + red
  // turn-up), 突破整理 (close over prior-20d high on >=1.5x volume,
  // not limit-up chase), 站回十日 (reclaim MA10 on volume, MA10 not
  // steep down). Sell: 破十日 (first close below MA10 after holding
  // above, weak candle), 高檔轉弱 (extended >7% over MA10 in prior
  // 5d, then -2.5%+ on >=1.5x volume). Same-side cooldown 6 bars,
  // opposite side >=2 bars — sparse, not cluttered. No lookahead:
  // every input is from bars <= i.
  function dailySignals(bars) {
    const out = [];
    if (!bars || bars.length < 26) return out;
    const closes = bars.map(b => b.close);
    const sma = n => closes.map((_, i) => i < n - 1 ? null
      : closes.slice(i - n + 1, i + 1).reduce((s, v) => s + v, 0) / n);
    const ma10 = sma(10), ma20 = sma(20);
    let lastBuy = -99, lastSell = -99;
    for (let i = 25; i < bars.length; i++) {
      const b = bars[i], prev = bars[i - 1];
      if (!(b.close > 0) || ma10[i] == null || ma10[i - 5] == null) continue;
      const pct = (b.close / prev.close - 1) * 100;
      const prior = bars.slice(i - 20, i);
      const priorHigh = Math.max(...prior.map(x => x.high));
      const volAvg = prior.reduce((s, x) => s + (x.volumeShares || 0), 0) / 20;
      const volRatio = volAvg > 0 ? (b.volumeShares || 0) / volAvg : 0;
      const red = b.close > b.open, green = b.close < b.open;
      let sig = null;
      // sells first (a break day is never also a buy)
      const heldAbove = bars.slice(i - 5, i).filter((x, j) => ma10[i - 5 + j] != null && x.close >= ma10[i - 5 + j]).length >= 3;
      const extended = Math.max(...bars.slice(i - 5, i).map((x, j) => ma10[i - 5 + j] ? x.close / ma10[i - 5 + j] : 0)) >= 1.07;
      if (extended && pct <= -2.5 && volRatio >= 1.5 && green) sig = { side: 'sell', kind: 'weak', label: '賣・高檔轉弱' };
      else if (heldAbove && prev.close >= ma10[i - 1] * 0.999 && b.close < ma10[i] * 0.995 && green && (volRatio >= 1.1 || pct <= -1.5))
        sig = { side: 'sell', kind: 'break10', label: '賣・破十日' };
      else if (b.close > priorHigh * 1.001 && volRatio >= 1.5 && b.close > ma10[i] && red && pct < 9.5)
        sig = { side: 'buy', kind: 'breakout', label: '買・突破整理' };
      else if (prev.close < ma10[i - 1] && b.close > ma10[i] * 1.003 && volRatio >= 1.2 && red && ma10[i] >= ma10[i - 5] * 0.995)
        sig = { side: 'buy', kind: 'reclaim', label: '買・站回十日' };
      else if (ma10[i] > ma10[i - 5] && b.close > ma10[i] && b.low <= ma10[i] * 1.015 && b.low >= ma10[i] * 0.975
        && b.close <= ma10[i] * 1.045 && red && b.close >= prev.close * 0.999
        && Math.max(...bars.slice(i - 6, i).map(x => x.close)) > b.close * 1.005)
        sig = { side: 'buy', kind: 'pullback', label: '買・回十日' };
      if (!sig) continue;
      if (sig.side === 'buy' && (i - lastBuy < 6 || i - lastSell < 2)) continue;
      if (sig.side === 'sell' && (i - lastSell < 6 || i - lastBuy < 2)) continue;
      if (sig.side === 'buy') lastBuy = i; else lastSell = i;
      out.push({ idx: i, date: b.date, price: b.close, ...sig });
    }
    return out;
  }

  function create(canvas, opts) {
    opts = opts || {};
    const ctx = canvas.getContext('2d');
    let bars = [];
    let instiByDate = {};       // date -> {foreign, trust, dealer} lots
    let holderByDate = {};      // date -> pct (only known points)
    let stopPrice = null, targetPrice = null, breakoutTargetPrice = null;
    let targetLabel = '停利'; // 移動停利 replaces 停利 for breakout stocks (one target line only)
    let stopLabel = '止損'; // may carry source: 止損（均價線/十日線/硬停損-5%）
    let keyLevels = []; // 花枝丸關鍵價 horizontal lines [{price,label}]
    let patternOverlay = []; // 形態描繪 (daily only, app-gated) Patterns.detect output
    let showDailySignals = false; // 日K買賣點 (detail day period only, app-gated)
    let subplot = 'volume';
    let viewCount = 60;         // visible bars
    let viewEnd = 0;            // index (exclusive) of last visible bar
    let selected = -1;          // selected bar index (global)
    let onSelect = opts.onSelect || null;

    function clampView() {
      viewCount = Math.max(10, Math.min(viewCount, Math.max(10, bars.length)));
      viewEnd = Math.max(viewCount, Math.min(viewEnd, bars.length));
      if (bars.length && viewEnd < 1) viewEnd = bars.length;
    }

    function setData(newBars, extras) {
      bars = newBars || [];
      extras = extras || {};
      instiByDate = extras.instiByDate || {};
      holderByDate = extras.holderByDate || {};
      stopPrice = extras.stopPrice ?? null;
      targetPrice = extras.targetPrice ?? null;
      targetLabel = extras.targetLabel || '停利';
      stopLabel = extras.stopLabel || '止損';
      breakoutTargetPrice = extras.breakoutTargetPrice ?? null;
      keyLevels = extras.keyLevels || [];
      patternOverlay = extras.patterns || [];
      showDailySignals = !!extras.showDailySignals;
      viewEnd = bars.length;
      viewCount = Math.min(60, bars.length || 60);
      selected = bars.length - 1;
      clampView();
      draw();
      emitSelect();
    }
    // Replace bars in place (live forming-candle refresh): keep the
    // user's zoom/pan; follow the right edge and the selection only
    // when they were already on the last bar.
    function updateBars(newBars, extras) {
      const oldLen = bars.length;
      const wasAtEnd = viewEnd >= oldLen;
      const wasLastSel = selected === oldLen - 1;
      bars = newBars || [];
      if (extras) {
        if (extras.instiByDate) instiByDate = extras.instiByDate;
        if (extras.holderByDate) holderByDate = extras.holderByDate;
        if ('stopPrice' in extras) stopPrice = extras.stopPrice ?? null;
        if ('targetPrice' in extras) targetPrice = extras.targetPrice ?? null;
        if ('targetLabel' in extras) targetLabel = extras.targetLabel || '停利';
        if ('stopLabel' in extras) stopLabel = extras.stopLabel || '止損';
        if ('breakoutTargetPrice' in extras) breakoutTargetPrice = extras.breakoutTargetPrice ?? null;
        if ('keyLevels' in extras) keyLevels = extras.keyLevels || [];
        if ('patterns' in extras) patternOverlay = extras.patterns || [];
        if ('showDailySignals' in extras) showDailySignals = !!extras.showDailySignals;
      }
      viewEnd = wasAtEnd ? bars.length : Math.min(viewEnd, bars.length);
      selected = wasLastSel ? bars.length - 1 : Math.min(selected, bars.length - 1);
      clampView();
      draw();
      emitSelect();
    }
    function setSubplot(type) { subplot = type; draw(); }
    function setLevels(stop, target) { stopPrice = stop ?? null; targetPrice = target ?? null; draw(); }
    function resetView() { viewCount = Math.min(60, bars.length || 60); viewEnd = bars.length; selected = bars.length - 1; clampView(); draw(); emitSelect(); }
    function zoom(factor, centerIdx) {
      const old = viewCount;
      viewCount = Math.round(viewCount * factor);
      clampView();
      if (centerIdx != null && old !== viewCount) {
        // keep the bar under the pinch center roughly in place
        const frac = (centerIdx - (viewEnd - old)) / old;
        viewEnd = Math.round(centerIdx + (1 - frac) * viewCount);
        clampView();
      }
      draw();
    }
    function panBars(delta) { viewEnd += delta; clampView(); draw(); }
    function selectAt(x) {
      const m = metrics();
      if (!m) return;
      const idx = Math.max(m.start, Math.min(m.end - 1, m.start + Math.floor((x - m.padL) / m.slot)));
      if (idx !== selected) { selected = idx; draw(); emitSelect(); }
    }
    function emitSelect() {
      if (onSelect && selected >= 0 && bars[selected]) onSelect(bars[selected], selected);
    }

    function metrics() {
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h || !bars.length) return null;
      const padL = 4, padR = 46, padT = 8;
      const mainH = Math.round(h * 0.66);
      const subH = h - mainH - 18;
      const start = Math.max(0, viewEnd - viewCount);
      const end = Math.min(bars.length, viewEnd);
      // 未來投影區 (user 2026-12-27): reserve ~15% width right of the
      // last bar only when a pattern projection is shown at the right
      // edge; no pattern / panned back = original layout, no shrink.
      const pat0 = patternOverlay && patternOverlay[0];
      const future = (pat0 && pat0.projection && end >= bars.length)
        ? Math.max(7, Math.round((end - start) * 0.16)) : 0;
      const slot = (w - padL - padR) / Math.max(1, end - start + future);
      return { w, h, padL, padR, padT, mainH, subH, start, end, slot, future, subTop: padT + mainH + 6 };
    }

    function draw() {
      const dpr = global.devicePixelRatio || 1;
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const m = metrics();
      if (!m) {
        ctx.fillStyle = TEXT; ctx.font = '13px sans-serif';
        ctx.fillText('尚無K線資料', 12, 24);
        return;
      }
      const vis = bars.slice(m.start, m.end);
      const closes = bars.map(b => b.close);
      const ma5 = global.Indicators.sma(closes, 5);
      const ma10 = global.Indicators.sma(closes, 10);
      const ma20 = global.Indicators.sma(closes, 20);
      const ma60 = global.Indicators.sma(closes, 60);
      const boll = global.Indicators.bollinger(closes, 20, 2);

      let hi = -Infinity, lo = Infinity, hiIdx = -1, loIdx = -1;
      vis.forEach((b, i) => {
        if (b.high > hi) { hi = b.high; hiIdx = m.start + i; }
        if (b.low < lo) { lo = b.low; loIdx = m.start + i; }
      });
      for (let i = m.start; i < m.end; i++) {
        for (const s of [ma5, ma10, ma20, ma60]) { const v = s[i]; if (v != null) { hi = Math.max(hi, v); lo = Math.min(lo, v); } }
        if (boll.upper[i] != null) hi = Math.max(hi, boll.upper[i]);
        if (boll.lower[i] != null) lo = Math.min(lo, boll.lower[i]);
      }
      // APK AdviceLineLayout: advice lines never stretch the price range;
      // they draw only when inside the visible range. Exception:
      // 移動停利 annotation (breakout stocks) must show together with
      // its stop line, so the range stretches to include both.
      if (targetLabel !== '停利') {
        if (targetPrice != null && isFinite(targetPrice)) { hi = Math.max(hi, targetPrice); lo = Math.min(lo, targetPrice); }
        if (stopPrice != null && isFinite(stopPrice)) { hi = Math.max(hi, stopPrice); lo = Math.min(lo, stopPrice); }
      }
      // pattern 成立價/目標 must be visible in the future zone
      const patR = patternOverlay && patternOverlay[0];
      if (patR && m.future) {
        hi = Math.max(hi, patR.level, patR.projection.endPrice);
        lo = Math.min(lo, patR.level, patR.projection.endPrice);
      }
      const pad = (hi - lo) * 0.06 || 1;
      hi += pad; lo -= pad;
      const yOf = v => m.padT + (hi - v) / (hi - lo) * m.mainH;
      const xOf = i => m.padL + (i - m.start + 0.5) * m.slot;

      // grid + price labels
      ctx.font = '10px sans-serif';
      for (let g = 0; g <= 4; g++) {
        const v = lo + (hi - lo) * g / 4;
        const y = yOf(v);
        ctx.strokeStyle = GRID; ctx.beginPath(); ctx.moveTo(m.padL, y); ctx.lineTo(w - m.padR, y); ctx.stroke();
        ctx.fillStyle = TEXT; ctx.fillText(fmtP(v), w - m.padR + 4, y + 3);
      }

      // 未來區淡底色 + 分隔虛線 + 「未來」小字 (projection zone,
      // clearly not real candles)
      if (m.future) {
        const fx = xOf(bars.length - 1) + m.slot / 2;
        ctx.fillStyle = 'rgba(240,180,41,0.045)';
        ctx.fillRect(fx, m.padT, w - m.padR - fx, m.mainH);
        ctx.strokeStyle = 'rgba(240,180,41,0.35)'; ctx.lineWidth = 1;
        ctx.setLineDash([3, 4]);
        ctx.beginPath(); ctx.moveTo(fx, m.padT); ctx.lineTo(fx, m.padT + m.mainH); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(240,180,41,0.75)'; ctx.font = '9px sans-serif';
        ctx.fillText('未來', fx + 3, m.padT + 10);
        if (canvas.setAttribute) canvas.setAttribute('data-future-zone', String(m.future));
      } else if (canvas.removeAttribute) canvas.removeAttribute('data-future-zone');

      // Bollinger band
      ctx.strokeStyle = BOLL_COLOR; ctx.lineWidth = 1;
      for (const series of [boll.upper, boll.lower]) {
        ctx.beginPath(); let started = false;
        for (let i = m.start; i < m.end; i++) {
          if (series[i] == null) continue;
          const x = xOf(i), y = yOf(series[i]);
          if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      // candles
      const plaMain = prevLimitArrowOf(bars);
      const bodyW = Math.max(1, Math.min(10, m.slot * 0.62));
      vis.forEach((b, i) => {
        const gi = m.start + i;
        const x = xOf(gi);
        const up = b.close >= b.open;
        // Yesterday's limit candle deep-colored so it can't be missed
        // next morning (last completed bar, ±9.5% vs prior close).
        const isLimitBar = plaMain && gi === plaMain.limitIdx;
        const color = isLimitBar && plaMain.dir === 'up' ? LIMIT_UP
          : isLimitBar && plaMain.dir === 'down' ? LIMIT_DOWN
          : b.close === b.open ? FLAT : up ? UP : DOWN;
        ctx.strokeStyle = color; ctx.fillStyle = color;
        ctx.beginPath(); ctx.moveTo(x, yOf(b.high)); ctx.lineTo(x, yOf(b.low)); ctx.stroke();
        const yO = yOf(b.open), yC = yOf(b.close);
        ctx.fillRect(x - bodyW / 2, Math.min(yO, yC), bodyW, Math.max(1, Math.abs(yC - yO)));
        if (b.isLive) { ctx.strokeStyle = '#f0b429'; ctx.strokeRect(x - bodyW / 2 - 1, Math.min(yO, yC) - 1, bodyW + 2, Math.max(1, Math.abs(yC - yO)) + 2); }
        else if (b.isPostClose) { ctx.strokeStyle = '#f0b429'; ctx.setLineDash([3, 2]); ctx.strokeRect(x - bodyW / 2 - 1, Math.min(yO, yC) - 1, bodyW + 2, Math.max(1, Math.abs(yC - yO)) + 2); ctx.setLineDash([]); }
      });

      // MAs
      for (const [series, color] of [[ma5, MA_COLORS.ma5], [ma10, MA_COLORS.ma10], [ma20, MA_COLORS.ma20], [ma60, MA_COLORS.ma60]]) {
        ctx.strokeStyle = color; ctx.lineWidth = 1.2; ctx.beginPath();
        let started = false;
        for (let i = m.start; i < m.end; i++) {
          if (series[i] == null) continue;
          const x = xOf(i), y = yOf(series[i]);
          if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }


      // stop / target amber lines (in-range only, labels de-overlapped)
      ctx.lineWidth = 1.2;
      const levels = [];
      if (stopPrice != null && stopPrice >= lo && stopPrice <= hi) levels.push({ v: stopPrice, label: stopLabel });
      if (targetPrice != null && targetPrice >= lo && targetPrice <= hi) levels.push({ v: targetPrice, label: targetLabel });
      if (canvas.setAttribute) {
        canvas.setAttribute('data-target-label', targetLabel);
        canvas.setAttribute('data-stop-label', stopLabel);
        canvas.setAttribute('data-levels-drawn', levels.map(l => l.label + ' ' + fmtP(l.v)).join('|'));
      }
      // 停利2 (breakout second target) intentionally NOT drawn on chart — text only in 即時判斷 panel (user 2026-12-20)
      const labelYs = [];
      for (const lv of levels) {
        const y = yOf(lv.v);
        ctx.strokeStyle = AMBER; ctx.setLineDash([5, 4]);
        ctx.beginPath(); ctx.moveTo(m.padL, y); ctx.lineTo(w - m.padR, y); ctx.stroke();
        ctx.setLineDash([]);
        let ly = y - 3;
        for (const used of labelYs) if (Math.abs(ly - used) < 11) ly = used + 11;
        labelYs.push(ly);
        const text = lv.label + ' ' + fmtP(lv.v);
        ctx.font = '10px sans-serif';
        const tw = ctx.measureText(text).width;
        ctx.fillStyle = 'rgba(13,17,23,0.78)';
        ctx.fillRect(m.padL + 2, ly - 9, tw + 6, 12);
        ctx.fillStyle = AMBER;
        ctx.fillText(text, m.padL + 5, ly);
      }


      // 花枝丸關鍵價 lines (purple dashed, in-range only)
      for (const kl of keyLevels) {
        if (!kl || kl.price == null || kl.price < lo || kl.price > hi) continue;
        const y = yOf(kl.price);
        ctx.strokeStyle = '#c792ea'; ctx.setLineDash([2, 3]); ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.moveTo(m.padL, y); ctx.lineTo(w - m.padR, y); ctx.stroke();
        ctx.setLineDash([]);
        // Label badge on the line at LEFT empty area (user 2026-12-23
        // 22:41: not right axis.)
        const text = '關鍵價 ' + fmtP(kl.price);
        ctx.font = 'bold 10px sans-serif';
        const tw = ctx.measureText(text).width;
        let by = y - 7;
        for (const used of labelYs) if (Math.abs(by + 4 - used) < 13) by = used + 6;
        by = Math.min(Math.max(by, m.padT), m.padT + m.mainH - 14);
        ctx.fillStyle = 'rgba(88,44,131,0.92)';
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(m.padL + 6, by, tw + 10, 14, 4);
        else ctx.rect(m.padL + 6, by, tw + 10, 14);
        ctx.fill();
        ctx.fillStyle = '#f3e8ff';
        ctx.fillText(text, m.padL + 11, by + 10.5);
        canvas.setAttribute('data-hzw-level', fmtP(kl.price));
      }

      // period high/low markers
      ctx.font = '10px sans-serif';
      if (hiIdx >= 0) {
        ctx.fillStyle = UP;
        ctx.fillText('▲ ' + fmtP(bars[hiIdx].high), Math.min(xOf(hiIdx) + 4, w - m.padR - 52), yOf(bars[hiIdx].high) - 3);
      }
      if (loIdx >= 0) {
        ctx.fillStyle = DOWN;
        ctx.fillText('▼ ' + fmtP(bars[loIdx].low), Math.min(xOf(loIdx) + 4, w - m.padR - 52), yOf(bars[loIdx].low) + 11);
      }


      // 形態描繪 overlay (user 2026-12-27): top pattern only, thin
      // translucent lines over candles (never thick, never covering
      // the price action), neckline dashed + small label chip placed
      // clear of stop/target labels. Bullish red / bearish green.
      const pat = patternOverlay && patternOverlay[0];
      if (pat && pat.draw && canvas.setAttribute) canvas.setAttribute('data-pattern', pat.name + ' ' + pat.sim + '%');
      else if (canvas.removeAttribute) canvas.removeAttribute('data-pattern');
      if (pat && pat.draw) {
        const col = pat.dir > 0 ? '255,82,82' : '0,200,120';
        const X = q => xOf(bars.length - 1 - q.back);
        const inView = q => { const i = bars.length - 1 - q.back; return i >= m.start - 2 && i < m.end + 2; };
        ctx.save();
        ctx.beginPath(); ctx.rect(m.padL, m.padT, w - m.padL - m.padR, m.mainH); ctx.clip();
        // neckline / breakout level, fine dashed
        if (pat.level >= lo && pat.level <= hi) {
          const ny = yOf(pat.level);
          const x0 = pat.draw.pts.length ? Math.max(m.padL, X(pat.draw.pts[0])) : m.padL;
          ctx.strokeStyle = 'rgba(' + col + ',0.55)'; ctx.lineWidth = 1;
          ctx.setLineDash([4, 4]);
          ctx.beginPath(); ctx.moveTo(x0, ny); ctx.lineTo(w - m.padR, ny); ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.strokeStyle = 'rgba(' + col + ',0.85)'; ctx.lineWidth = 1.3;
        ctx.lineJoin = 'round'; ctx.lineCap = 'round';
        const pts = (pat.draw.pts || []).filter(inView);
        if (pat.draw.shape === 'lines') {
          for (const l of pat.draw.lines || []) {
            ctx.beginPath(); ctx.moveTo(X(l[0]), yOf(l[0].p)); ctx.lineTo(X(l[1]), yOf(l[1].p)); ctx.stroke();
          }
        } else if (pts.length > 1) {
          ctx.beginPath(); ctx.moveTo(X(pts[0]), yOf(pts[0].p));
          if (pat.draw.shape === 'curve') {
            for (let i = 1; i < pts.length - 1; i++) {
              const mx = (X(pts[i]) + X(pts[i + 1])) / 2, my = (yOf(pts[i].p) + yOf(pts[i + 1].p)) / 2;
              ctx.quadraticCurveTo(X(pts[i]), yOf(pts[i].p), mx, my);
            }
            ctx.lineTo(X(pts[pts.length - 1]), yOf(pts[pts.length - 1].p));
          } else {
            for (let i = 1; i < pts.length; i++) ctx.lineTo(X(pts[i]), yOf(pts[i].p));
          }
          ctx.stroke();
        }
        // key points: small hollow dots (poly/lines only; curve stays clean)
        if (pat.draw.shape !== 'curve') {
          for (const q of pts) {
            ctx.beginPath(); ctx.arc(X(q), yOf(q.p), 2.2, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(13,17,23,0.9)'; ctx.fill();
            ctx.strokeStyle = 'rgba(' + col + ',0.9)'; ctx.lineWidth = 1.1; ctx.stroke();
          }
        }
        // 未來投影虛線: from last close through the future zone to
        // 成立價 (forming) / 量測目標 (broken); thin dashed, end dot.
        if (pat.projection && m.future) {
          const pp = pat.projection.pts;
          const PX = q => xOf(bars.length - 1 + q.fwd * (m.future / pat.projection.futureBars));
          ctx.strokeStyle = 'rgba(' + col + ',0.9)'; ctx.lineWidth = 1.3;
          ctx.setLineDash([5, 4]);
          ctx.beginPath(); ctx.moveTo(PX(pp[0]), yOf(pp[0].p));
          for (let i = 1; i < pp.length - 1; i++) {
            const mx = (PX(pp[i]) + PX(pp[i + 1])) / 2, my = (yOf(pp[i].p) + yOf(pp[i + 1].p)) / 2;
            ctx.quadraticCurveTo(PX(pp[i]), yOf(pp[i].p), mx, my);
          }
          const lastP = pp[pp.length - 1];
          ctx.lineTo(PX(lastP), yOf(lastP.p)); ctx.stroke(); ctx.setLineDash([]);
          // end dot + small arrowhead along final direction
          const ex = PX(lastP), ey = yOf(lastP.p);
          const pvP = pp[pp.length - 3];
          const ang = Math.atan2(ey - yOf(pvP.p), ex - PX(pvP));
          ctx.fillStyle = 'rgba(' + col + ',0.95)';
          ctx.beginPath(); ctx.arc(ex, ey, 2.6, 0, Math.PI * 2); ctx.fill();
          ctx.beginPath();
          ctx.moveTo(ex + Math.cos(ang) * 7, ey + Math.sin(ang) * 7);
          ctx.lineTo(ex + Math.cos(ang + 2.5) * 6, ey + Math.sin(ang + 2.5) * 6);
          ctx.lineTo(ex + Math.cos(ang - 2.5) * 6, ey + Math.sin(ang - 2.5) * 6);
          ctx.closePath(); ctx.fill();
          if (canvas.setAttribute) canvas.setAttribute('data-pattern-projection',
            pat.projection.label.trim() + ' ' + fmtP(pat.projection.endPrice));
        } else if (canvas.removeAttribute) canvas.removeAttribute('data-pattern-projection');
        ctx.restore();
        // label chip: try neckline-right above/below, then corners,
        // avoiding stop/target label rows (labelYs)
        const text = pat.name + ' ' + pat.sim + '%・' + (pat.dir > 0 ? '突破' : '跌破') + fmtP(pat.level);
        ctx.font = 'bold 10px sans-serif';
        const tw = ctx.measureText(text).width + 10;
        const ny = (pat.level >= lo && pat.level <= hi) ? yOf(pat.level) : m.padT + 16;
        const xStart = pat.draw.pts.length ? X(pat.draw.pts[0]) : m.padL;
        const cands = [
          { x: xStart + 6, y: ny - 18 },
          { x: xStart + 6, y: ny + 5 },
          { x: m.padL + 6, y: m.padT + 4 },
          { x: m.padL + 6, y: m.padT + m.mainH - 18 },
          { x: w - m.padR - tw - 58, y: ny - 18 },
        ];
        let spot = cands.find(c => c.y >= m.padT && c.y + 14 <= m.padT + m.mainH &&
          !labelYs.some(used => Math.abs(c.y + 10 - used) < 14)) || cands[2];
        const chipMaxX = m.future ? xOf(bars.length - 1) - tw + 2 : w - m.padR - tw - 2;
        spot = { x: Math.max(m.padL + 2, Math.min(chipMaxX, spot.x)),
                 y: Math.max(m.padT + 2, Math.min(m.padT + m.mainH - 16, spot.y)) };
        ctx.fillStyle = 'rgba(13,17,23,0.8)';
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(spot.x, spot.y, tw, 14, 4); else ctx.rect(spot.x, spot.y, tw, 14);
        ctx.fill();
        ctx.strokeStyle = 'rgba(' + col + ',0.7)'; ctx.lineWidth = 1; ctx.stroke();
        ctx.fillStyle = pat.dir > 0 ? '#ffb3ab' : '#8ff0c0';
        ctx.fillText(text, spot.x + 5, spot.y + 10.5);
        // 成立價/目標 label at projection end, inside future zone,
        // offset away from end dot and stop/target label rows
        if (pat.projection && m.future) {
          const ptext = pat.projection.label + fmtP(pat.projection.endPrice);
          ctx.font = 'bold 10px sans-serif';
          const ptw = ctx.measureText(ptext).width + 10;
          const ex = w - m.padR - 6;
          const ey2 = yOf(pat.projection.endPrice);
          let py = ey2 + (pat.dir > 0 ? -20 : 8);
          if (py < m.padT + 12) py = ey2 + 8; // near top: label below line
          if (py > m.padT + m.mainH - 16) py = ey2 - 20;
          for (const used of labelYs) if (Math.abs(py + 10 - used) < 15) py = used + 6;
          if (Math.abs(py - spot.y) < 16 && ex - ptw < spot.x + tw) py = spot.y + 18;
          py = Math.max(m.padT + 2, Math.min(m.padT + m.mainH - 16, py));
          // right-aligned to future-zone edge; on mobile the label is
          // wider than the zone, so let it extend left (dark chip)
          // instead of clipping at the price axis
          const px = Math.max(m.padL + 2, ex - ptw);
          ctx.fillStyle = 'rgba(13,17,23,0.85)';
          ctx.beginPath();
          if (ctx.roundRect) ctx.roundRect(px, py, ptw, 14, 4); else ctx.rect(px, py, ptw, 14);
          ctx.fill();
          ctx.strokeStyle = 'rgba(' + col + ',0.85)'; ctx.lineWidth = 1; ctx.stroke();
          ctx.fillStyle = pat.dir > 0 ? '#ffb3ab' : '#8ff0c0';
          ctx.fillText(ptext, px + 5, py + 10.5);
        }
      }

      // Red/green prev-limit warning arrow on YESTERDAY's candle
      // (the limit day itself, user 2026-12-24 14:01) — drawn
      // LAST on the main pane (技術線型評比日K, user 2026-12-24 13:45:
      // must be clearly visible there) so MAs/Bollinger/labels never
      // cover it; 28px thick outline arrow, x clamped inside plot (today at
      // right edge), red ▲ = 昨漲停 below that candle, green ▼ = 昨跌停 above it.
      const pla = plaMain;
      if (pla && pla.idx >= m.start && pla.idx < m.end) {
        const tb = bars[pla.idx];
        const ax = Math.max(m.padL + 15, Math.min(w - m.padR - 15, xOf(pla.idx)));
        if (pla.dir === 'down') drawPrevLimitArrow(ctx, ax, Math.max(m.padT + 29, yOf(tb.high) - 4), 'down', 28);
        else drawPrevLimitArrow(ctx, ax, Math.min(m.padT + m.mainH - 29, yOf(tb.low) + 4), 'up', 28);
        canvas.setAttribute('data-prev-limit-arrow', pla.dir);
        canvas.setAttribute('data-prev-limit-bar-date', tb.date || '');
      } else { canvas.removeAttribute && canvas.removeAttribute('data-prev-limit-arrow'); canvas.removeAttribute && canvas.removeAttribute('data-prev-limit-bar-date'); }

      // 日K買賣點 markers: buy red ▲ below the candle, sell green ▼
      // above; short label chip, lane-shifted when labels would collide.
      if (showDailySignals) {
        const sigs = dailySignals(bars).filter(sg => sg.idx >= m.start && sg.idx < m.end);
        canvas.setAttribute('data-daily-signals', String(sigs.length));
        const lanes = { buy: [], sell: [] };
        ctx.font = 'bold 9px sans-serif';
        for (const sg of sigs) {
          const b = bars[sg.idx], x = xOf(sg.idx);
          const buy = sg.side === 'buy';
          const tw = ctx.measureText(sg.label).width + 8;
          let lane = 0;
          while (lanes[sg.side].some(L => L.lane === lane && Math.abs(L.x - x) < tw + 6)) lane++;
          lanes[sg.side].push({ x, lane });
          const tipY = buy ? yOf(b.low) + 4 : yOf(b.high) - 4;
          const chipY = buy ? tipY + 7 + lane * 15 : tipY - 7 - lane * 15 - 13;
          ctx.fillStyle = buy ? '#FF2D20' : '#00C853';
          ctx.beginPath();
          if (buy) { ctx.moveTo(x, tipY); ctx.lineTo(x - 5, tipY + 7); ctx.lineTo(x + 5, tipY + 7); }
          else { ctx.moveTo(x, tipY); ctx.lineTo(x - 5, tipY - 7); ctx.lineTo(x + 5, tipY - 7); }
          ctx.closePath(); ctx.fill();
          ctx.strokeStyle = '#111'; ctx.lineWidth = 1; ctx.stroke();
          const cx = Math.max(m.padL, Math.min(w - m.padR - tw, x - tw / 2));
          const cy = Math.max(m.padT, Math.min(m.padT + m.mainH - 13, chipY));
          ctx.fillStyle = buy ? 'rgba(139,0,0,0.92)' : 'rgba(0,77,26,0.92)';
          ctx.beginPath();
          if (ctx.roundRect) ctx.roundRect(cx, cy, tw, 13, 3); else ctx.rect(cx, cy, tw, 13);
          ctx.fill();
          ctx.fillStyle = '#fff';
          ctx.fillText(sg.label, cx + 4, cy + 10);
        }
      } else if (canvas.removeAttribute) canvas.removeAttribute('data-daily-signals');

      drawSubplot(m, xOf);
      // selected crosshair: vertical through main+subplot, horizontal
      // at the selected close to the right-axis price badge.
      if (selected >= m.start && selected < m.end) {
        const b = bars[selected];
        drawCrosshair(ctx, { x: xOf(selected), y: yOf(b.close), w, h, padL: m.padL, padR: m.padR, padT: m.padT,
          priceText: fmtP(b.close), labelText: b.date.slice(5).replace('-', '/') });
        canvas.setAttribute('data-crosshair-price', fmtP(b.close));
        canvas.setAttribute('data-crosshair-label', b.date);
      }
      // date labels
      ctx.fillStyle = TEXT; ctx.font = '10px sans-serif';
      const step = Math.max(1, Math.floor((m.end - m.start) / 4));
      for (let i = m.start; i < m.end; i += step) {
        ctx.fillText(bars[i].date.slice(5).replace('-', '/'), xOf(i) - 14, m.h - 4);
      }
    }

    function drawSubplot(m, xOf) {
      const top = m.subTop, h = m.subH;
      ctx.strokeStyle = GRID; ctx.strokeRect(m.padL, top, m.w - m.padL - m.padR, h);
      ctx.font = '10px sans-serif';
      const label = { volume: '成交量', macd: 'MACD', kd: 'KD', rsi: 'RSI', insti: '法人買賣超（張）', holder: '大戶持股比率 %' }[subplot] || '';
      ctx.fillStyle = TEXT; ctx.fillText(label, m.padL + 4, top + 11);
      const vis = bars.slice(m.start, m.end);
      const sel = (selected >= 0 && selected < bars.length) ? selected : bars.length - 1;
      const selBar = bars[sel];
      const fmtLots = v => v == null ? '--' : Math.round(v).toLocaleString('en-US');
      if (subplot === 'volume') {
        const maxV = Math.max(...vis.map(b => b.volumeShares), 1);
        vis.forEach((b, i) => {
          const gi = m.start + i;
          const bh = b.volumeShares / maxV * (h - 16);
          ctx.fillStyle = b.close >= b.open ? UP : DOWN;
          const bw = Math.max(1, Math.min(10, m.slot * 0.62));
          ctx.fillRect(xOf(gi) - bw / 2, top + h - bh, bw, bh);
        });
        // 5-day average volume line (APK volume pane)
        const vols = bars.map(b => b.volumeShares);
        const vma5 = global.Indicators.sma(vols, 5);
        ctx.strokeStyle = '#f2cc60'; ctx.lineWidth = 1.2; ctx.beginPath();
        let st = false;
        for (let i = m.start; i < m.end; i++) {
          if (vma5[i] == null) continue;
          const x = xOf(i), y = top + h - vma5[i] / maxV * (h - 16);
          if (!st) { ctx.moveTo(x, y); st = true; } else ctx.lineTo(x, y);
        }
        ctx.stroke();
        const monthAvg = vols.slice(Math.max(0, sel - 19), sel + 1).reduce((s, v) => s + v, 0) / Math.min(20, sel + 1);
        const volState = selBar.volumeShares >= monthAvg * 1.5 ? '爆量' : selBar.volumeShares >= monthAvg * 1.1 ? '量增' : selBar.volumeShares <= monthAvg * 0.6 ? '量縮' : '量平';
        ctx.fillStyle = TEXT;
        ctx.fillText('量 ' + fmtLots(selBar.volumeShares / 1000) + ' 張・5日均 ' + fmtLots((vma5[sel] || 0) / 1000) + '・月均量狀態 ' + volState, m.padL + 52, top + 11);
      } else if (subplot === 'macd') {
        const closes = bars.map(b => b.close);
        const mc = global.Indicators.macd(closes);
        let mx = 0;
        for (let i = m.start; i < m.end; i++) {
          for (const v of [mc.dif[i], mc.signal[i], mc.hist[i]]) if (v != null) mx = Math.max(mx, Math.abs(v));
        }
        mx = mx || 1;
        const yOf = v => top + h / 2 - v / mx * (h / 2 - 6);
        ctx.strokeStyle = GRID; ctx.beginPath(); ctx.moveTo(m.padL, yOf(0)); ctx.lineTo(m.w - m.padR, yOf(0)); ctx.stroke();
        for (let i = m.start; i < m.end; i++) {
          if (mc.hist[i] == null) continue;
          ctx.fillStyle = mc.hist[i] >= 0 ? UP : DOWN;
          const bw = Math.max(1, Math.min(8, m.slot * 0.5));
          ctx.fillRect(xOf(i) - bw / 2, Math.min(yOf(0), yOf(mc.hist[i])), bw, Math.abs(yOf(mc.hist[i]) - yOf(0)));
        }
        const line = (series, color) => {
          ctx.strokeStyle = color; ctx.beginPath(); let st = false;
          for (let i = m.start; i < m.end; i++) { if (series[i] == null) continue; const x = xOf(i), y = yOf(series[i]); if (!st) { ctx.moveTo(x, y); st = true; } else ctx.lineTo(x, y); }
          ctx.stroke();
        };
        line(mc.dif, '#58a6ff'); line(mc.signal, '#f0b429');
        ctx.fillStyle = TEXT;
        ctx.fillText('DIF ' + (mc.dif[sel] != null ? mc.dif[sel].toFixed(2) : '--') + '・MACD ' + (mc.signal[sel] != null ? mc.signal[sel].toFixed(2) : '--') + '・OSC ' + (mc.hist[sel] != null ? mc.hist[sel].toFixed(2) : '--'), m.padL + 40, top + 11);
      } else if (subplot === 'kd' || subplot === 'rsi') {
        const closes = bars.map(b => b.close);
        let s1, s2 = null, c1 = '#58a6ff', c2 = '#f0b429';
        if (subplot === 'kd') { const r = global.Indicators.kd(bars); s1 = r.ks; s2 = r.ds; }
        else s1 = global.Indicators.rsi(closes, 14);
        const yOf = v => top + h - 4 - v / 100 * (h - 18);
        for (const g of [20, 50, 80]) {
          ctx.strokeStyle = GRID; ctx.beginPath(); ctx.moveTo(m.padL, yOf(g)); ctx.lineTo(m.w - m.padR, yOf(g)); ctx.stroke();
          ctx.fillStyle = TEXT; ctx.fillText(String(g), m.w - m.padR + 4, yOf(g) + 3);
        }
        const line = (series, color) => {
          ctx.strokeStyle = color; ctx.beginPath(); let st = false;
          for (let i = m.start; i < m.end; i++) { if (series[i] == null) continue; const x = xOf(i), y = yOf(series[i]); if (!st) { ctx.moveTo(x, y); st = true; } else ctx.lineTo(x, y); }
          ctx.stroke();
        };
        line(s1, c1); if (s2) line(s2, c2);
        ctx.fillStyle = TEXT;
        ctx.fillText(subplot === 'kd'
          ? 'K ' + (s1[sel] != null ? s1[sel].toFixed(1) : '--') + '・D ' + (s2 && s2[sel] != null ? s2[sel].toFixed(1) : '--')
          : 'RSI ' + (s1[sel] != null ? s1[sel].toFixed(1) : '--'), m.padL + 34, top + 11);
      } else if (subplot === 'insti') {
        let mx = 1;
        for (const b of vis) { const d = instiByDate[b.date]; if (d) mx = Math.max(mx, Math.abs(d.foreign || 0), Math.abs(d.trust || 0), Math.abs(d.dealer || 0)); }
        const y0 = top + h / 2;
        const yOf = v => y0 - v / mx * (h / 2 - 8);
        ctx.strokeStyle = GRID; ctx.beginPath(); ctx.moveTo(m.padL, y0); ctx.lineTo(m.w - m.padR, y0); ctx.stroke();
        // APK drawInstiPane: three side-by-side bars per day (foreign/trust/
        // dealer), direction-colored with alpha 255/190/140.
        vis.forEach((b, i) => {
          const d = instiByDate[b.date];
          if (!d) return;
          const gi = m.start + i;
          const bw = Math.max(1, m.slot * 0.2);
          const series = [d.foreign || 0, d.trust || 0, d.dealer || 0];
          series.forEach((v, j) => {
            if (v === 0) return;
            ctx.globalAlpha = [1, 190 / 255, 140 / 255][j];
            ctx.fillStyle = v > 0 ? UP : DOWN;
            const bx = xOf(gi) + (j - 1) * (bw + 1);
            ctx.fillRect(bx - bw / 2, Math.min(y0, yOf(v)), bw, Math.max(1, Math.abs(yOf(v) - y0)));
          });
          ctx.globalAlpha = 1;
        });
        const selB = bars[selected] || vis[vis.length - 1];
        const sd = selB ? instiByDate[selB.date] : null;
        const sgn = v => v == null ? '--' : (v > 0 ? '+' : '') + v.toLocaleString('en-US');
        ctx.fillStyle = TEXT;
        ctx.fillText('法人買賣超（張）外資 ' + sgn(sd && sd.foreign) + ' 投信 ' + sgn(sd && sd.trust) + ' 自營 ' + sgn(sd && sd.dealer), m.padL + 60, top + 11);
      } else if (subplot === 'holder') {
        const pts = [];
        for (let i = m.start; i < m.end; i++) {
          const v = holderByDate[bars[i].date];
          if (v != null) pts.push([i, v]);
        }
        if (!pts.length) { ctx.fillStyle = TEXT; ctx.fillText('大戶持股比率僅有週資料點（見大戶排行）', m.padL + 60, top + 11); return; }
        let mn = Math.min(...pts.map(p => p[1])), mx = Math.max(...pts.map(p => p[1]));
        if (mx - mn < 0.5) { mx += 0.25; mn -= 0.25; }
        const yOf = v => top + h - 6 - (v - mn) / (mx - mn) * (h - 20);
        ctx.strokeStyle = '#58a6ff'; ctx.beginPath();
        pts.forEach(([i, v], j) => { const x = xOf(i), y = yOf(v); if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
        ctx.stroke();
        ctx.fillStyle = '#58a6ff';
        for (const [i, v] of pts) { ctx.beginPath(); ctx.arc(xOf(i), yOf(v), 2.5, 0, Math.PI * 2); ctx.fill(); }
      }
    }

    // ---- pointer interaction: drag pan/select, pinch zoom, wheel, dblclick reset ----
    let pointers = new Map();
    let lastPinchDist = null, dragStart = null, lastTap = 0;
    canvas.addEventListener('pointerdown', e => {
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (pointers.size === 1) {
        // Touch/pen drag scrubs the crosshair (broker style); mouse
        // drag pans, mouse hover moves the crosshair.
        dragStart = { x: e.offsetX, end: viewEnd, moved: false, mode: e.pointerType === 'mouse' ? 'pan' : 'scrub' };
        if (dragStart.mode === 'scrub') selectAt(e.offsetX);
      }
      lastPinchDist = null;
    });
    canvas.addEventListener('pointermove', e => {
      if (!pointers.has(e.pointerId)) {
        if (e.pointerType === 'mouse') selectAt(e.offsetX);
        return;
      }
      pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (pointers.size === 2) {
        const pts = [...pointers.values()];
        const dist = Math.abs(pts[0].x - pts[1].x);
        if (lastPinchDist != null && dist > 0) {
          const m = metrics();
          const centerIdx = m ? m.start + Math.floor(((pts[0].x + pts[1].x) / 2 - m.padL) / m.slot) : null;
          zoom(lastPinchDist / dist, centerIdx);
        }
        lastPinchDist = dist;
        if (dragStart) dragStart.moved = true;
      } else if (dragStart) {
        if (Math.abs(e.offsetX - dragStart.x) > 6) dragStart.moved = true;
        if (dragStart.mode === 'scrub') { selectAt(e.offsetX); return; }
        const m = metrics();
        if (!m) return;
        const dxBars = Math.round((dragStart.x - e.offsetX) / m.slot);
        viewEnd = dragStart.end + dxBars;
        clampView(); draw();
      }
    });
    function endPointer(e) {
      const wasTap = dragStart && !dragStart.moved && pointers.size === 1;
      pointers.delete(e.pointerId);
      if (wasTap) {
        const now = Date.now();
        if (now - lastTap < 350) { resetView(); lastTap = 0; }
        else { selectAt(e.offsetX); lastTap = now; }
      }
      if (pointers.size === 0) dragStart = null;
      lastPinchDist = null;
    }
    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', endPointer);
    canvas.addEventListener('wheel', e => {
      e.preventDefault();
      const m = metrics();
      const centerIdx = m ? m.start + Math.floor((e.offsetX - m.padL) / m.slot) : null;
      zoom(e.deltaY > 0 ? 1.15 : 0.87, centerIdx);
    }, { passive: false });
    canvas.style.touchAction = 'none';

    return { setData, updateBars, setSubplot, setLevels, resetView, draw, zoom, panBars };
  }

  // Split the intraday price line into red/green runs vs prev close
  // (user 2026-12-22 19:10: above yesterday red, below green,
  // alternating within the day). Crossing points are interpolated
  // so the color flips exactly on the prev-close dashed line.
  // Returns [{up, pts:[{epochSec, close}]}]; no prevClose -> one
  // red run. Points exactly on prevClose count as up (red).
  function lineSegments(points, prevClose) {
    const pts = (points || []).filter(p => p && isFinite(p.epochSec) && isFinite(p.close));
    if (!pts.length) return [];
    if (!(prevClose > 0)) return [{ up: true, pts: pts.slice() }];
    const segs = [];
    let cur = { up: pts[0].close >= prevClose, pts: [pts[0]] };
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const aUp = a.close >= prevClose, bUp = b.close >= prevClose;
      if (aUp === bUp) { cur.pts.push(b); continue; }
      // crossing between a and b: interpolate epoch at prevClose
      const t = (prevClose - a.close) / (b.close - a.close);
      const cross = { epochSec: a.epochSec + t * (b.epochSec - a.epochSec), close: prevClose };
      cur.pts.push(cross);
      segs.push(cur);
      cur = { up: bUp, pts: [cross, b] };
    }
    segs.push(cur);
    return segs;
  }

  // X-axis span (minutes) for the intraday chart: original fixed
  // full-session axis (user 2026-12-23 09:46: 「改成全日軸好了就是
  // 最原版的，我比較習慣」— progressive 60/90-min axis tried same
  // morning, felt too wide/stretched, reverted). 270-min TW session;
  // longer spans (TXF night, US) pass through unchanged. The price
  // line itself is still 1-min resolution from 09:00.
  function axisMinutes(elapsedMin, sessionMinutes) {
    const base = sessionMinutes > 0 ? sessionMinutes : 270;
    if (!(elapsedMin > 0)) return base;
    return Math.max(base, elapsedMin);
  }

  // ---- intraday minute chart (price + VWAP + prevClose + markers) ----
  // opts: { markers, indexMode, showMarkers, onMarkerTap, dateLabel }
  // Markers mirror APK MinuteChartView v42/v43: red ▲ 買 below the point,
  // green ▼ 賣 above; index mode labels 轉強/轉弱; chips de-overlapped.
  // Attack-volume 4-min buckets from 1-min points (user restored
  // 2026-12-25: original yellow ▼ above volume bars, 圖一 大聯大
  // style; no wide red blocks. Red ▲ remains 突破買 only).
  // Same definition as ranking mini chart — bucket volume >= 2.5x
  // median of prior up-to-12 buckets, opening bucket excluded from
  // baseline and never flagged, >=4 prior buckets required.
  function attackVolBuckets(points, start) {
    const buckets = [];
    for (const p of points || []) {
      if (!(p.volume > 0) || p.epochSec < start) continue;
      const i = Math.floor((p.epochSec - start) / 240);
      while (buckets.length <= i) buckets.push({ vol: 0, maxEpoch: null, maxVol: 0 });
      const b = buckets[i];
      b.vol += p.volume;
      if (p.volume > b.maxVol) { b.maxVol = p.volume; b.maxEpoch = p.epochSec; }
    }
    return buckets.map((b, i) => {
      let attack = false;
      if (i >= 5 && b.vol > 0) {
        const prior = buckets.slice(Math.max(1, i - 12), i).map(x => x.vol).filter(v => v > 0);
        if (prior.length >= 4) {
          const sorted = prior.slice().sort((a, c) => a - c);
          const med = sorted[Math.floor(sorted.length / 2)];
          attack = med > 0 && b.vol >= 2.5 * med;
        }
      }
      return { vol: b.vol, maxEpoch: b.maxEpoch, maxVol: b.maxVol, attack };
    });
  }

  // US regular-session window (user 2026-12-23 23:41: 「美股這邊抓
  // 美股日盤時候就好，不然擠在右邊好怪」): axis = 09:30–16:00 ET
  // (390 min), DST-aware via Intl America/New_York — Taipei labels
  // 22:30–05:00 winter / 21:30–04:00 summer. Session date = ET date
  // of last point, previous ET day when last point is before 09:30 ET
  // (overnight Taipei = after US close). Returns epoch seconds.
  function usSessionStartEpoch(lastEpoch) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    }).formatToParts(new Date(lastEpoch * 1000));
    const g = t => +parts.find(p => p.type === t).value;
    const wallAsUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour') % 24, g('minute'), g('second')) / 1000;
    const offset = wallAsUtc - lastEpoch; // ET wall - UTC (DST aware)
    let startWall = Date.UTC(g('year'), g('month') - 1, g('day'), 9, 30) / 1000;
    if (g('hour') % 24 * 60 + g('minute') < 570) startWall -= 86400;
    return startWall - offset;
  }

  function drawMinutes(canvas, points, prevClose, opts) {
    opts = opts || {};
    const ctx = canvas.getContext('2d');
    const dpr = global.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    // Defensive: drop non-finite points and keep only the latest session,
    // so a multi-day or partially corrupt series can never blank the canvas.
    points = (points || []).filter(p => p && isFinite(p.epochSec) && p.close > 0 && isFinite(p.close))
      .map(p => ({ epochSec: p.epochSec, open: p.open ?? p.close, high: p.high ?? p.close, low: p.low ?? p.close, close: p.close, volume: p.volume || 0 }))
      .sort((a, b) => a.epochSec - b.epochSec);
    if (!points.length) {
      ctx.fillStyle = TEXT; ctx.font = '13px sans-serif';
      ctx.fillText('分時資料載入中或今日尚無交易', 12, 24);
      return;
    }
    const padL = 4, padR = 46, padT = 8, padB = 16;
    const lastEpoch = points[points.length - 1].epochSec;
    let start = opts.sessionStart != null ? opts.sessionStart
      : opts.usSession ? usSessionStartEpoch(lastEpoch)
      : global.TaipeiTime.sessionStartEpoch(lastEpoch);
    if (lastEpoch < start) start -= 18 * 3600; // TXF night session (prev 15:00)
    if (opts.usSession) opts.sessionMinutes = 390;
    const sessEnd = start + (opts.sessionMinutes || 270) * 60 + 180;
    const allPoints = points;
    points = points.filter(p => p.epochSec >= start && p.epochSec <= (opts.usSession ? sessEnd : Math.max(sessEnd, lastEpoch)));
    if (!points.length && opts.usSession) {
      // Premarket-only series: anchor axis at first point, still 390.
      start = allPoints[0].epochSec;
      points = allPoints.filter(p => p.epochSec <= start + 390 * 60 + 180);
    }
    if (!points.length) {
      ctx.fillStyle = TEXT; ctx.font = '13px sans-serif';
      ctx.fillText('分時資料載入中或今日尚無交易', 12, 24);
      return;
    }
    // Full-session x-axis (original; user 2026-12-23 09:46 reverted
    // the progressive axis tried that morning — too wide, prefers
    // the original). 1-min points from 09:00 still drawn as fetched.
    const totalMin = axisMinutes(Math.ceil((points[points.length - 1].epochSec - start) / 60), opts.sessionMinutes);
    canvas.setAttribute('data-minutes-points', String(points.length));
    canvas.setAttribute('data-axis-minutes', String(totalMin));
    let hi = -Infinity, lo = Infinity;
    let pv = 0, vol = 0;
    const vwapPts = [];
    for (const p of points) {
      hi = Math.max(hi, p.high); lo = Math.min(lo, p.low);
      if (p.volume > 0) { pv += ((p.high + p.low + p.close) / 3) * p.volume; vol += p.volume; }
      vwapPts.push(vol > 0 ? pv / vol : null);
    }
    // 四分MA5 overlay (user 2026-12-21 MA5×VWAP signal): MA5 of the
    // 5-min closes, drawn only when the signal toggle is on
    // (opts.showMa5 from renderMinutesWithSignals).
    let ma5Pts = [];
    if (opts.showMa5 && global.IntradaySignals && global.IntradaySignals.aggregate) {
      ma5Pts = global.IntradaySignals.aggregate(points, start)
        .filter(b => b.ma5 != null && isFinite(b.ma5));
      for (const b of ma5Pts) { hi = Math.max(hi, b.ma5); lo = Math.min(lo, b.ma5); }
    }
    canvas.setAttribute('data-ma5-points', String(ma5Pts.length));
    if (prevClose) { hi = Math.max(hi, prevClose); lo = Math.min(lo, prevClose); }
    // Replay fixed axis (user 2026-12-31: 回放時價格上下限固定住，
    // 右邊價格不要跳來跳去): caller passes the FULL-day range, so
    // the right-hand price scale stays identical from 09:00 to
    // 13:30 instead of rescaling as new highs/lows print.
    if (opts.fixedRange && isFinite(opts.fixedRange.hi) && isFinite(opts.fixedRange.lo) && opts.fixedRange.hi > opts.fixedRange.lo) {
      hi = Math.max(hi, opts.fixedRange.hi); lo = Math.min(lo, opts.fixedRange.lo);
    }
    if (!isFinite(hi) || !isFinite(lo) || hi <= lo) { const c = points[points.length - 1].close; hi = c * 1.01 + 1; lo = c * 0.99 - 1; }
    const pad = (hi - lo) * 0.08 || 1; hi += pad; lo -= pad;
    canvas.setAttribute('data-axis-hi', hi.toFixed(4));
    canvas.setAttribute('data-axis-lo', lo.toFixed(4));
    // Volume subplot (user 2026-12-22 「幫我加成交量上去 好判斷」):
    // 1-min bars from the same minutes source, bottom ~20% of the
    // plot, x-aligned with price. Missing minutes stay gaps (no
    // fake bars); no volume data -> full-height price chart.
    const hasVol = opts.showVolume !== false && points.some(p => p.volume > 0);
    const plotH = h - padT - padB;
    const volH = hasVol ? Math.max(18, Math.round(plotH * 0.20)) : 0;
    const volGap = hasVol ? 4 : 0;
    const priceH = plotH - volH - volGap;
    const volTop = padT + priceH + volGap;
    const volBase = volTop + volH;
    const xOf = epoch => padL + Math.min(1, Math.max(0, (epoch - start) / (totalMin * 60))) * (w - padL - padR);
    const yOf = v => padT + (hi - v) / (hi - lo) * priceH;
    ctx.font = '10px sans-serif';
    for (let g = 0; g <= 3; g++) {
      const v = lo + (hi - lo) * g / 3;
      ctx.strokeStyle = GRID; ctx.beginPath(); ctx.moveTo(padL, yOf(v)); ctx.lineTo(w - padR, yOf(v)); ctx.stroke();
      ctx.fillStyle = TEXT; ctx.fillText(fmtP(v), w - padR + 4, yOf(v) + 3);
    }
    if (prevClose) {
      ctx.strokeStyle = 'rgba(240,180,41,0.6)'; ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(padL, yOf(prevClose)); ctx.lineTo(w - padR, yOf(prevClose)); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#f0b429'; ctx.fillText('昨收', padL + 4, yOf(prevClose) - 3);
    }
    // 兩分MA5 overlay (user 2026-12-30): like 四分MA5,
    // ONE line — MA5 of completed 2-min closes — NOT candles.
    // Toggle via opts.show2MinK (default off). Purple vs orange 四分.
    let ma2Pts = [];
    if (opts.show2MinK) {
      const closes2 = [];
      const byIdx = new Map();
      points.forEach((p, pi) => {
        const i = Math.floor((p.epochSec - start) / 120);
        if (i >= 0) byIdx.set(i, { close: p.close, vwap: vwapPts[pi] }); // last in bucket wins
      });
      const lastEpoch = points[points.length - 1].epochSec;
      for (const i of [...byIdx.keys()].sort((a, b) => a - b)) {
        const endEpoch = start + (i + 1) * 120;
        if (endEpoch > lastEpoch + 1) continue; // bucket not closed yet
        closes2.push(byIdx.get(i).close);
        if (closes2.length >= 5) {
          const ma5 = closes2.slice(-5).reduce((a, b) => a + b, 0) / 5;
          ma2Pts.push({ endEpoch, ma5, vwap: byIdx.get(i).vwap, price: byIdx.get(i).close });
        }
      }
    }
    canvas.setAttribute('data-2min-ma5-points', String(ma2Pts.length));
    canvas.removeAttribute && canvas.removeAttribute('data-3min-bars');
    const last = points[points.length - 1].close;
    // Price line red above prev close / green below, split at
    // crossings (user 2026-12-22 19:10 聯發科： morning red,
    // afternoon green — not one color for the whole day).
    const lineSegs = lineSegments(points, prevClose);
    ctx.lineWidth = 1.6; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    for (const seg of lineSegs) {
      ctx.strokeStyle = seg.up ? UP : DOWN;
      ctx.beginPath();
      seg.pts.forEach((p, i) => { const x = xOf(p.epochSec), y = yOf(p.close); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
      ctx.stroke();
    }
    canvas.setAttribute('data-line-segments', String(lineSegs.length));
    canvas.setAttribute('data-line-up-segments', String(lineSegs.filter(s => s.up).length));
    ctx.strokeStyle = '#58a6ff'; ctx.lineWidth = 1.1; ctx.beginPath();
    let st = false;
    points.forEach((p, i) => { const v = vwapPts[i]; if (v == null) return; const x = xOf(p.epochSec), y = yOf(v); if (!st) { ctx.moveTo(x, y); st = true; } else ctx.lineTo(x, y); });
    ctx.stroke();
    if (ma5Pts.length) {
      ctx.strokeStyle = '#f0883e'; ctx.lineWidth = 1.1; ctx.beginPath();
      ma5Pts.forEach((b, i) => { const x = xOf(b.endEpoch), y = yOf(b.ma5); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
      ctx.stroke();
      ctx.font = '10px sans-serif';
      ctx.fillStyle = '#58a6ff'; ctx.fillText('均價線', padL + 4, padT + 10);
      ctx.fillStyle = '#f0883e'; ctx.fillText('四分MA5', padL + 4, padT + 22);
      if (ma2Pts.length) { ctx.fillStyle = '#bc8cff'; ctx.fillText('兩分MA5', padL + 4, padT + 34); }
    } else if (ma2Pts.length) {
      ctx.font = '10px sans-serif';
      ctx.fillStyle = '#58a6ff'; ctx.fillText('均價線', padL + 4, padT + 10);
      ctx.fillStyle = '#bc8cff'; ctx.fillText('兩分MA5', padL + 4, padT + 22);
    }
    if (ma2Pts.length) {
      ctx.strokeStyle = '#bc8cff'; ctx.lineWidth = 1.1; ctx.beginPath();
      ma2Pts.forEach((b, i) => { const x = xOf(b.endEpoch), y = yOf(b.ma5); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
      ctx.stroke();
      // 兩分搶買 marker (user 2026-12-30): first 2-min MA5 gap-long
      // trigger (gap>=0.2% + both lines rising vs ~12min ago), same
      // definition as 兩分預警; early-layout observation only.
      let grab = null;
      for (let i = 6; i < ma2Pts.length; i++) {
        const b = ma2Pts[i], prev = ma2Pts[i - 6];
        if (b.vwap > 0 && prev.vwap > 0 && (b.ma5 - b.vwap) / b.vwap >= 0.002 && b.ma5 > prev.ma5 && b.vwap > prev.vwap) { grab = b; break; }
      }
      canvas.setAttribute('data-2min-grab-buy', grab ? String(grab.endEpoch) : '');
      if (grab) {
        const gx = xOf(grab.endEpoch), gy = yOf(grab.price);
        ctx.fillStyle = '#bc8cff'; ctx.beginPath(); ctx.arc(gx, gy, 3.5, 0, Math.PI * 2); ctx.fill();
        ctx.font = 'bold 10px sans-serif';
        const tw = ctx.measureText('搶買').width + 10;
        const bx = Math.max(padL, Math.min(gx - tw / 2, w - padR - tw));
        const by = Math.max(padT, gy - 22);
        ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(bx, by, tw, 15, 4); else ctx.rect(bx, by, tw, 15); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.fillText('搶買', bx + 5, by + 11);
      }
    } else canvas.setAttribute('data-2min-grab-buy', '');
    // 移動停利線：ONLY for stocks with a 突破買 (user 2026-12-24/26
    // 「移動停利只會在有突破買之後才會開始計算」「只標有突破買的
    // 個股」). Penguin breakout-rule holdings use the ledger level
    // (opts.penguinTrailing, carried overnight, single source with
    // the exit decision) and it wins over the breakout-derived line
    // — never two lines. Legacy penguin holdings never pass
    // penguinTrailing. 開口翻多 merged markers are not 突破買.
    if (canvas.removeAttribute) {
      canvas.removeAttribute('data-trailing-stop');
      canvas.removeAttribute('data-trailing-from');
      canvas.removeAttribute('data-trailing-source');
    }
    let trailBadge = null;
    {
      let trail = null, trailFrom = null, trailLabel = '移動停利', trailSource = null;
      if (opts.penguinTrailing && isFinite(opts.penguinTrailing.level)) {
        trail = opts.penguinTrailing.level;
        trailLabel = opts.penguinTrailing.label || '企鵝移動停利';
        trailSource = 'penguin-ledger';
        if (!opts.fixedRange) { hi = Math.max(hi, trail * 1.002); lo = Math.min(lo, trail * 0.998); }
      } else if (opts.showMa5) {
        const breakouts = (opts.showMarkers === false ? [] : (opts.markers || []))
          .filter(m => m && global.IntradaySignals && global.IntradaySignals.isBreakoutBuySignal(m) && isFinite(m.epochSec));
        const lastBreakout = breakouts.length ? breakouts.reduce((a, b) => (b.epochSec > a.epochSec ? b : a)) : null;
        if (lastBreakout) {
          let postHi = isFinite(lastBreakout.price) ? lastBreakout.price : -Infinity;
          for (const pt of points) if (pt.epochSec >= lastBreakout.epochSec) postHi = Math.max(postHi, pt.high);
          trail = postHi * 0.98;
          trailFrom = lastBreakout.epochSec;
          trailSource = 'breakout';
        }
      }
      if (trail != null && isFinite(trail) && trail > lo && trail < hi) {
        ctx.strokeStyle = 'rgba(240,180,41,0.85)'; ctx.lineWidth = 1; ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(trailFrom != null ? xOf(trailFrom) : padL, yOf(trail));
        ctx.lineTo(w - padR, yOf(trail)); ctx.stroke();
        ctx.setLineDash([]);
        // Label badge is drawn at the very end of drawMinutes, AFTER
        // volume bars and ALL signal marker chips, so no 觀察/買/賣
        // chip can cover the trailing number (2026-12-26 欣興 3037:
        // badge drawn before markers was occluded mid-text).
        trailBadge = { text: trailLabel + ' ' + fmtP(trail), y: yOf(trail) };
        canvas.setAttribute('data-trailing-stop', String(trail));
        canvas.setAttribute('data-trailing-source', trailSource);
        if (trailFrom != null) canvas.setAttribute('data-trailing-from', String(trailFrom));
      }
    }
    // high/low labels (APK parity)
    let hiP = points[0], loP = points[0];
    for (const p of points) { if (p.high > hiP.high) hiP = p; if (p.low < loP.low) loP = p; }
    ctx.font = 'bold 10px sans-serif';
    ctx.fillStyle = UP; ctx.fillText('高 ' + fmtP(hiP.high), Math.min(Math.max(xOf(hiP.epochSec), ma5Pts.length ? padL + 76 : padL), w - padR - 62), Math.max(yOf(hiP.high) - 3, 10));
    ctx.fillStyle = DOWN; ctx.fillText('低 ' + fmtP(loP.low), Math.min(xOf(loP.epochSec), w - padR - 62), Math.min(yOf(loP.low) + 11, padT + priceH));
    // latest price tag
    ctx.fillStyle = prevClose && last < prevClose ? DOWN : UP;
    const tag = fmtP(last);
    const tagW = ctx.measureText(tag).width + 8;
    ctx.beginPath(); ctx.roundRect(w - padR - tagW - 2, yOf(last) - 7, tagW, 14, 4); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillText(tag, w - padR - tagW + 2, yOf(last) + 3);
    // volume bars: direction = bar close vs previous bar close
    // (first bar vs prevClose, else its open); up red / down green /
    // flat gray, broker style. Scale = max 1-min volume, labeled
    // at the right in 張 (opts.volUnit overrides, '' hides unit).
    let volBars = 0, volMax = 0;
    if (hasVol) {
      // Scale = 98th percentile of 1-min volumes: the 13:30 closing
      // auction bar routinely dwarfs intraday bars and would flatten
      // the morning attack/washout read. Taller bars cap at full
      // height; the axis label shows the scale value.
      const vols = points.map(p => p.volume).filter(v => v > 0).sort((a, b) => a - b);
      volMax = vols[Math.min(vols.length - 1, Math.floor(vols.length * 0.98))] || 0;
      if (opts.fixedVolMax > 0) volMax = opts.fixedVolMax; // replay: volume scale fixed too
      ctx.strokeStyle = GRID; ctx.beginPath();
      ctx.moveTo(padL, volTop - volGap / 2); ctx.lineTo(w - padR, volTop - volGap / 2); ctx.stroke();
      const barW = Math.max(1, (w - padL - padR) / totalMin * 0.8);
      let prevC = prevClose > 0 ? prevClose : null;
      for (const p of points) {
        if (p.volume > 0 && volMax > 0) {
          const ref = prevC != null ? prevC : p.open;
          ctx.fillStyle = p.close > ref ? 'rgba(248,81,73,0.75)' : p.close < ref ? 'rgba(63,185,80,0.75)' : 'rgba(139,148,158,0.6)';
          const bh = Math.max(1, Math.min(1, p.volume / volMax) * volH);
          ctx.fillRect(xOf(p.epochSec) - barW / 2, volBase - bh, barW, bh);
          volBars++;
        }
        prevC = p.close;
      }
      const unit = opts.volUnit != null ? opts.volUnit : '張';
      const maxTxt = (volMax >= 10000 ? (volMax / 10000).toFixed(1) + '萬' : String(Math.round(volMax))) + unit;
      // Yellow ▼ above attack-volume buckets (original marking,
      // restored 2026-12-25): tip at the bucket's tallest 1-min
      // bar, clamped inside the volume pane.
      let atkArrows = 0;
      for (const b of attackVolBuckets(points, start)) {
        if (!b.attack || b.maxEpoch == null) continue;
        const cx = xOf(b.maxEpoch);
        const bh = Math.max(1, Math.min(1, b.maxVol / volMax) * volH);
        const tipY = Math.max(volTop + 7, Math.min(volBase - 1, volBase - bh - 1));
        ctx.fillStyle = '#ffd60a'; ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.moveTo(cx - 4.5, tipY - 7); ctx.lineTo(cx + 4.5, tipY - 7); ctx.lineTo(cx, tipY);
        ctx.closePath(); ctx.fill(); ctx.stroke();
        atkArrows++;
      }
      canvas.setAttribute('data-attack-arrows', String(atkArrows));
      canvas.removeAttribute('data-attack-bars');
      canvas.removeAttribute('data-attack-buckets');
      ctx.font = '10px sans-serif'; ctx.fillStyle = TEXT;
      ctx.fillText('量', padL + 4, volTop + 10);
      ctx.fillText(maxTxt, w - padR + 4, volTop + 10);
    }
    canvas.setAttribute('data-vol-bars', String(volBars));
    canvas.setAttribute('data-vol-max', String(Math.round(volMax)));
    // intraday markers
    const markers = opts.showMarkers === false ? [] : (opts.markers || []);
    canvas._markerChips = [];
    canvas.setAttribute('data-breakout-triangles', '0');
    if (markers.length && global.IntradaySignals) {
      ctx.font = 'bold 10px sans-serif';
      const anchors = markers.map(m => {
        // 突破買 = engine attackBreakout flag (欣興 3037 11:50 merged
        // onto 站上均價線 marker: type stays original, flag is the
        // breakout). Exact-type check (v1.1.149) hid 42 merged
        // breakouts across 40 codes. Only flip-merged markers
        // （矽力 6415 開口翻多） keep their flip label/dot, no ▲.
        const isBreakoutBuy = global.IntradaySignals.isBreakoutBuySignal(m); // strict: true break + attack proof (2026-12-28)
        const label = opts.indexMode ? (m.buy ? '轉強' : '轉弱') : (isBreakoutBuy ? '突破買' : (m.gapFlip ? '翻多' : (m.gapExpand ? '加碼買' : (m.gapExit ? '縮賣' : (m.pullback ? '回檔' : (m.gapWatch ? '觀察' : (m.early ? '搶買' : (m.buy ? '買' : '賣'))))))));
        return { m, label, isBreakoutBuy, x: xOf(m.epochSec) - padL, y: yOf(m.price) - padT, buy: m.buy, chipW: ctx.measureText(label).width + 10, chipH: 15 };
      });
      // Reserved label rects (plot coords): 均價線/四分MA5 legend
      // top-left, 高/低 labels — chips must not cover them.
      const reserved = [];
      if (ma5Pts.length) reserved.push({ left: 0, top: 0, width: 72, height: 36 });
      reserved.push({ left: Math.min(xOf(hiP.epochSec), w - padR - 62) - padL, top: Math.max(yOf(hiP.high) - 3, 10) - padT - 11, width: 66, height: 14 });
      reserved.push({ left: Math.min(xOf(loP.epochSec), w - padR - 62) - padL, top: Math.min(yOf(loP.low) + 11, padT + priceH) - padT - 11, width: 66, height: 14 });
      const chips = global.IntradaySignals.layoutMarkerChips(anchors, w - padR - padL, priceH, 9, 3, reserved)
        .map(c => ({ left: c.left + padL, top: c.top + padT, width: c.width, height: c.height }));
      anchors.forEach((a, i) => {
        const c = chips[i];
        // Range-bound （盤整洗盤） markers stay visible but gray/dimmed:
        // they are reference noise, not actionable signals.
        // 搶買 light red / 搶賣 light green (user 2026-12-22 17:48):
        // buy/sell family but distinct from solid 買/賣 markers;
        // dark label text for contrast on the pale chip.
        const isEarly = !!(a.m && a.m.early) && !(a.m.rangeBound || a.m.notifyEligible === false);
        // 開口擴大加碼買： deep orange, distinct from solid-red 買 and pale-red 搶買.
        const isGap = !!(a.m && a.m.gapExpand) && !(a.m.rangeBound || a.m.notifyEligible === false);
        const isGapFlip = !!(a.m && a.m.gapFlip) && !(a.m.rangeBound || a.m.notifyEligible === false);
        const isGapExit = !!(a.m && a.m.gapExit) && !(a.m.rangeBound || a.m.notifyEligible === false);
        const color = a.isBreakoutBuy ? UP : ((a.m && !a.m.attackBreakout && (a.m.rangeBound || a.m.notifyEligible === false)) ? '#7d838d' : (isGapFlip ? '#d6336c' : (isGap ? '#e8590c' : (isGapExit ? '#69db7c' : (isEarly ? (a.buy ? '#f3b3ae' : '#a9dcb2') : (a.buy ? UP : DOWN))))));
        const ax = a.x + padL, ay = a.y + padT;
        // leader line when the chip was staggered away from its point
        const chipCx = c.left + c.width / 2;
        const defaultTop = a.buy ? ay + 9 : ay - 9 - c.height;
        if (Math.abs(chipCx - ax) > 4 || Math.abs(c.top - defaultTop) > 4) {
          ctx.strokeStyle = color; ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(ax, a.buy ? ay + 9 : ay - 9);
          ctx.lineTo(chipCx, a.buy ? c.top : c.top + c.height);
          ctx.stroke();
        }
        // Red ▲ triangle ONLY at the 突破買 price point (user
        // 2026-12-25); other markers get a small dot at the anchor.
        ctx.fillStyle = color;
        if (a.isBreakoutBuy) {
          ctx.beginPath();
          ctx.moveTo(ax, ay + 3); ctx.lineTo(ax - 6, ay + 12); ctx.lineTo(ax + 6, ay + 12);
          ctx.closePath(); ctx.fill();
          ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 1; ctx.stroke();
          canvas.setAttribute('data-breakout-triangles', String((+canvas.getAttribute('data-breakout-triangles') || 0) + 1));
        } else {
          ctx.beginPath(); ctx.arc(ax, ay, 3, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = 1; ctx.stroke();
        }
        // chip
        ctx.beginPath(); ctx.roundRect(c.left, c.top, c.width, c.height, 4); ctx.fill();
        ctx.fillStyle = isGapExit ? '#0f3d1c' : (isEarly ? (a.buy ? '#6d130d' : '#0f3d1c') : '#fff'); ctx.fillText(a.label, c.left + 5, c.top + 11);
        canvas._markerChips.push({ marker: a.m, left: c.left, top: c.top, width: c.width, height: c.height });
      });
    }
    if (opts.onMarkerTap && !canvas._markerTapBound) {
      canvas._markerTapBound = true;
      canvas.addEventListener('click', ev => {
        const chips = canvas._markerChips || [];
        if (canvas._crosshairDragged) { canvas._crosshairDragged = false; return; }
        if (!chips.length) return;
        const r = canvas.getBoundingClientRect();
        const x = ev.clientX - r.left, y = ev.clientY - r.top;
        const hit = chips.find(c => x >= c.left - 3 && x <= c.left + c.width + 3 && y >= c.top - 3 && y <= c.top + c.height + 3);
        if (hit && canvas._onMarkerTap) canvas._onMarkerTap(hit.marker);
      });
    }
    canvas._onMarkerTap = opts.onMarkerTap || null;
    // Crosshair scrub (touch drag / mouse hover): nearest 1-min point,
    // horizontal to right-axis price badge, time badge at bottom.
    canvas._minutesGeom = { start, totalMin, padL, padR, w };
    canvas._minutesRender = { points, prevClose, opts };
    if (canvas.style) canvas.style.touchAction = 'pan-y';
    const chEpoch = canvas._crosshairEpoch != null ? canvas._crosshairEpoch : opts.crosshairEpoch;
    if (chEpoch != null && points.length) {
      let near = points[0];
      for (const p of points) if (Math.abs(p.epochSec - chEpoch) < Math.abs(near.epochSec - chEpoch)) near = p;
      const label = global.TaipeiTime.hms(near.epochSec).slice(0, 5);
      drawCrosshair(ctx, { x: xOf(near.epochSec), y: yOf(near.close), w, h, padL, padR, padT,
        priceText: fmtP(near.close), labelText: label });
      canvas.setAttribute('data-crosshair-price', fmtP(near.close));
      canvas.setAttribute('data-crosshair-label', label);
    }
    if (!canvas._crosshairBound) {
      canvas._crosshairBound = true;
      let scrubbing = false, downX = 0;
      const scrubTo = x => {
        const g = canvas._minutesGeom, r = canvas._minutesRender;
        if (!g || !r) return;
        const frac = Math.max(0, Math.min(1, (x - g.padL) / (g.w - g.padL - g.padR)));
        canvas._crosshairEpoch = g.start + frac * g.totalMin * 60;
        drawMinutes(canvas, r.points, r.prevClose, r.opts);
      };
      canvas.addEventListener('pointerdown', e => { scrubbing = true; downX = e.offsetX; canvas._crosshairDragged = false; scrubTo(e.offsetX); });
      canvas.addEventListener('pointermove', e => {
        if (scrubbing) { if (Math.abs(e.offsetX - downX) > 6) canvas._crosshairDragged = true; scrubTo(e.offsetX); }
        else if (e.pointerType === 'mouse') scrubTo(e.offsetX);
      });
      const endScrub = () => { scrubbing = false; };
      canvas.addEventListener('pointerup', endScrub);
      canvas.addEventListener('pointercancel', endScrub);
    }
    // Trailing-stop label badge — TOPMOST layer in the price pane,
    // drawn after volume bars, every signal marker chip and the
    // crosshair, so nothing can occlude the number (2026-12-26
    // 欣興 3037: gray 觀察 chip covered the badge mid-text, only
    // 「移動…59.58」 readable). Dark backing badge; position also
    // collision-shifts away from marker chips and the latest-price
    // tag so it neither hides nor is hidden by them, for every
    // breakout stock, not just 3037.
    if (trailBadge) {
      ctx.font = 'bold 10px sans-serif';
      const bw = ctx.measureText(trailBadge.text).width + 10, bh = 14;
      const obstacles = (canvas._markerChips || []).map(c => ({
        left: c.left, top: c.top, right: c.left + c.width, bottom: c.top + c.height
      }));
      obstacles.push({ left: w - padR - tagW - 2, top: yOf(last) - 7,
        right: w - padR - 2, bottom: yOf(last) + 7 });
      const hit = (x, y) => obstacles.some(o =>
        x < o.right && x + bw > o.left && y < o.bottom && y + bh > o.top);
      const maxX = w - padR - bw - 2, minX = padL + 2;
      const clampY = y => Math.max(padT + 1, Math.min(y, padT + priceH - bh - 1));
      let bx = maxX, by = clampY(trailBadge.y - 16), placed = false;
      // Prefer right-above the line, then right-below, then scan
      // leftward / other rows for the first collision-free spot.
      outer:
      for (const dy of [-16, 2, -32, 18, -48, 34]) {
        const cy = clampY(trailBadge.y + dy);
        for (let cx = maxX; cx >= minX; cx -= 8) {
          if (!hit(cx, cy)) { bx = cx; by = cy; placed = true; break outer; }
        }
      }
      if (!placed) { bx = maxX; by = clampY(trailBadge.y - 16); }
      ctx.fillStyle = 'rgba(13,17,23,0.92)';
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 4); else ctx.rect(bx, by, bw, bh);
      ctx.fill();
      ctx.strokeStyle = 'rgba(240,180,41,0.95)'; ctx.lineWidth = 0.8; ctx.stroke();
      ctx.fillStyle = '#f0b429';
      ctx.fillText(trailBadge.text, bx + 5, by + 10.5);
      canvas.setAttribute('data-trailing-label', trailBadge.text);
      canvas.setAttribute('data-trailing-label-x', String(Math.round(bx)));
      canvas.setAttribute('data-trailing-label-y', String(Math.round(by)));
      canvas.setAttribute('data-trailing-label-overlaps', hit(bx, by) ? '1' : '0');
    }
    ctx.fillStyle = TEXT; ctx.font = '10px sans-serif';
    // hourly time labels, thinned so they never collide (APK thinTimeLabels)
    const labelMins = [];
    for (let m = 0; m < totalMin; m += (totalMin > 400 ? 120 : 60)) labelMins.push(m); // night 15,17,…,05
    labelMins.push(totalMin);
    const hourLabels = labelMins.map(min => ({
      text: global.TaipeiTime.hms(start + min * 60).slice(0, 5),
      cx: xOf(start + min * 60), isEnd: min === totalMin
    }));
    let lastRight = -Infinity;
    const endL = hourLabels[hourLabels.length - 1];
    for (const l of hourLabels) {
      const half = ctx.measureText(l.text).width / 2;
      if (!l.isEnd && (l.cx - half < lastRight + 6 || l.cx + half + 6 > endL.cx - 16)) continue;
      ctx.fillText(l.text, Math.min(Math.max(l.cx - half, padL), w - padR - half * 2), h - 4);
      lastRight = l.cx + half;
    }
  }

  // Mini daily K-bars for list rows （近三個月日K, user 2026-12-21):
  // last ~60 daily candles (red up / green down, thin bodies + wicks)
  // with an amber MA10 overlay. MA10 is computed over the FULL bar
  // series so the first visible points already carry the line when
  // history exists; the line draws only where MA10 is defined.
  // Today's forming bar (isLive) draws in the same colors at 0.85
  // alpha. No prev-close baseline (the day candle beside it owns
  // that job). Returns the number of bars drawn (0 when none) and
  // stamps data-mini-bars / data-mini-last / data-mini-ma10 on the
  // canvas for testability.
  function drawMiniDaily(canvas, bars, opts) {
    opts = opts || {};
    const count = opts.count || 60;
    const ctx = canvas.getContext('2d');
    const dpr = global.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const stamp = (n, last, ma10On) => {
      canvas.setAttribute('data-mini-bars', String(n));
      canvas.setAttribute('data-mini-last', last || '');
      canvas.setAttribute('data-mini-ma10', ma10On ? '1' : '0');
    };
    if (!w || !h) { stamp(0, '', false); return 0; }
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const all = (bars || []).filter(b => b && b.close > 0 && isFinite(b.high) && isFinite(b.low) && isFinite(b.open));
    if (!all.length) { stamp(0, '', false); return 0; }
    const vis = all.slice(-count);
    const startIdx = all.length - vis.length;
    const closes = all.map(b => b.close);
    let ma10 = null;
    if (global.Indicators && global.Indicators.sma) ma10 = global.Indicators.sma(closes, 10);
    else {
      ma10 = closes.map((_, i) => {
        if (i < 9) return null;
        let s = 0; for (let j = i - 9; j <= i; j++) s += closes[j];
        return s / 10;
      });
    }
    let hi = -Infinity, lo = Infinity;
    for (const b of vis) { hi = Math.max(hi, b.high); lo = Math.min(lo, b.low); }
    for (let i = startIdx; i < all.length; i++) {
      const v = ma10[i];
      if (v != null && isFinite(v)) { hi = Math.max(hi, v); lo = Math.min(lo, v); }
    }
    if (!isFinite(hi) || !isFinite(lo) || hi <= lo) {
      const c0 = vis[vis.length - 1].close; hi = c0 * 1.005 + 0.01; lo = c0 * 0.995 - 0.01;
    }
    const pad = (hi - lo) * 0.07; hi += pad; lo -= pad;
    const padT = 6; // headroom for the 近3月 caption overlay
    const yOf = v => padT + (hi - v) / (hi - lo) * (h - padT - 1);
    const slotW = w / vis.length;
    const bodyW = Math.max(1, Math.min(6, slotW * 0.62));
    const xOf = i => (i - startIdx) * slotW + slotW / 2;
    const plaMini = prevLimitArrowOf(all);
    vis.forEach((b, i) => {
      const gi = startIdx + i;
      const x = xOf(gi);
      const isLimitBar = plaMini && gi === plaMini.limitIdx;
      const col = isLimitBar && plaMini.dir === 'up' ? LIMIT_UP
        : isLimitBar && plaMini.dir === 'down' ? LIMIT_DOWN
        : b.close === b.open ? FLAT : b.close > b.open ? UP : DOWN;
      ctx.globalAlpha = b.isLive ? 0.85 : 1;
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, yOf(b.high)); ctx.lineTo(x, yOf(b.low)); ctx.stroke();
      const yO = yOf(b.open), yC = yOf(b.close);
      ctx.fillRect(x - bodyW / 2, Math.min(yO, yC), bodyW, Math.max(1, Math.abs(yC - yO)));
      ctx.globalAlpha = 1;
    });
    // MA10 amber overlay (the 老王 one-line reference).
    let maPts = 0;
    ctx.strokeStyle = AMBER; ctx.lineWidth = 1.2; ctx.beginPath();
    let started = false;
    for (let i = startIdx; i < all.length; i++) {
      const v = ma10[i];
      if (v == null || !isFinite(v)) continue;
      const x = xOf(i), y = yOf(v);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      maPts++;
    }
    if (maPts >= 2) ctx.stroke();
    const pla2 = plaMini;
    if (pla2 && pla2.idx >= startIdx) {
      const tb = all[pla2.idx], ax = Math.max(10, Math.min(w - 10, xOf(pla2.idx)));
      if (pla2.dir === 'down') drawPrevLimitTriangle(ctx, ax, Math.max(12, yOf(tb.high) - 2), 'down');
      else drawPrevLimitTriangle(ctx, ax, Math.min(h - 12, yOf(tb.low) + 2), 'up');
      canvas.setAttribute('data-prev-limit-arrow', pla2.dir);
      canvas.setAttribute('data-prev-limit-bar-date', tb.date || '');
    } else { canvas.removeAttribute && canvas.removeAttribute('data-prev-limit-arrow'); canvas.removeAttribute && canvas.removeAttribute('data-prev-limit-bar-date'); }
    stamp(vis.length, vis[vis.length - 1].date || '', maPts >= 2);
    return vis.length;
  }

  // Single big daily candle (當日K棒): body open->close, wicks high/low,
  // scaled within the day range padded to include prev close; faint amber
  // dashed tick marks prev close so the candle's position vs yesterday reads
  // at a glance. ohlc = {o,h,l,c}. Returns false when data is unusable.
  function drawDayCandle(canvas, ohlc, prevClose, opts) {
    const ctx = canvas.getContext('2d');
    const dpr = global.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return false;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!ohlc) return false;
    const o = ohlc.o, hi0 = ohlc.h, lo0 = ohlc.l, c = ohlc.c;
    if (!(o > 0) || !(hi0 > 0) || !(lo0 > 0) || !(c > 0)) return false;
    let hi = Math.max(hi0, o, c), lo = Math.min(lo0, o, c);
    if (prevClose > 0) { hi = Math.max(hi, prevClose); lo = Math.min(lo, prevClose); }
    if (hi <= lo) { hi = c * 1.005 + 0.01; lo = c * 0.995 - 0.01; }
    const pad = (hi - lo) * 0.08; hi += pad; lo -= pad;
    const yOf = v => 1.5 + (hi - v) / (hi - lo) * (h - 3);
    if (prevClose > 0) {
      ctx.strokeStyle = 'rgba(240,180,41,0.55)'; ctx.lineWidth = 1; ctx.setLineDash([3, 2]);
      ctx.beginPath(); ctx.moveTo(0, yOf(prevClose)); ctx.lineTo(w, yOf(prevClose)); ctx.stroke();
      ctx.setLineDash([]);
    }
    const col = c >= o ? UP : DOWN;
    const x = w / 2;
    const bodyW = Math.max(6, Math.min(14, w * 0.62));
    ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(x, yOf(hi0)); ctx.lineTo(x, yOf(lo0)); ctx.stroke();
    const yO = yOf(o), yC = yOf(c);
    ctx.fillRect(x - bodyW / 2, Math.min(yO, yC), bodyW, Math.max(1.6, Math.abs(yC - yO)));
    // Red/green prev-limit small triangle over today's single candle (ranking rows;
    // no yesterday candle here — the 近3月 mini triangle sits on yesterday's candle)
    const pl = opts && opts.prevLimit;
    if (pl === 'down') { drawPrevLimitTriangle(ctx, x, Math.max(12, yOf(hi0) - 2), 'down'); canvas.setAttribute('data-prev-limit-arrow', 'down'); }
    else if (pl === 'up') { drawPrevLimitTriangle(ctx, x, Math.min(h - 12, yOf(lo0) + 2), 'up'); canvas.setAttribute('data-prev-limit-arrow', 'up'); }
    else canvas.removeAttribute && canvas.removeAttribute('data-prev-limit-arrow');
    return true;
  }

  // Aggregate daily bars into weekly/monthly candles. The current
  // period's candle is built from the daily bars it contains, so a
  // forming (isLive) daily bar updates the current week/month
  // candle and marks it isLive.
  function aggregateBars(bars, period) {
    if (period === 'day') return bars;
    const keyOf = d => {
      if (period === 'month') return d.slice(0, 7);
      const dt = new Date(d + 'T00:00:00Z');
      const dow = (dt.getUTCDay() + 6) % 7; // Mon=0
      dt.setUTCDate(dt.getUTCDate() - dow);
      return dt.toISOString().slice(0, 10);
    };
    const out = [];
    let cur = null, curKey = null;
    for (const b of bars) {
      const k = keyOf(b.date);
      if (k !== curKey) {
        if (cur) out.push(cur);
        cur = { date: b.date, open: b.open, high: b.high, low: b.low, close: b.close, volumeShares: b.volumeShares || 0, isLive: !!b.isLive, isPostClose: !!b.isPostClose, fromCache: !!b.fromCache, cacheSavedAt: b.cacheSavedAt || null };
        curKey = k;
      } else {
        cur.date = b.date;
        cur.high = Math.max(cur.high, b.high);
        cur.low = Math.min(cur.low, b.low);
        cur.close = b.close;
        cur.volumeShares += b.volumeShares || 0;
        cur.isLive = !!b.isLive;
        cur.isPostClose = !!b.isPostClose;
        cur.fromCache = !!b.fromCache;
        cur.cacheSavedAt = b.cacheSavedAt || null;
      }
    }
    if (cur) out.push(cur);
    return out;
  }

  global.KChart = { create, dailySignals, drawMinutes, drawMiniDaily, drawDayCandle, aggregateBars, lineSegments, axisMinutes, attackVolBuckets, usSessionStartEpoch };
})(window);

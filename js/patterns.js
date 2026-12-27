// 形態學技術分析 (user 2026-12-27): chart-pattern detection from daily
// bars (個股與大盤共用). Geometric heuristic on swing pivots —
// similarity% is shape fit, NOT win rate. Taiwan colors: bullish=red,
// bearish=green. Patterns: 對稱三角（看漲/看跌）、雙重底/頂、
// 牛旗/熊旗、下降楔形（看漲）/上升楔形（看跌）、三重底/頂、
// 頭肩底/頂、杯柄（看漲/看跌）、圓弧底/頂.
// Only similarity>=70 shown (user 2026-12-27 raised 60->70), best 1-2, none forced.
(function (global) {
  'use strict';
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const MIN_SIM = 70; // display threshold, shared by stock detail + index card
  function pivots(bars, k) {
    const out = [];
    for (let i = k; i < bars.length - k; i++) {
      const h = bars[i].high, l = bars[i].low;
      let isH = true, isL = true;
      for (let j = i - k; j <= i + k; j++) {
        if (j === i) continue;
        if (bars[j].high >= h) isH = false;
        if (bars[j].low <= l) isL = false;
      }
      if (isH) out.push({ i, p: h, t: 'H' });
      else if (isL) out.push({ i, p: l, t: 'L' });
    }
    // alternate H/L keeping the more extreme of consecutive same type
    const alt = [];
    for (const p of out) {
      const last = alt[alt.length - 1];
      if (last && last.t === p.t) {
        if ((p.t === 'H' && p.p > last.p) || (p.t === 'L' && p.p < last.p)) alt[alt.length - 1] = p;
      } else alt.push(p);
    }
    return alt;
  }
  function linfit(pts) { // pts [{x,y}] -> {slope, at(x), r2}
    const n = pts.length; if (n < 2) return null;
    let sx = 0, sy = 0; for (const p of pts) { sx += p.x; sy += p.y; }
    const mx = sx / n, my = sy / n;
    let sxy = 0, sxx = 0, syy = 0;
    for (const p of pts) { sxy += (p.x - mx) * (p.y - my); sxx += (p.x - mx) ** 2; syy += (p.y - my) ** 2; }
    if (!sxx) return null;
    const slope = sxy / sxx, icpt = my - slope * mx;
    const r2 = syy ? (sxy * sxy) / (sxx * syy) : 0;
    return { slope, r2, at: x => slope * x + icpt };
  }
  function detect(rawBars) {
    if (!Array.isArray(rawBars)) return [];
    const bars = rawBars.filter(b => b && b.close > 0 && b.high > 0 && b.low > 0).slice(-130);
    const n = bars.length;
    if (n < 30) return [];
    const price = bars[n - 1].close;
    const pv = pivots(bars, 3);
    const lows = pv.filter(p => p.t === 'L'), highs = pv.filter(p => p.t === 'H');
    const found = [];
    const pct = (a, b) => Math.abs(a / b - 1) * 100;
    // draw: {shape:'poly'|'curve'|'lines', pts:[{i,p}], lines:[[{i,p},{i,p}]]}
    // emitted as back-offset from last bar so chart can map any bar count.
    const bp = q => ({ back: n - 1 - q.i, p: q.p });
    // 未來投影 (user 2026-12-27): dashed path in the chart's future
    // zone showing what price must reach for the pattern to complete
    // (形成中 -> 成立價=頸線) or the measured-move target once broken
    // (頸線±形態高度). Condition illustration, NOT a forecast.
    function projection(name, dir, level, status, draw) {
      const pts = (draw && draw.pts) || [];
      const extreme = pts.length
        ? (dir > 0 ? Math.min(...pts.map(q => q.p)) : Math.max(...pts.map(q => q.p)))
        : level;
      const height = Math.abs(level - extreme) || Math.abs(level) * 0.05;
      const broken = status !== '形成中';
      const target = level + dir * height;
      let endPrice = broken ? target : level;
      if (broken && dir > 0) endPrice = Math.max(endPrice, price * 1.005);
      if (broken && dir < 0) endPrice = Math.min(endPrice, price * 0.995);
      const FUT = 10; // future bars spanned by the projection
      const arc = /圓弧|杯柄/.test(name), hs = /頭肩/.test(name);
      const conv = /三角|楔形|旗/.test(name);
      const out = [];
      for (let s = 0; s <= 20; s++) {
        const t = s / 20;
        let f; // progress price -> endPrice
        if (arc) f = Math.pow(t, 1.55); // arc keeps curving up to rim
        else if (conv) f = t < 0.55 ? 0.12 * t : 0.066 + 0.934 * Math.pow((t - 0.55) / 0.45, 1.3);
        else f = Math.pow(t, 1.2);
        let p = price + (endPrice - price) * f;
        if (hs && !broken) p -= dir * height * 0.10 * Math.sin(Math.PI * Math.min(1, t * 1.4)); // right-shoulder dip first
        else if (!arc && !conv) p -= dir * height * 0.04 * Math.sin(Math.PI * t); // small pullback en route
        if (conv) p += dir * height * 0.05 * Math.sin(t * Math.PI * 3) * (1 - t); // narrowing swings
        out.push({ fwd: +(t * FUT).toFixed(2), p });
      }
      out[out.length - 1].p = endPrice;
      return { pts: out, futureBars: FUT, broken,
        confirmPrice: level, targetPrice: broken ? endPrice : target,
        measuredTarget: target, height, endPrice,
        label: (broken ? '目標 ' : '成立價 ') };
    }
    function add(name, dir, simRaw, level, startI, note, draw) {
      const sim = simRaw - 8; // calibration: raw geometric scores run hot
      if (!(sim >= MIN_SIM) || !(level > 0)) return;
      if (pct(level, price) > 25) return; // stale neckline far from price
      // status vs breakout level; invalidated if far past opposite side
      let status = '形成中';
      const crossed = dir > 0 ? price > level : price < level;
      if (crossed) {
        let recent = false;
        for (let i = Math.max(0, n - 4); i < n; i++) {
          if (dir > 0 ? bars[i].close <= level : bars[i].close >= level) recent = true;
        }
        status = recent ? (dir > 0 ? '剛突破' : '剛跌破') : '已突破';
        if (!recent && pct(price, level) > 6) return; // long gone
      }
      found.push({ name, dir, sim: Math.round(clamp(sim, MIN_SIM, 98)), level,
        status, bars: n - 1 - startI, note: note || '',
        projection: projection(name, dir, level, status, draw),
        draw: draw ? { shape: draw.shape || 'poly',
          pts: (draw.pts || []).map(bp),
          lines: (draw.lines || []).map(l => l.map(bp)) } : null });
    }
    const between = (a, b, t) => pv.filter(p => p.i > a.i && p.i < b.i && p.t === t);
    // --- Double / triple bottom & top, head-and-shoulders ---
    function multiBottom(count, name) {
      for (let s = lows.length - count; s >= Math.max(0, lows.length - count - 3); s--) {
        const g = lows.slice(s, s + count);
        if (g.length < count || n - 1 - g[count - 1].i > 45) continue;
        if (g[count - 1].i - g[0].i < 12) continue;
        const lo = Math.min(...g.map(x => x.p)), hi = Math.max(...g.map(x => x.p));
        if (pct(hi, lo) > 3.5) continue;
        const peaks = between(g[0], g[count - 1], 'H');
        if (!peaks.length) continue;
        const neck = Math.max(...peaks.map(x => x.p));
        const depth = (neck / lo - 1) * 100;
        if (depth < 6) continue;
        if (price < lo * 0.98) continue;
        add(name, 1, (count===3?95:92) - pct(hi, lo) * 6 - Math.max(0, 6 - depth) * 2, neck, g[0].i, '',
          { pts: [...g, ...peaks].sort((a, b) => a.i - b.i) });
        return;
      }
    }
    function multiTop(count, name) {
      for (let s = highs.length - count; s >= Math.max(0, highs.length - count - 3); s--) {
        const g = highs.slice(s, s + count);
        if (g.length < count || n - 1 - g[count - 1].i > 45) continue;
        if (g[count - 1].i - g[0].i < 12) continue;
        const hi = Math.max(...g.map(x => x.p)), lo = Math.min(...g.map(x => x.p));
        if (pct(hi, lo) > 3.5) continue;
        const troughs = between(g[0], g[count - 1], 'L');
        if (!troughs.length) continue;
        const neck = Math.min(...troughs.map(x => x.p));
        const depth = (1 - neck / hi) * 100;
        if (depth < 6) continue;
        if (price > hi * 1.02) continue;
        add(name, -1, (count===3?95:92) - pct(hi, lo) * 6 - Math.max(0, 6 - depth) * 2, neck, g[0].i, '',
          { pts: [...g, ...troughs].sort((a, b) => a.i - b.i) });
        return;
      }
    }
    multiBottom(3, '三重底'); multiBottom(2, '雙重底');
    multiTop(3, '三重頂'); multiTop(2, '雙重頂');
    // Head & shoulders bottom/top: middle extreme, shoulders similar
    (function hs() {
      for (let s = lows.length - 3; s >= Math.max(0, lows.length - 6); s--) {
        const [a, b, c] = lows.slice(s, s + 3);
        if (!c || n - 1 - c.i > 45 || c.i - a.i < 20) continue;
        if (b.p < a.p * 0.97 && b.p < c.p * 0.97 && pct(a.p, c.p) < 3.5) {
          const peaks = between(a, c, 'H');
          if (peaks.length >= 2) {
            const neck = peaks.reduce((x, y) => x + y.p, 0) / peaks.length;
            if (price >= b.p) add('頭肩底', 1, 96 - pct(a.p, c.p) * 4, neck, a.i, '',
              { pts: [a, b, c, ...peaks].sort((x, y) => x.i - y.i) });
          }
          break;
        }
      }
      for (let s = highs.length - 3; s >= Math.max(0, highs.length - 6); s--) {
        const [a, b, c] = highs.slice(s, s + 3);
        if (!c || n - 1 - c.i > 45 || c.i - a.i < 20) continue;
        if (b.p > a.p * 1.03 && b.p > c.p * 1.03 && pct(a.p, c.p) < 3.5) {
          const tr = between(a, c, 'L');
          if (tr.length >= 2) {
            const neck = tr.reduce((x, y) => x + y.p, 0) / tr.length;
            if (price <= b.p) add('頭肩頂', -1, 96 - pct(a.p, c.p) * 4, neck, a.i, '',
              { pts: [a, b, c, ...tr].sort((x, y) => x.i - y.i) });
          }
          break;
        }
      }
    })();
    // --- Triangle / wedge from recent pivot boundary lines ---
    (function lines() {
      const recent = pv.filter(p => p.i >= n - 70);
      const rh = recent.filter(p => p.t === 'H').slice(-4);
      const rl = recent.filter(p => p.t === 'L').slice(-4);
      if (rh.length < 2 || rl.length < 2) return;
      const fh = linfit(rh.map(p => ({ x: p.i, y: p.p })));
      const fl = linfit(rl.map(p => ({ x: p.i, y: p.p })));
      if (!fh || !fl) return;
      const span = Math.max(rh[rh.length - 1].i, rl[rl.length - 1].i) -
        Math.min(rh[0].i, rl[0].i);
      if (span < 15) return;
      const mid = price;
      const sh = fh.slope / mid * 100, sl = fl.slope / mid * 100; // %/bar
      const gapNow = fh.at(n - 1) - fl.at(n - 1);
      const gapStart = fh.at(n - 1 - span) - fl.at(n - 1 - span);
      if (!(gapNow > 0) || !(gapStart > gapNow * 1.15)) return; // converging
      const fit = (fh.r2 + fl.r2) / 2;
      if (fit < 0.65) return;
      const sim = 55 + fit * 38;
      const startI = n - 1 - span;
      const prior = bars[Math.max(0, startI - 15)].close;
      const bnd = { shape: 'lines', pts: [...rh, ...rl].sort((a, b) => a.i - b.i),
        lines: [[{ i: startI, p: fh.at(startI) }, { i: n - 1, p: fh.at(n - 1) }],
                [{ i: startI, p: fl.at(startI) }, { i: n - 1, p: fl.at(n - 1) }]] };
      if (sh < -0.02 && sl > 0.02) { // symmetrical triangle, dir by prior trend
        const up = bars[startI].close > prior;
        add(up ? '看漲三角' : '看跌三角', up ? 1 : -1, sim,
          up ? fh.at(n - 1) : fl.at(n - 1), startI, '', bnd);
      } else if (sh < -0.02 && sl < -0.02 && sl > sh) {
        add('下降楔形', 1, sim, fh.at(n - 1), startI, '', bnd); // falling wedge bullish
      } else if (sh > 0.02 && sl > 0.02 && sh < sl) {
        add('上升楔形', -1, sim, fl.at(n - 1), startI, '', bnd); // rising wedge bearish
      }
    })();
    // --- Flag: sharp pole then tight counter consolidation ---
    (function flag() {
      for (let poleEnd = n - 6; poleEnd >= n - 30; poleEnd--) {
        const poleStart = Math.max(0, poleEnd - 10);
        const move = (bars[poleEnd].close / bars[poleStart].close - 1) * 100;
        if (Math.abs(move) < 8) continue;
        const cons = bars.slice(poleEnd + 1);
        if (cons.length < 5 || cons.length > 25) continue;
        const hi = Math.max(...cons.map(b => b.high)), lo = Math.min(...cons.map(b => b.low));
        const range = (hi / lo - 1) * 100;
        if (range > Math.abs(move) * 0.55) continue;
        const drift = (cons[cons.length - 1].close / cons[0].close - 1) * 100;
        if (move > 0 && drift < -Math.abs(move) * 0.4) continue;
        if (move < 0 && drift > Math.abs(move) * 0.4) continue;
        const sim = 68 + Math.min(20, Math.abs(move)) - range;
        if (sim - 8 < MIN_SIM) continue; // keep searching for a stronger pole
        const fd = { shape: 'lines',
          pts: [{ i: poleStart, p: bars[poleStart].close }, { i: poleEnd, p: bars[poleEnd].close }],
          lines: [[{ i: poleStart, p: bars[poleStart].close }, { i: poleEnd, p: bars[poleEnd].close }],
                  [{ i: poleEnd, p: hi }, { i: n - 1, p: hi }],
                  [{ i: poleEnd, p: lo }, { i: n - 1, p: lo }]] };
        if (move > 0) add('牛旗', 1, sim, hi, poleStart, '', fd);
        else add('熊旗', -1, sim, lo, poleStart, '', fd);
        return;
      }
    })();
    // --- Cup & handle / inverted cup; rounding bottom/top ---
    (function cup() {
      for (const len of [70, 55, 42]) {
        if (n < len + 5) continue;
        const seg = bars.slice(n - len);
        const curvePts = [];
        for (let j = 0; j < len; j += 4) curvePts.push({ i: n - len + j, p: seg[j].close });
        curvePts.push({ i: n - 1, p: price });
        const cd = { shape: 'curve', pts: curvePts };
        const closes = seg.map(b => b.close);
        const rimL = Math.max(...closes.slice(0, Math.floor(len * 0.2)));
        const rimR = Math.max(...closes.slice(Math.floor(len * 0.75)));
        const bottom = Math.min(...closes.slice(Math.floor(len * 0.25), Math.floor(len * 0.75)));
        const depth = (1 - bottom / Math.max(rimL, rimR)) * 100;
        if (depth >= 10 && depth <= 45 && pct(rimL, rimR) < 6 && price > bottom * 1.03) {
          // handle: small dip after right rim area
          const tail = closes.slice(-8);
          const handleDip = (1 - Math.min(...tail) / rimR) * 100;
          add('看漲杯柄', 1, 93 - pct(rimL, rimR) * 4 - Math.abs(depth - 20) * 0.4,
            Math.max(rimL, rimR), n - len, handleDip > 1 ? '柄部整理' : '', cd);
          return;
        }
        const topL = Math.min(...closes.slice(0, Math.floor(len * 0.2)));
        const topR = Math.min(...closes.slice(Math.floor(len * 0.75)));
        const top = Math.max(...closes.slice(Math.floor(len * 0.25), Math.floor(len * 0.75)));
        const hgt = (top / Math.min(topL, topR) - 1) * 100;
        if (hgt >= 10 && hgt <= 45 && pct(topL, topR) < 6 && price < top * 0.97) {
          add('看跌杯柄', -1, 93 - pct(topL, topR) * 4 - Math.abs(hgt - 20) * 0.4,
            Math.min(topL, topR), n - len, '', cd);
          return;
        }
      }
    })();
    (function rounding() {
      for (const len of [60, 45]) {
        if (n < len) continue;
        const seg = bars.slice(n - len).map(b => b.close);
        // quadratic fit via normal equations on normalized x in [-1,1]
        const xs = seg.map((_, i) => (i / (len - 1)) * 2 - 1);
        let s0 = len, s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0;
        xs.forEach((x, i) => { const y = seg[i];
          s1 += x; s2 += x * x; s3 += x ** 3; s4 += x ** 4;
          t0 += y; t1 += x * y; t2 += x * x * y; });
        // solve 3x3
        const A = [[s0, s1, s2, t0], [s1, s2, s3, t1], [s2, s3, s4, t2]];
        for (let c = 0; c < 3; c++) {
          let piv = c; for (let r = c + 1; r < 3; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
          [A[c], A[piv]] = [A[piv], A[c]];
          if (!A[c][c]) return;
          for (let r = 0; r < 3; r++) { if (r === c) continue;
            const f = A[r][c] / A[c][c];
            for (let k2 = c; k2 < 4; k2++) A[r][k2] -= f * A[c][k2]; }
        }
        const c0 = A[0][3] / A[0][0], c1 = A[1][3] / A[1][1], c2 = A[2][3] / A[2][2];
        const mean = t0 / len;
        let ssRes = 0, ssTot = 0;
        xs.forEach((x, i) => { const yhat = c0 + c1 * x + c2 * x * x;
          ssRes += (seg[i] - yhat) ** 2; ssTot += (seg[i] - mean) ** 2; });
        const r2 = ssTot ? 1 - ssRes / ssTot : 0;
        const curve = c2 / mean * 100; // % curvature
        if (r2 < 0.86 || Math.abs(curve) < 4) continue;
        const rim = Math.max(...seg.slice(-10));
        const sim = 45 + r2 * 45;
        const rd = { shape: 'curve', pts: xs.filter((_, j) => j % 4 === 0 || j === len - 1)
          .map(x => ({ i: n - len + Math.round((x + 1) / 2 * (len - 1)), p: c0 + c1 * x + c2 * x * x })) };
        if (curve > 0 && price > Math.min(...seg) * 1.02) {
          add('圓弧底', 1, sim, rim, n - len, '', rd); return;
        }
        if (curve < 0 && price < Math.max(...seg) * 0.98) {
          add('圓弧頂', -1, sim, Math.min(...seg.slice(-10)), n - len, '', rd); return;
        }
      }
    })();
    // rank, dedupe overlapping families, best 2
    found.sort((a, b) => b.sim - a.sim);
    const out = [];
    for (const f of found) {
      if (out.some(o => o.name.replace(/[底頂]/g, '') === f.name.replace(/[底頂]/g, '') && o.dir === f.dir)) continue;
      if (out.length && out[0].dir !== f.dir && f.sim < out[0].sim - 4) continue;
      const arcIdx = out.findIndex(o => o.dir === f.dir && o.name.includes('圓弧') && f.name.includes('杯柄'));
      if (arcIdx >= 0) { out[arcIdx] = f; continue; }
      if (out.some(o => o.dir === f.dir && o.name.includes('杯柄') && f.name.includes('圓弧'))) continue;
      out.push(f);
      if (out.length >= 2) break;
    }
    return out;
  }
  const api = { detect, pivots };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.Patterns = api;
})(typeof window !== 'undefined' ? window : globalThis);

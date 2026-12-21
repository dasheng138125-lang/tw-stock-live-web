// Intraday signal quality gate (2026-12-21): whipsaw guard + range-bound
// （盤整洗盤） suppression + buy R:R<1 list-only notifications.
// Trigger: 2412 oscillated 171.5–173.5 around VWAP all day and produced 9
// alternating 買/賣 signals; acting on them wastes time (user 12:31).
// Run: node tests/signal-whipsaw-range-test.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const IS = require('../js/intradaysignals.js');
const TW = require('../js/tightwatch.js');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra != null ? JSON.stringify(extra).slice(0, 400) : ''); }
}

const START = Date.UTC(2026, 11, 21, 1, 0, 0) / 1000; // 2026-12-21 09:00 Taipei
// bars: [close, volume] or [close, volume, high, low] per 5-min bar.
function pts(bars) {
  const out = [];
  bars.forEach((b, i) => {
    const close = b[0], vol = b[1];
    const high = b[2] != null ? b[2] : close + 0.05;
    const low = b[3] != null ? b[3] : close - 0.05;
    for (let m = 1; m <= 5; m++) {
      out.push({ epochSec: START + i * 300 + m * 60, close, high, low, volume: vol / 5 });
    }
  });
  return out;
}
const seg = (n, close, vol) => Array.from({ length: n }, () => [close, vol]);

// ---------- 1. Range-bound alternation day: markers kept, all washout ----------
{
  const bars = [[100.0, 1000], ...seg(6, 99.9, 1000), [100.12, 1000], ...seg(6, 100.12, 1000),
    [99.88, 1000], ...seg(6, 99.88, 1000), [100.12, 1000], ...seg(6, 100.12, 1000),
    [99.88, 1000], ...seg(6, 99.88, 1000), [100.12, 1000], ...seg(6, 100.12, 1000),
    [99.88, 1000], ...seg(6, 99.88, 1000), [100.12, 1000], ...seg(3, 100.12, 1000)];
  const sig = IS.compute(pts(bars), START, { prevClose: 100 });
  let alt = 0;
  for (let i = 1; i < sig.length; i++) if (sig[i].buy !== sig[i - 1].buy) alt++;
  check('range day: markers still produced', sig.length >= 5, sig.map(s => s.type));
  check('range day: >=4 alternations (summary condition)', alt >= 4, { alt, n: sig.length });
  check('range day: every marker range-bound + notifyEligible=false',
    sig.every(s => s.rangeBound && s.notifyEligible === false && s.quality === 'range'),
    sig.map(s => [s.type, s.quality, s.rangePct && +s.rangePct.toFixed(2)]));
  check('range day: reason carries 盤整區間・參考性低 suffix',
    sig.every(s => s.reason.includes('盤整區間・參考性低')), sig.map(s => s.reason));
  check('range day: rangePct < 1.5 recorded', sig.every(s => s.rangePct < 1.5));
}

// ---------- 2. Whipsaw guard: weak opposite delayed, strong accepted ----------
{
  const weak = [[100.0, 1000], ...seg(6, 100.0, 1000), [100.3, 3000], [100.3, 1000], [99.98, 1200], ...seg(8, 99.98, 1000)];
  const sigW = IS.compute(pts(weak), START); // no prevClose: range gate inert
  const buyW = sigW.find(s => s.buy);
  const sellW = sigW.find(s => !s.buy && buyW && s.epochSec > buyW.epochSec);
  check('whipsaw weak: initial buy present', !!buyW, sigW.map(s => s.type));
  check('whipsaw weak: no opposite signal within 30 min',
    !sellW || sellW.epochSec - buyW.epochSec >= 1800,
    sellW && { gap: sellW.epochSec - buyW.epochSec });

  const strong = [[100.0, 1000], ...seg(6, 100.0, 1000), [100.3, 3000], [100.3, 1000], [99.55, 4000], ...seg(4, 99.55, 1000)];
  const sigS = IS.compute(pts(strong), START);
  const buyS = sigS.find(s => s.buy);
  const sellS = sigS.find(s => !s.buy && buyS && s.epochSec > buyS.epochSec);
  check('whipsaw strong: opposite accepted inside 30 min (vol>=2.5x + dist>=0.3%)',
    !!sellS && sellS.epochSec - buyS.epochSec < 1800,
    sigS.map(s => [s.type, s.epochSec - START]));
  check('whipsaw strong: reason notes 反轉加強確認 with 量比 + 離均價線',
    !!sellS && sellS.reason.includes('反轉加強確認') && sellS.reason.includes('離均價線'),
    sellS && sellS.reason);
}

// ---------- 3. Breakouts: genuine notifies, poke inside range does not ----------
{
  const base = [[100.0, 1000], ...seg(9, 99.95, 1000, ), ...seg(9, 100.05, 1000)];
  const genuine = IS.compute(pts([...base, [100.45, 4000], ...seg(3, 100.45, 1000)]), START, { prevClose: 100 });
  const g = genuine.find(s => s.type === '爆量突破');
  check('genuine breakout: 爆量突破 marker present', !!g, genuine.map(s => s.type));
  check('genuine breakout: notifyEligible=true, genuineBreakout=true',
    !!g && g.notifyEligible === true && g.genuineBreakout === true && !g.rangeBound,
    g && { q: g.quality, beyond: g.breakoutBeyondPct });

  const poke = IS.compute(pts([...base, [100.15, 4000], ...seg(3, 100.15, 1000)]), START, { prevClose: 100 });
  const p = poke.find(s => s.type === '爆量突破');
  check('range poke: 爆量突破 marker present but range-classified',
    !!p && p.rangeBound === true && p.notifyEligible === false && p.genuineBreakout === false,
    p && { q: p.quality, beyond: p.breakoutBeyondPct, dist: p.vwapDistPct });
}

// ---------- 4. mergeSignals notification levels (range / lowRR / normal) ----------
{
  const now = START + 10000;
  const rec = (id, extra) => Object.assign({ id, code: '2412', name: '中華電', side: 'BUY', type: '站上均價線',
    epochSec: now - 60, price: 173, desc: 'x', stop: 171, target: 174.2, rr: 0.6 }, extra);
  const low = IS.mergeSignals([], [rec('a')], now);
  check('lowRR buy: enters list marked lowRR + countsUnread=false',
    low.list.length === 1 && low.list[0].lowRR === true && low.list[0].countsUnread === false);
  check('lowRR buy: no toast notification', low.notify.length === 0 && low.fresh.length === 1);
  check('notificationLevel: buy rr0.6 = lowRR', IS.notificationLevel(rec('a')) === 'lowRR');

  const ok = IS.mergeSignals([], [rec('b', { rr: 2.5 })], now);
  check('normal buy rr2.5: notifies + countsUnread=true',
    ok.notify.length === 1 && ok.list[0].countsUnread === true && ok.list[0].lowRR === false);

  const sell = IS.mergeSignals([], [rec('c', { side: 'SELL', rr: 0.6 })], now);
  check('sell rr0.6: unaffected (notifies)', sell.notify.length === 1 && sell.list[0].lowRR === false);

  const noRr = IS.mergeSignals([], [rec('d', { rr: null, stop: null, target: null })], now);
  check('buy without R:R data: normal (no downgrade)', noRr.notify.length === 1);

  const rangeRec = rec('e', { rangeBound: true, quality: 'range', rr: 2.5 });
  const rg = IS.mergeSignals([rec('e', { rr: 2.5 })], [rangeRec], now);
  check('range record: never enters list, legacy same-id removed',
    rg.list.length === 0 && rg.removed.length === 1 && rg.notify.length === 0 && rg.fresh.length === 0);
  check('notificationLevel: rangeBound = range', IS.notificationLevel(rangeRec) === 'range');

  const derived = IS.recordRR({ side: 'BUY', price: 100, stop: 98, target: 101 });
  check('recordRR derives from stop/target when rr missing', Math.abs(derived - 0.5) < 1e-9, derived);
}

// ---------- 5. 緊盯： range signals never become events ----------
{
  const snap = { code: '2412', price: 173, prevClose: 172.5, score: 50, pattern: '', ma10Price: null, bars5: [] };
  const rangeSig = { buy: true, type: '站上均價線', epochSec: START + 3600, price: 173, reason: 'x；盤整區間・參考性低', rangeBound: true, notifyEligible: false };
  const r1 = TW.evaluate(Object.assign({}, snap, { signals: [rangeSig] }), null, []);
  check('tightwatch: range signal produces no event', r1.events.length === 0, r1.events);
  const r2 = TW.evaluate(Object.assign({}, snap, { signals: [Object.assign({}, rangeSig, { rangeBound: false, notifyEligible: true })] }), null, []);
  check('tightwatch: normal signal still produces event', r2.events.length === 1 && r2.events[0].kind === 'signal');
  check('tightwatch latestSignal skips range', TW.latestSignal([rangeSig]) === null);
}

// ---------- 6. Real 2026-12-21 replay: 2412 calms down, 2301/2454 unchanged ----------
async function fetchMinutes(code) {
  const url = 'https://ws.api.cnyes.com/ws/api/v1/charting/history?resolution=1&symbol=TWS:' + code + ':STOCK&quote=1';
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!r.ok) throw new Error('http ' + r.status);
  const j = await r.json();
  const d = j.data;
  const out = [];
  for (let i = 0; i < d.t.length; i++) {
    out.push({ epochSec: d.t[i], close: d.c[i], high: d.h[i], low: d.l[i], volume: d.v[i] || 0 });
  }
  return out;
}
try {
  const [m2412, m2301, m2454] = await Promise.all([fetchMinutes('2412'), fetchMinutes('2301'), fetchMinutes('2454')]);
  const day = (ptsArr) => ptsArr.filter(p => p.epochSec >= START && p.epochSec < START + 27000);
  const s2412 = IS.replay(day(m2412), START, { prevClose: 172.5 });
  const eligible = s2412.filter(s => s.notifyEligible !== false);
  check('2412 real: markers still present', s2412.length >= 4, s2412.map(s => s.type));
  check('2412 real: notify-eligible <=2 (was 9 signals)', eligible.length <= 2,
    eligible.map(s => s.type));
  check('2412 real: range markers dimmed-classified', s2412.filter(s => s.rangeBound).length >= 4);
  const s2301 = IS.replay(day(m2301), START, { prevClose: 211 });
  check('2301 real: 6 signals unchanged',
    s2301.length === 6 && s2301.every(s => s.notifyEligible !== false),
    s2301.map(s => s.type));
  check('2301 real: 09:15 buy + 10:05 breakout intact',
    s2301[0].epochSec === START + 900 && s2301.some(s => s.type === '開盤區間突破'));
  const s2454 = IS.replay(day(m2454), START, { prevClose: 3630 });
  check('2454 real: 3 signals unchanged, no false sell',
    s2454.length === 3 && s2454.filter(s => !s.buy).length === 1 && s2454[2].type === '高檔量縮背離',
    s2454.map(s => s.type));
} catch (e) {
  console.log('SKIP real-data replay (fetch failed):', e.message);
}

// ---------- 7. Static wiring ----------
{
  const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const chart = readFileSync(new URL('../js/chart.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../css/app.css', import.meta.url), 'utf8');
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  check('app: detail compute passes prevClose', app.includes('IntradaySignals.compute(sessPts, sess.start, { prevClose })'));
  check('app: scan replay passes prevClose', app.includes('IntradaySignals.replay(sess.points, sess.start, { prevClose: q.prevClose })'));
  check('app: records carry quality fields', app.includes('rangeBound: !!s.rangeBound') && app.includes('notifyEligible: s.notifyEligible !== false'));
  check('app: badge excludes lowRR (sigCountsUnread)', app.includes('function sigCountsUnread') && app.includes('st.list.filter(a => sigCountsUnread(a))'));
  check('app: lowRR rows marked 風報比低 + notif-lowrr', app.includes('風報比低') && app.includes('notif-lowrr'));
  check('app: range summary line wired', app.includes('盤整洗盤：今日 ') && app.includes('alternations >= 4') && app.includes('rangePct < 1.5'));
  check('app: range rows dimmed class', app.includes("s.rangeBound ? 'range'") && app.includes("sig-row' + (s.rangeBound ? ' range' : '')"));
  check('app: quality-gate note text', app.includes('反向訊號 30 分鐘內需量比 ≥2.5×') && app.includes('盤整洗盤'));
  check('chart: range markers gray', chart.includes('rangeBound') && chart.includes("'#7d838d'"));
  check('css: range/lowrr styles', css.includes('.sig-chip.range') && css.includes('.sig-range-summary') && css.includes('.lowrr-tag'));
  check('sw v30', sw.includes('twstock-web-v34') && sw.includes('?v=34'));
  check('about v1.1.21 + quality note', app.includes('網頁版 v1.1.25') && app.includes('盤中訊號品質門檻'));
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

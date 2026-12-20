// v1.1.7 volume-phrase direction fix (APK v1.5.6.49 parity).
// Bug: 景碩 3189 on 2026-12-18 closed 411.00 (−7.95%) but the
// verdict 量能 phrase read 價漲量增 because 價漲/價跌 was keyed
// on the 3-day direction. Fix: today's close vs previous close.
// Run: node tests/volume-direction-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const sandbox = { window: {}, console, Intl, Date, Math, JSON, Set, Map, Promise, setTimeout, clearTimeout };
sandbox.window = sandbox;
vm.createContext(sandbox);
for (const f of ['indicators.js', 'score.js', 'verdict.js']) {
  vm.runInContext(fs.readFileSync(new URL('../js/' + f, import.meta.url), 'utf8'), sandbox, { filename: f });
}
const { Indicators, BullBear, PatternVerdict } = sandbox;

let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = got === want;
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + ' | got=' + got + ' want=' + want);
  ok ? pass++ : fail++;
}

function barsOf(closes, vols, lastOpen) {
  return closes.map((c, i) => {
    const o = (i === closes.length - 1 && lastOpen != null) ? lastOpen : (i === 0 ? c : closes[i - 1]);
    return { date: '2026-09-' + String(1 + i).padStart(2, '0'), open: o,
      high: Math.max(o, c) * 1.002, low: Math.min(o, c) * 0.998, close: c,
      volumeShares: vols[i], isLive: false };
  });
}
function verdictPhrase(bars) {
  const ind = Indicators.compute(bars);
  return PatternVerdict.analyze(bars, ind, BullBear.score(bars, ind, null), null, false, false).volumePhrase;
}
function scoreState(bars) {
  const s = BullBear.score(bars, Indicators.compute(bars), null);
  const comp = s.components.find(c => c.name.includes('量能'));
  return comp.reason.split('：')[0].split('。')[0];
}
function matrixBars(lastClose, lastVol, lastOpen) {
  const bars = barsOf([...Array(40).fill(100), lastClose], [...Array(40).fill(1000000), lastVol], lastOpen);
  // Wide prior bar inside the prior-20 window: keeps the test
  // bar from counting as a breakout or as near the 20-day low.
  bars[30] = { ...bars[30], high: 110, low: 90 };
  return bars;
}
function both(name, bars, want) {
  check(name + ' verdict', verdictPhrase(bars), want);
  check(name + ' score', scoreState(bars), want);
}

// 3189 regression: decline to 446.5, then 411 (−7.95%); close
// 3 bars ago = 400 (old 3-day direction +2.75% = the bug).
{
  const closes = [];
  let p = 700;
  for (let i = 0; i < 36; i++) { closes.push(p); p *= 0.992; }
  closes.push(400, 430, 446.5, 411);
  const n = closes.length;
  const vols130 = closes.map((_, i) => i === n - 1 ? 1300000 : 1000000);
  both('3189 vr1.30', barsOf(closes, vols130, 457), '價跌量增');
  const vols112 = closes.map((_, i) => i === n - 1 ? 1120000 : 1000000);
  both('3189 vr1.12', barsOf(closes, vols112, 457), '量能平穩');
  both('3189 red-candle down day', barsOf(closes, vols130, 400), '價跌量增');
}

// Matrix
both('up+vol', matrixBars(102, 1500000), '價漲量增');
both('up+shrink', matrixBars(102, 600000), '量價背離');
both('up+flatvol', matrixBars(102, 1000000), '量能平穩');
both('down+vol', matrixBars(98, 1500000), '價跌量增');
both('down+flatvol', matrixBars(98, 1000000), '量能平穩');
both('down+shrink', matrixBars(98, 600000), '量縮整理');
both('blast up', matrixBars(102, 3000000), '爆量上攻');
both('blast down', matrixBars(98, 3000000), '爆量下殺');
both('suffocate', matrixBars(102, 400000), '量能窒息');
both('flat+vol', matrixBars(100.2, 1500000), '量能平穩');
both('flat-blast-down', matrixBars(99.8, 3000000), '爆量下殺');
both('vr=1.2 edge', matrixBars(102, 1200000), '價漲量增');
both('vr=0.8 edge', matrixBars(102, 800000), '量能平穩');
{
  const brk = barsOf([...Array(40).fill(100), 103], [...Array(40).fill(1000000), 1600000]);
  check('breakout score', scoreState(brk), '帶量突破前高');
  check('breakout verdict', verdictPhrase(brk), '價漲量增');
}

// Real 3189 @2026-12-18 (live TWSE STOCK_DAY): phrase must be
// a down-day phrase, never 價漲量增.
{
  const num = s => { const v = parseFloat(String(s).replace(/,/g, '')); return isNaN(v) ? null : v; };
  const roc = s => { const m = String(s).trim().match(/^(\d{2,3})[/-](\d{1,2})[/-](\d{1,2})$/);
    return m ? (+m[1] + 1911) + '-' + String(+m[2]).padStart(2, '0') + '-' + String(+m[3]).padStart(2, '0') : null; };
  const bars = [];
  for (let i = 0; i < 4; i++) {
    const d = new Date(Date.UTC(2026, 11 - i, 1));
    const ymd = d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + '01';
    const r = await fetch('https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=' + ymd + '&stockNo=3189&response=json');
    const j = await r.json();
    if (j.stat !== 'OK') continue;
    const idx = n => j.fields.findIndex(x => x.includes(n));
    for (const row of j.data) {
      const date = roc(row[idx('日期')]), close = num(row[idx('收盤')]);
      if (!date || close == null || date > '2026-12-18') continue;
      bars.push({ date, open: num(row[idx('開盤')]) ?? close, high: num(row[idx('最高')]) ?? close,
        low: num(row[idx('最低')]) ?? close, close,
        volumeShares: parseInt(String(row[idx('成交股數')]).replace(/,/g, ''), 10) || 0, isLive: false });
    }
    await new Promise(r2 => setTimeout(r2, 200));
  }
  bars.sort((a, b) => a.date < b.date ? -1 : 1);
  const last = bars[bars.length - 1], prev = bars[bars.length - 2];
  console.log('3189 real: last=' + last.date + ' close=' + last.close + ' prevClose=' + prev.close +
    ' vol=' + last.volumeShares + ' bars=' + bars.length);
  const phrase = verdictPhrase(bars);
  check('3189 real not 價漲量增', phrase !== '價漲量增', true);
  check('3189 real down-day phrase', ['價跌量增', '量能平穩', '量縮整理', '量縮止跌觀察', '爆量下殺'].includes(phrase), true);
  check('3189 real score agrees', scoreState(bars) === phrase || scoreState(bars) === '帶量突破前高', true);
}

console.log('volume-direction: pass=' + pass + ' fail=' + fail);
if (fail) process.exit(1);

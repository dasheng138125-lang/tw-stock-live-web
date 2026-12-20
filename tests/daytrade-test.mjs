// 當沖候選 (DayTradeEngine) tests.
// Run: node tests/daytrade-test.mjs
// 1) Unit fixtures: nightly filters, ranking, intraday stages, outer-share
//    estimate, follow-through, archive helpers.
// 2) Weekend rehearsal on the real 2026-12-18 basis: the six names the
//    reference screen (2026-12-20) found must all pass; known near-misses
//    must fail for the documented reason. OTC bars come from the embedded
//    snapshot (data/otc-bars/); listed bars via TWSE STOCK_DAY (live fetch,
//    same as logic-test.mjs).
import fs from 'node:fs';
import vm from 'node:vm';

const sandbox = { console, Intl, Date, Math, JSON, Set, Map, Promise, setTimeout, clearTimeout };
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(new URL('../js/daytrade.js', import.meta.url), 'utf8'), sandbox, { filename: 'daytrade.js' });
const DT = sandbox.DayTradeEngine;

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra != null ? '| ' + extra : ''); }
}
function approx(name, got, want, tol) {
  check(name, got != null && Math.abs(got - want) <= tol, 'got=' + got + ' want=' + want + ' tol=' + tol);
}

// ---------- synthetic bar builder ----------
function mkBars(closes, vols, endIso) {
  const out = [];
  const end = new Date(endIso + 'T00:00:00Z');
  let d = new Date(end);
  const dates = [];
  while (dates.length < closes.length) {
    const dow = d.getUTCDay();
    if (dow >= 1 && dow <= 5) dates.unshift(d.toISOString().slice(0, 10));
    d = new Date(d.getTime() - 86400000);
  }
  closes.forEach((c, i) => out.push({
    date: dates[i], open: c, high: c, low: c, close: c,
    volumeShares: vols[i] || 0, isLive: false
  }));
  return out;
}
// Gentle uptrend: 40 bars rising 100 -> ~112, volume building mildly.
{
  const closes = [], vols = [];
  for (let i = 0; i < 40; i++) { closes.push(100 * Math.pow(1.006, i)); vols.push(1000000 + i * 20000); }
  const bars = mkBars(closes, vols, '2026-12-18');
  const s = DT.screenStats('9999', '測試', 'tse', bars, '2026-12-18');
  check('synthetic stats computed', !!s);
  check('synthetic MA aligned', s && s.maAligned === true, s && [s.ma5, s.ma10, s.ma20].join('/'));
  check('synthetic gain5 in band', s && s.gain5Pct >= 2 && s.gain5Pct <= 15, s && s.gain5Pct);
  check('synthetic passes night filter', s && DT.nightFilter(s).pass === true, s && DT.nightFilter(s).fails.join(','));
  // 爆量 variant: last-day volume x5
  const vols2 = vols.slice(); vols2[39] = vols[39] * 5;
  const s2 = DT.screenStats('9999', '測試', 'tse', mkBars(closes, vols2, '2026-12-18'), '2026-12-18');
  check('爆量 fails', s2 && DT.nightFilter(s2).pass === false && DT.nightFilter(s2).fails.some(f => f.includes('爆量')), s2 && s2.volRatio);
  // Parabolic variant: last 5 closes jump
  const closes3 = closes.slice(); for (let i = 35; i < 40; i++) closes3[i] = closes3[i] * 1.25;
  const s3 = DT.screenStats('9999', '測試', 'tse', mkBars(closes3, vols, '2026-12-18'), '2026-12-18');
  check('gain5>15 fails', s3 && DT.nightFilter(s3).pass === false && DT.nightFilter(s3).fails.some(f => f.includes('5日')), s3 && s3.gain5Pct);
  // Downtrend variant: MA not aligned
  const closes4 = closes.slice().reverse();
  const s4 = DT.screenStats('9999', '測試', 'tse', mkBars(closes4, vols, '2026-12-18'), '2026-12-18');
  check('downtrend MA fails', s4 && s4.maAligned === false);
  // Short history
  check('short history null', DT.screenStats('9999', '測試', 'tse', bars.slice(-10), '2026-12-18') === null);
  // Missing basis bar
  check('missing basis bar null', DT.screenStats('9999', '測試', 'tse', bars, '2026-12-17') !== null &&
    DT.screenStats('9999', '測試', 'tse', bars.filter(b => b.date !== '2026-12-18'), '2026-12-18') === null);
}

// ---------- intraday stages ----------
{
  const start = 1700000000;
  const pts = [];
  // 5 minutes: 4 up minutes (vol 300 each), 1 down (vol 200) -> outer 1200/1400=85.7%
  for (let i = 0; i < 5; i++) {
    const up = i < 4;
    pts.push({ epochSec: start + i * 60, open: 100 + i, high: 101 + i, low: 99 + i, close: up ? 101 + i : 100 + i - 1, volume: up ? 300 : 200 });
  }
  const os = DT.outerShare(pts, start, start + 4 * 60 + 59);
  approx('outerShare pct', os.outerPct, 1200 / 1400 * 100, 0.1);
  check('outerShare cumVol', os.cumVol === 1400);
  check('outerShare window excludes later', DT.outerShare(pts, start, start + 59).minutes === 1);
  check('outerShare empty null', DT.outerShare([], start, start + 300) === null);

  const openPass = DT.evalOpenStage({ openPrice: 103, price0900: 103, prevClose: 100 });
  check('open stage pass (+3% high-open)', openPass.status === 'pass' && openPass.highOpen === true);
  check('open stage fail (gain too high)', DT.evalOpenStage({ openPrice: 106, price0900: 106, prevClose: 100 }).status === 'fail');
  check('open stage fail (no high-open)', DT.evalOpenStage({ openPrice: 99.5, price0900: 103, prevClose: 100 }).status === 'fail');
  check('open stage nodata', DT.evalOpenStage({ openPrice: null, price0900: null, prevClose: 100 }).status === 'nodata');

  check('outer stage pass', DT.evalOuterStage({ outerPct: 85.7, cumLots: 800, priorDayLots: 10000 }).status === 'pass');
  check('outer stage fail (pace)', DT.evalOuterStage({ outerPct: 85.7, cumLots: 300, priorDayLots: 10000 }).status === 'fail');
  check('outer stage fail (share)', DT.evalOuterStage({ outerPct: 55, cumLots: 800, priorDayLots: 10000 }).status === 'fail');

  check('stageState pending', DT.stageState('open', {}, 8 * 60 + 30) === 'pending');
  check('stageState due', DT.stageState('open', {}, 9 * 60 + 2) === 'due');
  check('stageState missed', DT.stageState('open', {}, 9 * 60 + 6) === 'missed');
  check('stageState recorded wins', DT.stageState('open', { open: { status: 'pass' } }, 10 * 60) === 'pass');
  check('allPass', DT.allPass({ open: { status: 'pass' }, outer: { status: 'pass' } }) === true &&
    DT.allPass({ open: { status: 'pass' }, outer: { status: 'missed' } }) === false);

  const f = DT.followThrough(100, { date: '2026-12-21', open: 103, high: 110, low: 102, close: 109 });
  check('follow limit-up hit', f.limitUpHit === true);
  approx('follow maxGain', f.maxGainPct, 10, 0.01);
  const f2 = DT.followThrough(100, { date: '2026-12-21', open: 101, high: 104, low: 99, close: 100.5 });
  check('follow no limit-up', f2.limitUpHit === false);
  approx('limitUpPrice 100->110', DT.limitUpPrice(100), 110, 0.01);
  approx('limitUpPrice 53.9 tick', DT.limitUpPrice(53.9), 59.2, 0.01);

  const arc = DT.archiveMerge([{ basisDate: '2026-12-17' }, { basisDate: '2026-09-01' }], { basisDate: '2026-12-18' });
  check('archiveMerge keeps 90d', arc.length === 2 && arc[0].basisDate === '2026-12-18');
  check('neighborDate', DT.neighborDate(['2026-12-18', '2026-12-17'], '2026-12-18', -1) === '2026-12-17');
}

// ---------- weekend rehearsal: real 2026-12-18 basis ----------
const BASIS = '2026-12-18';
function otcBarsFromSnapshot(code) {
  const ix = JSON.parse(fs.readFileSync(new URL('../data/otc-bars/index.json', import.meta.url), 'utf8'));
  const j = JSON.parse(fs.readFileSync(new URL('../data/otc-bars/' + code + '.json', import.meta.url), 'utf8'));
  const bars = [];
  ix.dates.forEach((date, i) => {
    const close = j.c && j.c[i];
    if (close == null) return;
    bars.push({ date, open: (j.o && j.o[i]) ?? close, high: (j.h && j.h[i]) ?? close, low: (j.l && j.l[i]) ?? close, close, volumeShares: (j.v && j.v[i]) || 0, isLive: false });
  });
  return bars;
}
const num = s => { const v = parseFloat(String(s).replace(/,/g, '')); return isNaN(v) ? null : v; };
function rocToIso(s) {
  const m = String(s).trim().match(/^(\d{2,3})[/-](\d{1,2})[/-](\d{1,2})$/);
  return m ? (+m[1] + 1911) + '-' + String(+m[2]).padStart(2, '0') + '-' + String(+m[3]).padStart(2, '0') : null;
}
async function fetchListedBars(code) {
  const bars = [];
  for (const ymd of ['20261101', '20261201', '20261001', '20260901']) {
    const r = await fetch('https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=' + ymd + '&stockNo=' + code + '&response=json');
    const j = await r.json();
    if (j.stat !== 'OK') continue;
    const f = j.fields, idx = n => f.findIndex(x => x.includes(n));
    for (const row of j.data) {
      const date = rocToIso(row[idx('日期')]);
      const close = num(row[idx('收盤')]);
      if (!date || close == null || date > BASIS) continue;
      bars.push({ date, open: num(row[idx('開盤')]) ?? close, high: num(row[idx('最高')]) ?? close, low: num(row[idx('最低')]) ?? close, close, volumeShares: parseInt(String(row[idx('成交股數')]).replace(/,/g, ''), 10) || 0, isLive: false });
    }
    await new Promise(r2 => setTimeout(r2, 200));
  }
  return bars.sort((a, b) => a.date < b.date ? -1 : 1);
}

// Reference screen (2026-12-20): code, close, volRatio, gain5, MA5/10/20
const EXPECT_PASS = [
  ['4916', '事欣科', 'tse', 115.5, 1.76, 10.00],
  ['2359', '所羅門', 'tse', 116.0, 1.98, 13.73],
  ['4541', '晟田', 'otc', 53.9, 1.22, 9.22],
  ['4743', '合一', 'otc', 46.35, 1.75, 13.33],
  ['3718', '中光電投控', 'otc', 44.95, 1.77, 10.71],
  ['3685', '元創精密', 'otc', 38.4, 1.46, 9.09]
];
const passedStats = [];
for (const [code, name, ex, close, volRatio, gain5] of EXPECT_PASS) {
  const bars = ex === 'otc' ? otcBarsFromSnapshot(code) : await fetchListedBars(code);
  const s = DT.screenStats(code, name, ex, bars, BASIS);
  check('rehearsal stats ' + code + ' ' + name, !!s, 'bars=' + bars.length);
  if (!s) continue;
  approx('rehearsal close ' + code, s.basisClose, close, 0.01);
  approx('rehearsal volRatio ' + code, s.volRatio, volRatio, 0.06);
  approx('rehearsal gain5 ' + code, s.gain5Pct, gain5, 0.3);
  const f = DT.nightFilter(s);
  check('rehearsal PASS ' + code + ' ' + name, f.pass === true, f.fails.join(','));
  if (f.pass) passedStats.push(s);
}
const ranked = DT.rankCandidates(passedStats);
check('rehearsal ranked <=10', ranked.length === passedStats.length && ranked.length <= 10, 'n=' + ranked.length);
console.log('INFO rehearsal ranking:', ranked.map(r => r.rank + '.' + r.code + r.name + '(' + r.rankScore + ')').join(' '));

// Near-misses must fail for the documented reason
{
  const s = DT.screenStats('8076', '伍豐', 'otc', otcBarsFromSnapshot('8076'), BASIS);
  check('near-miss 8076 伍豐 fails 爆量', !!s && DT.nightFilter(s).fails.some(f => f.includes('爆量')), s && s.volRatio);
  const s2 = DT.screenStats('4576', '大銀微系統', 'tse', await fetchListedBars('4576'), BASIS);
  check('near-miss 4576 fails gain5', !!s2 && DT.nightFilter(s2).fails.some(f => f.includes('5日')), s2 && s2.gain5Pct);
  const bars2379 = await fetchListedBars('2379');
  const s3 = DT.screenStats('2379', '瑞昱', 'tse', bars2379, BASIS);
  check('near-miss 2379 瑞昱 fails MA', !!s3 && s3.maAligned === false, s3 && [s3.ma5, s3.ma10, s3.ma20].map(v => v.toFixed(1)).join('/'));
}

// Universe sanity: otc-screen.json carries the four OTC passers as gainers
{
  const scr = JSON.parse(fs.readFileSync(new URL('../data/otc-screen.json', import.meta.url), 'utf8'));
  check('otc-screen date', scr.date === BASIS);
  for (const code of ['4541', '4743', '3718', '3685']) {
    const r = scr.rows.find(x => x.code === code);
    check('otc-screen gainer ' + code, !!r && r.gainPct > 0 && r.volumeLots >= 1000, JSON.stringify(r));
  }
}

console.log('\n' + pass + ' pass, ' + fail + ' fail');
process.exit(fail ? 1 : 0);

// Logic parity tests: JS ports vs APK-verified fixtures.
// Run: node tests/logic-test.mjs   (fetches live TWSE STOCK_DAY via Node fetch)
import fs from 'node:fs';
import vm from 'node:vm';

const sandbox = { window: {}, console, Intl, Date, Math, JSON, Set, Map, Promise, setTimeout, clearTimeout };
sandbox.window = sandbox;
vm.createContext(sandbox);
for (const f of ['indicators.js', 'score.js', 'verdict.js', 'livejudge.js', 'weeklypicks.js', 'paper.js']) {
  vm.runInContext(fs.readFileSync(new URL('../js/' + f, import.meta.url), 'utf8'), sandbox, { filename: f });
}
const { Indicators, BullBear, PatternVerdict, LiveJudge, RiskReward } = sandbox;

const num = s => { const v = parseFloat(String(s).replace(/,/g, '')); return isNaN(v) ? null : v; };
function rocToIso(s) {
  const m = String(s).trim().match(/^(\d{2,3})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (!m) return null;
  return (+m[1] + 1911) + '-' + String(+m[2]).padStart(2, '0') + '-' + String(+m[3]).padStart(2, '0');
}
async function fetchBars(code, uptoIso) {
  const bars = [];
  const end = new Date(uptoIso + 'T00:00:00Z');
  for (let i = 0; i < 14; i++) {
    const d = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - i, 1));
    const ymd = d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + '01';
    const r = await fetch('https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=' + ymd + '&stockNo=' + code + '&response=json');
    const j = await r.json();
    if (j.stat !== 'OK') continue;
    const f = j.fields;
    const idx = n => f.findIndex(x => x.includes(n));
    for (const row of j.data) {
      const date = rocToIso(row[idx('日期')]);
      const close = num(row[idx('收盤')]);
      if (!date || close == null || date > uptoIso) continue;
      bars.push({ date, open: num(row[idx('開盤')]) ?? close, high: num(row[idx('最高')]) ?? close,
        low: num(row[idx('最低')]) ?? close, close, volumeShares: parseInt(String(row[idx('成交股數')]).replace(/,/g, ''), 10) || 0, isLive: false });
    }
    await new Promise(r2 => setTimeout(r2, 200));
  }
  return bars.sort((a, b) => a.date < b.date ? -1 : 1);
}

let pass = 0, fail = 0;
function check(name, got, want, tol) {
  const ok = tol != null ? Math.abs(got - want) <= tol : got === want;
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + ' | got=' + got + ' want=' + want + (tol != null ? ' tol=' + tol : ''));
  ok ? pass++ : fail++;
}

// 1) Score anchors 2026-12-14 close, no chips: 2330=27, 2412=66
// (2330 was 31 until the v1.1.7 volume-direction fix: @12/14 it
// closed +1.99% on volRatio 0.63 = 量價背離 7, not 量縮止跌 11.)
for (const [code, want] of [['2330', 27], ['2412', 66]]) {
  const bars = await fetchBars(code, '2026-12-14');
  const ind = Indicators.compute(bars);
  const score = BullBear.score(bars, ind, null);
  check('score anchor ' + code + ' @2026-12-14 (' + bars.length + ' bars)', score.total, want);
}

// 2) 廣達 2382 R:R fixture @2026-12-18: R:R≈0.24, E≈272.53, T2≈321.50
{
  const bars = await fetchBars('2382', '2026-12-18');
  const ind = Indicators.compute(bars);
  const score = BullBear.score(bars, ind, null);
  const v = PatternVerdict.analyze(bars, ind, score, null, false, false);
  const a = v.priceAdvice;
  console.log('2382 close=' + bars[bars.length - 1].close + ' pattern=' + v.pattern + ' suggestion=' + (a && a.suggestion));
  check('2382 R:R', a ? +a.riskRewardRatio.toFixed(2) : null, 0.24, 0.05);
  check('2382 entryE', a ? +a.entryPrice2To1.toFixed(2) : null, 272.53, 0.6);
  check('2382 breakoutTarget', a ? +a.breakoutTargetPrice.toFixed(2) : null, 321.50, 0.6);
  check('2382 category WAIT（先觀察）', a ? a.category : null, 'WAIT');
}

// 3) 3711 日月光投控 off-hours judge @2026-12-18 close 526: stop≈517.15 target≈609.92 R:R≈9.5
{
  const bars = await fetchBars('3711', '2026-12-18');
  const satEpoch = Date.UTC(2026, 11, 19, 14, 0, 0) / 1000; // Sat 22:00 Taipei
  const r = LiveJudge.judge(bars, null, [], null, satEpoch, '收盤');
  console.log('3711 judge: ' + LiveJudge.lines(r).map(l => l.text).join(' | '));
  check('3711 conclusion', r.conclusionCategory, 'POSITION');
  check('3711 stop', r.stopPrice != null ? +r.stopPrice.toFixed(2) : null, 517.15, 0.6);
  check('3711 target1', r.target1Price != null ? +r.target1Price.toFixed(2) : null, 609.92, 1.0);
  check('3711 R:R', r.rrRatio != null ? +r.rrRatio.toFixed(1) : null, 9.5, 0.3);
}

// 4) 台達電 2308 user-verified v42 panel (tick-floored): 先觀察， stop=1035, R:R≈10.3
{
  const bars = await fetchBars('2308', '2026-12-18');
  const satEpoch = Date.UTC(2026, 11, 19, 14, 0, 0) / 1000;
  const r = LiveJudge.judge(bars, null, [], null, satEpoch, '收盤');
  console.log('2308 judge: ' + LiveJudge.lines(r).map(l => l.text).join(' | '));
  check('2308 conclusion WAIT（先觀察）', r.conclusionCategory, 'WAIT');
  check('2308 stop', r.stopPrice != null ? +r.stopPrice.toFixed(2) : null, 1035, 1.5);
  check('2308 R:R', r.rrRatio != null ? +r.rrRatio.toFixed(1) : null, 10.3, 0.5);
}

// 5) RiskReward unit checks
check('RR ratio basic', +RiskReward.ratio(281, 266.55, 284.50).toFixed(2), 0.24, 0.01);
check('RR entry basic', +RiskReward.entryFor2To1(266.55, 284.50).toFixed(2), 272.53, 0.01);
check('RR measured move', RiskReward.measuredMoveTarget(284.50, 247.50), 321.50, 0.01);

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

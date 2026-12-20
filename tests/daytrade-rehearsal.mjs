// Full-universe rehearsal of the web day-trade nightly screen on a basis
// date, mirroring data.js fetchDayGainers + DayTradeEngine filters.
// Run: node tests/daytrade-rehearsal.mjs [YYYY-MM-DD]  (default 2026-12-18)
import fs from 'node:fs';
import vm from 'node:vm';

const sandbox = { console, Intl, Date, Math, JSON, Set, Map, Promise, setTimeout, clearTimeout };
sandbox.window = sandbox; sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(new URL('../js/daytrade.js', import.meta.url), 'utf8'), sandbox);
const DT = sandbox.DayTradeEngine;
const BASIS = process.argv[2] || '2026-12-18';
const num = s => { const v = parseFloat(String(s).replace(/,/g, '')); return isNaN(v) ? null : v; };
const longNum = s => { const v = parseInt(String(s).replace(/,/g, ''), 10); return isNaN(v) ? 0 : v; };
const isStock = c => /^[0-9]{4}$/.test(c) && !c.startsWith('00');
function rocToIso(s) {
  const m = String(s).trim().match(/^(\d{2,3})[/-](\d{1,2})[/-](\d{1,2})$/);
  return m ? (+m[1] + 1911) + '-' + String(+m[2]).padStart(2, '0') + '-' + String(+m[3]).padStart(2, '0') : null;
}

const mj = await (await fetch('https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?response=json&type=ALLBUT0999&date=' + BASIS.replace(/-/g, ''))).json();
const listed = [];
for (const t of mj.tables || []) {
  const f = t.fields || []; const idx = n => f.findIndex(x => String(x).includes(n));
  const iCode = idx('證券代號'), iName = idx('證券名稱'), iVol = idx('成交股數'), iVal = idx('成交金額'), iClose = idx('收盤價'), iSign = idx('漲跌(+/-)'), iDiff = idx('漲跌價差');
  if (iCode < 0 || iClose < 0) continue;
  for (const r of t.data || []) {
    const code = String(r[iCode]).trim();
    if (!isStock(code)) continue;
    const close = num(r[iClose]); if (!close) continue;
    const sign = String(r[iSign]).includes('+') ? 1 : String(r[iSign]).includes('-') ? -1 : 0;
    const diff = sign * (num(r[iDiff]) || 0);
    listed.push({ code, name: String(r[iName]).trim(), ex: 'tse', close, gainPct: diff / (close - diff) * 100, volumeLots: Math.floor(longNum(r[iVol]) / 1000), tradeValue: longNum(r[iVal]) });
  }
  break;
}
const scr = JSON.parse(fs.readFileSync(new URL('../data/otc-screen.json', import.meta.url), 'utf8'));
if (scr.date !== BASIS) { console.error('otc-screen date', scr.date, '!= basis', BASIS); process.exit(2); }
const sm = JSON.parse(fs.readFileSync(new URL('../data/sector_map.json', import.meta.url), 'utf8'));
const names = {};
for (const ind of sm.industries) for (const s of ind.stocks) names[s.code] = s.name;
const otc = scr.rows.filter(r => isStock(r.code)).map(r => ({ code: r.code, name: names[r.code] || r.code, ex: 'otc', close: r.close, gainPct: r.gainPct, volumeLots: r.volumeLots, tradeValue: r.tradeValue }));

const all = listed.concat(otc).filter(r => r.close > 0 && r.gainPct != null);
const byVal = all.slice().sort((a, b) => b.tradeValue - a.tradeValue);
const rankOf = new Map(); byVal.forEach((r, i) => rankOf.set(r.code, i + 1));
const passing = all.map(r => ({ ...r, turnoverRank: rankOf.get(r.code) }))
  .filter(r => r.gainPct > 0 && (r.volumeLots >= 1000 || r.turnoverRank <= 150));
const pickSet = (rows, gainCap) => {
  const byGain = rows.slice().sort((a, b) => b.gainPct - a.gainPct).slice(0, gainCap);
  const seen = new Set(byGain.map(r => r.code));
  for (const r of rows) if (r.turnoverRank <= 150 && !seen.has(r.code)) { byGain.push(r); seen.add(r.code); }
  return byGain;
};
const rows = pickSet(passing.filter(r => r.ex === 'tse'), 60).concat(pickSet(passing.filter(r => r.ex === 'otc'), 120));
console.log('listed table', listed.length, 'otc table', otc.length, 'universe passing liquidity', passing.length, 'to compute', rows.length);

const ix = JSON.parse(fs.readFileSync(new URL('../data/otc-bars/index.json', import.meta.url), 'utf8'));
function otcBars(code) {
  const j = JSON.parse(fs.readFileSync(new URL('../data/otc-bars/' + code + '.json', import.meta.url), 'utf8'));
  const bars = [];
  ix.dates.forEach((date, i) => { const c = j.c && j.c[i]; if (c != null) bars.push({ date, open: (j.o && j.o[i]) ?? c, high: (j.h && j.h[i]) ?? c, low: (j.l && j.l[i]) ?? c, close: c, volumeShares: (j.v && j.v[i]) || 0 }); });
  return bars;
}
async function listedBars(code) {
  const bars = [];
  for (const ymd of ['20261101', '20261201', '20261001']) {
    const j = await (await fetch('https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=' + ymd + '&stockNo=' + code + '&response=json')).json();
    if (j.stat !== 'OK') continue;
    const f = j.fields, idx = n => f.findIndex(x => x.includes(n));
    for (const row of j.data) {
      const date = rocToIso(row[idx('日期')]); const close = num(row[idx('收盤')]);
      if (!date || close == null || date > BASIS) continue;
      bars.push({ date, open: num(row[idx('開盤')]) ?? close, high: num(row[idx('最高')]) ?? close, low: num(row[idx('最低')]) ?? close, close, volumeShares: longNum(row[idx('成交股數')]) });
    }
    await new Promise(r => setTimeout(r, 150));
  }
  return bars.sort((a, b) => a.date < b.date ? -1 : 1);
}

const passed = [], nearMiss = [];
for (const r of rows) {
  const bars = r.ex === 'otc' ? otcBars(r.code) : await listedBars(r.code);
  const s = DT.screenStats(r.code, r.name, r.ex, bars, BASIS);
  if (!s) { nearMiss.push([r.code, r.name, '資料不足']); continue; }
  const f = DT.nightFilter(s);
  if (f.pass) passed.push(s);
  else if (f.fails.length === 1) nearMiss.push([r.code, r.name, f.fails[0], 'gain5=' + s.gain5Pct.toFixed(2), 'vr=' + (s.volRatio && s.volRatio.toFixed(2)), 'vb=' + (s.volBuildRatio && s.volBuildRatio.toFixed(2)), 'ma=' + s.maAligned]);
}
const ranked = DT.rankCandidates(passed);
console.log('\nPASSED', passed.length);
for (const r of ranked) console.log(r.rank, r.code, r.name, r.ex, 'close', r.basisClose, 'gain', r.priorGainPct.toFixed(2) + '%', 'vol', r.volLots, 'vr', r.volRatio.toFixed(2), 'g5', r.gain5Pct.toFixed(2) + '%', 'ma10d', r.ma10DistPct.toFixed(1) + '%', 'score', r.rankScore, r.shrinkLimitUp ? '縮量漲停' : r.limitUp ? '漲停' : '');
console.log('\nNEAR-MISS (1 fail):', nearMiss.length);
for (const n of nearMiss) console.log(n.join(' '));

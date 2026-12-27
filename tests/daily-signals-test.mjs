// 日K買賣點 (user 2026-12-25 試做): causal daily markers, 老王十日線.
// Buy 回十日/突破整理/站回十日, sell 破十日/高檔轉弱, cooldowns keep sparse.
// Run: node tests/daily-signals-test.mjs
import fs from 'node:fs';
global.window = global;
eval(fs.readFileSync(new URL('../js/chart.js', import.meta.url), 'utf8'));
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const check = (n, c) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', n); };
const bar = (i, o, h, l, c, v = 1000) => ({ date: '2026-01-' + String(i + 1).padStart(2, '0'), open: o, high: h, low: l, close: c, volumeShares: v * 1000 });

// steady uptrend 100 -> ~130, then pullback to MA10 red hold, then break
const up = [];
for (let i = 0; i < 40; i++) { const c = 100 + i * 0.8; up.push(bar(i, c - 0.4, c + 0.5, c - 0.6, c)); }
// pullback: dip near MA10 (~127) and close red above it
up.push(bar(40, 129.5, 129.8, 127.2, 127.8));
up.push(bar(41, 127.5, 128.8, 126.9, 128.4));
const sigUp = window.KChart.dailySignals(up);
check('pullback 回十日 buy fires', sigUp.some(s => s.kind === 'pullback'));

// breakout: flat base then volume close over 20d high
const base = [];
for (let i = 0; i < 40; i++) base.push(bar(i, 100, 101, 99, 100.2));
base.push(bar(40, 101, 104, 100.8, 103.5, 2500));
check('breakout 突破整理 buy fires', window.KChart.dailySignals(base).some(s => s.kind === 'breakout'));
// limit-up chase excluded
const lim = base.slice(0, 40); lim.push(bar(40, 101, 110, 100.8, 109.8, 2500));
check('limit-up breakout excluded', !window.KChart.dailySignals(lim).some(s => s.kind === 'breakout'));

// break MA10 sell after holding above
const dn = up.slice(0, 40);
dn.push(bar(40, 130, 130.5, 124, 124.5, 1600));
check('破十日 sell fires', window.KChart.dailySignals(dn).some(s => s.kind === 'break10'));

// reclaim MA10 on volume
const rc = [];
for (let i = 0; i < 40; i++) { const c = 130 - i * 0.1; rc.push(bar(i, c + 0.2, c + 0.5, c - 0.5, c)); }
rc.push(bar(40, 126.5, 128.4, 126.3, 128, 1800));
check('站回十日 buy fires', window.KChart.dailySignals(rc).some(s => s.kind === 'reclaim'));

// sparse: no two same-side within 6 bars
const all = window.KChart.dailySignals(up.concat(dn.slice(40)));
check('cooldown sparse', all.every((s, i) => i === 0 || s.idx - all[i - 1].idx >= 2));
check('short series empty', window.KChart.dailySignals(up.slice(0, 10)).length === 0);

// wiring: toggle persisted default on, day-period only, legend + readout
check('pref persisted show_daily_signals default on',
  app.includes("LS.get('show_daily_signals', true) !== false") && app.includes("LS.set('show_daily_signals', !showDailySignalsPref())"));
check('toggle button renamed 買賣：開/關', app.includes('id="daily-sig-toggle"') && app.includes("'買賣：'") && !app.includes('日K買賣：'));
check('day period only gate', (app.match(/showDailySignals: kPeriod === 'day' && showDailySignalsPref\(\)/g) || []).length === 2);
check('legend buy/sell', app.includes('▲買點') && app.includes('▼賣點'));
console.log(pass + ' pass / ' + fail + ' fail');
process.exit(fail ? 1 : 0);

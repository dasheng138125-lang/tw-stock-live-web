// 攻擊量突破整理 + 連續攻擊量加重提醒 (user 2026-12-25 01:27-01:28)
// Run: node tests/attack-breakout-test.mjs
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const IS = require('../js/intradaysignals.js');
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const chart = fs.readFileSync(new URL('../js/chart.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const check = (n, c) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', n); };

const start = Date.UTC(2026, 11, 24, 1, 0, 0) / 1000;
// Synthetic: flat base 100, attack-volume breakout to 102, attack continues.
function pts(breakVol, nextVol) {
  const out = [];
  for (let m = 0; m < 80; m++) {
    let close = 100, vol = 100;
    if (m >= 60) close = 102 + (m - 60) * 0.1;
    if (m >= 60 && m < 64) vol = breakVol;
    if (m >= 64 && m < 76) vol = nextVol;
    out.push({ epochSec: start + m * 60, open: close, high: close + 0.1, low: close - 0.1, close, volume: vol });
  }
  return out;
}
const sig = IS.replay(pts(1000, 1000), start, { prevClose: 100, earlyLane: true, gapLane: true });
const ab = sig.filter(m => m.attackBreakout);
check('attack breakout fires', ab.length >= 1);
check('not gray / notify eligible', ab.length && !ab[0].rangeBound && !ab[0].gapFlat && ab[0].notifyEligible !== false);
check('consecutive attack = streak', ab.length && ab[0].attackStreak === true);
check('reason mentions 連續攻擊量', ab.length && ab[0].reason.includes('連續攻擊量'));

// First-per-leg only （創見 2451: 3 markers same leg -> 1)
function ptsRepeat() {
  const out = [];
  for (let m = 0; m < 140; m++) {
    let close = 100, vol = 100;
    if (m >= 60) close = 102;
    if (m >= 100) close = 104;
    if ((m >= 60 && m < 68) || (m >= 100 && m < 108)) vol = 1000;
    out.push({ epochSec: start + m * 60, open: close, high: close + 0.1, low: close - 0.1, close, volume: vol });
  }
  return out;
}
const sigR = IS.replay(ptsRepeat(), start, { prevClose: 100, earlyLane: true, gapLane: true });
check('first-per-leg: repeat breakout suppressed', sigR.filter(m => m.attackBreakout).length === 1);

const sig2 = IS.replay(pts(100, 100), start, { prevClose: 100, earlyLane: true, gapLane: true });
check('no attack volume = no 突破買', !sig2.some(m => m.attackBreakout));

// notification gates: tech-only, R:R exempt
check('tech push normal despite low RR', IS.notificationLevel({ attackBreakout: true, side: 'BUY', tech: true, rr: 0.5 }) === 'normal');
check('non-tech list-only', IS.notificationLevel({ attackBreakout: true, side: 'BUY', tech: false, rr: 3 }) === 'lowRR');

// merge: streak upgrade re-notifies
const rec = { id: 'x', side: 'BUY', attackBreakout: true, attackStreak: false, epochSec: 1000, desc: 'd' };
const m1 = IS.mergeSignals([], [rec], 1100);
const rec2 = { ...rec, attackStreak: true };
const m2 = IS.mergeSignals(m1.list, [rec2], 1300);
check('streak upgrade re-notifies', m2.notify.length === 1 && m2.list[0].attackStreak === true);

// wiring: chart chip, pool-wide inclusion, heavy alert
check('chart chip 突破買', chart.includes("m.attackBreakout ? '突破買'"));
check('pool-wide inclusion', app.includes('rec.attackBreakout'));
check('heavy banner+sound+vibrate+repeat', app.includes('heavy-banner') && app.includes('navigator.vibrate') &&
  app.includes('AudioContext') && app.includes('180000') && app.includes('攻擊量連續突破'));
check('heavy only on streak', app.includes('a.attackBreakout && a.attackStreak && !a.heavySuppress) heavyAlert(a)'));
check('attack outranks wash/range', IS.notificationLevel({ attackBreakout: true, side: 'BUY', tech: true, rangeBound: true, gapFlat: true, quality: 'range' }) === 'normal');
check('gray-buy toggle never hides attack', app.includes('!m.attackBreakout && !m.gapWatch'));
check('chart never grays attack', chart.includes('!a.m.attackBreakout && (a.m.rangeBound'));
check('heavy section + bell UI', app.includes('heavy-alerts-card') && app.includes('heavy-bell') && app.includes('renderHeavyAlerts'));
check('detail list chip 突破買・加重提醒', app.includes('🔔突破買・加重提醒'));
console.log(pass + ' pass / ' + fail + ' fail');
// 加重提醒 scope: only inside 開口多 (user 2026-12-25 01:57)
check('outside 開口多 list-only', IS.notificationLevel({ attackBreakout: true, side: 'BUY', tech: true, gapLong: false }) === 'lowRR');
check('inside 開口多 pushes', IS.notificationLevel({ attackBreakout: true, side: 'BUY', tech: true, gapLong: true }) === 'normal');
const glBars = [
  { endEpoch: 1000, vwap: 100, ma5: 100.1, volume: 500 },
  { endEpoch: 1240, vwap: 100, ma5: 100.3, volume: 500 },
  { endEpoch: 1480, vwap: 100, ma5: 100.5, volume: 500 }
];
check('gapLong entry within 30m', IS.gapLongEntry(glBars, 1000, { industry: '半導體業' }) === 1240);
check('financial excluded from 開口多', IS.gapLongEntry(glBars, 1000, { industry: '金融保險' }) === null);
check('gap never >=0.2 no entry', IS.gapLongEntry(glBars.slice(0, 1), 1000, {}) === null);
const g1 = IS.mergeSignals([], [{ id: 'g', side: 'BUY', attackBreakout: true, attackStreak: true, gapLong: false, epochSec: 1000, desc: 'd' }], 1100);
check('pending heavy does not notify', g1.notify.length === 0);
const g2 = IS.mergeSignals(g1.list, [{ id: 'g', side: 'BUY', attackBreakout: true, attackStreak: true, gapLong: true, gapLongEpochSec: 1240, epochSec: 1000, desc: 'd' }], 1300);
check('entering 開口多 fires heavy', g2.notify.length === 1 && g2.list[0].gapLong === true);
check('app heavy section gapLong+streak, feed union replay', app.includes('a.attackBreakout && a.attackStreak && a.gapLong === true') && app.includes('rec.attackBreakout && rec.attackStreak && rec.gapLong === true'));
check('detail list chip 突破買・加重提醒', app.includes('🔔突破買・加重提醒'));
console.log(pass + ' pass / ' + fail + ' fail');
process.exit(fail ? 1 : 0);

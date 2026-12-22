// 盤中訊號通知僅科技股 (web v1.1.18 / SW v27, user 2026-12-21 12:06).
// Run: node tests/signal-tech-test.mjs
// Covers: IntradaySignals.techGate over the official industry map
// （電子八大類； 2881 富邦金/2603 長榮 non-tech, 00878 missing-industry
// excluded + counted), notification generation (non-tech watchlist sell
// fixture → no entry/notify; tech fixture → entry), pre-deploy non-tech
// history preserved through merge, 緊盯 stays ungated (non-tech 緊盯
// sell still fires a 緊盯轉弱 event), detail-page markers ungated
// (compute() still yields the sell marker), app.js wiring.
import { createRequire } from 'module';
import fs from 'node:fs';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const IS = require('../js/intradaysignals.js');
const TW = require('../js/tightwatch.js');

// Real TECH8 from paper.js (single source shared with 卡位提醒）.
const sandbox = { console, Intl, Date, Math, JSON, Set, Map, Promise, setTimeout, clearTimeout };
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
const load = f => vm.runInContext(
  fs.readFileSync(new URL('../js/' + f, import.meta.url), 'utf8'), sandbox, { filename: f });
for (const f of ['indicators.js', 'score.js', 'verdict.js', 'livejudge.js', 'paper.js']) load(f);
const TECH8 = sandbox.PositionAlerts.TECH8;

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra); }
}

const imap = JSON.parse(fs.readFileSync(new URL('../data/industry_map.json', import.meta.url), 'utf8'));
const industryOf = c => imap.industry[c] || null;
check('TECH8 matches industry_map tech8',
  JSON.stringify([...TECH8].sort()) === JSON.stringify([...imap.tech8].sort()));

// ---------- techGate partition ----------
const gate = IS.techGate(['2881', '2330', '2412', '00878', '2603', '2301'], industryOf, TECH8);
check('gate tech = 2330/2412/2301', JSON.stringify(gate.tech) === JSON.stringify(['2330', '2412', '2301']),
  JSON.stringify(gate.tech));
check('gate missing = 00878 only', JSON.stringify(gate.missing) === JSON.stringify(['00878']),
  JSON.stringify(gate.missing));
check('gate: 2881 金融保險 excluded', !gate.tech.includes('2881'));
check('gate: 2603 航運業 excluded', !gate.tech.includes('2603'));
check('gate: empty scope safe', IS.techGate([], industryOf, TECH8).tech.length === 0);

// ---------- generation simulation (mirrors app.js scanIntradaySignals) ----------
// 2026-12-21 09:00 Taipei = 01:00 UTC; fixture bars yield SELL 09:25,
// weak reversal BUYs withheld by the whipsaw guard, 爆量突破 BUY 10:05
// (same fixture as signal-replay-test).
const START = Date.UTC(2026, 11, 21, 1, 0, 0) / 1000;
const NOW = START + 9120; // 11:32
const BARS = [
  [100, 1000], [100.2, 1000], [100.1, 1000], [100.3, 1000],
  [99.4, 2000],
  [100.4, 2500], [100.6, 2500],
  [100.8, 1200], [101.0, 1200], [101.2, 1300], [101.4, 1300], [101.6, 1400],
  [102.5, 5000],
  [102.2, 1200], [101.9, 1100], [101.7, 1100], [101.9, 1200], [102.2, 1300], [102.4, 1300], [102.6, 1400], [102.8, 1400],
  [102.5, 1500], [102.1, 1600], [101.7, 1800], [101.3, 2200],
  [101.0, 1800], [100.9, 1600], [101.1, 1500],
  [101.8, 2800], [102.2, 2800],
  [102.3, 1500]
];
function synthPoints(uptoSec) {
  const pts = [];
  BARS.forEach(([c, v], bi) => {
    for (let m = 0; m < 5; m++) {
      const t = START + bi * 300 + m * 60;
      if (t > uptoSec) return;
      pts.push({ epochSec: t, open: c, high: c * 1.001, low: c * 0.999, close: c, volume: v / 5 });
    }
  });
  return pts;
}
function generateRecs(scopeCodes, watchSet) {
  const g = IS.techGate(scopeCodes, industryOf, TECH8);
  const recs = [];
  for (const code of g.tech) {
    for (const s of IS.replay(synthPoints(NOW), START)) {
      const side = s.buy ? 'BUY' : 'SELL';
      if (side === 'SELL' && !watchSet.has(code)) continue;
      const hh = String(Math.floor((s.epochSec - START) / 3600) + 9).padStart(2, '0');
      const mm = String(Math.floor(((s.epochSec - START) % 3600) / 60)).padStart(2, '0');
      const rec = { code, name: code, side, type: s.type, epochSec: s.epochSec,
        time: hh + ':' + mm, price: s.price, industry: industryOf(code),
        desc: s.type, stop: 95, target: 110, rr: 2.5, seen: false };
      rec.id = 'sig|2026-12-21|' + code + '|' + side + '|' + s.type + '|' + rec.time;
      recs.push(rec);
    }
  }
  return { recs, missing: g.missing };
}

const watch = new Set(['2881', '2301', '00878']);
const gen = generateRecs(['2881', '2301', '00878'], watch);
const merged = IS.mergeSignals([], gen.recs, NOW);
check('non-tech 2881: no notification entry', !merged.list.some(r => r.code === '2881'));
check('non-tech 2881: nothing fresh/notify', !merged.fresh.some(r => r.code === '2881') &&
  !merged.notify.some(r => r.code === '2881'));
check('missing-industry 00878: no entry', !merged.list.some(r => r.code === '00878'));
check('missing counted = 1', gen.missing.length === 1 && gen.missing[0] === '00878');
check('tech 2301: sell entry present', merged.list.some(r => r.code === '2301' && r.side === 'SELL' && r.time === '09:25'));
check('tech 2301: rec carries industry', merged.list.every(r => r.industry === '電腦及週邊設備業'));
check('tech 2301: 爆量突破 buy 10:05 present', merged.list.some(r => r.code === '2301' && r.side === 'BUY' && r.time === '10:05'));
const merged1110 = IS.mergeSignals([], gen.recs, START + 8100);
check('tech 2301: 11:05 sell notifies within window', merged1110.notify.some(r => r.code === '2301' && r.time === '11:05'));

// ---------- history preserved: pre-deploy non-tech entries stay ----------
const legacy = [{ id: 'sig|2026-12-21|2881|SELL|跌破均價線|10:30', code: '2881', name: '富邦金',
  side: 'SELL', type: '跌破均價線', epochSec: START + 5400, time: '10:30', price: 129.5,
  desc: 'legacy', stop: 123.5, target: 145.5, rr: 2.7, seen: false }];
const mergedHist = IS.mergeSignals(legacy, gen.recs, NOW);
check('history: pre-deploy 2881 entry kept', mergedHist.list.some(r => r.code === '2881'));
check('history: no new 2881 fresh', !mergedHist.fresh.some(r => r.code === '2881'));
check('history: legacy ack state untouched', mergedHist.list.find(r => r.code === '2881').seen === false);

// ---------- 緊盯 stays ungated ----------
const sellSig = { buy: false, type: '跌破均價線', epochSec: START + 5400, price: 129.5, reason: '跌破均價線 130.00' };
const tightEv = TW.evaluate({ code: '2881', price: 129.5, prevClose: 128.5, score: 48,
  pattern: '', ma10Price: null, bars5: [], signals: [sellSig] }, null, []);
check('緊盯 non-tech 2881: sell fires 緊盯轉弱', tightEv.events.some(e => e.side === 'DOWN' && e.kind === 'signal'),
  JSON.stringify(tightEv.events));
const buySig = { buy: true, type: '站上均價線', epochSec: START + 5700, price: 130, reason: '站上均價線' };
const tightEv2 = TW.evaluate({ code: '2603', price: 263.5, prevClose: 251.5, score: 52,
  pattern: '', ma10Price: null, bars5: [], signals: [buySig] }, null, []);
check('緊盯 non-tech 2603: buy fires 緊盯轉強', tightEv2.events.some(e => e.side === 'UP' && e.kind === 'signal'));

// ---------- detail-page markers ungated ----------
const markers = IS.compute(synthPoints(NOW), START);
check('detail markers: compute yields SELL 09:25 (ungated)', markers.some(m => !m.buy &&
  (m.epochSec - START) === 1500), JSON.stringify(markers.map(m => [m.buy, m.epochSec - START])));
check('detail markers: compute yields BUY 10:05 breakout (weak 11:30 reversal withheld)',
  markers.some(m => m.buy && (m.epochSec - START) === 3900) && !markers.some(m => m.buy && (m.epochSec - START) === 9000));

// ---------- wiring (static) ----------
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const tight = fs.readFileSync(new URL('../js/tightwatch.js', import.meta.url), 'utf8');
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
check('app scan applies techGate with TECH8',
  app.includes('IntradaySignals.techGate([...scope.keys()]') && app.includes('window.PositionAlerts.TECH8'));
check('app iterates gated tech codes only', app.includes('for (const code of gate.tech)'));
check('app rec carries industry', app.includes('industry: S.industryMap[code] || null'));
check('app tracks scope missing count', app.includes('S.signalScopeMissing = gate.missing.length'));
check('app missing-industry note in signal list', app.includes('產業資料不足 ') && app.includes('監控範圍內無官方產業別者不通知'));
check('card subtitle 僅科技股', app.includes('盤中訊號通知・僅科技股（電子八大類）（虛擬）'));
check('card note states gate + tight/markers exempt',
  app.includes('緊盯股票的轉強/轉弱走「緊盯通知」，不受科技股篩選影響（盤整洗盤訊號同樣不進緊盯通知）；個股詳情的盤中標記照常顯示'));
check('detail path still computes markers directly', app.includes('IntradaySignals.compute(sessPts, sess.start, { prevClose, earlyLane: true })'));
check('detail signal list header intact', app.includes('今日盤中訊號：尚無確認訊號'));
check('tight snapshot replay ungated', app.includes('snap.signals = window.IntradaySignals.replay(sess.points, sess.start, { prevClose: q.prevClose })'));
check('tightwatch engine has no tech gate', !tight.includes('techGate') && !tight.includes('TECH8'));
check('gate used in notification pipelines only (local scan + server feed)', (app.match(/techGate\(/g) || []).length === 2,
  String((app.match(/techGate\(/g) || []).length));
check('sw v30', sw.includes('twstock-web-v42') && sw.includes('?v=42'));
check('about v1.1.21 + signal tech note', app.includes('網頁版 v1.1.33') && app.includes('盤中訊號通知僅科技股'));

console.log(`\nSIGNAL-TECH pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);

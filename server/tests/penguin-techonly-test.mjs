// Server penguin tech-only buys (user 2026-12-22 07:18 「企鵝一樣改成
// 都是買科技股」): decide opts.techOnly8 restricts buys to 電子八大類
// (industry_map), removing the 非科技股・高分例外 lane and the quality
// lane tech bypass; missing-industry never buys; sells unchanged;
// default decide (web local / APK penguin) behavior unchanged.
import { loadEngines } from '../loader.mjs';
const E = loadEngines();
const PE = E.PaperEngine;
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) pass++; else { fail++; console.log('FAIL', n); } };

const TODAY = '2026-12-22';
const fresh = () => ({ cash: PE.START_CASH, holdings: [], trades: [], weeklyReports: [],
  lastSettlementFriday: '', weekStartAssets: PE.START_CASH,
  lastDecisionDate: '', startedDate: TODAY });

// Fixture meeting every 卡位 buy gate (mirrors penguin-readiness fixture).
const base = { price: 100, score: 60, trend: 'BULL',
  ma20DistPct: 1.0, ma10DistPct: 3.0, ma10Price: 97, rrTargetPrice: 115,
  macdHist: 0.5, prevMacdHist: 0.2, rsi14: 55, changePctToday: 1.5, volRatio5v20: 1.2,
  verdictPattern: '站回轉強（卡位）', chipsTier: '', chipsPhrase: '',
  intradayReady: true, vwapDistPct: 0.8, vwapSlope30: 0.1, higherLows: true,
  openingRangeHigh: 99, prevClose: 98.5, limitUp: 0 };
const tech = Object.assign({}, base, { code: '2330', name: '台積電', isTech: true, sector: '半導體', industry: '半導體業' });
// 興富發-like: non-tech, score 65 (old 高分例外 lane: techQualifying<2 && >=61)
const nonTech65 = Object.assign({}, base, { code: '2542', name: '興富發', score: 65, isTech: false, sector: '建材營造', industry: '建材營造' });
// 中鋼-like: non-tech, score 61
const nonTech61 = Object.assign({}, base, { code: '2002', name: '中鋼', score: 61, isTech: false, sector: '鋼鐵', industry: '鋼鐵工業' });
// Missing industry (e.g. 0050 ETF): never buys under techOnly8
const missing = Object.assign({}, base, { code: '0050', name: '元大台灣50', score: 65, isTech: false, sector: '', industry: null });
// Quality-lane non-tech: 法人認養 STRONG + pattern + score/ma10 in band
const qualityNonTech = Object.assign({}, base, { code: '2542', name: '興富發', score: 65,
  isTech: false, sector: '建材營造', industry: '建材營造',
  chipsTier: 'STRONG', chipsPhrase: '投信認養', ma10DistPct: 2.0 });

for (const c of [tech, nonTech65, nonTech61, missing]) ok(PE.dailyQualifies(c), c.code + ' daily-qualifies');
ok(PE.qualityDailyQualifies(qualityNonTech), 'quality non-tech fixture qualifies via quality lane');
ok(E.PositionAlerts.isTech8(tech) && !E.PositionAlerts.isTech8(nonTech65) &&
   !E.PositionAlerts.isTech8(missing), 'TECH8 gate classification');

// --- techOnly8 (server penguin + preview) ---
const buysOf = acts => acts.filter(a => a.side === 'BUY').map(a => a.code);
ok(buysOf(PE.decide(fresh(), { '2542': nonTech65 }, TODAY, true, { techOnly8: true })).length === 0,
  'techOnly8: non-tech score65 no buy');
ok(buysOf(PE.decide(fresh(), { '2002': nonTech61 }, TODAY, true, { techOnly8: true })).length === 0,
  'techOnly8: non-tech score61 no buy');
ok(buysOf(PE.decide(fresh(), { '0050': missing }, TODAY, true, { techOnly8: true })).length === 0,
  'techOnly8: missing industry no buy');
ok(buysOf(PE.decide(fresh(), { '2542': qualityNonTech }, TODAY, true, { techOnly8: true })).length === 0,
  'techOnly8: quality-lane non-tech no buy');
const techActs = PE.decide(fresh(), { '2330': tech }, TODAY, true, { techOnly8: true });
ok(buysOf(techActs).join() === '2330', 'techOnly8: tech candidate buys');
ok(techActs[0].reason.includes('科技股・半導體業') && !techActs[0].reason.includes('高分例外'),
  'techOnly8: reason tags 科技股・產業別');
const mixed = PE.decide(fresh(), { '2542': nonTech65, '2002': nonTech61, '2330': tech }, TODAY, false, { techOnly8: true });
ok(buysOf(mixed).join() === '2330', 'techOnly8 preview-mode: only tech in 預計買進');
// TECH8 stock whose PaperTech isTech is false still buys, tagged by industry.
const tech8Only = Object.assign({}, base, { code: '9998', name: '測試資訊', isTech: false, sector: '資訊服務', industry: '資訊服務業' });
const t8Acts = PE.decide(fresh(), { '9998': tech8Only }, TODAY, true, { techOnly8: true });
ok(buysOf(t8Acts).join() === '9998' && t8Acts[0].reason.includes('科技股・資訊服務業'),
  'techOnly8: TECH8 industry buys regardless of PaperTech flag');

// --- default decide unchanged (local/APK penguin) ---
ok(buysOf(PE.decide(fresh(), { '2542': nonTech65 }, TODAY, true)).join() === '2542',
  'default: non-tech high-score exception still buys (local unchanged)');
ok(buysOf(PE.decide(fresh(), { '2542': qualityNonTech }, TODAY, true)).join() === '2542',
  'default: quality lane still buys (local unchanged)');

// --- sells unchanged under techOnly8 (non-tech holding exits normally) ---
const holdingState = Object.assign(fresh(), { cash: 1200000,
  holdings: [{ code: '2002', name: '中鋼', shares: 17000, avgCost: 17.6, entryDate: '2026-12-21', entryScore: 61, entryReason: '' }] });
const weakNonTech = Object.assign({}, nonTech61, { price: 17.0, score: 35, ma10DistPct: -1.5, ma10Price: 17.26 });
const sellActs = PE.decide(holdingState, { '2002': weakNonTech }, TODAY, true, { techOnly8: true });
ok(sellActs.length === 1 && sellActs[0].side === 'SELL' && sellActs[0].code === '2002',
  'techOnly8: non-tech holding still exits （跌破十日線）');

console.log('penguin-techonly: pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);

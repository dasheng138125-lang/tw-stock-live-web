import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const QA = require('../js/qa.js');
let pass = 0, fail = 0;
const ok = (name, cond) => { cond ? pass++ : fail++; console.log(cond ? 'PASS' : 'FAIL', name); };

// Synthetic feed
const mk = (code, name, extra = {}) => Object.assign({
  code, name, industry: '半導體業', price: 100, changePctToday: 1.5, score: 70,
  pattern: '強勢', ma10Price: 95, ma10DistPct: 5.2, todayVolumeLots: 2000, prevDayVolumeLots: 1000,
  gap2: { gapPct: 0.5, rising: true }, signals: [], bars5: []
}, extra);
const feed = {
  date: '2026-12-31', generatedAtHm: '13:30',
  market: { score: 56, label: '中性偏多', breadthPct: 48, taiex: { price: 38921.14, changePct: -0.4 } },
  penguin: { assets: 1440000, cumPct: -4.0, holdings: [{ code: '2481', name: '強茂', avgCost: 88, price: 88.3, pnlPct: 0.3 }] },
  alerts: { list: [{ code: '4904', name: '遠傳', timeHhMm: '10:00' }] },
  insti2dByCode: { '2330': 5000, '2317': -3000, '0050': 9999 },
  rrByCode: { '2330': 1.2, '2317': 2.5 },
  signalsByCode: {
    '2330': mk('2330', '台積電', { signals: [{ attackBreakout: true, type: '攻擊量突破整理', epochSec: 1 }] }),
    '2317': mk('2317', '鴻海'),
    '0050': mk('0050', '元大台灣50', { industry: null }),
    '2881': mk('2881', '富邦金', { industry: '金融保險' })
  }
};
const helpers = {
  gapPctOfBars: (bars, now) => 0.5, gapSlopeRisingOfBars: () => true, nowSec: () => 0,
  isStrictBreakoutBuy: x => !!x.attackBreakout, paceFractionAtMinute: () => 1
};
ok('help', QA.answer('你會什麼', feed, helpers).includes('開口多'));
ok('market', QA.answer('大盤怎麼看', feed, helpers).includes('38,921') || QA.answer('大盤怎麼看', feed, helpers).includes('38921'));
ok('penguin', QA.answer('企鵝持股', feed, helpers).includes('強茂'));
const bk = QA.answer('突破買有哪些', feed, helpers);
ok('breakout includes 2330, excl ETF/fin', bk.includes('台積電') && !bk.includes('元大') && !bk.includes('富邦'));
const gl = QA.answer('開口多有哪些', feed, helpers);
ok('gapLong excl ETF/fin', gl.includes('台積電') && gl.includes('鴻海') && !gl.includes('元大') && !gl.includes('富邦'));
const main = QA.answer('主力買＋量增有哪些', feed, helpers);
ok('mainbuy filter keeps 2330 only', main.includes('台積電') && !main.includes('鴻海'));
const st = QA.answer('2330 怎麼看', feed, helpers);
ok('stock by code + rr low label', st.includes('台積電') && st.includes('未達 2:1'));
ok('stock by name', QA.answer('鴻海怎麼看', feed, helpers).includes('2317'));
ok('not in pool', QA.answer('9999 怎麼看', feed, helpers).includes('不在今日 Top 150'));
ok('fallback scope', QA.answer('明天天氣如何', feed, helpers).includes('答不了'));
ok('xss-ish input safe (plain text)', typeof QA.answer('<script>alert(1)</script>', feed, helpers) === 'string');
ok('no feed guard', QA.answer('大盤', null, helpers).includes('還沒載入'));

// Real feed smoke
const real = JSON.parse(fs.readFileSync(new URL('../data/live_feed.json', import.meta.url), 'utf8'));
ok('real feed market', QA.answer('大盤', real, helpers).includes('加權'));
ok('real feed penguin', QA.answer('企鵝', real, helpers).includes('企鵝總資產'));
const someCode = Object.keys(real.signalsByCode)[0];
ok('real feed stock ' + someCode, QA.answer(someCode, real, helpers).includes(someCode));
console.log(`\n${pass}/${pass + fail} PASS`);
process.exit(fail ? 1 : 0);

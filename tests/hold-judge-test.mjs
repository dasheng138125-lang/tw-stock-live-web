// 留單判斷 (user 2026-12-26, scope: 突破買/開口多 only).
// Run: node tests/hold-judge-test.mjs
import fs from 'node:fs'; import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const HJ = require('../js/holdjudge.js');
const IS = require('../js/intradaysignals.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
let pass = 0, fail = 0;
const check = (n, c, x = '') => { c ? (pass++, console.log('PASS', n)) : (fail++, console.log('FAIL', n, x)); };
const base = { price: 103, ma10: 100, pattern: '強勢續抱區', volRatio: 1.5, changePct: 2, upperShadow10: 1, trend20Pct: 5 };

check('建議: 站上十日線+量增+轉優', HJ.judge(base).level === 'yes');
check('不建議: 破十日線', HJ.judge({ ...base, price: 99 }).level === 'no');
check('不建議: 空方破線', HJ.judge({ ...base, pattern: '空方破線' }).level === 'no');
check('不建議: 上影線4次', HJ.judge({ ...base, upperShadow10: 4 }).level === 'no');
check('不建議: 爆量3倍', HJ.judge({ ...base, volRatio: 3 }).level === 'no');
check('不建議: 距十日線>8%', HJ.judge({ ...base, price: 108.1 }).level === 'no');
check('不建議: 今日漲幅8%', HJ.judge({ ...base, changePct: 8 }).level === 'no');
check('邊界: 距十日線恰8%非硬傷', HJ.judge({ ...base, price: 108 }).level === 'caution');
check('邊界: 量比2.5仍建議', HJ.judge({ ...base, volRatio: 2.5 }).level === 'yes');
check('謹慎: 量縮', HJ.judge({ ...base, volRatio: 0.8 }).reason === '今日量縮');
check('謹慎: 距十日線偏遠', HJ.judge({ ...base, price: 107 }).level === 'caution');
check('上影線3次未達硬傷仍可建議', HJ.judge({ ...base, upperShadow10: 3 }).level === 'yes');
check('截圖股臻鼎4958型: 破線+空方 -> 不建議',
  HJ.judge({ price: 262.5, ma10: 285, pattern: '空方破線', volRatio: 1.08, changePct: 0.77, upperShadow10: null }).level === 'no');
// Upper-shadow definition: shadow > body AND > 1.5% of close.
const bars = [
  { open: 100, high: 104, low: 99, close: 101 },   // shadow 3 > body 1, 2.97% -> count
  { open: 100, high: 101.4, low: 99, close: 101 }, // shadow 0.4 < body -> no
  { open: 100, high: 102, low: 99, close: 100.2 }, // shadow 1.8 > body .2, 1.8% -> count
  { open: 100, high: 101.2, low: 99, close: 100.1 },// shadow 1.1 > body, 1.1% -> no
];
check('上影線定義', HJ.upperShadowCount(bars, 10) === 2, HJ.upperShadowCount(bars, 10));
check('trend20', Math.abs(HJ.trend20Pct(Array.from({ length: 21 }, (_, i) => ({ close: 100 + i }))) - 20) < 1e-9);

// Scope wiring in app.js: badge only via holdBadgeHtml call sites in
// strong/gapLong ranking + detail eligibility helper; other modes clean.
check('app: hold eligibility helper exists', app.includes('function holdEligible('));
check('app: detail badge in header', app.includes('detailHoldBadgeHtml(d, q, c)'));
const strongBlock = app.slice(app.indexOf("S.rankMode === 'strong'"), app.indexOf("S.rankMode === 'gapLong'"));
const gapBlock = app.slice(app.indexOf("S.rankMode === 'gapLong'"), app.indexOf('} else {', app.indexOf("S.rankMode === 'gapLong'")));
const otherBlock = app.slice(app.indexOf('ordered = rankingOrdered();'), app.indexOf('el.dataset.rankMode'));
check('app: 突破買排行列有留單徽章', strongBlock.includes('hold: true'));
check('app: 開口多排行列有留單徽章、開口空沒有', gapBlock.includes('hold: isLong'));
check('app: 其他排行模式無留單徽章', !otherBlock.includes('hold'));
// v1.1.171 ranking symbol (user: 紅○可留 黃△謹慎 綠✕不留, text truncated)
check('app: 排行列單一符號○△✕', app.includes('holdSymSvg(r.level)') && app.includes('viewBox="0 0 16 16"'));
check('app: 符號title/aria保留完整文字理由', app.includes('aria-label=') && app.includes("r.label + '・' + r.reason"));
check('app: 排行列不再有留單文字徽章', !app.includes("'留單' + text"));
check('app: 圖例粉圈突破買/粉圈🔥連續', app.includes('bk-legend') && app.includes('</span>突破買') && app.includes('🔥</span>連續突破買｜留單'));
check('app: 圖例○可留△謹慎✕不留', app.includes('HOLD_LEGEND_HTML') && app.includes("holdSymSvg('yes')") && app.includes("holdSymSvg('caution')") && app.includes("holdSymSvg('no')"));
check('app: 圖例只在突破買/開口多表頭', strongBlock.includes('HOLD_LEGEND_HTML') && gapBlock.includes('isLong ? HOLD_LEGEND_HTML') && !otherBlock.includes('HOLD_LEGEND'));
const css = fs.readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
check('css: 符號夠大不截斷', css.includes('.hold-badge.hold-sym') && css.includes('width: 20px; height: 20px') && css.includes('.hold-sym-svg') && app.includes('holdSymSvg') && css.includes(':has(.s-hold-slot) .s-main'));
// v1.1.171b: symbol on first paint from feed inputs, auto-refill when
// computed lands (no page switch); every row gets a symbol.
check('app: 排行符號不等待computed', !app.includes("if (!c) return ''; // fills in when computed"));
check('app: inPlace更新補留單符號', app.includes("row.querySelector('.s-hold-slot')"));
check('app: renderRanking後fillHoldBadges', app.includes('fillVolChgCells();\n    fillHoldBadges();'));
check('app: computed晚到原地重判(ensureComputed+refill)', app.includes('holdComputeTried') && app.includes('ensureComputed(code, metaOf(code).ex)') && app.includes('.then(() => fillHoldBadges())'));
check('app: 留單讀小圖日K fallback', app.includes('MiniDaily.barsSync') && app.includes('barsSync: code'));
check('app: updateScoreCell補留單符號', app.includes('fillHoldBadges();\n    updateRankingProgress();'));

// Full pool 12/24 distribution from feed inputs (upper-shadow needs
// daily bars, not in feed -> null here; detail/ranking use computed
// bars when available, so live distribution can only move yes->no
// for upper-shadow>=4 names, never the reverse).
const feed = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/live_feed.json'), 'utf8'));
const dist = { yes: 0, caution: 0, no: 0 };
let abCount = 0, inconsistent = 0;
for (const [code, e] of Object.entries(feed.signalsByCode)) {
  if (!e.signals.some(IS.isBreakoutBuySignal)) continue;
  abCount++;
  const inp = { price: e.price, ma10: e.ma10Price, pattern: e.pattern,
    volRatio: e.todayVolumeLots / e.prevDayVolumeLots,
    changePct: (e.price / e.prevClose - 1) * 100, upperShadow10: null };
  const r = HJ.judge(inp);
  dist[r.level]++;
  if (r.level === 'no' && !(inp.price < inp.ma10 || HJ.isBearishPattern(inp.pattern) ||
      inp.volRatio >= 3 || (inp.price / inp.ma10 - 1) * 100 > 8 || inp.changePct >= 8)) inconsistent++;
  if (code === '4958') check('4958 臻鼎 feed輸入判不建議', r.level === 'no', r.reason);
  if (code === '6415') check('6415 矽力無突破買不在分佈內', false);
}
console.log('12/24 突破買分佈(feed輸入):', abCount, dist);
check('全池分佈加總=突破買檔數', dist.yes + dist.caution + dist.no === abCount);
check('全池不建議皆有硬傷', inconsistent === 0, inconsistent);
check('6415 矽力無突破買', !feed.signalsByCode['6415'].signals.some(IS.isBreakoutBuySignal));

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

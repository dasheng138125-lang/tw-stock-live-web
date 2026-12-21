// Watchlist low-R:R 「低」 tag (web v1.1.31 / SW v40, user 2026-12-21
// 17:27: 「自選股也加低標記」). Same rules as ranking rows (v1.1.30).
// Run: node tests/watch-lowrr-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const sandbox = { console, Intl, Date, Math, JSON, Set, Map, Promise, setTimeout, clearTimeout, AbortController };
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
const load = f => vm.runInContext(
  fs.readFileSync(new URL('../js/' + f, import.meta.url), 'utf8'), sandbox, { filename: f });
for (const f of ['indicators.js', 'score.js', 'verdict.js']) load(f);
const RR = sandbox.RiskReward;

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra != null ? '| ' + extra : ''); }
}

// ---------- tile fixtures: same decision chain as ranking ----------
// Mirror of adviceRRValueOf's contract: computed verdict PriceAdvice
// (>=25 bars) wins; otherwise score-cache rr; no advice -> null.
function tileTag(computed, cached) {
  let rr = null;
  if (computed) {
    if (!computed.liveBars || computed.liveBars.length < 25) return '';
    rr = RR.adviceRatio(computed.verdict ? computed.verdict.priceAdvice : null);
  } else if (cached && cached.rr != null) rr = cached.rr;
  if (!RR.isLow(rr)) return '';
  const label = '風報比 ' + RR.format(rr) + '（低於 2:1）';
  return '<span class="lowrr-mark" title="' + label + '" aria-label="' + label + '">低</span>';
}
const bars30 = Array.from({ length: 30 }, () => ({}));
check('tile R:R 1.2 -> 低 tag with ratio label',
  tileTag({ liveBars: bars30, verdict: { priceAdvice: { riskRewardRatio: 1.2 } } }, null)
    .includes('>低</span>') &&
  tileTag({ liveBars: bars30, verdict: { priceAdvice: { riskRewardRatio: 1.2 } } }, null)
    .includes('風報比 1.2:1（低於 2:1）'));
check('tile R:R 2.5 -> no tag',
  tileTag({ liveBars: bars30, verdict: { priceAdvice: { riskRewardRatio: 2.5 } } }, null) === '');
check('tile R:R exactly 2.0 -> no tag',
  tileTag({ liveBars: bars30, verdict: { priceAdvice: { riskRewardRatio: 2.0 } } }, null) === '');
check('tile no advice -> no tag',
  tileTag({ liveBars: bars30, verdict: { priceAdvice: null } }, null) === '');
check('tile NOBUY (ratio null) -> no tag',
  tileTag({ liveBars: bars30, verdict: { priceAdvice: { riskRewardRatio: null, category: 'NOBUY' } } }, null) === '');
check('tile <25 bars 資料不足 -> no tag even with low ratio',
  tileTag({ liveBars: bars30.slice(0, 10), verdict: { priceAdvice: { riskRewardRatio: 0.8 } } }, null) === '');
check('tile nothing computed/cached -> no tag', tileTag(null, null) === '');
check('persistence: score-cache rr 1.2 -> tag on revisit',
  tileTag(null, { rr: 1.2 }).includes('>低</span>'));
check('persistence: score-cache rr 2.5 -> no tag', tileTag(null, { rr: 2.5 }) === '');
check('computed verdict wins over stale cache',
  tileTag({ liveBars: bars30, verdict: { priceAdvice: { riskRewardRatio: 2.5 } } }, { rr: 1.2 }) === '');

// ---------- static wiring ----------
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../css/app.css', import.meta.url), 'utf8');
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

check('watch tile renders slot before wt-name',
  app.includes("'<div class=\"wt-top\"><span class=\"wt-lowrr-slot\">' + lowRRTagHtml(code) + '</span><span class=\"wt-name\">' + esc(m.name)"));
check('watch tile reuses shared lowRRTagHtml (same rules/source)',
  (app.match(/lowRRTagHtml\(code\)/g) || []).length >= 3);
check('updateScoreCell refreshes watch slot as advice lands',
  app.includes("'.watch-tile[data-code=\"' + code + '\"] .wt-lowrr-slot'"));
check('advice source unchanged: memoized verdict PriceAdvice',
  app.includes('c.verdict ? c.verdict.priceAdvice : null'));
check('advice source: >=25 bars gate (資料不足 -> null)',
  app.includes('if (!c.liveBars || c.liveBars.length < 25) return null;'));
check('advice source: score-cache rr fallback (persistence)',
  app.includes('if (ch && ch.rr != null) return ch.rr;') && app.includes('rr: rr != null ? rr : null'));
check('tag gated on isLow, title+aria carry ratio',
  app.includes("if (!window.RiskReward.isLow(rr)) return '';") &&
  app.includes('風報比 \' + window.RiskReward.format(rr) + \'（低於 2:1）'));
check('watch note explains the 低 tag',
  app.includes('名稱前「低」＝目前價位建議風險報酬比低於 2:1（評分算完後顯示，虛擬參考）；★轉強'));
check('ranking rows keep their slot (no regression)',
  app.includes("(rank != null ? '<span class=\"s-lowrr-slot\">' + lowRRTagHtml(code) + '</span>' : '') + esc(name)"));
const tightSeg = app.slice(app.indexOf('function renderTightCard'), app.indexOf('// ---------- rendering: watchlist ----------'));
check('緊盯 rows untouched (no lowrr in tight card segment)', !tightSeg.includes('lowRRTagHtml') && !tightSeg.includes('lowrr'));

// ---------- layout: 360px name never covered ----------
check('CSS wt slot fixed-size flex item', css.includes('.wt-lowrr-slot { flex: 0 0 auto; }'));
check('CSS empty wt slot takes no space', css.includes('.wt-lowrr-slot:empty { display: none; }'));
check('CSS wt-name shrinks/ellipsizes after tag',
  css.includes('.wt-name { min-width: 0; font-size: 15px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }'));
check('CSS tag compact amber chip 16px',
  css.includes('.lowrr-mark {') && css.includes('min-width: 16px') && css.includes('height: 16px') && css.includes('color: var(--amber)'));
check('CSS wt-top can shrink', css.includes('.wt-top { display: flex; align-items: center; gap: 6px; min-width: 0; }'));

check('SW v40', sw.includes('twstock-web-v42') && sw.includes('?v=42'));
check('index assets v40', html.includes('?v=42') && !html.includes('?v=39'));
check('about v1.1.31 + 自選低風報比 note',
  app.includes('網頁版 v1.1.33') && app.includes('自選低風報比標記') && app.includes('與排行同一規則'));

console.log(`\nwatch-lowrr: pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);

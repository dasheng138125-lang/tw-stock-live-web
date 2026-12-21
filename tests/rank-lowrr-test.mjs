// Ranking low-R:R 「低」 tag (web v1.1.31 / SW v39, user 2026-12-21
// 17:14: 「在成值排行前面如果它是低風報比就多一個低字」).
// Run: node tests/rank-lowrr-test.mjs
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

// ---------- R:R decision fixtures (same PriceAdvice ratio source) ----------
check('R:R 1.2 -> low (tag shown)', RR.isLow(1.2) && RR.lowAdviceRatio({ riskRewardRatio: 1.2 }) === 1.2);
check('R:R 2.5 -> not low (no tag)', !RR.isLow(2.5) && RR.lowAdviceRatio({ riskRewardRatio: 2.5 }) === null);
check('R:R exactly 2.0 passes 2:1 -> no tag', !RR.isLow(2.0) && RR.passes(2.0));
check('R:R 0.6 (2412-style) -> low', RR.isLow(0.6));
check('no advice -> no tag', RR.lowAdviceRatio(null) === null && RR.adviceRatio(null) === null);
check('NOBUY advice (ratio null) -> no tag', RR.lowAdviceRatio({ riskRewardRatio: null, category: 'NOBUY' }) === null);
check('undefined ratio -> no tag', !RR.isLow(undefined) && !RR.isLow(null));
check('ratio() chain: 100/90/112 = 1.2 low', RR.isLow(RR.ratio(100, 90, 112)));
check('ratio() chain: 100/90/125 = 2.5 not low', !RR.isLow(RR.ratio(100, 90, 125)));
check('invalid levels -> ratio null -> no tag', RR.ratio(100, 105, 120) === null && !RR.isLow(RR.ratio(100, 105, 120)));
check('title label format 1.2:1', RR.format(1.2) === '1.2:1');

// ---------- static wiring ----------
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../css/app.css', import.meta.url), 'utf8');
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const verdict = fs.readFileSync(new URL('../js/verdict.js', import.meta.url), 'utf8');

check('verdict.js exposes isLow/adviceRatio helpers',
  verdict.includes('isLow(ratio)') && verdict.includes('adviceRatio(advice)') && verdict.includes('lowAdviceRatio(advice)'));
check('adviceRRValueOf reads memoized verdict PriceAdvice',
  app.includes('function adviceRRValueOf(code)') && app.includes('c.verdict ? c.verdict.priceAdvice : null'));
check('adviceRRValueOf requires >=25 bars (資料不足 -> null)',
  app.includes('if (!c.liveBars || c.liveBars.length < 25) return null;'));
check('adviceRRValueOf falls back to score-cache rr', app.includes('if (ch && ch.rr != null) return ch.rr;'));
check('ScoreCache persists rr', app.includes('rr: rr != null ? rr : null'));
check('ensureComputed stores advice ratio in cache',
  app.includes('window.RiskReward.adviceRatio(verdict.priceAdvice)'));
check('lowRRTagHtml gates on isLow', app.includes('if (!window.RiskReward.isLow(rr)) return \'\';'));
check('tag carries title+aria with ratio and 2:1 threshold',
  app.includes('風報比 \' + window.RiskReward.format(rr) + \'（低於 2:1）') &&
  app.includes('title="\' + label + \'" aria-label="\' + label + \'"'));
check('tag text is single 低 char', app.includes('>低</span>'));
check('ranking rows render slot before name (rank-gated)',
  app.includes("(rank != null ? '<span class=\"s-lowrr-slot\">' + lowRRTagHtml(code) + '</span>' : '') + esc(name)"));
check('detail peer rows (rank null) get no slot', app.includes('stockRowHtml(code, s.name, s.ex, null)'));
check('updateScoreCell refreshes tag slot as advice lands',
  app.includes("'.stock-row[data-code=\"' + code + '\"] .s-lowrr-slot'"));
check('all modes share one render path (tag in every mode)',
  app.includes('ordered.map((r, i) => stockRowHtml(r.code, r.name, r.ex, i + 1))'));
check('ranking note explains the 低 tag', app.includes('名稱前「低」＝目前價位建議風險報酬比低於 2:1'));
check('watch tiles share the tag (v1.1.31: slot before wt-name)',
  app.includes('<span class="wt-lowrr-slot">\' + lowRRTagHtml(code) + \'</span><span class="wt-name">'));

// ---------- layout: 360px name never covered ----------
check('CSS lowrr-mark compact amber chip',
  css.includes('.lowrr-mark {') && css.includes('min-width: 16px') && css.includes('height: 16px') && css.includes('color: var(--amber)'));
check('empty slot hidden (no layout shift before advice lands)', css.includes('.s-lowrr-slot:empty { display: none; }'));
check('name still ellipsizes after inline tag', css.includes('.s-name { font-size: 15px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }'));
check('s-main can shrink (tag+name fit 360px row)', css.includes('.s-main { flex: 1; min-width: 0; }'));
check('tag has breathing room before name', css.includes('margin-right: 4px'));

check('SW v39', sw.includes('twstock-web-v41') && sw.includes('?v=41'));
check('about v1.1.31 + 低風報比 note', app.includes('網頁版 v1.1.32') && app.includes('排行低風報比標記'));

console.log(`\nrank-lowrr: pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);

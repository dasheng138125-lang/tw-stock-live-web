// Attack-volume red bars (user 2026-12-23 23:18): mini chart volume
// bars >= 2.5x median of prior up-to-12 bars drawn red; opening
// auction bar never red and excluded from baseline.
import fs from 'node:fs'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const check = (n, c, x = '') => { c ? (pass++, console.log('PASS', n)) : (fail++, console.log('FAIL', n, x)); };
globalThis.window = globalThis;
globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
globalThis.document = { readyState: 'complete', createElement: () => ({ style: {}, textContent: '' }),
  head: { appendChild() {} }, getElementById: () => null, addEventListener() {} };
globalThis.MutationObserver = class { observe() {} };
globalThis.localStorage = { getItem: () => null, setItem() {} };
eval(fs.readFileSync(path.join(ROOT, 'js/rankpreview.js'), 'utf8'));
const flags = globalThis.__rankAttackVolFlags;
check('attackVolFlags exposed', typeof flags === 'function');
const bars = vols => vols.map(v => ({ vol: v, close: 100 }));
// auction 5000, baseline ~100, spike 300 at idx 10, normal 150 after
const f = flags(bars([5000, 100, 110, 90, 105, 95, 100, 120, 85, 100, 300, 150, 260]));
check('opening auction bar never red', f[0] === false);
check('early bars (<4 prior) not red', f.slice(1, 5).every(x => !x));
check('300 vs median ~100 = attack', f[10] === true);
check('150 = not attack', f[11] === false);
check('260 vs median ~102 = attack', f[12] === true);
// volume field alias
check('volume alias works', flags(bars([9,1,1,1,1,1,3]).map(b => ({ volume: b.vol })))[6] === true);
// zero/missing safe
check('missing vol safe', flags([{close:1},{close:1},{close:1},{close:1},{close:1},{close:1}]).every(x => !x));
const src = fs.readFileSync(path.join(ROOT, 'js/rankpreview.js'), 'utf8');
check('mini red attack bars, no wide blocks', src.includes("pass ? 'rgba(248,81,73,.98)'") && src.includes('ctx.lineWidth = pass ? 2.4') && !src.includes('255,45,32') && !src.includes('atkW'));
check('legend 紅量=攻擊量', src.includes('紅量=攻擊量'));
check('legend ▲突破買', src.includes('▲</span>突破買'));
check('no triangle per attack bar', !src.includes('Attack-volume ▲'));
check('triangle = attackBreakout non-flip', src.includes("!s.gapFlip && s.type !== '開口翻多'") && src.includes('if (isBreakoutBuy(s)) { breakouts.push') && src.includes("ctx.fillStyle = '#F85149'"));
// 矽力 6415 regression: 12/24 feed flip marker carries merged
// attackBreakout flag but type 開口翻多 -> no triangle; 大聯大 exact.
const feed = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/live_feed.json'), 'utf8'));
const bk = x => !!(x.attackBreakout && !x.gapFlip && x.type !== '開口翻多');
const bkOf = code => (feed.signalsByCode[code].signals || []).filter(bk);
check('矽力6415 flip-merged no triangle', bkOf('6415').length === 0 && feed.signalsByCode['6415'].signals.some(x => x.attackBreakout && x.type === '開口翻多'));
check('大聯大3702 突破買 kept', bkOf('3702').length >= 1);
check('欣興3037 merged 突破買 back 11:50@548', bkOf('3037').length === 1 && bkOf('3037')[0].price === 548);
check('文曄3036 merged 突破買 back', bkOf('3036').length === 1);
check('所羅門2359 both breakouts', bkOf('2359').length === 2);
// Full-pool 12/24: engine 150 attackBreakout / 128 codes; rendered
// 突破買 = 136 (94 exact + 42 merged non-flip), 14 flip-merged excluded.
let eng = 0, rend = 0, flip = 0; const engCodes = new Set();
for (const [code, v] of Object.entries(feed.signalsByCode)) for (const x of v.signals || []) if (x.attackBreakout) { eng++; engCodes.add(code); if (bk(x)) rend++; else flip++; }
check('full pool engine 150/128 codes', eng === 150 && engCodes.size === 128, eng + '/' + engCodes.size);
check('full pool rendered 136, flip-excluded 14', rend === 136 && flip === 14, rend + '/' + flip);
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

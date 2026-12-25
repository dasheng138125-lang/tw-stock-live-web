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
check('triangle only exact 突破買 type', src.includes("s.type === '攻擊量突破整理'") && src.includes('if (isBreakoutBuy(s)) { breakouts.push') && src.includes("ctx.fillStyle = '#F85149'"));
check('no triangle on merged flag', !src.includes('if (s.attackBreakout) { breakouts.push'));
// 矽力 6415 regression: 12/24 feed flip marker carries merged
// attackBreakout flag but type 開口翻多 -> no triangle; 大聯大 exact.
const feed = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/live_feed.json'), 'utf8'));
const exact = code => (feed.signalsByCode[code].signals || []).filter(x => x.attackBreakout && x.type === '攻擊量突破整理').length;
check('矽力6415 no exact 突破買 (no triangle)', exact('6415') === 0 && feed.signalsByCode['6415'].signals.some(x => x.attackBreakout && x.type === '開口翻多'));
check('大聯大3702 exact 突破買 kept', exact('3702') >= 1);
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

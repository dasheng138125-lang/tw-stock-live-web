// 灰色買點開關 (user 2026-12-24 21:49): detail intraday chart toggle
// hides gray buy markers only; 觀察 (gapWatch) stays. Persisted pref.
// Run: node tests/gray-buy-toggle-test.mjs
import fs from 'node:fs';
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const check = (n, c) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', n); };

// behavior replica of isGrayBuyMarker extracted from source
const m = app.match(/function isGrayBuyMarker\(m\) \{([\s\S]*?)\n  \}/);
check('isGrayBuyMarker exists', !!m);
const isGrayBuy = new Function('m', m[1]);
check('rangeBound buy is gray', isGrayBuy({ buy: true, rangeBound: true }));
check('gapFlat buy is gray', isGrayBuy({ buy: true, gapFlat: true }));
check('notifyEligible=false buy is gray', isGrayBuy({ buy: true, notifyEligible: false }));
check('觀察 gapWatch kept (not gray buy)', !isGrayBuy({ buy: false, gapWatch: true, notifyEligible: false }));
check('solid buy kept', !isGrayBuy({ buy: true, notifyEligible: true }));
check('gray sell kept', !isGrayBuy({ buy: false, rangeBound: true }));
check('翻多/加碼買 kept', !isGrayBuy({ buy: true, gapFlip: true, notifyEligible: true }));

check('pref persisted show_gray_buy default on',
  app.includes("LS.get('show_gray_buy', true) !== false") && app.includes("LS.set('show_gray_buy', !showGrayBuyPref())"));
check('chart markers filtered when off, index exempt',
  app.includes('!opts.indexMode && !showGrayBuyPref()') && app.includes('signals.filter(m => !isGrayBuyMarker(m))'));
check('toggle button in detail card head', app.includes('id="graybuy-toggle"') && app.includes("'灰買：'"));
check('toggle re-renders minutes', /graybuy-toggle[\s\S]{0,400}renderDetailMinutes\(cur\.points/.test(app));
console.log(pass + ' pass / ' + fail + ' fail');
process.exit(fail ? 1 : 0);

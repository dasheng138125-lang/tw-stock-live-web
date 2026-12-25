// Holiday label + ranking progress clear (2026-12-25 休市 showed 盤中).
import fs from 'node:fs';
const s = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
let pass=0, fail=0;
const check=(n,c)=>{ c?pass++:fail++; console.log(c?'PASS':'FAIL',n); };
check('closed dates include 2026-12-25', s.includes("MARKET_CLOSED_DATES = new Set(['2026-12-25'])"));
check('sessionLabel 休市 before 盤中', s.indexOf("if (marketClosedToday()) return '休市") < s.indexOf("return '盤中'"));
check('inSession false on closed', s.includes('return !marketClosedToday() && TT.inTradingWindow'));
check('ranking progress cleared when done', s.includes("done >= S.ranking.length ? ''"));
console.log(pass+'/'+(pass+fail));
process.exit(fail?1:0);

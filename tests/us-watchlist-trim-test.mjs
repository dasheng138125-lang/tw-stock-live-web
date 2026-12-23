// US watchlist trim (2026-12-23): 10 Taiwan-supply-chain core + SOXX/QQQ.
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? 'PASS' : 'FAIL') + ' ' + m); };
const block = src.slice(src.indexOf('const US_DEFAULTS'), src.indexOf('].map', src.indexOf('const US_DEFAULTS')));
const syms = [...block.matchAll(/\['([A-Z]+)',/g)].map(m => m[1]);
ok(JSON.stringify(syms) === JSON.stringify(['NVDA','AMD','AVGO','MRVL','QCOM','MU','ASML','AMAT','TSM','SMCI','SOXX','QQQ']), 'defaults = 10 core + 2 indices: ' + syms.join(','));
for (const gone of ['AAPL','PLTR','GOOGL','NOC','SMR','IREN','GLD','USO'])
  ok(!syms.includes(gone), gone + ' removed');
ok(src.includes("us_watchlist_trim20261223"), 'one-time trim migration flag present');
ok(src.includes('trimmed.length ? trimmed : US_DEFAULTS.slice()'), 'empty-after-trim falls back to defaults');
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

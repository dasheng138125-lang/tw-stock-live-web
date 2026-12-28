// 開口多排除 ETF (user 2026-12-28): 00xxxx leaves 開口多, 開口空 unchanged
import fs from 'node:fs';
import vm from 'node:vm';
const sandbox={console,Intl,Date,Math,JSON,Set,Map,Promise,setTimeout,clearTimeout,AbortController};
sandbox.window=sandbox; sandbox.globalThis=sandbox; vm.createContext(sandbox);
for(const f of ['indicators.js','score.js','verdict.js','livejudge.js','paper.js','weeklypicks.js','data.js'])
  vm.runInContext(fs.readFileSync(new URL('../js/'+f,import.meta.url),'utf8'),sandbox,{filename:f});
const D=sandbox.TwData;
const app=fs.readFileSync(new URL('../js/app.js',import.meta.url),'utf8');
let pass=0,fail=0; const check=(n,c)=>{c?pass++:fail++;console.log(c?'PASS':'FAIL',n);};
const rows=[{code:'00632R'},{code:'0050'},{code:'3702'}];
const gaps={'00632R':0.35,'0050':-0.5,'3702':0.4};
const gr=D.gapRankings(rows,c=>gaps[c],null,null,()=>true);
check('ETF excluded from 開口多', gr.long.map(x=>x.r.code).join()==='3702');
check('excludedLongEtf counted', gr.excludedLongEtf===1);
check('開口空 ETF unchanged', gr.short.map(x=>x.r.code).join()==='0050');
check('header shows ETF已排除', (app.match(/ETF已排除/g)||[]).length>=2);
console.log(pass+' pass / '+fail+' fail'); process.exit(fail?1:0);

// 開口多 both-lines-rising (user 2026-12-28): MA>VWAP + MA rising + VWAP rising
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const IS = require('../js/intradaysignals.js');
import vm from 'node:vm';
const sandbox={console,Intl,Date,Math,JSON,Set,Map,Promise,setTimeout,clearTimeout,AbortController};
sandbox.window=sandbox; sandbox.globalThis=sandbox; vm.createContext(sandbox);
for(const f of ['indicators.js','score.js','verdict.js','livejudge.js','paper.js','weeklypicks.js','data.js'])
  vm.runInContext(fs.readFileSync(new URL('../js/'+f,import.meta.url),'utf8'),sandbox,{filename:f});
const D=sandbox.TwData;
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
let pass=0, fail=0; const check=(n,c)=>{c?pass++:fail++;console.log(c?'PASS':'FAIL',n);};
const mk=(vwap,ma5)=>vwap.map((v,i)=>({endEpoch:1000+i*240,vwap:v,ma5:ma5[i],volume:1000}));
const rising = mk([100,100.1,100.2,100.3],[100.4,100.5,100.6,100.7]);
const bothDown = mk([101,100.8,100.6,100.4],[101.5,101.3,101.1,100.9]); // MA>VWAP gap>=0.2 but both falling
const vwapDown = mk([100.3,100.2,100.1,100],[100.4,100.5,100.6,100.7]);
const maDown = mk([100,100.1,100.2,100.3],[101,100.9,100.8,100.7]);
const flat = mk([100,100,100,100],[100.5,100.5,100.5,100.5]);
check('both rising = gapLong entry', IS.gapLongEntry(rising,1000,{industry:'半導體業'})!=null);
check('both falling above VWAP NOT 開口多', IS.gapLongEntry(bothDown,1000,{industry:'半導體業'})===null);
check('vwap falling excluded', IS.gapLongEntry(vwapDown,1000,{})===null);
check('ma falling excluded', IS.gapLongEntry(maDown,1000,{})===null);
check('flat excluded', IS.gapLongEntry(flat,1000,{})===null);
check('data.js slope agrees rising', D.gapSlopeRisingOfBars(rising,9999)===true);
check('data.js slope agrees bothDown', D.gapSlopeRisingOfBars(bothDown,9999)===false);
check('lookback parity', IS.GAP_SLOPE_LOOKBACK===D.GAP_SLOPE_LOOKBACK && IS.GAP_SLOPE_LOOKBACK===3);
// ranking gate + excluded count; 開口空 unchanged
const rows=[{code:'A'},{code:'B'},{code:'C'}];
const gr=D.gapRankings(rows,c=>({A:0.5,B:0.6,C:-0.5}[c]),null,null,c=>c==='A');
check('ranking long only rising', gr.long.map(x=>x.r.code).join()=== 'A' && gr.excludedLongSlope===1);
check('ranking short unchanged', gr.short.map(x=>x.r.code).join()==='C');
check('app passes slope both calls', (app.match(/feedGapSlopeOf\)/g)||[]).length>=2 && app.includes('兩線未往上已排除'));
console.log(pass+' pass / '+fail+' fail'); process.exit(fail?1:0);

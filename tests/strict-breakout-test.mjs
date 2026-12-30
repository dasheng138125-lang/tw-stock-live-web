// Strict 突破買名單 (user 2026-12-28 台積電 2330 13:04 逼近+量比—):
// ranking/加重 = true break + attack proof + 兩線往上 (gapLong).
// No-attack breakouts leave 突破買名單 (may stay in 開口多 ranking).
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const IS = require('../js/intradaysignals.js');
let pass=0,fail=0; const check=(n,c)=>{c?pass++:fail++;console.log(c?'PASS':'FAIL',n)};
const base={code:'2330',attackBreakout:true,attackNearHigh:false,gapLong:true,heavyVolRatio:1.271,industry:'半導體業',volMult:3.1,reason:'攻擊量突破整理高點 2,135.00，量比 3.1×'};
check('true+proof+gapLong strict', IS.isStrictBreakoutBuy(base)===true);
check('TSMC near+量比— excluded', IS.isStrictBreakoutBuy({...base,attackNearHigh:true,volMult:null,reason:'開口擴大＋攻擊量逼近整理高點 2,135.00，量比—'})===false);
check('TSMC not heavy', IS.isHeavyEligible({...base,attackNearHigh:true,volMult:null,reason:'逼近整理高，量比—'},'半導體業')===false);
check('true but no proof excluded', IS.isStrictBreakoutBuy({...base,volMult:null,reason:'攻擊量突破整理高點，量比—'})===false);
check('true proof but gapLong false excluded', IS.isStrictBreakoutBuy({...base,gapLong:false})===false);
check('stamped attackVolRatio proof', IS.isStrictBreakoutBuy({...base,volMult:null,attackVolRatio:2.6,reason:'攻擊量突破整理高點，量比 2.6×'})===true);
check('stamped ratio <2.5 no proof', IS.isStrictBreakoutBuy({...base,volMult:9,attackVolRatio:1.2})===false);
check('legacy streak proof', IS.isStrictBreakoutBuy({...base,volMult:null,reason:'攻擊量突破整理高點，量比—，連續攻擊量'})===true);
check('flip excluded', IS.isStrictBreakoutBuy({...base,gapFlip:true})===false);
const feed=JSON.parse(fs.readFileSync(new URL('../data/live_feed.json',import.meta.url),'utf8'));
let sigs=0,strict=0,heavy=0; const strictCodes=new Set();
for(const [code,e] of Object.entries(feed.signalsByCode||{})) for(const s of e.signals||[]){
  if(!(s.attackBreakout&&!s.gapFlip)) continue; sigs++;
  if(IS.isStrictBreakoutBuy(s)){strict++;strictCodes.add(code);}
  if(IS.isHeavyEligible(s,s.industry||e.industry)) heavy++;
}
console.log('today feed breakouts',sigs,'strict',strict,'stocks',strictCodes.size,'heavy',heavy);
if(feed.date==='2026-12-28'){
  const tsmc=((feed.signalsByCode['2330']||{}).signals||[]).find(s=>s.attackBreakout);
  check('2330 today not strict/heavy', !!tsmc && !IS.isStrictBreakoutBuy(tsmc) && !IS.isHeavyEligible(tsmc,'半導體業'));
  check('strict subset smaller than all', strict<sigs && strictCodes.size>=10);
}
const app=fs.readFileSync(new URL('../js/app.js',import.meta.url),'utf8');
check('ranking strict filter', app.includes('nonFlip.filter(x => window.IntradaySignals.isStrictBreakoutBuy(x))'));
check('breakout head toggles, no circled explanation', !app.includes('逼近/無攻擊量/兩線未往上已排除') && (app.match(/id="main-buy-toggle"/g)||[]).length>=2);
check('gapLong badge strict only', app.includes('breakoutStreakFor') && (app.match(/isStrictBreakoutBuy\(x\)/g)||[]).length>=3);
console.log(pass+'/'+(pass+fail)); process.exit(fail?1:0);

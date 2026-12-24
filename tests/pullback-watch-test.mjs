// 縮賣降級回檔觀察 (user 2026-12-25, 大聯大 3702 shape).
import { createRequire } from 'module';
import fs from 'fs';
const require = createRequire(import.meta.url);
const IS = require('../js/intradaysignals.js');
let pass=0, fail=0;
const check=(n,c,x)=>{ if(c){pass++;console.log('PASS',n);} else {fail++;console.log('FAIL',n,x!=null?JSON.stringify(x).slice(0,300):'');} };
const START = Date.UTC(2026,11,24,1,0,0)/1000;
const barsOf = rows => rows.map(([m,c,v,ma,vol])=>({startEpoch:START+(m-4)*60,endEpoch:START+m*60,open:c,high:c,low:c,close:c,volume:1000,vwap:v,ma5:ma,volMult:vol||1}));
const buy = {epochSec:START+20*60,buy:true,type:'買點',price:90,reason:'買點',notifyEligible:true};
// gap peak 1.2% then narrow to 0.4, close>VWAP, close<MA5 -> pullback not exit
const hold = IS.applyGapLane([{...buy}], barsOf([
 [20,90,89.5,90.2],[24,92,90,91.08],[28,92.5,90.2,91.28],[32,91.5,90.4,91.0],[36,90.8,90.5,90.86],[40,90.6,90.5,90.68]]), START);
check('hold VWAP: pullback, no gapExit', hold.some(m=>m.pullback) && !hold.some(m=>m.gapExit), hold);
const pb = hold.find(m=>m.pullback);
check('pullback gray list-only', pb && pb.type==='回檔觀察' && pb.gapWatch && pb.notifyEligible===false, pb);
check('pullback never pushes', IS.notificationLevel({side:'SELL',gapWatch:true,pullback:true,tech:true,exitScope:true})==='lowRR');
// then break VWAP -> true exit still fires (leg stayed active)
const brk = IS.applyGapLane([{...buy}], barsOf([
 [20,90,89.5,90.2],[24,92,90,91.08],[28,92.5,90.2,91.28],[32,91.5,90.4,91.0],[36,90.8,90.5,90.86],[40,90.6,90.5,90.68],[44,90.2,90.5,90.4]]), START);
check('VWAP break: true gapExit fires after pullback', brk.some(m=>m.pullback) && brk.some(m=>m.gapExit), brk);
// death cross gap<=0 with volume, close>VWAP -> exit; without volume -> pullback
const dc = vol => IS.applyGapLane([{...buy}], barsOf([
 [20,90,89.5,90.2],[24,92,90,91.08],[28,92.5,90.2,91.28],[32,91,90.4,90.9],[36,90.8,90.5,90.6],[40,90.7,90.5,90.4,vol]]), START);
check('death cross + volume: exit', dc(2).some(m=>m.gapExit), dc(2));
check('death cross no volume: pullback only', !dc(1).some(m=>m.gapExit) && dc(1).some(m=>m.pullback), dc(1));
const chart = fs.readFileSync(new URL('../js/chart.js',import.meta.url),'utf8');
const app = fs.readFileSync(new URL('../js/app.js',import.meta.url),'utf8');
check('chart 回檔 label + trailing stop', chart.includes("'回檔'") && chart.includes('移動停利') && chart.includes('postHi * 0.98'));
check('app 回檔觀察 chip', app.includes("'回檔觀察'"));
console.log(`\n${pass} pass, ${fail} fail`); process.exit(fail?1:0);

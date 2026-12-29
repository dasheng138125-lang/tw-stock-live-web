import fs from 'fs'; import vm from 'vm';
const ctx={console}; vm.createContext(ctx);
vm.runInContext(fs.readFileSync('js/intradaysignals.js','utf8'),ctx);
const E=ctx.IntradaySignals; const start=1767056400; // arbitrary
let pts=[]; for(let i=0;i<60;i++){const c=100+i*0.1;pts.push({epochSec:start+i*60,open:c,high:c+0.05,low:c-0.05,close:c,volume:1000});}
const g3=E.gap3Info(pts,start,start+3600);
console.log('gap3',g3);
if(!g3||g3.gapPct<0.2||!g3.rising) throw new Error('gap3 fail');
const app=fs.readFileSync('js/app.js','utf8');
if(!app.includes("LS.get('gap3_warn', false)")) throw new Error('default off missing');
if(!app.includes('三分預警')) throw new Error('badge missing');
const scan=fs.readFileSync('server/scan.mjs','utf8');
if(!scan.includes('gap3Info')) throw new Error('scan gap3 missing');
// breakout strict unchanged (4-min)
if(!fs.readFileSync('js/intradaysignals.js','utf8').includes('isStrictBreakoutBuy')) throw new Error('strict gone');
console.log('gap3-warn 5/5 PASS');

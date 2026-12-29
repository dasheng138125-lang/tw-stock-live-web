import fs from 'fs'; import vm from 'vm';
const ctx={console}; vm.createContext(ctx);
vm.runInContext(fs.readFileSync('js/intradaysignals.js','utf8'),ctx);
const E=ctx.IntradaySignals; const start=1767056400;
let n=0; const ok=(c,m)=>{ if(!c) throw new Error(m); n++; };
// rising tape
let pts=[]; for(let i=0;i<60;i++){const c=100+i*0.1;pts.push({epochSec:start+i*60,open:c,high:c+0.05,low:c-0.05,close:c,volume:1000});}
const g2=E.gap2Info(pts,start,start+3600);
ok(g2&&g2.gapPct>=0.2&&g2.rising,'gap2 rising qualifies');
// earlier: at +12min gap2 MA5 exists (5x2min bars), gap3 does not yet qualify same way
const g2early=E.gap2Info(pts,start,start+12*60);
ok(g2early&&g2early.ma5>0,'gap2 available by 12min');
// falling tape: gap negative / not rising -> must not qualify
let down=[]; for(let i=0;i<60;i++){const c=106-i*0.1;down.push({epochSec:start+i*60,open:c,high:c+0.05,low:c-0.05,close:c,volume:1000});}
const gd=E.gap2Info(down,start,start+3600);
ok(!gd||gd.gapPct<0.2||!gd.rising,'falling tape not warned');
// flat tape
let flat=[]; for(let i=0;i<60;i++)flat.push({epochSec:start+i*60,open:100,high:100,low:100,close:100,volume:1000});
const gf=E.gap2Info(flat,start,start+3600);
ok(!gf||Math.abs(gf.gapPct)<0.2||!gf.rising,'flat tape not warned');
// too little data
ok(E.gap2Info(pts.slice(0,5),start,start+300)===null||E.gap2Info(pts.slice(0,5),start,start+300).ma5==null,'insufficient data safe');
// gap3 alias still works for old cached clients
ok(E.gap3Info(pts,start,start+3600).gapPct>=0.2,'gap3 alias intact');
const app=fs.readFileSync('js/app.js','utf8');
ok(app.includes("LS.get('gap2_warn', false)"),'default OFF new key');
ok(app.includes('兩分預警')&&!app.includes('三分預警'),'badge renamed, no 三分預警');
ok(app.includes('兩分K：')&&!app.includes('三分K：'),'detail chart 兩分K line');
const scan=fs.readFileSync('server/scan.mjs','utf8');
ok(scan.includes('gap2Info')&&scan.includes('gap2,'),'scan emits gap2');
ok(fs.readFileSync('js/intradaysignals.js','utf8').includes('isStrictBreakoutBuy'),'strict breakout unchanged');
console.log(`gap2-warn ${n}/${n} PASS`, JSON.stringify(g2));

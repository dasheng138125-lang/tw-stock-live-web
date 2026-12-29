import fs from 'node:fs';
const app=fs.readFileSync(new URL('../js/app.js',import.meta.url),'utf8');
const chart=fs.readFileSync(new URL('../js/chart.js',import.meta.url),'utf8');
let p=0,f=0;const c=(n,v)=>{v?p++:f++;console.log(v?'PASS':'FAIL',n)};
c('pref default on persisted',app.includes("LS.get('show_3min_k', true) !== false")&&app.includes("LS.set('show_3min_k', !show3MinKPref())"));
c('toggle button',app.includes('id="k3-toggle"')&&app.includes("'三分K：'"));
c('passed to drawMinutes with VWAP/MA5',app.includes('show3MinK: show3MinKPref()')&&app.includes('showMa5: show'));
c('3min bucket 180s',chart.includes('Math.floor((p.epochSec - start) / 180)'));
c('data attr',chart.includes("data-3min-bars"));
c('legend',chart.includes("'三分K'"));
console.log(p+' pass / '+f+' fail');process.exit(f?1:0);
// canvas stub behavior: on draws 90 bars (270min/3), off draws 0

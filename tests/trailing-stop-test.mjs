// 移動停利 only after 突破買 (user 2026-12-25 02:14).
import fs from 'node:fs'; import vm from 'node:vm'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass=0, fail=0; const check=(n,c,x='')=>{c?(pass++,console.log('PASS',n)):(fail++,console.log('FAIL',n,x));};
const sandbox={console,devicePixelRatio:1}; sandbox.window=sandbox; sandbox.globalThis=sandbox;
sandbox.TaipeiTime={sessionStartEpoch:e=>e,hms:()=>'09:00:00'};
sandbox.IntradaySignals={aggregate:pts=>pts.map(p=>({endEpoch:p.epochSec,ma5:p.close})),layoutMarkerChips:a=>a.map(()=>({left:0,top:0,width:40,height:15})),isBreakoutBuySignal:m=>!!m.attackBreakout&&!m.gapFlip};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT,'js/chart.js'),'utf8'),sandbox);
const start=Date.UTC(2026,11,24,1,0,0)/1000;
function canvas(){const attrs={},texts=[];const ctx={setTransform(){},clearRect(){},beginPath(){},moveTo(){},lineTo(){},stroke(){},fill(){},closePath(){},setLineDash(){},roundRect(){},fillRect(){},arc(){},fillText(t){texts.push(String(t));},measureText(t){return{width:String(t).length*6};}};return{clientWidth:360,clientHeight:220,width:0,height:0,style:{},getContext:()=>ctx,addEventListener(){},setAttribute(k,v){attrs[k]=v;},getAttribute(k){return attrs[k];},removeAttribute(k){delete attrs[k];},_texts:texts};}
// Pre-breakout high 120 must not count; post-breakout high 110 -> trail 107.8
const points=[[0,100,120],[30,100,101],[60,105,106],[90,108,110],[120,107,108]].map(([m,c,h])=>({epochSec:start+m*60,open:c,high:h,low:c-1,close:c,volume:100}));
let c=canvas(); sandbox.KChart.drawMinutes(c,points,100,{sessionStart:start,showMa5:true,markers:[{epochSec:start+1800,price:100,buy:true}]});
check('no 突破買 -> no trailing line',!c.getAttribute('data-trailing-stop')&&!c._texts.some(t=>t.includes('移動停利')),JSON.stringify(c._texts));
c=canvas(); sandbox.KChart.drawMinutes(c,points,100,{sessionStart:start,showMa5:true,markers:[{epochSec:start+3600,price:105,buy:true,attackBreakout:true}]});
check('after 突破買 trail=post high-2%',Math.abs(+c.getAttribute('data-trailing-stop')-107.8)<1e-9,c.getAttribute('data-trailing-stop'));
check('trailing from breakout epoch',c.getAttribute('data-trailing-from')===String(start+3600));
c=canvas(); sandbox.KChart.drawMinutes(c,points,100,{sessionStart:start,showMa5:true,showMarkers:false,markers:[{epochSec:start+3600,price:105,buy:true,attackBreakout:true}]});
check('markers off -> no trailing line',!c.getAttribute('data-trailing-stop'));
c=canvas(); sandbox.KChart.drawMinutes(c,points,100,{sessionStart:start,showMa5:true,markers:[{epochSec:start+3600,price:105,buy:true,attackBreakout:true,gapFlip:true,type:'開口翻多'}]});
check('flip merged -> no trailing line',!c.getAttribute('data-trailing-stop'));
c=canvas(); sandbox.KChart.drawMinutes(c,points,100,{sessionStart:start,showMa5:true,markers:[{epochSec:start+3600,price:105,buy:true,attackBreakout:true}]});
check('trailing tag price only, no 移動停利 text', c.getAttribute('data-trailing-label')==='107.80' && !c._texts.some(t=>t.includes('移動停利')), c.getAttribute('data-trailing-label'));
check('trailing tag in far-right gutter (x>=360-46, outside plot)', +c.getAttribute('data-trailing-label-x') >= 314 && +c.getAttribute('data-trailing-label-x') < 360, c.getAttribute('data-trailing-label-x'));

// 2026-12-26 欣興3037: gray 觀察 chip drawn after the badge covered
// it mid-text. Badge must be topmost (drawn after marker labels)
// and collision-shifted clear of marker chips.
sandbox.IntradaySignals.layoutMarkerChips = a => a.map((_, i) => i === 0
  ? {left:0, top:60, width:40, height:15}
  : {left:230, top:0, width:70, height:80});
c=canvas(); sandbox.KChart.drawMinutes(c,points,100,{sessionStart:start,showMa5:true,markers:[
  {epochSec:start+3600,price:105,buy:true,attackBreakout:true},
  {epochSec:start+7200,price:107,buy:true,gapWatch:true,rangeBound:true}]});
check('badge clear of 觀察 chip (no overlap)', c.getAttribute('data-trailing-label-overlaps')==='0', c.getAttribute('data-trailing-label-x'));
check('badge drawn after marker labels (topmost)',
  c._texts.lastIndexOf('107.80') > c._texts.lastIndexOf('觀察'),
  JSON.stringify(c._texts));
check('tag stays far right, clear of chip/trend', +c.getAttribute('data-trailing-label-x') >= 314, c.getAttribute('data-trailing-label-x'));
console.log(`\n${pass} pass, ${fail} fail`); process.exit(fail?1:0);

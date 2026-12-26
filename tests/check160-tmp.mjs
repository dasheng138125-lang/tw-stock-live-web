import { chromium } from 'playwright-core';
const TARGET='https://dasheng138125-lang.github.io/tw-stock-live-web/';
const ORIGIN=new URL(TARGET).origin;
const browser=await chromium.launch({executablePath:'/home/hatch/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome',args:['--no-sandbox','--disable-gpu','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function newPage(w,h){const ctx=await browser.newContext({viewport:{width:w,height:h}});const page=await ctx.newPage();
 await page.route(/^https?:\/\//,async route=>{const req=route.request(),url=req.url();
  try{const headers={},rh=req.headers();for(const k of['origin','accept','accept-language','user-agent','referer'])if(rh[k])headers[k]=rh[k];
   const resp=await fetch(url,{method:req.method(),headers,redirect:'follow',signal:AbortSignal.timeout(30000)});
   if(!url.startsWith(ORIGIN)){const a=resp.headers.get('access-control-allow-origin');if(!(a==='*'||a===ORIGIN)){await route.abort('failed');return;}}
   const buf=Buffer.from(await resp.arrayBuffer()),oh={};resp.headers.forEach((v,k)=>{if(k!=='content-encoding'&&k!=='content-length')oh[k]=v;});
   await route.fulfill({status:resp.status,headers:oh,body:buf});}catch{await route.abort('failed').catch(()=>{});}});
 page.on('pageerror',e=>console.log('[pageerror]',String(e).slice(0,180)));return page;}
async function waitFor(page,fn,label){for(let i=0;i<36;i++){await sleep(2500);const v=await page.evaluate(fn).catch(()=>null);if(v)return v;}console.log('TIMEOUT',label);return null;}
const bellFn=()=>{const b=document.getElementById('heavy-bell');return b&&!b.classList.contains('hidden')&&b.innerText.includes('28')?b.innerText.replace(/\n/g,' '):null;};

// DESKTOP home
let page=await newPage(1440,900);
await page.goto(TARGET,{waitUntil:'domcontentloaded'});
console.log('desktop bell:',await waitFor(page,bellFn,'bell'));
await waitFor(page,()=>document.querySelectorAll('#index-tiles .tile').length>=3?1:null,'tiles');
await sleep(4000);
let st=await page.evaluate(()=>{const b=document.getElementById('heavy-bell'),r=b.getBoundingClientRect();
 const tiles=document.getElementById('index-tiles').getBoundingClientRect();
 const txt=document.body.innerText;
 return{bellParent:b.parentElement.id,pos:getComputedStyle(b).position,bellW:Math.round(r.width),bellX:Math.round(r.x),
  tilesTop:Math.round(tiles.top),tileCount:document.querySelectorAll('#index-tiles .tile').length,
  forecastText:txt.includes('明日預測')||txt.includes('上漲機率'),huazhiwan:txt.includes('花枝丸解盤'),
  forecastEls:document.querySelectorAll('#home-forecast,#detail-forecast,[data-forecast-close]').length};});
console.log('desktop home:',JSON.stringify(st));
await page.screenshot({path:'/home/hatch/workspace/stock-app/checks/check160-desktop-home.png'});
// scroll: banner gone, content not covered by red strip
await page.evaluate(()=>window.scrollTo(0,1600));await sleep(1500);
st=await page.evaluate(()=>({scrollY:Math.round(window.scrollY),
 redStrips:[...document.querySelectorAll('#view-home *')].filter(e=>{const r=e.getBoundingClientRect();const bg=getComputedStyle(e).backgroundImage;return r.width>800&&r.height>30&&r.height<70&&bg.includes('201, 42, 42');}).length}));
console.log('desktop scrolled:',JSON.stringify(st));
await page.screenshot({path:'/home/hatch/workspace/stock-app/checks/check160-desktop-scrolled.png'});
// bell click -> penguin heavy
await page.evaluate(()=>window.scrollTo(0,0));await sleep(500);await page.click('#heavy-bell');
st=await waitFor(page,()=>{const v=document.getElementById('view-penguin');const rows=document.querySelectorAll('#heavy-alerts-box .heavy-row').length;
 return v&&!v.classList.contains('hidden')&&rows?{rows,cardTop:Math.round(document.getElementById('heavy-alerts-card').getBoundingClientRect().top)}:null;},'penguin heavy');
console.log('bell click penguin:',JSON.stringify(st));
await page.screenshot({path:'/home/hatch/workspace/stock-app/checks/check160-desktop-penguin.png'});
// breakout ranking
await page.goto(TARGET,{waitUntil:'domcontentloaded'});await waitFor(page,bellFn,'bell2');
await waitFor(page,()=>document.querySelectorAll('#ranking-list .stock-row').length>=20?1:null,'ranking rows');
await page.click('[data-rank-mode="strong"]');await sleep(3000);
st=await page.evaluate(()=>({title:document.getElementById('ranking-title').innerText,
 note:document.getElementById('ranking-note').innerText.slice(0,140),
 rows:document.querySelectorAll('#ranking-list .stock-row').length,
 chart:(()=>{const c=document.querySelector('#ranking-list .rp-chart');if(!c)return null;const r=c.getBoundingClientRect();return{w:Math.round(r.width),h:Math.round(r.height)};})()}));
console.log('breakout ranking:',JSON.stringify(st));
await page.context().close();

// MOBILE home + ranking chart
page=await newPage(390,844);
await page.goto(TARGET,{waitUntil:'domcontentloaded'});
console.log('mobile bell:',await waitFor(page,bellFn,'m bell'));
await waitFor(page,()=>document.querySelectorAll('#ranking-list .stock-row').length>=10?1:null,'m ranking');
await sleep(5000);
st=await page.evaluate(()=>{const b=document.getElementById('heavy-bell'),r=b.getBoundingClientRect();
 const brand=document.querySelector('.brand').getBoundingClientRect();
 const clock=document.getElementById('clock-label').getBoundingClientRect();
 const txt=document.body.innerText;
 return{bell:{x:Math.round(r.x),w:Math.round(r.width),right:Math.round(r.right)},brandRight:Math.round(brand.right),
  clockLeft:Math.round(clock.left),clockRight:Math.round(clock.right),overlapBrand:brand.right>r.x+0.5,overlapClock:r.right>clock.left+0.5,
  forecastText:txt.includes('明日預測')||txt.includes('上漲機率'),huazhiwan:txt.includes('花枝丸解盤'),
  docW:document.documentElement.scrollWidth};});
console.log('mobile home:',JSON.stringify(st));
await page.screenshot({path:'/home/hatch/workspace/stock-app/checks/check160-mobile-home.png'});
// scroll to ranking, chart size
await page.evaluate(()=>{const el=document.getElementById('home-ranking-card');window.scrollTo(0,el.offsetTop-70);});
await sleep(3500);
st=await page.evaluate(()=>{const charts=[...document.querySelectorAll('#ranking-list .rp-chart')].slice(0,5).map(c=>{const r=c.getBoundingClientRect();return{w:Math.round(r.width),h:Math.round(r.height)};});
 const row=document.querySelector('#ranking-list .stock-row');return{charts,rowH:row?Math.round(row.getBoundingClientRect().height):null};});
console.log('mobile ranking charts:',JSON.stringify(st));
await page.screenshot({path:'/home/hatch/workspace/stock-app/checks/check160-mobile-ranking.png'});
await page.context().close();

// detail 2330 + 2359 no forecast, signals latest3
for(const code of['2330','2359']){
 page=await newPage(390,844);
 await page.goto(TARGET+'?code='+code,{waitUntil:'domcontentloaded'});
 await sleep(12000);
 st=await page.evaluate(()=>{const txt=document.body.innerText;
  const m=txt.match(/盤中訊號（(\d+)）/);
  const times=[...txt.matchAll(/\b(0\d|1[0-3]):[0-5]\d\b/g)].map(x=>x[0]);
  return{hasCode:txt.includes(location.search.slice(6)),forecastText:txt.includes('明日預測')||txt.includes('上漲機率'),
   forecastEls:document.querySelectorAll('#detail-forecast,[data-forecast-close]').length,
   sigHead:m?m[0]:null,bodyLen:txt.length};});
 console.log('detail',code,JSON.stringify(st));
 await page.screenshot({path:`/home/hatch/workspace/stock-app/checks/check160-mobile-${code}.png`});
 await page.context().close();
}
await browser.close();console.log('DONE');

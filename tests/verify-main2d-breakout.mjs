import { chromium } from 'playwright-core';
import fs from 'fs';
import http from 'node:http'; import path from 'node:path';
const ROOT='/home/hatch/workspace/stock-app/web';
const MIME={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.webmanifest':'application/manifest+json'};
const server=http.createServer((req,res)=>{const u=new URL(req.url,'http://127.0.0.1');let pp=decodeURIComponent(u.pathname);if(pp==='/')pp='/index.html';const f=path.join(ROOT,pp);if(!f.startsWith(ROOT)||!fs.existsSync(f)||fs.statSync(f).isDirectory()){res.writeHead(404);res.end();return;}res.writeHead(200,{'content-type':MIME[path.extname(f)]||'application/octet-stream'});fs.createReadStream(f).pipe(res);});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const ORIGIN='http://127.0.0.1:'+server.address().port;
const BUNDLED=process.env.HOME+'/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome';
const browser=await chromium.launch({executablePath:fs.existsSync(BUNDLED)?BUNDLED:'/opt/meta-chromium/chrome',args:['--no-sandbox','--disable-gpu','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
const errors=[];
await page.route('**/*',async route=>{const u=route.request().url();if(u.startsWith(ORIGIN)||u.startsWith('data:')||u.startsWith('blob:'))return route.continue();try{const r=await fetch(u,{method:route.request().method(),headers:{'user-agent':'Mozilla/5.0'}});const buf=Buffer.from(await r.arrayBuffer());if(u.includes('T86')||u.includes('finmind')||u.includes('FinMind'))console.log('EXT',r.status,u.slice(0,180),buf.length);await route.fulfill({status:r.status,contentType:r.headers.get('content-type')||'application/json',headers:{'access-control-allow-origin':'*'},body:buf});}catch(e){await route.abort();}});
page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
page.on('pageerror',e=>errors.push(String(e)));
await page.goto(ORIGIN+'/',{waitUntil:'domcontentloaded',timeout:60000});
for(let i=0;i<24;i++){await page.waitForTimeout(5000);const n=await page.locator('#ranking-list .stock-row').count();console.log('WAIT_ROWS',i,n);if(n)break;}
async function snap(label,file){
  const d=await page.evaluate(()=>({
    head:document.querySelector('.gap-section-head')?.innerText||'',
    main:document.querySelector('#main-buy-toggle')?.innerText||null,
    vol:document.querySelector('#vol-up-toggle')?.innerText||null,
    rows:[...document.querySelectorAll('#ranking-list .stock-row')].map(r=>r.dataset.code),
    loading:document.querySelector('#ranking-list .loading')?.innerText||'',
    circled:/量縮逾10%已排除|逼近\/無攻擊量|金融\/ETF已排除|翻多合併已排除/.test(document.querySelector('.gap-section-head')?.innerText||''),
    appSrc:[...document.scripts].map(s=>s.src).find(s=>s.includes('app.js'))||'',
    version:document.querySelector('#about-version')?.textContent||''
  }));
  console.log(label,JSON.stringify(d));
  if(file)await page.screenshot({path:file});
  return d;
}
async function waitMain(label,file){
  let d;
  for(let i=0;i<16;i++){await page.waitForTimeout(5000);d=await snap(label+'_'+i,file);if(!d.loading.includes('載入中')&&i>=1)break;}
  return d;
}
const C='/home/hatch/workspace/stock-app/checks/';
// gapLong
await page.locator('[data-rank-mode="gapLong"]').first().click();await page.waitForTimeout(3000);
const gapBase=await snap('GAP_BASE',C+'main2d-gap-base.png');
if(!gapBase.main)throw new Error('gapLong main toggle missing');
await page.locator('#main-buy-toggle').click();
const gapMain=await waitMain('GAP_MAIN_WAIT',C+'main2d-gap-main.png');
// verify 2d vs 3d from cached insti series
const verify=await page.evaluate((baseCodes)=>{
  const serOf=code=>{const k=Object.keys(localStorage).find(k=>k.includes('insti2_'+String(code).toLowerCase()));if(!k)return null;try{return JSON.parse(localStorage.getItem(k)).series||null}catch(e){return null}};
  const sum=(ser,n)=>ser&&ser.length>=n?ser.slice(-n).reduce((a,x)=>a+(x.totalLots||0),0):null;
  const exp2=[],exp3=[],detail={};
  for(const c of baseCodes){const ser=serOf(c);const s2=sum(ser,2),s3=sum(ser,3);detail[c]={len:ser?ser.length:0,last:ser&&ser.length?ser[ser.length-1].date:null,s2,s3};if(s2!=null&&s2>0)exp2.push(c);if(s3!=null&&s3>0)exp3.push(c);}
  return {exp2,exp3,detail};
},gapBase.rows);
console.log('VERIFY_2D_VS_3D',JSON.stringify({actual:gapMain.rows,exp2:verify.exp2,exp3:verify.exp3,match2:JSON.stringify([...gapMain.rows].sort())===JSON.stringify([...verify.exp2].sort()),detail:verify.detail}));
await page.locator('#vol-up-toggle').click();await page.waitForTimeout(3000);
await snap('GAP_BOTH',C+'main2d-gap-both.png');
await page.locator('#main-buy-toggle').click();await page.waitForTimeout(2000);
await page.locator('#vol-up-toggle').click();await page.waitForTimeout(2000);
await snap('GAP_RESTORED',C+'main2d-gap-restored.png');
// breakout (strong)
await page.locator('[data-rank-mode="strong"]').first().click();await page.waitForTimeout(3000);
const bkBase=await snap('BK_BASE',C+'main2d-bk-base.png');
if(!bkBase.main||!bkBase.vol)throw new Error('breakout toggles missing');
if(bkBase.circled)throw new Error('breakout circled explanation still present');
await page.locator('#main-buy-toggle').click();
const bkMain=await waitMain('BK_MAIN_WAIT',C+'main2d-bk-main.png');
await page.locator('#vol-up-toggle').click();await page.waitForTimeout(3000);
await snap('BK_BOTH',C+'main2d-bk-both.png');
await page.locator('#main-buy-toggle').click();await page.waitForTimeout(2000);
await snap('BK_VOL_ONLY',C+'main2d-bk-volonly.png');
await page.locator('#vol-up-toggle').click();await page.waitForTimeout(2000);
const bkRestored=await snap('BK_RESTORED',C+'main2d-bk-restored.png');
// sync check: turn on in breakout, switch to gapLong should show 開
await page.locator('#main-buy-toggle').click();await page.waitForTimeout(2000);
await page.locator('[data-rank-mode="gapLong"]').first().click();await page.waitForTimeout(3000);
const sync=await snap('SYNC_GAP_AFTER_BK_ON',C+'main2d-sync.png');
await page.locator('#main-buy-toggle').click();await page.waitForTimeout(2000);
console.log('SUMMARY',JSON.stringify({gapBase:gapBase.rows.length,gapMain:gapMain.rows.length,bkBase:bkBase.rows.length,bkMain:bkMain.rows.length,bkRestored:bkRestored.rows.length,syncMain:sync.main}));
console.log('ERRORS',JSON.stringify(errors.slice(0,20)));
await browser.close();server.close();

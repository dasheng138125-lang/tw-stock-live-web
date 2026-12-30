import { chromium } from 'playwright-core';
import fs from 'fs';
import http from 'node:http'; import path from 'node:path';
const ROOT=process.cwd(); const MIME={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.webmanifest':'application/manifest+json'};
const server=http.createServer((req,res)=>{const u=new URL(req.url,'http://127.0.0.1');let pp=decodeURIComponent(u.pathname);if(pp==='/')pp='/index.html';const f=path.join(ROOT,pp);if(!f.startsWith(ROOT)||!fs.existsSync(f)||fs.statSync(f).isDirectory()){res.writeHead(404);res.end();return;}res.writeHead(200,{'content-type':MIME[path.extname(f)]||'application/octet-stream'});fs.createReadStream(f).pipe(res);});
await new Promise(r=>server.listen(0,'127.0.0.1',r)); const ORIGIN='http://127.0.0.1:'+server.address().port;
const BUNDLED = process.env.HOME + '/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome';
const browser = await chromium.launch({ executablePath: fs.existsSync(BUNDLED) ? BUNDLED : '/opt/meta-chromium/chrome', args: ['--no-sandbox','--disable-gpu','--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
const errors=[];
await page.route('**/*', async route=>{ const u=route.request().url(); if(u.startsWith(ORIGIN)||u.startsWith('data:')||u.startsWith('blob:')) return route.continue(); try{ const r=await fetch(u,{method:route.request().method(),headers:{'user-agent':'Mozilla/5.0'}}); const buf=Buffer.from(await r.arrayBuffer()); if(u.includes('T86')||u.includes('finmind')) console.log('EXT',r.status,u.slice(0,160),buf.length); await route.fulfill({status:r.status,contentType:r.headers.get('content-type')||'application/json',headers:{'access-control-allow-origin':'*'},body:buf}); }catch(e){ await route.abort(); } }); page.on('console',m=>{if(m.type()==='error')errors.push(m.text())}); page.on('pageerror',e=>errors.push(String(e)));
const url=ORIGIN+'/';
await page.goto(url,{waitUntil:'domcontentloaded',timeout:60000});
for(let i=0;i<24;i++){await page.waitForTimeout(5000);const n=await page.locator('#ranking-list .stock-row').count();console.log('WAIT_ROWS',i,n);if(n)break;}
async function snap(label,file){
  const d=await page.evaluate(()=>({
    head:document.querySelector('.gap-section-head')?.innerText||'',
    main:document.querySelector('#main-buy-toggle')?.innerText||null,
    vol:document.querySelector('#vol-up-toggle')?.innerText||null,
    rows:[...document.querySelectorAll('#ranking-list .stock-row')].map(r=>r.dataset.code),
    loading:document.querySelector('#ranking-list .loading')?.innerText||'',
    bodyHas2min:document.body.innerText.includes('兩分預警'),
    bodyHasCircled:document.body.innerText.includes('量縮逾30%已排除'),
    appSrc:[...document.scripts].map(s=>s.src).find(s=>s.includes('app.js'))||'',
    version:document.querySelector('#about-version')?.textContent||'', barsTail:(()=>{try{const b=JSON.parse(localStorage.getItem('twweb_bars_t00')||'{}');return (b.bars||[]).slice(-5).map(x=>x.date)}catch(e){return []}})(), instiLens:Object.fromEntries(Object.keys(localStorage).filter(k=>k.includes('insti2_')).map(k=>[k.replace('twweb_insti2_',''),(JSON.parse(localStorage.getItem(k)).series||[]).length])), insti2330:(localStorage.getItem(Object.keys(localStorage).find(k=>k.includes('insti2_2330'))||'')||'').slice(0,300)
  }));
  console.log(label,JSON.stringify(d));
  await page.screenshot({path:file});
  return d;
}
// ensure gapLong
const tab=page.locator('[data-rank-mode="gapLong"]');
if(await tab.count()){ await tab.first().click(); await page.waitForTimeout(3000); }
let base=await snap('BASE','/home/hatch/workspace/stock-app/checks/main-vol-base.png');
if(!base.main) throw new Error('main-buy toggle missing on published page');
await page.locator('#main-buy-toggle').click();
for(let i=0;i<12;i++){ await page.waitForTimeout(5000); const d=await snap('MAIN_WAIT_'+i,'/home/hatch/workspace/stock-app/checks/main-vol-main.png'); if(d.rows.length) {base=d;break;} }
await page.locator('#vol-up-toggle').click(); await page.waitForTimeout(3000);
await snap('BOTH_ON','/home/hatch/workspace/stock-app/checks/main-vol-both.png');
await page.locator('#main-buy-toggle').click(); await page.waitForTimeout(2000);
await snap('VOL_ONLY','/home/hatch/workspace/stock-app/checks/main-vol-volonly.png');
await page.locator('#vol-up-toggle').click(); await page.waitForTimeout(2000);
await snap('RESTORED_OFF','/home/hatch/workspace/stock-app/checks/main-vol-restored.png');
console.log('ERRORS',JSON.stringify(errors.slice(0,20)));
await browser.close(); server.close();

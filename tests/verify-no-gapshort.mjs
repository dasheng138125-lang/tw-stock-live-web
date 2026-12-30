import { chromium } from 'playwright-core';
import fs from 'fs'; import http from 'node:http'; import path from 'node:path';
const ROOT=process.cwd();
const MIME={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.webmanifest':'application/manifest+json'};
const server=http.createServer((req,res)=>{const u=new URL(req.url,'http://127.0.0.1');let pp=decodeURIComponent(u.pathname);if(pp==='/')pp='/index.html';const f=path.join(ROOT,pp);if(!f.startsWith(ROOT)||!fs.existsSync(f)||fs.statSync(f).isDirectory()){res.writeHead(404);res.end();return;}res.writeHead(200,{'content-type':MIME[path.extname(f)]||'application/octet-stream'});fs.createReadStream(f).pipe(res);});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const ORIGIN='http://127.0.0.1:'+server.address().port;
const BUNDLED=process.env.HOME+'/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome';
const browser=await chromium.launch({executablePath:fs.existsSync(BUNDLED)?BUNDLED:'/opt/meta-chromium/chrome',args:['--no-sandbox','--disable-gpu','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
await page.addInitScript(()=>{try{localStorage.setItem('twweb_rank_mode',JSON.stringify('gapShort'))}catch(e){}});
const errors=[];
await page.route('**/*',async route=>{const u=route.request().url();if(u.startsWith(ORIGIN)||u.startsWith('data:')||u.startsWith('blob:'))return route.continue();try{const r=await fetch(u,{headers:{'user-agent':'Mozilla/5.0'}});const buf=Buffer.from(await r.arrayBuffer());await route.fulfill({status:r.status,contentType:r.headers.get('content-type')||'application/json',headers:{'access-control-allow-origin':'*'},body:buf});}catch(e){await route.abort();}});
page.on('pageerror',e=>errors.push(String(e)));
await page.goto(ORIGIN+'/',{waitUntil:'domcontentloaded',timeout:60000});
for(let i=0;i<24;i++){await page.waitForTimeout(5000);if(await page.locator('#ranking-list .stock-row').count())break;}
const d=await page.evaluate(()=>({
  tabs:[...document.querySelectorAll('[data-rank-mode]')].map(b=>b.dataset.rankMode+':'+b.innerText+(b.classList.contains('active')?'*':'')),
  title:document.querySelector('#ranking-title')?.innerText||'',
  head:document.querySelector('.gap-section-head')?.innerText||'',
  rows:document.querySelectorAll('#ranking-list .stock-row').length,
  bodyHasGapShort:document.body.innerText.includes('開口空'),
  version:document.querySelector('#about-version')?.textContent||''
}));
console.log(JSON.stringify(d)); console.log('ERRORS',JSON.stringify(errors));
await page.screenshot({path:'/home/hatch/workspace/stock-app/checks/no-gapshort.png'});
if(d.bodyHasGapShort||d.tabs.some(t=>t.includes('gapShort')))throw new Error('gapShort still present');
if(!d.tabs.some(t=>t==='gapLong:開口多*'))throw new Error('saved gapShort did not migrate to gapLong: '+d.tabs.join(','));
await browser.close(); server.close();
console.log('verify-no-gapshort PASS');

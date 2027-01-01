import { chromium } from 'playwright-core';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.webmanifest':'application/manifest+json'};
const server=http.createServer((req,res)=>{const u=new URL(req.url,'http://x');let p=decodeURIComponent(u.pathname);if(p==='/')p='/index.html';const f=path.join(ROOT,p);if(!f.startsWith(ROOT)||!fs.existsSync(f)||fs.statSync(f).isDirectory()){res.writeHead(404);res.end();return}res.writeHead(200,{'content-type':MIME[path.extname(f)]||'application/octet-stream'});fs.createReadStream(f).pipe(res)});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const ORIGIN='http://127.0.0.1:'+server.address().port;
const B=process.env.HOME+'/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome';
const browser=await chromium.launch({executablePath:fs.existsSync(B)?B:'/opt/meta-chromium/chrome',args:['--no-sandbox','--disable-gpu']});
const page=await browser.newPage({viewport:{width:430,height:844}});
const errs=[]; page.on('pageerror',e=>errs.push(String(e)));
await page.route('**/*',async route=>{const u=route.request().url();if(u.startsWith(ORIGIN)||u.startsWith('data:')||u.startsWith('blob:'))return route.continue();try{const r=await fetch(u,{method:route.request().method(),headers:{'user-agent':'Mozilla/5.0'}});const buf=Buffer.from(await r.arrayBuffer());await route.fulfill({status:r.status,contentType:r.headers.get('content-type')||'application/json',headers:{'access-control-allow-origin':'*'},body:buf});}catch(e){await route.abort();}});
await page.goto(ORIGIN+'/',{waitUntil:'domcontentloaded',timeout:60000});
for(let i=0;i<24;i++){await page.waitForTimeout(5000);const n=await page.locator('#ranking-list .stock-row').count();if(n)break;}
await page.locator('#ranking-list .stock-row').first().click();
await page.waitForSelector('.dh-low10',{timeout:90000});
await page.waitForTimeout(1500);
const info=await page.evaluate(()=>{
  const el=document.querySelector('.dh-low10'), price=document.querySelector('.dh-price');
  const r=el.getBoundingClientRect(), pr=price.getBoundingClientRect();
  return {text:el.innerText, title:el.title, low10:el.getAttribute('data-low10'),
    font:getComputedStyle(el).fontSize, kFont:getComputedStyle(el.querySelector('.dh-low10-k')).fontSize,
    rightOfPrice:r.left>=pr.right-1, sameRow:Math.abs(r.top-pr.top)<40,
    overflow:document.documentElement.scrollWidth>430, head:document.querySelector('.dh-top')?.innerText.slice(0,120)};
});
console.log(JSON.stringify(info,null,1),'pageerrors',errs.length,errs.slice(0,3));
await page.screenshot({path:process.env.HOME+'/workspace/stock-app/checks/low10-390.png'});
await browser.close(); server.close();
const ok=info.text.includes('近十低')&&+info.low10>0&&info.font==='12px'&&info.kFont==='11px'&&info.rightOfPrice&&!info.overflow&&!errs.length;
console.log(ok?'LOW10 BROWSER PASS':'LOW10 BROWSER FAIL');process.exit(ok?0:1);

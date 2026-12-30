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
for(const block of [true,false]){
 const page=await browser.newPage({viewport:{width:420,height:900}});
 const errs=[]; page.on('pageerror',e=>errs.push(String(e))); page.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
 if(block) await page.route('**/data/live_feed.json*',r=>r.abort());
 await page.goto(ORIGIN+'/',{waitUntil:'domcontentloaded',timeout:60000});
 await page.waitForTimeout(12000);
 const txt=await page.evaluate(()=>document.body.innerText);
 console.log(block?'NOFEED':'FEED','載入失敗:',txt.includes('載入失敗'),'signalsByCode err:',errs.some(e=>e.includes('signalsByCode')),'title ok:',txt.includes('達達即時看盤'));
 await page.screenshot({path:'/tmp/'+(block?'nofeed':'feed')+'.png'});
 await page.close();
}
await browser.close(); server.close();

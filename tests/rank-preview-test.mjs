// Desktop ranking preview box (user 2026-12-23 22:17): ≥1024px hover row
// -> right sticky 今日走勢 + 買賣點； mobile panel hidden.
import { chromium } from 'playwright-core';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.webmanifest':'application/manifest+json' };
const server = http.createServer((req,res)=>{ const u=new URL(req.url,'http://x'); let p=decodeURIComponent(u.pathname); if(p==='/')p='/index.html';
  const f=path.join(ROOT,p); if(!f.startsWith(ROOT)||!fs.existsSync(f)||fs.statSync(f).isDirectory()){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'content-type':MIME[path.extname(f)]||'application/octet-stream'}); fs.createReadStream(f).pipe(res); });
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const ORIGIN='http://127.0.0.1:'+server.address().port;
let pass=0,fail=0; const check=(n,c,x='')=>{c?(pass++,console.log('PASS',n)):(fail++,console.log('FAIL',n,x));};
const BUNDLED='/opt/meta-chromium/chrome';
const browser=await chromium.launch({executablePath:fs.existsSync(BUNDLED)?BUNDLED:undefined,args:['--no-sandbox','--disable-gpu','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const page=await browser.newPage({viewport:{width:1600,height:1000}});
await page.route('**/*',r=>{const u=r.request().url(); u.startsWith(ORIGIN)?r.continue():r.abort();});
await page.goto(ORIGIN+'/');
await page.waitForTimeout(2500);
// inject fake ranking rows (feed is local file, real)
await page.evaluate(()=>{ const l=document.getElementById('ranking-list');
  l.innerHTML=['3036','5388'].map(c=>'<div class="stock-row" data-code="'+c+'" data-ex="tse"><div class="s-main"><div class="s-name">測試'+c+'</div></div></div>').join(''); });
await page.hover('#ranking-list .stock-row[data-code="5388"]');
await page.waitForTimeout(1200);
const info=await page.evaluate(()=>{ const p=document.getElementById('rank-preview'); if(!p) return null;
  const r=p.getBoundingClientRect(), l=document.getElementById('ranking-list').getBoundingClientRect();
  return {display:getComputedStyle(p).display, head:p.querySelector('.rp-head').textContent,
    sigs:p.querySelector('.rp-sigs').textContent, rightOfList:r.left>=l.right-5, w:r.width}; });
console.log(info);
check('panel visible desktop', info && info.display==='block');
check('panel right of list', info && info.rightOfList, JSON.stringify(info));
check('head shows hovered 5388', info && info.head.includes('5388'));
check('signals listed （搶買）', info && info.sigs.includes('搶買'), info && info.sigs);
await page.screenshot({path:'/tmp/rank-preview.png'});
const mob=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
await mob.route('**/*',r=>{const u=r.request().url(); u.startsWith(ORIGIN)?r.continue():r.abort();});
await mob.goto(ORIGIN+'/'); await mob.waitForTimeout(1500);
const md=await mob.evaluate(()=>{const p=document.getElementById('rank-preview');return p?getComputedStyle(p).display:'absent';});
check('panel hidden mobile', md==='none'||md==='absent', md);
await browser.close(); server.close();
console.log(pass+' pass / '+fail+' fail'); process.exit(fail?1:0);

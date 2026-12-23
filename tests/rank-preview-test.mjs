// Desktop ranking inline mini charts (user 2026-12-23 22:25): ≥1024px
// each ranking row right side = 今日走勢 mini + colored-dot markers
// （紅買/淺紅搶買/橘加碼買/綠賣/淺綠縮賣/灰洗盤觀察）+ legend;
// sticky hover panel removed; mobile no inline boxes.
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
await page.evaluate(()=>{ const l=document.getElementById('ranking-list');
  l.innerHTML=['3036','5388'].map(c=>'<div class="stock-row" data-code="'+c+'" data-ex="tse"><div class="s-main"><div class="s-name">測試'+c+'</div></div><div class="s-price"><div class="p">100</div></div><div class="s-score">50</div></div>').join(''); });
await page.waitForTimeout(2000);
const info=await page.evaluate(()=>{ const boxes=[...document.querySelectorAll('#ranking-list .rp-inline')];
  const lg=document.querySelector('.rp-legend');
  const row=document.querySelector('#ranking-list .stock-row[data-code="5388"]');
  const box=row&&row.querySelector('.rp-inline');
  const cv=box&&box.querySelector('canvas');
  let colors={};
  if(cv&&cv.width){ const d=cv.getContext('2d').getImageData(0,0,cv.width,cv.height).data;
    const near=(r,g,b)=>{for(let i=0;i<d.length;i+=4){if(Math.abs(d[i]-r)<14&&Math.abs(d[i+1]-g)<14&&Math.abs(d[i+2]-b)<14)return true;}return false;};
    colors={lightRed:near(243,179,174),orange:near(240,136,62),gray:near(139,148,158)}; }
  const chart=box&&box.querySelector('.rp-chart');
  const sigs=box?[...box.querySelectorAll('.rp-sig')].map(e=>e.textContent):[];
  return {boxes:boxes.length, panel:!!document.getElementById('rank-preview'),
    legend:lg?lg.textContent:'', boxW:chart?chart.getBoundingClientRect().width:0,
    sigs, title:box?box.title:'', colors,
    listDisplay:getComputedStyle(document.getElementById('ranking-list')).display}; });
console.log(info);
check('inline box per row', info.boxes===2, JSON.stringify(info));
check('sticky panel removed', !info.panel);
check('legend all shades', ['買點','搶買','加碼買','賣點','縮賣','洗盤/觀察'].every(s=>info.legend.includes(s)), info.legend);
check('chart about half width (<=300)', info.boxW>=190&&info.boxW<=300, String(info.boxW));
check('signal points listed right of chart', info.sigs.length>=3&&info.sigs.some(t=>t.includes('搶買'))&&/\d{2}:\d{2}/.test(info.sigs[0]), JSON.stringify(info.sigs));
check('single column list', info.listDisplay==='block', info.listDisplay);
check('5388 dots: 搶買淺紅', info.colors.lightRed, JSON.stringify(info.colors));
check('5388 dots: 加碼買橘', info.colors.orange, JSON.stringify(info.colors));
check('5388 dots: 洗盤灰', info.colors.gray, JSON.stringify(info.colors));
check('tooltip lists kinds', info.title.includes('搶買')&&info.title.includes('加碼買'), info.title);
await page.screenshot({path:'/tmp/rank-inline.png'});
const mob=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
await mob.route('**/*',r=>{const u=r.request().url(); u.startsWith(ORIGIN)?r.continue():r.abort();});
await mob.goto(ORIGIN+'/'); await mob.waitForTimeout(1500);
const md=await mob.evaluate(()=>({boxes:document.querySelectorAll('#ranking-list .rp-inline').length,
  legend:(()=>{const l=document.querySelector('.rp-legend');return l?getComputedStyle(l).display:'absent';})()}));
check('mobile no inline boxes', md.boxes===0, JSON.stringify(md));
check('mobile legend hidden', md.legend==='none'||md.legend==='absent', md.legend);
await browser.close(); server.close();
console.log(pass+' pass / '+fail+' fail'); process.exit(fail?1:0);

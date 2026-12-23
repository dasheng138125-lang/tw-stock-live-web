import { chromium } from 'playwright-core';
import fs from 'node:fs';
const CSS=fs.readFileSync(new URL('../css/app.css',import.meta.url),'utf8');
// Long names from user screenshot 2026-12-23 13:19 （藥華藥/元大台灣50反1/合勤控）
// plus a 6-char name: ≤6 chars must never ellipsize, desktop or mobile.
const NAMES=[['藥華藥','6446'],['元大台灣50','0050'],['合勤控','3704'],['元大台灣50反1','00632R']];
const row=(gap,name,code)=>`<div class="stock-row"><div class="s-rank">11</div><div class="s-main"><div class="s-name"><span class="s-lowrr-slot"><span class="lowrr-mark">低</span></span>${name}</div><div class="s-code">${code}</div></div><div class="s-day"><canvas class="day-candle"></canvas></div><div class="s-mini"><span class="mini-cap">近3月</span><canvas class="mini-kbars drawn"></canvas></div>${gap?'<div class="s-gap sweet"><div class="g up">+1.02%</div><div class="gl">開口・甜蜜帶</div></div>':''}<div class="s-price"><div class="p up">1,355.00</div><div class="c up">+1.45%</div></div><div class="s-score"><span class="score-badge bull">89</span></div></div>`;
const browser=await chromium.launch({executablePath:process.env.CHROME_EXE||'/opt/meta-chromium/chrome',args:['--no-sandbox','--disable-gpu','--disable-webgl','--disable-webgl2']});
let fail=0;
for(const w of [1600,1280,430,390,360]){
 const page=await browser.newPage({viewport:{width:w,height:900}});
 await page.setContent('<style>'+CSS+'</style><div id=app></div>');
 const rows=NAMES.map(([n,c])=>row(true,n,c)).join('')+NAMES.map(([n,c])=>row(false,n,c)).join('');
 await page.evaluate((html)=>{document.getElementById('app').innerHTML='<div id="main"><div class="card" id="home-ranking-card"><div class="gap-section-head up">多方開口（開口由小到大）</div><div id="ranking-list">'+html+'</div></div></div>';},rows);
 const r=await page.evaluate(()=>{
   const out=[];
   document.querySelectorAll('.stock-row').forEach(row=>{
     const rb=row.getBoundingClientRect(); const kids=[...row.children].map(k=>{const b=k.getBoundingClientRect();return{cls:k.className,x:b.x,w:b.width,right:b.right}});
     let overlap=false; for(let i=1;i<kids.length;i++) if(kids[i].x<kids[i-1].right-0.5) overlap=true;
     const nameEl=row.querySelector('.s-name');
     out.push({name:nameEl.textContent.replace('低',''),rowW:Math.round(rb.width),mainW:Math.round(kids[1].w),
       truncated:nameEl.scrollWidth>nameEl.clientWidth+1,overlap,
       overflow:kids[kids.length-1].right>rb.right+0.5,
       kids:kids.map(k=>k.cls+':'+Math.round(k.w)).join(' ')});
   }); return out;});
 console.log(w,JSON.stringify(r));
 r.forEach(x=>{
   if(x.overlap||x.overflow)fail++;
   // ≤6-char names （藥華藥/元大台灣50/合勤控） must show in full everywhere;
   // the 8-unit 元大台灣50反1 must show in full on desktop, may ellipsize on phones.
   if(x.name!=='元大台灣50反1'&&x.truncated)fail++;
   if(w>=1280&&x.truncated)fail++;
 });
 if(w===390) await page.screenshot({path:'/tmp/gap-row-390.png'});
 if(w===1600) await page.screenshot({path:'/tmp/gap-row-1600.png'});
 await page.close();
}
await browser.close();
console.log(fail?'FAIL '+fail:'ALL PASS'); process.exit(fail?1:0);

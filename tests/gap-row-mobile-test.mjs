import { chromium } from 'playwright-core';
import fs from 'node:fs';
const CSS=fs.readFileSync(new URL('../css/app.css',import.meta.url),'utf8');
const row=(gap)=>`<div class="stock-row"><div class="s-rank">1</div><div class="s-main"><div class="s-name"><span class="s-lowrr-slot"><span class="lowrr-mark">低</span></span>聯發科</div><div class="s-code">2454</div></div><div class="s-day"><canvas class="day-candle"></canvas></div><div class="s-mini"><span class="mini-cap">近3月</span><canvas class="mini-kbars drawn"></canvas></div>${gap?'<div class="s-gap sweet"><div class="g down">-0.27%</div><div class="gl">開口・甜蜜帶</div></div>':''}<div class="s-price"><div class="p down">1,355.00</div><div class="c down">-1.45%</div></div><div class="s-score"><span class="score-badge bull">89</span></div></div>`;
const browser=await chromium.launch({executablePath:process.env.CHROME_EXE||'/opt/meta-chromium/chrome',args:['--no-sandbox','--disable-gpu','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
let fail=0;
for(const w of [430,390,360]){
 const page=await browser.newPage({viewport:{width:w,height:800}});
 await page.setContent('<style>'+CSS+'</style><div id=app></div>');
 await page.evaluate((html)=>{document.getElementById('app').innerHTML='<div id="main"><div class="card"><div class="gap-section-head down">空方開口（158 檔・開口由小到大）</div>'+html+'</div></div>';},row(true)+row(false));
 const r=await page.evaluate(()=>{
   const out=[];
   document.querySelectorAll('.stock-row').forEach(row=>{
     const rb=row.getBoundingClientRect(); const kids=[...row.children].map(k=>{const b=k.getBoundingClientRect();return{cls:k.className,x:b.x,w:b.width,right:b.right}});
     let overlap=false; for(let i=1;i<kids.length;i++) if(kids[i].x<kids[i-1].right-0.5) overlap=true;
     out.push({rowW:rb.width,mainW:kids[1].w,nameW:row.querySelector('.s-name').getBoundingClientRect().width,overlap,overflow:kids[kids.length-1].right>rb.right+0.5,kids:kids.map(k=>k.cls+':'+Math.round(k.w)).join(' ')});
   }); return out;});
 console.log(w,JSON.stringify(r));
 r.forEach(x=>{if(x.overlap||x.overflow||x.mainW<54)fail++;});
 if(w===390) await page.screenshot({path:'/tmp/gap-row-390.png'});
 await page.close();
}
await browser.close();
console.log(fail?'FAIL '+fail:'ALL PASS'); process.exit(fail?1:0);

import fs from 'fs';
const src = fs.readFileSync(new URL('../js/rankpreview.js', import.meta.url), 'utf8');
let pass=0, fail=0; const ok=(c,m)=>{c?pass++:(fail++,console.log('FAIL',m))};
// Mobile grid (user 2026-12-26): row 1 left-to-right
// 名稱/當日K/價格/漲跌幅/近3月 filled, row 2 chart + 開口/score.
ok(src.includes('#ranking-list .stock-row{display:grid'),'mobile row grid');
ok(src.includes('#ranking-list .s-price{display:contents}'),'price/pct split into row1 columns');
ok(src.includes('#ranking-list .s-day{grid-column:3;grid-row:1'),'day-K after name');
ok(src.includes('#ranking-list .s-mini{grid-column:6;grid-row:1'),'mini last');
ok(src.includes('#ranking-list .s-price .p{grid-column:4;grid-row:1'),'price after day-K row1');
ok(src.includes('#ranking-list .s-price .c{grid-column:5;grid-row:1'),'pct after price, before mini');
ok(src.includes('#ranking-list .s-gap{grid-column:6;grid-row:2'),'gap right of chart');
ok(src.includes('#ranking-list .s-score{grid-column:6;grid-row:3'),'score right of chart bottom');
ok(src.includes('#ranking-list .rp-inline{grid-column:1/6;grid-row:2/4}'),'chart left of stack');
ok(src.includes('.rp-inline{display:flex;height:68px'),'mobile chart height 68 like desktop');
ok(src.includes('.rp-sigs{display:none}'),'mobile signal text hidden compact');
ok(!src.includes('if (!mq.matches) return;'),'attach not desktop-gated');
ok(src.includes('IntersectionObserver') && src.includes("rootMargin: '300px'"),'visible-only lazy render');
ok(src.includes('@media (min-width:1024px)') && src.includes('height:68px'),'desktop layout unchanged');
const app=fs.readFileSync(new URL('../js/app.js',import.meta.url),'utf8');
const css=fs.readFileSync(new URL('../css/app.css',import.meta.url),'utf8');
ok(!app.includes('prevLabel'),'ranking 昨收 label removed');
ok(css.includes('#ranking-list .stock-row{padding:6px 2px}'),'mobile ranking compact padding');
console.log(`rank-mobile-chart ${pass}/${pass+fail}`); process.exit(fail?1:0);

import fs from 'node:fs';
const app=fs.readFileSync('js/app.js','utf8'), chart=fs.readFileSync('js/chart.js','utf8'),
  idx=fs.readFileSync('index.html','utf8'), sw=fs.readFileSync('sw.js','utf8');
let pass=0,fail=0; const t=(n,c)=>{c?pass++:fail++; console.log((c?'PASS ':'FAIL ')+n)};
// 明日預測 removed everywhere (user 2026-12-26); ledger history kept.
t('no forecast text surface', !app.includes('明日預測（虛擬）') && !app.includes('上漲機率'));
t('no forecast candle', !chart.includes('forecastCandle') && !app.includes('forecastCandle'));
t('no forecast containers', !idx.includes('home-forecast') && !app.includes('detail-forecast'));
t('forecast.js not loaded', !idx.includes('js/forecast.js') && !sw.includes('js/forecast.js') && !fs.existsSync('js/forecast.js'));
t('ledger workflow stopped', !fs.existsSync('.github/workflows/forecast-ledger.yml'));
t('ledger history kept', fs.existsSync('data/forecast-ledger.json'));
t('huazhiwan card kept', idx.includes('huazhiwan-card') && app.includes('明日重點') && !app.includes('花枝丸解盤・'));
t('heavy badge in topbar', idx.indexOf('id="heavy-bell"') > idx.indexOf('id="topbar"'));
console.log(pass+'/'+(pass+fail)); process.exit(fail?1:0);

// Worst-case fixture overflow test (round 2): injects every wide component
// app.js can render on 盤後/detail (two-col rankings, 5-6 col kv-tables,
// mini-bars, chips tables, dh-grid, book) with longest realistic strings,
// then asserts no element exceeds the viewport at 320-480px and 1.3x zoom.
// Run: CHROME_EXE=... node tests/overflow-fixture-test.mjs [origin]
import { chromium } from 'playwright-core';
const ORIGIN = process.argv[2] || 'http://127.0.0.1:8765';
let failures = 0;

const rank = (name, sub, val, cls) =>
  '<div class="rank-row"><span class="r-name">' + name + '</span><span class="r-sub">' + sub + '</span><span class="r-val ' + cls + '">' + val + '</span></div>';
const AFTER = `
<div class="card"><div class="card-head"><h2>三大法人買賣金額（上市）</h2><span class="muted">資料日期 2026/12/18</span><button class="mini-btn">分享</button></div>
<table class="kv-table"><tr><th>身份別</th><th>買進金額</th><th>賣出金額</th><th>買賣差額</th></tr>
<tr><td class="insti-name">外資及陸資</td><td>1,234,567,890,123</td><td>987,654,321,098</td><td class="up">+246,913,569,025</td></tr>
<tr><td class="insti-name">投信</td><td>123,456,789,012</td><td>98,765,432,109</td><td class="up">+24,691,356,903</td></tr>
<tr><td class="insti-name">自營商（自行買賣＋避險）</td><td>12,345,678,901</td><td>98,765,432,109</td><td class="down">-86,419,753,208</td></tr></table>
<div class="mini-bars">${[1,2,3,4,5,6,7].map(i=>'<div class="mb-col"><div class="mb-bar up" style="height:30px"></div><div class="mb-label">12/'+(11+i)+'</div></div>').join('')}</div>
<div class="summary-line">三大法人合計買超 207.71 億元，外資連買 4 天、投信連買 3 天，自營商避險賣超，整體籌碼偏多。</div></div>
<div class="card"><div class="card-head"><h2>台指期法人未平倉</h2><button class="mini-btn">分享</button><button class="mini-btn">重試</button></div>
<table class="kv-table"><tr><th>身份別</th><th>交易淨額</th><th>未平倉淨額</th><th>較前日</th><th>多單</th><th>空單</th></tr>
<tr><td class="insti-name">外資</td><td class="up">+12,345</td><td class="up">+45,678</td><td class="up">+1,234</td><td>67,890</td><td>22,212</td></tr>
<tr><td class="insti-name">投信</td><td class="down">-2,345</td><td class="up">+8,901</td><td class="down">-567</td><td>12,345</td><td>3,444</td></tr>
<tr><td class="insti-name">自營商</td><td class="up">+3,456</td><td class="down">-5,678</td><td class="up">+890</td><td>7,890</td><td>13,568</td></tr></table>
<div class="note">期交所三大法人期貨未平倉（約 15:00 公布）・結算週轉倉中，淨額變化需留意。</div></div>
<div class="card"><div class="card-head"><h2>投信買賣超排行（上市）</h2><button class="mini-btn">分享</button></div>
<div class="two-col"><div><h3 class="up">買超 Top 10</h3>
${rank('台積電','2330・買 124,092／賣 1,353 <span class="streak-chip up">連買8天</span>','+122,739 張','up')}
${rank('主動中信台灣優選','00995A・買 31,593／賣 2,705 <span class="streak-chip up">連買7天</span>','+28,887 張','up')}
${rank('國泰永續高股息','00878・買 27,690／賣 393 <span class="streak-chip up">連買6天</span>','+27,297 張','up')}
</div><div><h3 class="down">賣超 Top 10</h3>
${rank('中信金','2891・買 2,066／賣 144,983 <span class="streak-chip down">連賣4天</span>','-142,917 張','down')}
${rank('台新新光金','2887・買 10,330／賣 51,066 <span class="streak-chip down">連賣3天</span>','-40,736 張','down')}
${rank('京元電子','2449・買 220／賣 32,876','-32,656 張','down')}
</div></div><div class="note">資料日期 2026/12/18・證交所 TWT44U（約 14:50 公布）・連買/連賣依近20日序列計算。</div></div>
<div class="card"><div class="card-head"><h2>外資買賣超排行（上市）</h2><button class="mini-btn">分享</button></div>
<div class="two-col"><div><h3 class="up">買超 Top 10</h3>
${rank('台塑','1301・投信 -212,745・自營 +3,405 <span class="streak-chip up">連買4天</span>','+144,917 張','up')}
${rank('主動中信台灣優選','00995A・投信 -151,299・自營 +2,596 <span class="streak-chip up">連買4天</span>','+140,401 張','up')}
</div><div><h3 class="down">賣超 Top 10</h3>
${rank('華邦電','2344・投信 +1,096・自營 -8,204 <span class="streak-chip down">連賣5天</span>','-37,736 張','down')}
</div></div></div>
<div class="card"><div class="card-head"><h2>融資融券排行（上市）</h2><button class="mini-btn">分享</button></div>
<div class="two-col"><div><h3 class="up">融資增加 Top 10</h3>
${rank('台玻','1802・餘額 128,456・使用率 23.4%','+5,275 張','up')}
${rank('群創','3481・餘額 412,908・使用率 18.9%','+4,102 張','up')}
</div><div><h3 class="down">融資減少 Top 10</h3>
${rank('台積電','2330・餘額 9,876・使用率 1.2%','-632 張','down')}
</div></div><div class="note">證交所 MI_MARGN（約 20:30–21:00 公布，上市；上櫃融資來源未開放跨站讀取）。證交所未公布個股融資金額，無個股融資維持率。</div></div>
<div class="card"><div class="card-head"><h2>自選股盤後籌碼</h2><button class="mini-btn">分享</button></div>
<table class="kv-table"><tr><th>股票</th><th class="insti-name">外資</th><th class="insti-name">投信</th><th class="insti-name">自營商</th><th>合計</th></tr>
<tr><td>台積電（2330）</td><td class="up">+12,345</td><td class="up">+2,345</td><td class="down">-456</td><td class="up">+14,234</td></tr>
<tr><td>日月光投控（3711）</td><td class="down">-8,901</td><td class="up">+1,234</td><td class="up">+567</td><td class="down">-7,100</td></tr></table></div>`;

const DETAIL = `
<div class="detail-nav"><button class="nav-btn">‹ 上一檔</button><span class="nav-pos">成交值排行 1/100</span><button class="nav-btn">下一檔 ›</button><span class="spacer"></span><button class="mini-btn">↻</button></div>
<div class="card"><div class="dh-top"><span class="dh-name">日月光投控</span><span class="muted">3711・上市・半導體業</span></div>
<div class="dh-top"><span class="dh-price up">526.00</span><span class="dh-chg up">▲ 8.00 (+1.54%)</span><button class="judge-btn">即時判斷</button></div>
<div class="dh-grid"><div><span class="k">開盤</span> <span class="v">520.00</span></div><div><span class="k">最高</span> <span class="v">530.00</span></div><div><span class="k">最低</span> <span class="v">515.00</span></div><div><span class="k">昨收</span> <span class="v">518.00</span></div>
<div><span class="k">總量</span> <span class="v">12,345,678</span></div><div><span class="k">量比</span> <span class="v">1.85</span></div><div><span class="k">市值</span> <span class="v">2,345,678,901,234</span></div><div><span class="k">本益比</span> <span class="v">23.45</span></div></div>
<div class="dh-chips"><span class="dh-chip chip-up">外資連買4天</span><span class="dh-chip">投信連買3天</span><span class="dh-chip chip-hot">熱門</span><span class="dh-chip chip-dt">可當沖</span><span class="dh-chip chip-eps">獲利成長 +45.6%</span><span class="dh-chip">主力買超 12,345 張</span></div></div>
<div class="card"><div class="card-head"><h2>三大法人買賣超</h2></div>
<table class="kv-table"><tr><th>累計</th><th class="insti-name">外資</th><th class="insti-name">投信</th><th class="insti-name">自營商</th><th>合計</th></tr>
<tr><td>今日</td><td class="up">+12,345</td><td class="up">+2,345</td><td class="down">-456</td><td class="up">+14,234</td></tr>
<tr><td>近20日</td><td class="up">+123,456</td><td class="down">-23,456</td><td class="up">+4,567</td><td class="up">+104,567</td></tr></table>
<table class="kv-table"><tr><th>日期</th><th class="insti-name">外資</th><th class="insti-name">投信</th><th class="insti-name">自營商</th><th>合計</th></tr>
<tr><td>2026/12/18</td><td class="up">+12,345</td><td class="up">+2,345</td><td class="down">-456</td><td class="up">+14,234</td></tr></table></div>
<div class="card"><div class="card-head"><h2>主力券商進出</h2></div>
<div class="two-col"><div><h3 class="up">買超前十</h3><table class="kv-table"><tr><th>券商</th><th>淨買</th><th>買</th><th>賣</th></tr>
<tr><td>花旗環球</td><td class="up">683</td><td>700</td><td>17</td></tr><tr><td>永豐金證券</td><td class="up">643</td><td>650</td><td>7</td></tr></table></div>
<div><h3 class="down">賣超前十</h3><table class="kv-table"><tr><th>券商</th><th>淨賣</th><th>買</th><th>賣</th></tr>
<tr><td>台灣摩根士丹利</td><td class="down">-456</td><td>10</td><td>466</td></tr></table></div></div></div>
<div class="card"><div class="book"><div><h4>買進</h4><div class="book-row"><span>525.00</span><span>1,234</span></div><div class="book-row"><span>524.00</span><span>2,345</span></div></div>
<div><h4>賣出</h4><div class="book-row"><span>526.00</span><span>987</span></div><div class="book-row"><span>527.00</span><span>1,111</span></div></div></div></div>`;

async function scan(page, label) {
  const res = await page.evaluate(() => {
    const vw = window.innerWidth; const offenders = [];
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (r.right > vw + 1 || r.left < -1) offenders.push({ tag: el.tagName.toLowerCase(), cls: (el.className || '').toString().slice(0, 50), left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width), text: (el.textContent || '').trim().slice(0, 30) });
    }
    window.scrollTo(200, 0); const sx = window.scrollX; window.scrollTo(0, window.scrollY);
    return { vw, scrollW: document.documentElement.scrollWidth, canScrollX: sx > 0, offenders: offenders.slice(0, 20), n: offenders.length };
  });
  const ok = res.n === 0 && !res.canScrollX && res.scrollW <= res.vw + 1;
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + label + ' | vw=' + res.vw + ' scrollW=' + res.scrollW + ' canScrollX=' + res.canScrollX + ' offenders=' + res.n);
  if (!ok) { failures++; for (const o of res.offenders) console.log('   OFFENDER', JSON.stringify(o)); }
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE, args: ['--no-sandbox'] });
for (const w of [320, 360, 390, 430, 480]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, proxy: (() => { try { const u = new URL(process.env.https_proxy); return { server: u.protocol + '//' + u.host, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password), bypass: 'localhost,127.0.0.1' }; } catch (e) { return undefined; } })() });
  const page = await ctx.newPage();
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  await page.evaluate((html) => {
    document.querySelectorAll('.view').forEach(v => v.classList.add('hidden'));
    const a = document.getElementById('view-after'); a.classList.remove('hidden'); a.innerHTML = html;
  }, AFTER);
  await page.waitForTimeout(300);
  await scan(page, 'w' + w + ' after-fixture');
  if (w === 390) await page.screenshot({ path: 'tests/shot-r2-fixture-after-390.png', fullPage: true });
  await page.evaluate((html) => {
    document.querySelectorAll('.view').forEach(v => v.classList.add('hidden'));
    const d = document.getElementById('view-detail'); d.classList.remove('hidden'); d.innerHTML = html;
  }, DETAIL);
  await page.waitForTimeout(300);
  await scan(page, 'w' + w + ' detail-fixture');
  if (w === 390) await page.screenshot({ path: 'tests/shot-r2-fixture-detail-390.png', fullPage: true });
  await ctx.close();
}
{ // zoom stress
  const ctx = await browser.newContext({ viewport: { width: 390, height: 900 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, proxy: (() => { try { const u = new URL(process.env.https_proxy); return { server: u.protocol + '//' + u.host, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password), bypass: 'localhost,127.0.0.1' }; } catch (e) { return undefined; } })() });
  const page = await ctx.newPage();
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  await page.evaluate((html) => {
    document.querySelectorAll('.view').forEach(v => v.classList.add('hidden'));
    const a = document.getElementById('view-after'); a.classList.remove('hidden'); a.innerHTML = html;
  }, AFTER);
  await page.addStyleTag({ content: 'body { zoom: 1.3; }' });
  await page.waitForTimeout(300);
  await scan(page, 'w390 zoom1.3 after-fixture');
  await ctx.close();
}
await browser.close();
console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILURES');
process.exit(failures ? 1 : 0);

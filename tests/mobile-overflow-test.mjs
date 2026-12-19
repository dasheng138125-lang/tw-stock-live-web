// Mobile-width overflow test: two-column rankings must fit 360-430px viewports.
// Loads the real page (local server on :8765), injects worst-case ranking
// fixtures using the exact markup app.js generates, and asserts:
//   document scrollWidth <= viewport width, and every .two-col / .rank-row
//   bounding box stays inside the viewport.
// Run: CHROME_EXE=/opt/meta-chromium/chrome node tests/mobile-overflow-test.mjs
import { chromium } from 'playwright-core';

const ORIGIN = 'http://127.0.0.1:8765';
let failures = 0;
function check(name, ok, detail) {
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (detail ? ' | ' + detail : ''));
  if (!ok) failures++;
}

const FIXTURE = `
<div class="card"><div class="card-head"><h2>投信買賣超排行（上市）</h2><button class="mini-btn">分享</button></div>
<div class="two-col">
<div><h3 class="up">買超 Top 10</h3>
<div class="rank-row"><span class="r-name">台積電</span><span class="r-sub">2330・買 124,092／賣 1,353 <span class="streak-chip up">連買8天</span></span><span class="r-val up">+122,739 張</span></div>
<div class="rank-row"><span class="r-name">主動中信台灣優選</span><span class="r-sub">00995A・買 31,593／賣 2,705 <span class="streak-chip up">連買7天</span></span><span class="r-val up">+28,887 張</span></div>
<div class="rank-row"><span class="r-name">國泰永續高股息</span><span class="r-sub">00878・買 27,690／賣 393</span><span class="r-val up">+27,297 張</span></div>
<div class="rank-row"><span class="r-name">元大台灣50</span><span class="r-sub">0050・買 23,414／賣 178 <span class="streak-chip up">連買6天</span></span><span class="r-val up">+23,235 張</span></div>
</div>
<div><h3 class="down">賣超 Top 10</h3>
<div class="rank-row"><span class="r-name">中信金</span><span class="r-sub">2891・買 2,066／賣 144,983 <span class="streak-chip down">連賣4天</span></span><span class="r-val down">-142,917 張</span></div>
<div class="rank-row"><span class="r-name">台新新光金</span><span class="r-sub">2887・買 10,330／賣 51,066</span><span class="r-val down">-40,736 張</span></div>
<div class="rank-row"><span class="r-name">京元電子</span><span class="r-sub">2449・買 220／賣 32,876 <span class="streak-chip down">連賣3天</span></span><span class="r-val down">-32,656 張</span></div>
</div>
</div><div class="note">資料日期 2026/12/18・證交所 TWT44U（約 14:50 公布）・連買/連賣依近20日序列計算。</div></div>
<div class="card"><div class="card-head"><h2>外資買賣超排行（上市）</h2><button class="mini-btn">分享</button></div>
<div class="two-col">
<div><h3 class="up">買超 Top 10</h3>
<div class="rank-row"><span class="r-name">台塑</span><span class="r-sub">1301・投信 -212,745・自營 +3,405 <span class="streak-chip up">連買4天</span></span><span class="r-val up">+144,917 張</span></div>
<div class="rank-row"><span class="r-name">聯電</span><span class="r-sub">2303・投信 -114,644・自營 +2,302</span><span class="r-val up">+103,537 張</span></div>
</div>
<div><h3 class="down">賣超 Top 10</h3>
<div class="rank-row"><span class="r-name">華邦電</span><span class="r-sub">2344・投信 +1,096・自營 -8,204 <span class="streak-chip down">連賣5天</span></span><span class="r-val down">-37,736 張</span></div>
</div>
</div></div>
<div class="card"><div class="card-head"><h2>融資融券排行</h2><button class="mini-btn">分享</button></div>
<div class="two-col">
<div><h3 class="up">融資增加 Top 10</h3>
<div class="rank-row"><span class="r-name">台玻</span><span class="r-sub">1802・餘額 128,456・使用率 23.4%</span><span class="r-val up">+5,275 張</span></div>
<div class="rank-row"><span class="r-name">群創</span><span class="r-sub">3481・餘額 412,908・使用率 18.9%</span><span class="r-val up">+4,102 張</span></div>
</div>
<div><h3 class="down">融資減少 Top 10</h3>
<div class="rank-row"><span class="r-name">台積電</span><span class="r-sub">2330・餘額 9,876・使用率 1.2%</span><span class="r-val down">-632 張</span></div>
</div>
</div></div>
<div class="card"><div class="card-head"><h2>本週大戶持股增減排行</h2><button class="mini-btn">分享</button></div>
<div class="two-col">
<div><h3 class="up">大戶持股增加</h3>
<div class="rank-row"><span class="r-name">資通</span><span class="r-sub">2471・大戶比率 45.67%（上週 38.99%）・+12,345 張</span><span class="r-val up">+6.68pp</span></div>
<div class="rank-row"><span class="r-name">中華資安</span><span class="r-sub">7765・大戶比率 62.10%（上週 59.06%）・+3,403 張</span><span class="r-val up">+3.04pp</span></div>
</div>
<div><h3 class="down">大戶持股減少</h3>
<div class="rank-row"><span class="r-name">事欣科</span><span class="r-sub">4916・大戶比率 35.24%（上週 41.92%）・-8,290 張</span><span class="r-val down">-6.68pp</span></div>
</div>
</div></div>
<div class="card"><div class="card-head"><h2>主力券商進出</h2></div>
<div class="two-col"><div><h3 class="up">買超前十</h3><table class="kv-table"><tr><th>券商</th><th>淨買</th><th>買</th><th>賣</th></tr>
<tr><td>花旗環球</td><td>683</td><td>1,234</td><td>551</td></tr><tr><td>摩根士丹利</td><td>446</td><td>987</td><td>541</td></tr></table></div>
<div><h3 class="down">賣超前十</h3><table class="kv-table"><tr><th>券商</th><th>淨賣</th><th>買</th><th>賣</th></tr>
<tr><td>美林</td><td>-512</td><td>120</td><td>632</td></tr></table></div></div></div>
<div class="tiles"><div class="tile"><div class="t-name">加權指數</div><div class="t-price">38,437.38</div><div class="t-chg up">▲170.15 (+0.44%)</div><div class="t-sub">資料日 12/18</div></div>
<div class="tile"><div class="t-name">台指期近月</div><div class="t-price">39,571.00</div><div class="t-chg up">+2.17%</div><div class="t-sub">基差 +1,133.6</div></div>
<div class="tile"><div class="t-name">櫃買指數</div><div class="t-price">300.16</div><div class="t-chg down">▼3.46 (-1.14%)</div></div></div>
<div id="watch-list"><div class="watch-tile"><div class="wt-top"><span class="wt-name">日月光投控</span></div><div class="wt-code">3711</div><div class="wt-price">526.00</div><div class="wt-chg down">▼1.50%</div><div class="wt-meta"><span class="score-badge neutral">54</span><span class="turn-badge">★轉強</span></div></div>
<div class="watch-tile"><div class="wt-top"><span class="wt-name">國泰永續高股息</span></div><div class="wt-code">00878</div><div class="wt-price">27.47</div><div class="wt-chg up">▲0.36%</div><div class="wt-meta"><span class="score-badge bear">24</span></div></div></div>
`;

const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE, args: ['--no-sandbox', '--disable-gpu'] });

for (const width of [360, 390, 430]) {
  const page = await browser.newPage({ viewport: { width, height: 844 }, deviceScaleFactor: 2 });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, route => route.abort('failed'));
  await page.goto(ORIGIN + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(800);
  await page.evaluate((html) => {
    const main = document.getElementById('main');
    const holder = document.createElement('div');
    holder.id = 'overflow-fixture';
    holder.innerHTML = html;
    main.appendChild(holder);
    holder.scrollIntoView();
  }, FIXTURE);
  await page.waitForTimeout(300);
  const m = await page.evaluate(() => {
    const vw = window.innerWidth;
    const de = document.documentElement;
    const bad = [];
    document.querySelectorAll('#overflow-fixture .two-col, #overflow-fixture .rank-row, #overflow-fixture .card, #overflow-fixture .tile, #overflow-fixture .watch-tile, #overflow-fixture .kv-table').forEach(el => {
      const r = el.getBoundingClientRect();
      if (r.right > vw + 0.5 || r.left < -0.5) bad.push(el.className + ' right=' + r.right.toFixed(1));
    });
    // each r-val must be fully inside its rank-row
    const valBad = [];
    document.querySelectorAll('#overflow-fixture .rank-row').forEach(row => {
      const rr = row.getBoundingClientRect();
      const v = row.querySelector('.r-val');
      if (v) { const vr = v.getBoundingClientRect(); if (vr.right > rr.right + 0.5) valBad.push(v.textContent); }
    });
    return { vw, scrollW: de.scrollWidth, bodyScrollW: document.body.scrollWidth, bad: bad.slice(0, 5), valBad };
  });
  check(`width ${width}: document no horizontal overflow`, m.scrollW <= m.vw && m.bodyScrollW <= m.vw, `scrollW=${m.scrollW} body=${m.bodyScrollW} vw=${m.vw}`);
  check(`width ${width}: all two-col/rank elements inside viewport`, m.bad.length === 0, m.bad.join('; '));
  check(`width ${width}: every r-val inside its row`, m.valBad.length === 0, m.valBad.join(','));
  await page.screenshot({ path: `tests/shot-overflow-${width}.png`, fullPage: false });
  await page.close();
}

// Real page: 盤後 tab must not overflow even before/without data.
{
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, route => route.abort('failed'));
  await page.goto(ORIGIN + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  const m = await page.evaluate(() => ({ vw: window.innerWidth, scrollW: document.documentElement.scrollWidth }));
  check('real page 390: no horizontal overflow at boot', m.scrollW <= m.vw, `scrollW=${m.scrollW} vw=${m.vw}`);
  await page.close();
}

await browser.close();
console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILURES');
process.exit(failures === 0 ? 0 : 1);

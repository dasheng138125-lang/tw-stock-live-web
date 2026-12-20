// Browser verification with faithful CORS simulation.
// Sandbox egress requires a proxy that Chrome cannot use directly, so requests
// are forwarded through Node fetch with the REAL upstream response — but a
// response is only fulfilled when it carries Access-Control-Allow-Origin:*
// (or the page origin), exactly like a real browser on GitHub Pages. Responses
// without ACAO are aborted, simulating genuine CORS blocking.
// Run: CHROME_EXE=... node tests/browser-test.mjs   (server on :8765)
import { chromium } from 'playwright-core';
import fs from 'node:fs';

const ORIGIN = 'http://127.0.0.1:8765';
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' });
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (detail ? ' | ' + detail : ''));
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
const corsSeen = new Map();
await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, async (route) => {
  const req = route.request();
  const url = req.url();
  const host = new URL(url).hostname;
  try {
    const headers = {};
    const rh = req.headers();
    for (const k of ['origin', 'accept', 'accept-language', 'user-agent', 'referer']) if (rh[k]) headers[k] = rh[k];
    const resp = await fetch(url, { method: req.method(), headers, redirect: 'follow', signal: AbortSignal.timeout(30000) });
    const acao = resp.headers.get('access-control-allow-origin');
    const allowed = acao === '*' || acao === ORIGIN;
    if (!corsSeen.has(host)) corsSeen.set(host, { acao, allowed, status: resp.status });
    if (!allowed) { await route.abort('failed'); return; }
    const buf = Buffer.from(await resp.arrayBuffer());
    const outHeaders = {};
    resp.headers.forEach((v, k) => { outHeaders[k] = v; });
    await route.fulfill({ status: resp.status, headers: outHeaders, body: buf });
  } catch (e) {
    if (!corsSeen.has(host)) corsSeen.set(host, { error: String(e).slice(0, 80) });
    await route.abort('failed');
  }
});
page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 200)));

await page.goto(ORIGIN + '/index.html', { waitUntil: 'domcontentloaded' });

// Wait for ranking to populate (>= 90 rows) — boot builds pool + quotes + scores.
await page.waitForFunction(() => document.querySelectorAll('#ranking-list .stock-row').length >= 90, null, { timeout: 600000 });
check('ranking populated >=90 rows', true, await page.evaluate(() => document.querySelectorAll('#ranking-list .stock-row').length + ' rows'));

const tilesText = await page.evaluate(() => document.getElementById('index-tiles').innerText);
check('TAIEX tile has real number', /加權指數\s*\n?\s*[\d,]+\.\d{2}/.test(tilesText), tilesText.replace(/\n/g, ' ').slice(0, 120));

const rankingText = await page.evaluate(() => document.getElementById('ranking-list').innerText);
check('2330 in ranking with price', /台積電/.test(rankingText) && /2,\d{3}\.\d{2}/.test(rankingText), rankingText.slice(0, 160).replace(/\n/g, ' '));

// Wait for scores to fill in for most rows.
await page.waitForFunction(() => {
  const badges = [...document.querySelectorAll('#ranking-list .score-badge')];
  return badges.filter(b => /^\d+$/.test(b.textContent.trim())).length >= 60;
}, null, { timeout: 600000 });
check('ranking scores computed >=60', true, await page.evaluate(() => [...document.querySelectorAll('#ranking-list .score-badge')].filter(b => /^\d+$/.test(b.textContent.trim())).length + ' scored'));

const marketText = await page.evaluate(() => document.getElementById('market-score-card').innerText);
check('market score rendered', /大盤多空評分/.test(marketText) && /\b\d{1,3}\b/.test(marketText), marketText.replace(/\n/g, ' ').slice(0, 140));
await page.screenshot({ path: 'tests/shot-home.png' });

// Open 2330 detail from ranking.
await page.evaluate(() => {
  const row = [...document.querySelectorAll('#ranking-list .stock-row')].find(r => r.getAttribute('data-code') === '2330');
  if (row) row.click();
});
await page.waitForFunction(() => {
  const el = document.getElementById('detail-body');
  return el && /老王線型評比/.test(el.innerText) && /風險報酬比/.test(el.innerText);
}, null, { timeout: 300000 });
const detailText = await page.evaluate(() => document.getElementById('view-detail').innerText);
check('2330 detail verdict renders', /站回轉強|強勢|破線|空方|整理|休息|糾結|觀察/.test(detailText), detailText.replace(/\n/g, ' ').slice(0, 200));
// Disclaimer lives inside the collapsed 評比依據 details (簡潔 default);
// expand it like a user would, then read visible text.
await page.click('.verdict-detail summary');
const detailText2 = await page.evaluate(() => document.getElementById('view-detail').innerText);
check('2330 detail has R:R + disclaimer', /風險報酬比/.test(detailText2) && /虛擬建議・非投資建議/.test(detailText2));
check('2330 detail K chart canvas present', await page.evaluate(() => !!document.getElementById('k-canvas')));
await page.screenshot({ path: 'tests/shot-detail-2330.png' });

// 即時判斷 (Saturday → off-hours close judgment).
await page.click('#btn-judge');
await page.waitForFunction(() => {
  const p = document.getElementById('judge-panel');
  return p && /結論/.test(p.innerText);
}, null, { timeout: 180000 });
const judgeText = await page.evaluate(() => document.getElementById('judge-panel').innerText);
check('judge panel Saturday last-close', /非盤中・以 2026\/12\/18 收盤價判斷/.test(judgeText), judgeText.replace(/\n/g, ' ').slice(0, 220));
check('judge panel has stop/target/RR', /止損/.test(judgeText) && /停利/.test(judgeText) && /風險報酬比/.test(judgeText));
await page.screenshot({ path: 'tests/shot-judge.png' });

// 下一檔 navigation.
await page.click('#d-next');
await page.waitForFunction(() => {
  const h = document.querySelector('.dh-name');
  return h && h.textContent.trim() !== '台積電';
}, null, { timeout: 120000 });
check('下一檔 navigation works', true, await page.evaluate(() => document.querySelector('.dh-name').textContent));

// Penguin tab (leave detail first: the tab bar is hidden in detail view).
await page.click('#d-back');
await page.click('[data-view="penguin"]');
await page.waitForFunction(() => /企鵝操盤/.test(document.getElementById('penguin-root').innerText), null, { timeout: 60000 });
const penguinText = await page.evaluate(() => document.getElementById('penguin-root').innerText);
check('penguin fresh account NT$1.5M', /150 萬|1,500,000|150\.00 萬/.test(penguinText), penguinText.replace(/\n/g, ' ').slice(0, 160));
check('penguin open-only scan label', /網頁版企鵝：頁面開啟時才掃描/.test(penguinText));
check('penguin scan grid present', /09:30/.test(penguinText) && /13:00/.test(penguinText));
await page.screenshot({ path: 'tests/shot-penguin.png' });

// Info tab: holder ranking from embedded snapshot.
await page.click('[data-view="info"]');
await page.waitForFunction(() => /事欣科/.test(document.getElementById('holder-rank').innerText), null, { timeout: 180000 });
const holderText = await page.evaluate(() => document.getElementById('holder-rank').innerText);
check('holder ranking 事欣科 -6.68pp', /事欣科/.test(holderText) && /-6\.68/.test(holderText), holderText.replace(/\n/g, ' ').slice(0, 200));
await page.screenshot({ path: 'tests/shot-info.png' });

// Intl tab: US quotes.
await page.click('[data-view="intl"]');
await page.waitForFunction(() => {
  const el = document.getElementById('us-list');
  return el && /英偉達/.test(el.innerText) && /\d+\.\d{2}/.test(el.innerText);
}, null, { timeout: 180000 });
const usText = await page.evaluate(() => document.getElementById('us-list').innerText);
check('US watchlist NVDA price renders', /英偉達/.test(usText), usText.replace(/\n/g, ' ').slice(0, 160));
await page.screenshot({ path: 'tests/shot-intl.png' });

// Picks （每日精選五檔 on penguin page): wait for archive render with 通過門檻 text.
await page.click('[data-view="penguin"]');
await page.waitForFunction(() => /通過門檻/.test(document.getElementById('picks-home').innerText), null, { timeout: 600000 });
const picksText = await page.evaluate(() => document.getElementById('picks-home').innerText);
check('picks computed with gate count', /通過門檻 \d+ 檔/.test(picksText), picksText.replace(/\n/g, ' ').slice(0, 260));
await page.screenshot({ path: 'tests/shot-picks.png' });

// After-hours tab.
await page.click('[data-view="after"]');
await page.waitForFunction(() => /三大法人買賣金額/.test(document.getElementById('after-root').innerText), null, { timeout: 180000 });
const afterText = await page.evaluate(() => document.getElementById('after-root').innerText);
check('after-hours BFI82U amounts render', /外資及陸資/.test(afterText) && /億/.test(afterText), afterText.replace(/\n/g, ' ').slice(0, 200));
await page.screenshot({ path: 'tests/shot-after.png' });

console.log('\n--- CORS hosts seen (fulfilled only when ACAO allows) ---');
for (const [host, v] of corsSeen) console.log(host, JSON.stringify(v));
const failed = results.filter(r => !r.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' browser checks passed');
fs.writeFileSync('tests/browser-results.json', JSON.stringify({ results, cors: [...corsSeen.entries()] }, null, 2));
await browser.close();
process.exit(failed.length ? 1 : 0);

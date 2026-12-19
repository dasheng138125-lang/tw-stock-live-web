// Focused timing test: ranking scores must all resolve (numeric or 資料不足）
// within ~30s of the ranking rows appearing; revisit must be near-instant
// (persistent score cache). CORS-faithful: cross-origin responses are only
// fulfilled when they carry ACAO:* or the page origin, like a real browser.
// Usage: TARGET_URL=http://127.0.0.1:8765/index.html node tests/score-timing-test.mjs
import { chromium } from 'playwright-core';
import fs from 'node:fs';

const TARGET = process.env.TARGET_URL || 'http://127.0.0.1:8765/index.html';
const ORIGIN = new URL(TARGET).origin;
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' });
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (detail ? ' | ' + detail : ''));
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE || '/opt/meta-chromium/chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
let offlineMode = false;
await page.route(/^https?:\/\//, async (route) => {
  const req = route.request();
  const url = req.url();
  if (url.startsWith(ORIGIN)) {
    // Sandbox Chrome cannot reach the internet directly; proxy same-origin
    // through Node fetch as well (SW/shell still exercised via fulfilled bytes).
    try {
      const resp = await fetch(url, { method: req.method(), redirect: 'follow', signal: AbortSignal.timeout(30000) });
      const buf = Buffer.from(await resp.arrayBuffer());
      const outHeaders = {};
      resp.headers.forEach((v, k) => { outHeaders[k] = v; });
      await route.fulfill({ status: resp.status, headers: outHeaders, body: buf });
    } catch (e) { await route.abort('failed'); }
    return;
  }
  if (offlineMode) { await route.abort('failed'); return; }
  try {
    const headers = {};
    const rh = req.headers();
    for (const k of ['origin', 'accept', 'accept-language', 'user-agent', 'referer']) if (rh[k]) headers[k] = rh[k];
    const resp = await fetch(url, { method: req.method(), headers, redirect: 'follow', signal: AbortSignal.timeout(30000) });
    const acao = resp.headers.get('access-control-allow-origin');
    const allowed = acao === '*' || acao === ORIGIN;
    if (!allowed) { await route.abort('failed'); return; }
    const buf = Buffer.from(await resp.arrayBuffer());
    const outHeaders = {};
    resp.headers.forEach((v, k) => { outHeaders[k] = v; });
    await route.fulfill({ status: resp.status, headers: outHeaders, body: buf });
  } catch (e) { await route.abort('failed'); }
});
page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 200)));

async function badgeStats() {
  return page.evaluate(() => {
    const badges = [...document.querySelectorAll('#ranking-list .score-badge')];
    const numeric = badges.filter(b => /^\d+$/.test(b.textContent.trim())).length;
    const na = badges.filter(b => b.textContent.trim() === '資料不足').length;
    const pending = badges.filter(b => b.textContent.trim() === '…').length;
    const status = (document.getElementById('ranking-status') || {}).textContent || '';
    return { total: badges.length, numeric, na, pending, status };
  });
}

async function measure(label, maxWaitMs) {
  const t0 = Date.now();
  await page.waitForFunction(() => document.querySelectorAll('#ranking-list .stock-row').length >= 90, null, { timeout: 300000 });
  const tRows = Date.now();
  let last = null, resolvedAt = null;
  while (Date.now() - tRows < maxWaitMs) {
    last = await badgeStats();
    console.log('[' + label + ' +' + Math.round((Date.now() - tRows) / 1000) + 's] numeric=' + last.numeric + ' na=' + last.na + ' pending=' + last.pending + ' | ' + last.status);
    if (last.total >= 90 && last.pending === 0) { resolvedAt = Date.now(); break; }
    await new Promise(r => setTimeout(r, 2000));
  }
  const secs = resolvedAt ? (resolvedAt - tRows) / 1000 : null;
  return { secs, last, rowsSecs: (tRows - t0) / 1000 };
}

const navT0 = Date.now();
await page.goto(TARGET, { waitUntil: 'domcontentloaded' });
// Market score must appear fast (cache-first paint), well before ranking done.
let marketSecs = null;
for (let i = 0; i < 30; i++) {
  const ok = await page.evaluate(() => {
    const el = document.getElementById('market-score-card');
    return el && /大盤多空評分/.test(el.innerText) && /\b\d{1,3}\b/.test(el.innerText);
  });
  if (ok) { marketSecs = (Date.now() - navT0) / 1000; break; }
  await new Promise(r => setTimeout(r, 500));
}
const first = await measure('cold', 180000);
check('market score visible <=10s from navigation (cold)', marketSecs != null && marketSecs <= 10, 'visible in ' + (marketSecs != null ? marketSecs.toFixed(1) + 's' : 'never'));
const marketText = await page.evaluate(() => document.getElementById('market-score-card').innerText);
const mTotal = await page.evaluate(() => +(document.querySelector('#market-score-card .score-big') || {}).textContent);
const mBase = +(marketText.match(/技術 (\d+) 分/) || [])[1];
const mBreadth = +(marketText.match(/市場廣度 (\d+)%/) || [])[1];
const expectTotal = Math.trunc(0.8 * mBase + 0.2 * mBreadth);
check('market score dataDate 2026/12/18 + technical base present', /2026\/12\/18/.test(marketText) && Number.isFinite(mBase), marketText.replace(/\n/g, ' ').slice(0, 200));
check('market score = APK blend trunc(0.8*base+0.2*breadth), 中性', mTotal === expectTotal && /中性/.test(marketText),
  'total=' + mTotal + ' base=' + mBase + ' breadth=' + mBreadth + '% expect=' + expectTotal);
check('market score shows breadth blend note', /市場廣度/.test(marketText), marketText.replace(/\n/g, ' ').slice(0, 200));
check('cold: all ranking scores resolve <=35s after rows', first.secs != null && first.secs <= 35,
  'resolved in ' + (first.secs != null ? first.secs.toFixed(1) + 's' : 'never') + ' numeric=' + first.last.numeric + ' na=' + first.last.na + ' pending=' + first.last.pending);
// Late completions upgrade 資料不足 -> numeric; allow a grace window.
let grace = first.last;
for (let i = 0; i < 30 && grace.numeric < 90; i++) {
  await new Promise(r => setTimeout(r, 2000));
  grace = await badgeStats();
}
check('cold: most scores numeric (>=90 after late completions)', grace.numeric >= 90, 'numeric=' + grace.numeric + ' na=' + grace.na);
check('cold: progress text shows n/100', /評分 \d+\/100/.test(first.last.status), first.last.status);
await page.screenshot({ path: 'tests/shot-score-timing.png' });

// Detail regression: open 2330, verdict + R:R render.
await page.evaluate(() => {
  const row = [...document.querySelectorAll('#ranking-list .stock-row')].find(r => r.getAttribute('data-code') === '2330');
  if (row) row.click();
});
await page.waitForFunction(() => {
  const el = document.getElementById('detail-body');
  return el && /老王線型評比/.test(el.innerText) && /風險報酬比/.test(el.innerText);
}, null, { timeout: 180000 });
check('2330 detail verdict renders', true);
await page.evaluate(() => document.querySelector('[data-view="home"]').click());

// Removed dead sections: no news card, no 五檔， penguin tab icon-only.
const homeText = await page.evaluate(() => document.body.innerText);
check('no news section in DOM', await page.evaluate(() => !document.getElementById('news-list')));
check('no 五檔 block in detail', !/五檔委買委賣/.test(homeText));
check('penguin tab has no text label', await page.evaluate(() => {
  const b = document.querySelector('.tab-penguin');
  return b && b.getAttribute('aria-label') && !b.querySelector('.tab-label');
}));
check('no 資料源未開放 placeholders anywhere', !/資料源未開放/.test(homeText));
// Holder ranking: Top100+watchlist scope + capital-change exclusion note.
await page.click('[data-view="info"]');
await page.waitForFunction(() => /共比對/.test(document.getElementById('holder-rank').innerText), null, { timeout: 180000 });
const holderText = await page.evaluate(() => document.getElementById('holder-rank').innerText);
check('holder scope = 成交值前100＋自選', /成交值前100＋自選・共比對 \d+ 檔/.test(holderText), holderText.replace(/\n/g, ' ').slice(0, 220));
check('holder excludes distorted 柏承/聯昌 entries', !/柏承/.test(holderText) && !/聯昌/.test(holderText), holderText.replace(/\n/g, ' ').slice(0, 220));
check('calendar present in info tab', await page.evaluate(() => !!document.querySelector('#view-info #calendar-list')));
await page.click('[data-view="home"]');

// Revisit: same context (localStorage retained) -> scores from cache, near-instant.
await page.reload({ waitUntil: 'domcontentloaded' });
const second = await measure('revisit', 120000);
check('revisit: all scores resolve <=15s after rows', second.secs != null && second.secs <= 15,
  'resolved in ' + (second.secs != null ? second.secs.toFixed(1) + 's' : 'never') + ' numeric=' + second.last.numeric + ' na=' + second.last.na);
check('revisit: numeric scores preserved (>=60)', second.last.numeric >= 60, 'numeric=' + second.last.numeric);

// Warm cache + offline: homepage must render from cache <2s.
offlineMode = true;
const offT0 = Date.now();
await page.reload({ waitUntil: 'domcontentloaded' });
let offSecs = null;
for (let i = 0; i < 40; i++) {
  const st = await badgeStats();
  const mOk = await page.evaluate(() => /大盤多空評分/.test(document.getElementById('market-score-card').innerText));
  if (st.total >= 90 && st.pending === 0 && mOk) { offSecs = (Date.now() - offT0) / 1000; break; }
  await new Promise(r => setTimeout(r, 250));
}
check('offline warm cache: homepage renders <2s', offSecs != null && offSecs < 2, 'rendered in ' + (offSecs != null ? offSecs.toFixed(2) + 's' : 'never'));
await page.evaluate(() => {
  const row = [...document.querySelectorAll('#ranking-list .stock-row')].find(r => r.getAttribute('data-code') === '2330');
  if (row) row.click();
});
await page.waitForFunction(() => {
  const el = document.getElementById('detail-body');
  return el && /老王線型評比/.test(el.innerText);
}, null, { timeout: 30000 });
check('offline warm cache: 2330 detail verdict renders', true);
offlineMode = false;

const failed = results.filter(r => !r.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' timing checks passed');
fs.writeFileSync('tests/score-timing-results.json', JSON.stringify({ target: TARGET, first, second, results }, null, 2));
await browser.close();
process.exit(failed.length ? 1 : 0);

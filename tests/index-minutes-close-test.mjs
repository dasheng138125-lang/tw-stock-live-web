// Index/OTC detail 分時 stuck at 12:30 after close (user 2026-12-29):
// index detail had no minutes refresh and tickTimers stopped at
// 13:30, freezing the chart at page-open time. Also MinuteStore.save
// overwrote a day with a shorter fetch, erasing later points.
// Scenario: seed t00 store truncated at 12:30, Cnyes returns full
// session to 13:30 -> note must show 資料至 13:30. Then Cnyes
// returns truncated 12:30 again -> stored full day must survive.
// Run: node tests/index-minutes-close-test.mjs
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
const epochOf = (iso, mins) => { const p = iso.split('-').map(Number); return Date.UTC(p[0], p[1] - 1, p[2], -8, 0) / 1000 + mins * 60; };
const series = (endMin, base) => {
  const t = [], o = [], h = [], l = [], c = [], v = [];
  for (let m = 540; m <= endMin; m++) {
    const px = base + (m - 540) * 0.5;
    t.push(epochOf(today, m)); o.push(px); h.push(px + 1); l.push(px - 1); c.push(px); v.push(1000);
  }
  return { data: { t, o, h, l, c, v } };
};
let chartEnd = 810; // 13:30
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  let p = decodeURIComponent(url.pathname);
  if (p === '/data/live_feed.json') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ version: 1, generatedAt: Math.floor(Date.now() / 1000), date: '2020-01-01', basisDate: '2020-01-01', market: null, pool: [], picks: null, alerts: { date: '2020-01-01', list: [] }, signalsByCode: {}, rrByCode: {}, penguin: { status: 'pending' }, scanStatus: null }));
    return;
  }
  if (p === '/') p = '/index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const ORIGIN = 'http://127.0.0.1:' + server.address().port;
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra); } };
const BUNDLED = process.env.HOME + '/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome';
const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE || (fs.existsSync(BUNDLED) ? BUNDLED : '/opt/meta-chromium/chrome'), args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
await page.route(/^https?:\/\//, async (route) => {
  const u = route.request().url();
  if (u.startsWith(ORIGIN)) { await route.continue(); return; }
  if (u.includes('charting/history')) {
    if (u.includes('TXF')) { // night session ending 05:00 today at 38627
      const t=[],o=[],h=[],l=[],c=[],v=[];
      for (let m=900;m<1440;m+=30){const px=37694+(m-900)*1.7;t.push(epochOf(today,m)-86400);o.push(px);h.push(px+1);l.push(px-1);c.push(px);v.push(100);}
      for (let m=0;m<=300;m+=30){const px=38500+m*0.423;t.push(epochOf(today,m));o.push(px);h.push(px+1);l.push(px-1);c.push(m===300?38627:px);v.push(100);}
      await route.fulfill({contentType:'application/json',body:JSON.stringify({data:{t,o,h,l,c,v}})}); return;
    }
    const base = u.includes('OTC01') ? 290 : 38000;
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(series(chartEnd, base)) });
    return;
  }
  await route.abort();
});
await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.tab-penguin', { timeout: 15000 });
await page.waitForTimeout(2500);
await page.waitForSelector('.tab-penguin', { timeout: 15000 });

// Seed truncated-at-12:30 store for t00 and o00.
await page.evaluate(({ today, epochOfSrc }) => {
  const epochOf = eval(epochOfSrc);
  for (const [code, base] of [['t00', 38000], ['o00', 290]]) {
    const arr = [];
    for (let m = 540; m <= 750; m++) { const px = base + (m - 540) * 0.5; arr.push([epochOf(today, m), px, px + 1, px - 1, px, 1000]); }
    localStorage.setItem('twweb_minutes_v2_' + code, JSON.stringify({ days: { [today]: arr } }));
  }
}, { today, epochOfSrc: epochOf.toString() });

await page.click('#index-tiles .tile[data-open="t00"]');
await page.waitForFunction(() => (document.getElementById('minutes-note') || {}).textContent?.includes('資料至'), null, { timeout: 15000 });
let note = await page.textContent('#minutes-note');
check('t00 detail reaches 13:30', note.includes('資料至 13:30'), note);

// Truncated fetch must not shrink stored full day.
chartEnd = 750;
await page.click('#d-back');
await page.waitForTimeout(500);
await page.click('#index-tiles .tile[data-open="t00"]');
await page.waitForTimeout(2500);
note = await page.textContent('#minutes-note');
check('t00 truncated refetch does not shrink', note.includes('資料至 13:30'), note);

// OTC same path, full fetch.
chartEnd = 810;
await page.click('#d-back');
await page.waitForTimeout(500);
await page.click('#index-tiles .tile[data-open="o00"]');
await page.waitForFunction(() => (document.getElementById('minutes-note') || {}).textContent?.includes('13:30'), null, { timeout: 15000 });
note = await page.textContent('#minutes-note');
check('o00 detail reaches 13:30', note.includes('資料至 13:30'), note);

// LS save failure (quota): stored truncated 12:33, fetch full -> merged render 13:30
chartEnd = 810;
await page.evaluate(({today, epochOfSrc}) => {
  const epochOf = eval(epochOfSrc); const arr=[];
  for (let m=540;m<=753;m++){const px=38000+(m-540)*0.5;arr.push([epochOf(today,m),px,px+1,px-1,px,1000]);}
  localStorage.setItem('twweb_minutes_v2_t00', JSON.stringify({days:{[today]:arr}}));
  const orig = Storage.prototype.setItem;
  Storage.prototype.setItem = function(k,v){ if (String(k).includes('minutes_v2')) throw new Error('quota'); return orig.call(this,k,v); };
}, {today, epochOfSrc: epochOf.toString()});
await page.click('#d-back'); await page.waitForTimeout(500);
await page.click('#index-tiles .tile[data-open="t00"]');
await page.waitForFunction(() => (document.getElementById('minutes-note')||{}).textContent?.includes('13:30'), null, {timeout:15000}).catch(()=>{});
note = await page.textContent('#minutes-note');
check('t00 LS-save-failure still renders fetched 13:30', note.includes('資料至 13:30'), note);

// Night tile: old cached 37694 must heal from TXF minutes to 38627
await page.evaluate(() => {
  localStorage.setItem('twweb_txf_sessions_v1', JSON.stringify({night:{date:'2020-01-01',price:37694,change:-289,changePct:-0.76}}));
});
await page.click('#d-back'); await page.waitForTimeout(4000);
const tiles = await page.textContent('#index-tiles');
check('night tile heals to 38,627', tiles.includes('38,627'), tiles.slice(0,300));

await browser.close();
server.close();
console.log(pass + '/' + (pass + fail) + ' PASS');
process.exit(fail ? 1 : 0);

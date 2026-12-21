// Notification lists show newest 10 + 更多 (user 2026-12-21): 盤中訊號通知
// and 卡位提醒 truncate to 10 rows, 更多（還有 N 則・未讀 M）expands,
// 收起 collapses; hidden unacked still count in badge/title; ack on a
// hidden row after expand decrements; ≤10 shows no button.
// Run: node tests/notif-more-test.mjs
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  let p = decodeURIComponent(url.pathname);
  // Minimal empty feed at the server layer (page.route cannot
  // intercept service-worker fetches): the real live_feed.json
  // carries today's actual signals/alerts, which since v1.1.32's
  // early parallel feed fetch merge into the ack counts these
  // fixtures assert on.
  if (p === '/data/live_feed.json') {
    const now = Math.floor(Date.now() / 1000);
    const iso = '2020-01-01'; // stale-dated: feedFresh() false, applyFeed no-ops, seeded fixtures stay canonical
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      version: 1, generatedAt: now, generatedAtHm: '00:00', date: iso, basisDate: iso,
      market: null, pool: [], picks: null, picksArchive: [],
      alerts: { date: iso, list: [] }, signalsByCode: {}, rrByCode: {},
      penguin: { status: 'pending', startDate: '2026-12-22' }, scanStatus: null
    }));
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
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await ctx.newPage();
await page.route(/^https?:\/\//, async (route) => {
  if (route.request().url().startsWith(ORIGIN)) { await route.continue(); return; }
  await route.abort();
});
await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.tab-penguin', { timeout: 15000 });
await page.waitForFunction(() => typeof window.__unackedNotifCount === 'function', null, { timeout: 15000 });

// Seed 14 signal alerts + 12 卡位 alerts, all unacked, then reload.
await page.evaluate(() => {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
  const sig = [];
  for (let i = 0; i < 14; i++) {
    const hh = String(9 + Math.floor(i / 12)).padStart(2, '0');
    const mm = String(5 + (i % 12) * 5).padStart(2, '0');
    sig.push({ code: '2301', name: '光寶科', side: 'BUY', type: 'vwap', desc: '站上均價線 #' + (i + 1), time: hh + ':' + mm, seen: false });
  }
  localStorage.setItem('twweb_signal_alerts', JSON.stringify({ date: today, list: sig }));
  const al = [];
  for (let i = 0; i < 12; i++) {
    const mins = 9 * 60 + 15 + i * 5;
    const tt = String(Math.floor(mins / 60)).padStart(2, '0') + ':' + String(mins % 60).padStart(2, '0');
    al.push({ code: '2330', name: '台積電', ex: 'tse', dateIso: today, pattern: '站回轉強（卡位）', timeHhMm: tt, priceSeen: 2150, changePct: 1.1, score: 60, stopPrice: 2040, targetPrice: 2400, riskRewardRatio: 2.3, industry: '半導體業' });
  }
  localStorage.setItem('twweb_alerts', JSON.stringify({ date: today, list: al }));
  localStorage.removeItem('twweb_notif_acks');
});
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => document.title === '（26）達達即時看盤', null, { timeout: 15000 }).catch(() => {});
check('title （26）counts hidden unacked too', (await page.title()) === '（26）達達即時看盤', await page.title());

await page.click('.tab-penguin');
await page.waitForSelector('#signal-alerts-box [data-notif-more="sig"]', { timeout: 10000 });
check('signal shows 10 rows', await page.evaluate(() =>
  document.querySelectorAll('#signal-alerts-box [data-sig-code]').length) === 10);
check('signal 更多 label with hidden unread', await page.evaluate(() =>
  document.querySelector('#signal-alerts-box [data-notif-more="sig"]').textContent) === '更多（還有 4 則・未讀 4）');
check('newest signal first', await page.evaluate(() =>
  document.querySelector('#signal-alerts-box [data-sig-code] .t-reason').textContent.includes('#14')));
check('卡位 shows 10 rows (penguin)', await page.evaluate(() =>
  document.querySelectorAll('#alerts-box [data-alert-code]').length) === 10);
check('卡位 更多 label with hidden unread', await page.evaluate(() =>
  document.querySelector('#alerts-box [data-notif-more="alert"]').textContent) === '更多（還有 2 則・未讀 2）');
check('卡位 newest first (10:10)', await page.evaluate(() =>
  document.querySelector('#alerts-box [data-alert-code] .muted').textContent) === '10:10');
check('home 卡位 card also truncated to 10', await page.evaluate(() =>
  document.querySelectorAll('#home-alerts [data-alert-code]').length) === 10);

// Expand signal → 14 rows, button becomes 收起.
await page.click('#signal-alerts-box [data-notif-more="sig"]');
await page.waitForFunction(() => document.querySelectorAll('#signal-alerts-box [data-sig-code]').length === 14, null, { timeout: 5000 }).catch(() => {});
check('expanded signal shows 14', await page.evaluate(() =>
  document.querySelectorAll('#signal-alerts-box [data-sig-code]').length) === 14);
check('button becomes 收起', await page.evaluate(() =>
  document.querySelector('#signal-alerts-box [data-notif-more="sig"]').textContent.startsWith('收起')));

// Ack a previously-hidden row (the oldest, #1, last in expanded list) → （25）.
await page.evaluate(() => {
  const rows = document.querySelectorAll('#signal-alerts-box [data-sig-code]');
  rows[rows.length - 1].querySelector('[data-ack-btn]').click();
});
await page.waitForFunction(() => document.title === '（25）達達即時看盤', null, { timeout: 5000 }).catch(() => {});
check('ack hidden row decrements title to （25）', (await page.title()) === '（25）達達即時看盤', await page.title());
check('still expanded after ack re-render', await page.evaluate(() =>
  document.querySelectorAll('#signal-alerts-box [data-sig-code]').length) === 14);

// Collapse → 10 rows again; hidden unread now 3.
await page.click('#signal-alerts-box [data-notif-more="sig"]');
await page.waitForFunction(() => document.querySelectorAll('#signal-alerts-box [data-sig-code]').length === 10, null, { timeout: 5000 }).catch(() => {});
check('collapsed back to 10', await page.evaluate(() =>
  document.querySelectorAll('#signal-alerts-box [data-sig-code]').length) === 10);
check('更多 label hidden unread drops to 3', await page.evaluate(() =>
  document.querySelector('#signal-alerts-box [data-notif-more="sig"]').textContent) === '更多（還有 4 則・未讀 3）');

// Expand 卡位 from home card button → both 卡位 lists show 12.
await page.evaluate(() => document.querySelector('#home-alerts [data-notif-more="alert"]').click());
await page.waitForFunction(() => document.querySelectorAll('#alerts-box [data-alert-code]').length === 12, null, { timeout: 5000 }).catch(() => {});
check('卡位 expanded to 12', await page.evaluate(() =>
  document.querySelectorAll('#alerts-box [data-alert-code]').length) === 12);

// ≤10 → no button.
await page.evaluate(() => {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
  const st = JSON.parse(localStorage.getItem('twweb_signal_alerts'));
  st.list = st.list.slice(0, 8);
  localStorage.setItem('twweb_signal_alerts', JSON.stringify(st));
  const al = JSON.parse(localStorage.getItem('twweb_alerts'));
  al.list = al.list.slice(0, 10);
  localStorage.setItem('twweb_alerts', JSON.stringify(al));
});
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => typeof window.__unackedNotifCount === 'function', null, { timeout: 15000 });
await page.click('.tab-penguin');
await page.waitForSelector('#signal-alerts-box [data-sig-code]', { timeout: 10000 });
check('8 signals: no 更多 button', await page.evaluate(() =>
  !document.querySelector('#signal-alerts-box [data-notif-more]')));
check('10 卡位： no 更多 button', await page.evaluate(() =>
  !document.querySelector('#alerts-box [data-notif-more]')));
check('all 8 signals shown', await page.evaluate(() =>
  document.querySelectorAll('#signal-alerts-box [data-sig-code]').length) === 8);

// Version wiring.
const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
check('sw v30', sw.includes('twstock-web-v42') && sw.includes('?v=42'));
check('about v1.1.21 + 更多 note', app.includes('網頁版 v1.1.33') && app.includes('只顯示最新 10 則'));

await browser.close();
server.close();
console.log(`\nnotif-more: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

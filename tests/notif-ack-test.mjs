// Per-notification 「我知道了」 acknowledgment (user 2026-12-21): each
// reminder acks individually; badge + tab-title （N） count unacked only;
// opening the penguin page no longer bulk-clears; 全部知道了 acks all;
// ack state persists across reload; new notifications increment from current.
// Run: node tests/notif-ack-test.mjs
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

// Seed 2 signal alerts + 1 卡位 alert, then reload so boot loads them.
await page.evaluate(() => {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
  localStorage.setItem('twweb_signal_alerts', JSON.stringify({ date: today, list: [
    { code: '2301', name: '光寶科', side: 'BUY', type: 'vwap', desc: '站上均價線', time: '09:20', seen: false },
    { code: '3008', name: '大立光', side: 'SELL', type: 'vwap_loss', desc: '跌破均價線', time: '09:25', seen: false },
  ] }));
  localStorage.setItem('twweb_alerts', JSON.stringify({ date: today, list: [
    { code: '2412', name: '中華電', ex: 'tse', dateIso: today, pattern: '站回轉強（卡位）', timeHhMm: '09:15', priceSeen: 173, changePct: 0.3, score: 60, stopPrice: 168, targetPrice: 185, riskRewardRatio: 2.4 },
  ] }));
  localStorage.removeItem('twweb_notif_acks');
});
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => document.title === '（3）達達即時看盤', null, { timeout: 15000 }).catch(() => {});
check('title （3）with 3 unacked', (await page.title()) === '（3）達達即時看盤', await page.title());
check('badge 3', await page.evaluate(() => { const b = document.querySelector('.tab-penguin .tab-badge'); return b && b.textContent; }) === '3');

// Opening penguin page must NOT bulk-clear anymore.
await page.click('.tab-penguin');
await page.waitForSelector('#signal-alerts-box [data-ack-btn]', { timeout: 10000 });
check('title still （3）after penguin view (no bulk clear)', (await page.title()) === '（3）達達即時看盤', await page.title());
check('3 ack buttons in penguin lists', await page.evaluate(() =>
  document.querySelectorAll('#signal-alerts-box [data-ack-btn], #alerts-box [data-ack-btn]').length) === 3);
check('unread rows styled', await page.evaluate(() =>
  document.querySelectorAll('#signal-alerts-box .notif-unread, #alerts-box .notif-unread').length) === 3);
check('全部知道了 visible', await page.evaluate(() => {
  const b = document.querySelector('#view-penguin .ack-all-btn, .ack-all-btn');
  return !!b && b.style.display !== 'none';
}));

// Ack one signal via its 我知道了 button → （2）, row dimmed + 已確認.
await page.click('#signal-alerts-box [data-ack-btn]');
await page.waitForFunction(() => document.title === '（2）達達即時看盤', null, { timeout: 5000 }).catch(() => {});
check('title （2）after ack one', (await page.title()) === '（2）達達即時看盤', await page.title());
check('acked row dimmed with 已確認', await page.evaluate(() => {
  const r = document.querySelector('#signal-alerts-box .notif-acked');
  return !!r && r.textContent.includes('已確認');
}));
check('2 ack buttons remain', await page.evaluate(() =>
  document.querySelectorAll('#signal-alerts-box [data-ack-btn], #alerts-box [data-ack-btn]').length) === 2);

// Tapping a notification row (opens detail) also acks it → （1）.
await page.click('#alerts-box [data-alert-code] .t-reason');
await page.waitForFunction(() => document.title === '（1）達達即時看盤', null, { timeout: 5000 }).catch(() => {});
check('title （1）after row tap ack', (await page.title()) === '（1）達達即時看盤', await page.title());
await page.click('#d-back');
await page.waitForSelector('.tab-penguin', { state: 'visible', timeout: 10000 }).catch(() => {});
await page.click('.tab-penguin');
await page.waitForSelector('#signal-alerts-box [data-ack-btn]', { timeout: 10000 }).catch(() => {});

// 全部知道了 → plain title, no badge, no ack buttons.
await page.click('#view-penguin .ack-all-btn');
await page.waitForFunction(() => document.title === '達達即時看盤', null, { timeout: 5000 }).catch(() => {});
check('title plain after 全部知道了', (await page.title()) === '達達即時看盤', await page.title());
check('badge gone after ack-all', await page.evaluate(() => !document.querySelector('.tab-penguin .tab-badge')));
check('no ack buttons after ack-all', await page.evaluate(() =>
  document.querySelectorAll('#signal-alerts-box [data-ack-btn], #alerts-box [data-ack-btn]').length) === 0);
check('all rows acked style', await page.evaluate(() =>
  document.querySelectorAll('#signal-alerts-box .notif-acked, #alerts-box .notif-acked').length) === 3);

// Reload persists ack state.
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => typeof window.__unackedNotifCount === 'function', null, { timeout: 15000 });
check('title plain after reload (acks persisted)', (await page.title()) === '達達即時看盤', await page.title());
check('unacked count 0 after reload', await page.evaluate(() => window.__unackedNotifCount()) === 0);

// New notification after ack increments from current → （1）.
await page.evaluate(() => {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
  const st = JSON.parse(localStorage.getItem('twweb_signal_alerts'));
  st.list.push({ code: '2618', name: '長榮航', side: 'BUY', type: 'range_break', desc: '開盤區間突破', time: '09:40', seen: false });
  localStorage.setItem('twweb_signal_alerts', JSON.stringify(st));
  window.__titleBadgeRefresh();
});
check('title （1）after new notification', (await page.title()) === '（1）達達即時看盤', await page.title());
await page.click('.tab-penguin');
await page.waitForSelector('#signal-alerts-box [data-ack-btn]', { timeout: 10000 }).catch(() => {});
check('new row shows ack button', await page.evaluate(() =>
  document.querySelectorAll('#signal-alerts-box [data-ack-btn]').length) === 1);
check('old rows stay acked', await page.evaluate(() =>
  document.querySelectorAll('#signal-alerts-box .notif-acked').length) === 2);

await browser.close();
server.close();
console.log(`\nnotif-ack: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

// Browser-tab title unread prefix (user 2026-12-21): （N）達達即時看盤 when
// unread reminders exist; mirrors the penguin tab badge (same unseen source:
// signal_alerts unseen + today's 卡位 alerts; clears at the same moment).
// Serves the local site; external APIs aborted (title logic needs no network).
// Run: node tests/title-badge-test.mjs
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
await page.waitForFunction(() => typeof window.__titleBadgeRefresh === 'function', null, { timeout: 15000 });
// SW first-install controllerchange auto-reloads once; let it settle.
await page.waitForTimeout(2500);
await page.waitForSelector('.tab-penguin', { timeout: 15000 });
await page.waitForFunction(() => typeof window.__titleBadgeRefresh === 'function', null, { timeout: 15000 });

const title = () => page.title();
const badgeText = () => page.evaluate(() => { const b = document.querySelector('.tab-penguin .tab-badge'); return b ? b.textContent : null; });
const faviconHref = () => page.evaluate(() => document.querySelector('link[rel="icon"]').getAttribute('href'));
const seed = (sigUnseen, alertCount) => page.evaluate(([su, ac]) => {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
  const sig = { date: today, list: [] };
  for (let i = 0; i < su; i++) sig.list.push({ code: '230' + i, name: '測試', side: 'BUY', type: 'vwap', desc: '測試訊號', time: '09:20', seen: false });
  localStorage.setItem('twweb_signal_alerts', JSON.stringify(sig));
  const al = { date: today, list: [] };
  for (let i = 0; i < ac; i++) al.list.push({ code: '231' + i, name: '測試', kind: '卡位', time: '09:15' });
  localStorage.setItem('twweb_alerts', JSON.stringify(al));
}, [sigUnseen, alertCount]);

// 1. No unread → plain title, no badge, original favicon.
check('plain title at start', (await title()) === '達達即時看盤', await title());
check('no badge at start', (await badgeText()) === null);
check('original favicon at start', (await faviconHref()) === 'assets/icon-192.png', await faviconHref());

// 2. Two unread signal alerts arrive → （2） prefix + badge + favicon badge.
await seed(2, 0);
await page.evaluate(() => window.__titleBadgeRefresh());
check('title （2）after 2 unread', (await title()) === '（2）達達即時看盤', await title());
check('badge 2', (await badgeText()) === '2', await badgeText());
await page.waitForFunction(() => document.querySelector('link[rel="icon"]').getAttribute('href').startsWith('data:image/png'), null, { timeout: 5000 }).catch(() => {});
check('favicon badged (data URL)', (await faviconHref()).startsWith('data:image/png'), (await faviconHref()).slice(0, 40));

// 3. Per-item ack (2026-12-21): opening penguin page no longer bulk-clears;
// acking each item via 「我知道了」/全部知道了 clears title+badge+favicon.
await page.click('.tab-penguin');
await page.waitForSelector('#signal-alerts-box [data-ack-btn]', { timeout: 10000 }).catch(() => {});
check('title still （2）after penguin view (no bulk clear)', (await title()) === '（2）達達即時看盤', await title());
await page.evaluate(() => window.__ackAllNotifs());
await page.waitForFunction(() => document.title === '達達即時看盤', null, { timeout: 10000 }).catch(() => {});
check('title plain after ack-all', (await title()) === '達達即時看盤', await title());
check('badge cleared after ack-all', (await badgeText()) === null);
check('favicon restored', (await faviconHref()) === 'assets/icon-192.png', await faviconHref());

// 4. 卡位 alert counts too: 1 signal + 1 卡位 → （2）; acking the signal only → （1）.
await page.click('[data-view="home"]');
await page.evaluate(() => localStorage.removeItem('twweb_notif_acks'));
await seed(1, 1);
await page.evaluate(() => window.__titleBadgeRefresh());
check('title （2）signal+卡位', (await title()) === '（2）達達即時看盤', await title());
await page.click('.tab-penguin');
await page.waitForSelector('#signal-alerts-box [data-ack-btn]', { timeout: 10000 }).catch(() => {});
await page.click('#signal-alerts-box [data-ack-btn]');
await page.waitForFunction(() => document.title === '（1）達達即時看盤', null, { timeout: 10000 }).catch(() => {});
check('title （1）after ack signal only （卡位 remains)', (await title()) === '（1）達達即時看盤', await title());
check('badge 1', (await badgeText()) === '1', await badgeText());

// 5. Reload with stored unacked → prefix present on load.
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => document.title === '（1）達達即時看盤', null, { timeout: 15000 }).catch(() => {});
check('title （1）after reload (stored unacked)', (await title()) === '（1）達達即時看盤', await title());

// 6. Cap: 12 unread → title shows full count, badge caps at 9+.
await page.evaluate(() => {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
  const sig = { date: today, list: [] };
  for (let i = 0; i < 12; i++) sig.list.push({ code: '23' + (10 + i), name: '測試', side: 'BUY', type: 'vwap', desc: 'x', time: '09:20', seen: false });
  localStorage.setItem('twweb_signal_alerts', JSON.stringify(sig));
  localStorage.removeItem('twweb_alerts');
  localStorage.removeItem('twweb_notif_acks');
  window.__titleBadgeRefresh();
});
check('title （12）full count', (await title()) === '（12）達達即時看盤', await title());
check('badge 9+ cap', (await badgeText()) === '9+', await badgeText());

await browser.close();
server.close();
console.log(`\ntitle-badge: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

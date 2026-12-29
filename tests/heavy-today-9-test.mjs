// 加重提醒今日限定+最新9則+跨日清空 (user 2026-12-29 screenshot 46則，
// 「顯示的通知只有最新九則，每天早上要清空，很多都是昨天的」):
//  - heavy list/bell show TODAY only; yesterday records seeded in the
//    local list are purged and never render;
//  - collapsed list = newest 9 rows, 更多（還有 N 則）expands today's rest;
//  - a prev-day feed (frozen after 09:00) contributes nothing and does
//    not merge yesterday's signals into today's stored list.
// Run: node tests/heavy-today-9-test.mjs
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
const yday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
const epochOf = (iso, hhmm) => { const p = iso.split('-').map(Number); const t = hhmm.split(':').map(Number); return Date.UTC(p[0], p[1] - 1, p[2], t[0] - 8, t[1]) / 1000; };
const heavyRec = (iso, i, hhmm) => ({
  code: '23' + String(10 + i), name: '測試' + iso.slice(8) + '-' + i, side: 'BUY',
  type: '攻擊量突破整理', time: hhmm, price: 100 + i, epochSec: epochOf(iso, hhmm),
  id: 'sig|' + iso + '|23' + String(10 + i) + '|BUY|攻擊量突破整理|' + hhmm,
  attackBreakout: true, attackNearHigh: false, attackVolRatio: 3.0, attackStreak: false,
  gapLong: true, heavyVolRatio: 1.2, industry: '半導體業', tech: true, seen: false,
  reason: '攻擊量突破整理高點，量比 3.0×', desc: '攻擊量突破整理',
});
let feedMode = 'stale'; // 'stale' | 'prevday'
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  let p = decodeURIComponent(url.pathname);
  if (p === '/data/live_feed.json') {
    const now = Math.floor(Date.now() / 1000);
    const iso = feedMode === 'prevday' ? yday : '2020-01-01';
    const signalsByCode = {};
    if (feedMode === 'prevday') {
      for (let i = 0; i < 6; i++) {
        const r = heavyRec(yday, i, '10:0' + i);
        signalsByCode[r.code] = { industry: '半導體業', signals: [r] };
      }
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      version: 1, generatedAt: now, generatedAtHm: '11:00', date: iso, basisDate: iso,
      market: null, pool: [], picks: null, picksArchive: [],
      alerts: { date: iso, list: [] }, signalsByCode, rrByCode: {},
      penguin: { status: 'pending', startDate: '2026-12-22' }, scanStatus: null,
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
await page.waitForTimeout(2500); // SW first-install reload settles
await page.waitForSelector('.tab-penguin', { timeout: 15000 });

// Seed: 12 today heavy + 5 yesterday heavy contaminated into today's list.
await page.evaluate(({ today, yday, epochOfSrc, heavyRecSrc }) => {
  const epochOf = eval(epochOfSrc); const heavyRec = eval(heavyRecSrc);
  const list = [];
  for (let i = 0; i < 5; i++) list.push(heavyRec(yday, 50 + i, '13:0' + i));
  for (let i = 0; i < 12; i++) list.push(heavyRec(today, i, '09:' + String(24 + i * 3).padStart(2, '0')));
  localStorage.setItem('twweb_signal_alerts', JSON.stringify({ date: today, list }));
  localStorage.removeItem('twweb_notif_acks');
}, { today, yday, epochOfSrc: epochOf.toString(), heavyRecSrc: heavyRec.toString() });
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => typeof window.__unackedNotifCount === 'function', null, { timeout: 15000 });
await page.waitForTimeout(1500);

check('bell counts today only (12, not 17)', await page.evaluate(() =>
  document.querySelector('#heavy-bell b') && document.querySelector('#heavy-bell b').textContent) === '12',
  await page.evaluate(() => document.querySelector('#heavy-bell').textContent));
await page.click('.tab-penguin');
await page.waitForSelector('#heavy-alerts-box [data-heavy-code]', { timeout: 10000 });
check('collapsed shows newest 9 rows', await page.evaluate(() =>
  document.querySelectorAll('#heavy-alerts-box [data-heavy-code]').length) === 9);
check('no yesterday row rendered', await page.evaluate((y) =>
  ![...document.querySelectorAll('#heavy-alerts-box .heavy-row')].some(el => el.textContent.includes('測試' + y.slice(8) + '-')), yday));
check('collapsed newest on top, older below (09:57 first, 09:33 last, descending)', await page.evaluate(() => {
  const times = [...document.querySelectorAll('#heavy-alerts-box .heavy-row .muted')].map(el => el.textContent.trim());
  return times.length === 9 && times[0] === '09:57' && times[8] === '09:33' &&
    times.every((t, i) => i === 0 || times[i - 1] > t);
}), await page.evaluate(() => [...document.querySelectorAll('#heavy-alerts-box .heavy-row .muted')].map(el => el.textContent.trim()).join(',')));
check('更多 label = 還有 3 則', await page.evaluate(() =>
  document.querySelector('#heavy-more-btn').textContent) === '更多（還有 3 則）',
  await page.evaluate(() => document.querySelector('#heavy-more-btn').textContent));
check('yesterday purged from stored list', await page.evaluate((y) => {
  const st = JSON.parse(localStorage.getItem('twweb_signal_alerts'));
  return st.list.length === 12 && st.list.every(a => !a.id.includes(y));
}, yday));
await page.click('#heavy-more-btn');
await page.waitForFunction(() => document.querySelectorAll('#heavy-alerts-box [data-heavy-code]').length === 12, null, { timeout: 5000 }).catch(() => {});
check('expanded shows all 12 today', await page.evaluate(() =>
  document.querySelectorAll('#heavy-alerts-box [data-heavy-code]').length) === 12);
check('expanded also newest-first (09:57 first, 09:24 last)', await page.evaluate(() => {
  const times = [...document.querySelectorAll('#heavy-alerts-box .heavy-row .muted')].map(el => el.textContent.trim());
  return times.length === 12 && times[0] === '09:57' && times[11] === '09:24' &&
    times.every((t, i) => i === 0 || times[i - 1] > t);
}));
check('收起 label mentions 最新 9 則', await page.evaluate(() =>
  document.querySelector('#heavy-more-btn').textContent.includes('最新 9 則')));

// 全部知道了 must ack heavy rows (feed-sourced ids included).
await page.click('#heavy-alerts-card .ack-all-btn');
await page.waitForTimeout(800);
check('全部知道了 acks all heavy rows', await page.evaluate(() =>
  document.querySelectorAll('#heavy-alerts-box .unread-dot').length === 0 &&
  ![...document.querySelectorAll('#heavy-alerts-box .heavy-row')].some(el => el.classList.contains('notif-unread'))),
  await page.evaluate(() => document.querySelector('#heavy-alerts-box').textContent.slice(0,200)));
check('bell unacked badge cleared after 全部知道了', await page.evaluate(() =>
  !document.querySelector('#heavy-bell .hb-badge')));

// Prev-day frozen feed: contributes nothing, merges nothing.
feedMode = 'prevday';
await page.evaluate(() => { localStorage.removeItem('twweb_signal_alerts'); localStorage.removeItem('twweb_notif_acks'); });
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => typeof window.__unackedNotifCount === 'function', null, { timeout: 15000 });
await page.waitForTimeout(2500);
check('prev-day feed: bell hidden (morning cleared)', await page.evaluate(() =>
  document.querySelector('#heavy-bell').classList.contains('hidden')));
check('prev-day feed: nothing merged into stored list', await page.evaluate((y) => {
  const raw = localStorage.getItem('twweb_signal_alerts');
  if (!raw) return true;
  const st = JSON.parse(raw);
  return !(st.list || []).some(a => (a.id || '').includes(y));
}, yday));

// Version wiring.
const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const idx = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
check('version v1.1.196 / SW v206 / app v170 synced', app.includes('網頁版 v1.1.196') &&
  sw.includes('twstock-web-v206') && sw.includes('./js/app.js?v=170') && idx.includes('js/app.js?v=170') &&
  sw.includes('./js/data.js?v=78') && idx.includes('js/data.js?v=78'));

await browser.close();
server.close();
console.log(`\nheavy-today-9: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

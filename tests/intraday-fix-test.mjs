// Intraday chart fix verification: fresh profile, faithful CORS proxy.
// Checks: index tiles correct, home 即時 canvas non-blank + markers,
// 華碩 2357 detail minutes line + 3 markers + signal list.
import { chromium } from 'playwright-core';
const TARGET = process.env.TARGET || 'http://127.0.0.1:8765/';
const ORIGIN = new URL(TARGET).origin;
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra); } };

const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE || '/opt/meta-chromium/chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }); // fresh profile: empty LS/IDB
const page = await ctx.newPage();
await page.route(/^https?:\/\//, async (route) => {
  const req = route.request();
  const url = req.url();
  const same = url.startsWith(ORIGIN);
  try {
    const headers = {};
    const rh = req.headers();
    for (const k of ['origin', 'accept', 'accept-language', 'user-agent', 'referer']) if (rh[k]) headers[k] = rh[k];
    const resp = await fetch(url, { method: req.method(), headers, redirect: 'follow', signal: AbortSignal.timeout(30000) });
    if (!same) {
      const acao = resp.headers.get('access-control-allow-origin');
      if (!(acao === '*' || acao === ORIGIN)) { await route.abort('failed'); return; }
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    const outHeaders = {};
    resp.headers.forEach((v, k) => { if (k !== 'content-encoding' && k !== 'content-length') outHeaders[k] = v; });
    await route.fulfill({ status: resp.status, headers: outHeaders, body: buf });
  } catch (e) { await route.abort('failed'); }
});
page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 200)));

const canvasStats = (sel) => page.evaluate((s) => {
  const c = document.querySelector(s);
  if (!c) return { ok: false, why: 'no canvas' };
  const chips = c._markerChips ? c._markerChips.length : 0;
  try {
    const g = c.getContext('2d');
    const img = g.getImageData(0, 0, c.width, c.height).data;
    let colored = 0, total = 0;
    for (let i = 0; i < img.length; i += 16) {
      total++;
      const r = img[i], gg = img[i + 1], b = img[i + 2], a = img[i + 3];
      if (a > 0 && (Math.abs(r - gg) > 25 || Math.abs(gg - b) > 25)) colored++;
    }
    return { ok: true, w: c.width, h: c.height, colored, total, chips };
  } catch (e) { return { ok: false, why: String(e).slice(0, 80), chips }; }
}, sel);

await page.goto(TARGET, { waitUntil: 'domcontentloaded' });
// wait ranking rows
let rows = 0;
for (let i = 0; i < 24; i++) {
  await page.waitForTimeout(5000);
  rows = await page.evaluate(() => document.querySelectorAll('#ranking-list .stock-row').length);
  if (rows >= 90) break;
}
console.log('ranking rows:', rows);
const tiles = await page.evaluate(() => document.body.innerText.slice(0, 4000));
check('TAIEX tile 38,437.38', tiles.includes('38,437.38'), tiles.slice(0, 300).replace(/\n/g, ' '));

// home 即時 chart
await page.evaluate(() => { const b = document.querySelector('[data-home-period="min"], [data-period="min"]'); if (b) b.click(); });
await page.waitForTimeout(1500);
const clickedMin = await page.evaluate(() => {
  const btns = [...document.querySelectorAll('button')].filter(b => b.textContent.trim() === '即時');
  if (btns.length) { btns[0].click(); return true; }
  return false;
});
console.log('clicked 即時:', clickedMin);
let homeStatus = '', homeStats = null;
for (let i = 0; i < 12; i++) {
  await page.waitForTimeout(4000);
  homeStatus = await page.evaluate(() => (document.getElementById('home-chart-status') || {}).textContent || '');
  homeStats = await canvasStats('#home-minutes-canvas');
  if (homeStats && homeStats.colored > 200) break;
}
console.log('home status:', homeStatus, JSON.stringify(homeStats));
check('home 即時 status 12/18', homeStatus.includes('12/18'), homeStatus);
check('home 即時 canvas non-blank', !!(homeStats && homeStats.colored > 200), JSON.stringify(homeStats));
check('home 即時 markers drawn', !!(homeStats && homeStats.chips >= 1), JSON.stringify(homeStats));
await page.screenshot({ path: 'tests/shot-intraday-home.png' });

// 華碩 2357 detail
const opened = await page.evaluate(() => {
  const row = document.querySelector('#ranking-list .stock-row[data-code="2357"], .stock-row[data-code="2357"]');
  if (row) { row.click(); return 'row'; }
  return '';
});
console.log('open 2357 via:', opened);
if (!opened) {
  // fallback: watchlist tab may contain it after add via search UI is complex; use ranking scroll
  await page.evaluate(() => window.scrollTo(0, 0));
}
let note = '', list = '', dStats = null;
for (let i = 0; i < 15; i++) {
  await page.waitForTimeout(4000);
  note = await page.evaluate(() => (document.getElementById('minutes-note') || {}).textContent || '');
  list = await page.evaluate(() => (document.getElementById('sig-list') || {}).innerText || '');
  dStats = await canvasStats('#minutes-canvas');
  if (dStats && dStats.chips >= 3) break;
}
console.log('detail note:', note);
console.log('sig list:', list.replace(/\n/g, ' | '));
console.log('detail canvas:', JSON.stringify(dStats));
check('2357 minutes note 12/18', note.includes('12/18'), note);
check('2357 canvas non-blank', !!(dStats && dStats.colored > 200), JSON.stringify(dStats));
check('2357 markers = 3', !!(dStats && dStats.chips === 3), JSON.stringify(dStats));
check('2357 list 09:25 賣', list.includes('09:25') && list.includes('賣點'), list.slice(0, 200));
check('2357 list 09:50 買', list.includes('09:50') && list.includes('買點'), list.slice(0, 200));
check('2357 list 12:45 賣', list.includes('12:45'), list.slice(0, 200));
check('2357 list no undefined', !list.includes('undefined'), list.slice(0, 200));
await page.screenshot({ path: 'tests/shot-intraday-2357.png' });

// warm reload: stored minutes render instantly
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(6000);
const warm = await page.evaluate(() => (document.getElementById('minutes-note') || {}).textContent || '');
console.log('warm reload note:', warm);

console.log(`\n${pass} pass, ${fail} fail`);
await browser.close();
process.exit(fail ? 1 : 0);

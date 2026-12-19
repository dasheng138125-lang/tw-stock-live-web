// Verify K-line chart draws exactly 止損+停利 amber dashed lines, no 停利2 (user 2026-12-20).
import { chromium } from 'playwright-core';
const TARGET = process.env.TARGET || 'https://dasheng138125-lang.github.io/tw-stock-live-web/';
const ORIGIN = new URL(TARGET).origin;
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra); } };
const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE || '/opt/meta-chromium/chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await ctx.newPage();
await page.route(/^https?:\/\//, async (route) => {
  const req = route.request(); const url = req.url(); const same = url.startsWith(ORIGIN);
  try {
    const headers = {}; const rh = req.headers();
    for (const k of ['origin', 'accept', 'accept-language', 'user-agent', 'referer']) if (rh[k]) headers[k] = rh[k];
    const resp = await fetch(url, { method: req.method(), headers, redirect: 'follow', signal: AbortSignal.timeout(30000) });
    if (!same) { const acao = resp.headers.get('access-control-allow-origin'); if (!(acao === '*' || acao === ORIGIN)) { await route.abort('failed'); return; } }
    const buf = Buffer.from(await resp.arrayBuffer()); const outHeaders = {};
    resp.headers.forEach((v, k) => { if (k !== 'content-encoding' && k !== 'content-length') outHeaders[k] = v; });
    await route.fulfill({ status: resp.status, headers: outHeaders, body: buf });
  } catch (e) { await route.abort('failed'); }
});
page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 200)));
await page.goto(TARGET, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(9000);
// open 華碩 2357 detail
const opened = await page.evaluate(() => {
  const row = document.querySelector('.stock-row[data-code="2357"]');
  if (row) { row.click(); return 'row'; }
  return 'none';
});
console.log('open 2357 via:', opened);
await page.waitForTimeout(6000);
// ensure 日K selected
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '日K'); if (b) b.click(); });
await page.waitForTimeout(2500);
// count amber dashed-line rows on the K-line canvas: rows with many amber-ish pixels spanning width
const stats = await page.evaluate(() => {
  const canvases = [...document.querySelectorAll('canvas')];
  let best = null;
  for (const c of canvases) {
    if (c.width < 300 || c.height < 150) continue;
    const g = c.getContext('2d');
    const img = g.getImageData(0, 0, c.width, c.height).data;
    const rows = [];
    for (let y = 0; y < c.height; y++) {
      let amber = 0;
      for (let x = 0; x < c.width; x++) {
        const i = (y * c.width + x) * 4;
        const r = img[i], gg = img[i + 1], b = img[i + 2];
        if (r > 190 && gg > 150 && gg < 230 && b > 60 && b < 150) amber++; // #E8C766-ish
      }
      if (amber > c.width * 0.25) rows.push(y);
    }
    // cluster consecutive rows into lines
    const lines = [];
    for (const y of rows) { if (!lines.length || y - lines[lines.length - 1][1] > 3) lines.push([y, y]); else lines[lines.length - 1][1] = y; }
    if (!best || lines.length > best.lines.length) best = { w: c.width, h: c.height, lines };
  }
  return best;
});
console.log('amber line clusters:', JSON.stringify(stats));
check('K-line canvas found', !!stats);
check('exactly 2 amber lines （止損+停利）', !!stats && stats.lines.length === 2, JSON.stringify(stats && stats.lines));
await page.screenshot({ path: 'tests/shot-no-t2-2357.png' });
console.log(`RESULT pass=${pass} fail=${fail}`);
await browser.close();
process.exit(fail ? 1 : 0);

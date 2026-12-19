// Headless render check: 華星光 4979 (OTC) detail must show K-line + score +
// verdict from the TPEx snapshot (user 2026-12-20 screenshot regression).
// Run: CHROME_EXE=... node tests/otc-detail-browser-test.mjs [origin]  (server on :8765)
import { chromium } from 'playwright-core';
const ORIGIN = process.argv[2] || 'http://127.0.0.1:8765';
let failures = 0;
const check = (name, ok, extra) => { console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' | ' + extra : '')); if (!ok) failures++; };

// Sandbox Chromium needs the egress proxy from env to reach market APIs.
let proxy;
try {
  const u = new URL(process.env.https_proxy || process.env.HTTPS_PROXY || '');
  if (u.hostname) proxy = { server: u.protocol + '//' + u.hostname + ':' + u.port,
    username: decodeURIComponent(u.username), password: decodeURIComponent(u.password), bypass: '<-loopback>,127.0.0.1,localhost' };
} catch (e) { /* direct connection */ }
const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE, args: ['--no-sandbox'], proxy });
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
page.on('pageerror', e => console.log('pageerror:', String(e).slice(0, 200)));
await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
// wait for ranking rows, then open 4979 from the ranking (as the user did)
await page.waitForSelector('.stock-row[data-code="4979"]', { timeout: 90000 });
await page.click('.stock-row[data-code="4979"]');
await page.waitForSelector('#k-canvas', { timeout: 90000 }).catch(() => {});
await page.waitForTimeout(3000);

const state = await page.evaluate(() => {
  const head = document.querySelector('#detail-head-wrap');
  const body = document.querySelector('#detail-body');
  const badge = head ? head.querySelector('.score-badge') : null;
  const canvas = document.querySelector('#k-canvas');
  let nonBlank = false;
  if (canvas && canvas.width > 0) {
    try {
      const ctx = canvas.getContext('2d');
      const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let lit = 0;
      for (let i = 0; i < px.length; i += 40) if (px[i] + px[i + 1] + px[i + 2] > 60) lit++;
      nonBlank = lit > 50;
    } catch (e) { /* tainted or zero-size */ }
  }
  return {
    badge: badge ? badge.textContent.trim() : null,
    bodyText: body ? body.textContent.slice(0, 4000) : '',
    hasCanvas: !!canvas, canvasNonBlank: nonBlank,
  };
});
check('4979 detail: no 日K抓不到 error', !state.bodyText.includes('日K資料暫時抓不到'));
check('4979 detail: K canvas present + drawn', state.hasCanvas && state.canvasNonBlank);
check('4979 detail: verdict card present', state.bodyText.includes('老王線型評比') && state.bodyText.includes('多空評分'));
check('4979 header badge is a real score (not 50 placeholder / 資料不足）',
  !!state.badge && /^\d+$/.test(state.badge) && state.badge !== '50', 'badge=' + state.badge);
await page.screenshot({ path: new URL('./shot-otc-4979.png', import.meta.url).pathname });
await browser.close();
console.log(failures ? failures + ' FAILURES' : 'ALL PASS');
process.exit(failures ? 1 : 0);

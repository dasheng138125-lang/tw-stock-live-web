// Round-2 overflow hunt: load the REAL page (live data), visit every tab,
// scan EVERY element for horizontal overflow at 320-480px and under a
// 1.3x zoom stress (proxy for device font scaling).
// Run: CHROME_EXE=/opt/meta-chromium/chrome node tests/overflow-round2-test.mjs [origin]
import { chromium } from 'playwright-core';

const ORIGIN = process.argv[2] || 'http://127.0.0.1:8765';
const WIDTHS = [320, 360, 390, 430, 480];
const TABS = ['home', 'watch', 'penguin', 'after', 'intl', 'info'];
let failures = 0;

async function scan(page, label) {
  const res = await page.evaluate(() => {
    const vw = window.innerWidth;
    const offenders = [];
    const els = document.querySelectorAll('body *');
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (r.right > vw + 1 || r.left < -1) {
        // skip elements intentionally off-canvas via transform (toast centered uses left 50% + translate)
        offenders.push({
          tag: el.tagName.toLowerCase(),
          cls: (el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || '').toString().slice(0, 60),
          id: el.id || '',
          left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width),
          text: (el.textContent || '').trim().slice(0, 40)
        });
      }
    }
    const de = document.documentElement;
    const beforeX = window.scrollX;
    window.scrollTo(200, 0);
    const afterX = window.scrollX;
    window.scrollTo(0, window.scrollY);
    return {
      vw, scrollW: de.scrollWidth, clientW: de.clientWidth,
      bodyScrollW: document.body.scrollWidth,
      canScrollX: afterX > 0, beforeX,
      offenders: offenders.slice(0, 25), totalOffenders: offenders.length
    };
  });
  const ok = res.totalOffenders === 0 && !res.canScrollX && res.scrollW <= res.vw + 1;
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + label +
    ' | vw=' + res.vw + ' scrollW=' + res.scrollW + ' bodyScrollW=' + res.bodyScrollW +
    ' canScrollX=' + res.canScrollX + ' offenders=' + res.totalOffenders);
  if (!ok) {
    failures++;
    for (const o of res.offenders) console.log('   OFFENDER', JSON.stringify(o));
  }
  return ok;
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE || '/opt/meta-chromium/chrome', args: ['--no-sandbox','--disable-gpu','--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
for (const w of WIDTHS) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 800 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(6000);
  for (const tab of TABS) {
    await page.evaluate((t) => {
      const btn = document.querySelector('[data-view="' + t + '"]');
      if (btn) btn.click();
    }, tab);
    await page.waitForTimeout(tab === 'after' ? 3000 : 2500);
    if (tab === 'after') { try { await page.waitForSelector('#view-after .two-col .rank-row', { timeout: 30000 }); } catch (e) { console.log('WARN after rank rows not rendered'); } await page.waitForTimeout(3000); }
    await scan(page, 'w' + w + ' tab=' + tab);
    if (tab === 'after') await page.screenshot({ path: 'tests/shot-r2-after-' + w + '.png' });
  }
  await ctx.close();
}
// 1.3x zoom stress at 390 (font-scale proxy) on 盤後
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(5000);
  await page.evaluate(() => { const b = document.querySelector('[data-view="after"]'); if (b) b.click(); });
  await page.waitForTimeout(5000);
  await page.addStyleTag({ content: 'body { zoom: 1.3; }' });
  await page.waitForTimeout(500);
  await scan(page, 'w390 zoom1.3 tab=after');
  await ctx.close();
}
await browser.close();
console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILURES');
process.exit(failures ? 1 : 0);

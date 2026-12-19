import { chromium } from 'playwright-core';
import fs from 'node:fs';

const exe = process.env.CHROME_EXE;
const browser = await chromium.launch({ executablePath: exe || undefined, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
page.on('console', m => console.log('[console]', m.type(), m.text().slice(0, 200)));
page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 200)));
await page.goto('http://127.0.0.1:8765/tests/cors-probe.html', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__probeDone, null, { timeout: 300000 });
const out = await page.evaluate(() => window.__probeDone);
console.log(out);
fs.writeFileSync('/home/hatch/workspace/stock-app/web/tests/cors-results.txt', out);
await page.screenshot({ path: '/home/hatch/workspace/stock-app/web/tests/cors-probe.png', fullPage: true });
await browser.close();
console.log('PROBE COMPLETE');

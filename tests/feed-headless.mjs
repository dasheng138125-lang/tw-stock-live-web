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
  if (p === '/') p = '/index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const ORIGIN = 'http://127.0.0.1:' + server.address().port;
const BUNDLED = process.env.HOME + '/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome';
const browser = await chromium.launch({ executablePath: fs.existsSync(BUNDLED) ? BUNDLED : '/opt/meta-chromium/chrome', args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
page.on('console', m => { if (m.type() === 'error') console.log('PAGEERR', m.text().slice(0, 200)); });
await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(25000);
await page.evaluate(() => { const b = document.querySelector('[data-view="penguin"]') || [...document.querySelectorAll('button')].find(x => x.textContent.includes('企鵝')); if (b) b.click(); });
await page.waitForTimeout(8000);
const probe = await page.evaluate(async () => {
  const out = {};
  try { const r = await fetch('data/live_feed.json?t=x', { cache: 'no-store' }); const f = await r.json(); out.feedGen = f.generatedAtHm; out.feedAge = Math.floor(Date.now() / 1000) - f.generatedAt; } catch (e) { out.feedErr = String(e); }
  out.bodyHasSync = document.body.innerText.includes('伺服器同步');
  out.bodyHasLocal = document.body.innerText.includes('本機計算');
  out.picksNote = (document.body.innerText.match(/基準日[^\n]*/) || [''])[0];
  return out;
});
console.log(JSON.stringify(probe, null, 1));
await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
await page.waitForTimeout(3000);
await page.screenshot({ path: '/tmp/feed-headless2.png' });
await browser.close(); server.close();

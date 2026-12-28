// Returning-visitor cache-update test (2026-12-26: published check stuck
// on v1.1.172 after Ctrl+Shift+R, only ?nocache loaded v1.1.173).
// Simulates GitHub Pages (Cache-Control max-age=600 + ETag) and a tab
// that already auto-reloaded once this session (old 'sw-reloaded-v11'
// once-per-session flag). Deploy old (git HEAD) -> new (worktree) ->
// newer (marker bump); a normal reload (at most two) must reach the
// new version with no cache clearing.
// Run: node tests/sw-update-test.mjs
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const gitShow = f => execSync(`git show HEAD:${f}`, { cwd: ROOT }).toString();
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const bump = s => s.replaceAll('v1.1.181', 'v1.1.182').replaceAll('twstock-web-v191', 'twstock-web-v192')
  .replaceAll('app.js?v=155', 'app.js?v=156').replaceAll('app.css?v=117', 'app.css?v=118');
const down = s => s.replaceAll('v1.1.181', 'v1.1.180').replaceAll('twstock-web-v191', 'twstock-web-v190')
  .replaceAll('app.js?v=155', 'app.js?v=154').replaceAll('app.css?v=117', 'app.css?v=116');
const PHASES = [
  { 'index.html': down(read('index.html')), 'sw.js': down(read('sw.js')), 'js/app.js': down(read('js/app.js')) },
  { 'index.html': read('index.html'), 'sw.js': read('sw.js'), 'js/app.js': read('js/app.js') },
  { 'index.html': bump(read('index.html')), 'sw.js': bump(read('sw.js')), 'js/app.js': bump(read('js/app.js')) },
];
let phase = 0;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  let p = decodeURIComponent(url.pathname).replace(/^\//, '');
  if (p === '') p = 'index.html';
  let body = PHASES[phase][p];
  if (body == null) {
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    body = fs.readFileSync(file);
  }
  const etag = '"' + crypto.createHash('md5').update(body).digest('hex') + '"';
  const headers = { 'content-type': MIME[path.extname(p)] || 'application/octet-stream', 'cache-control': 'max-age=600', etag };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return; }
  res.writeHead(200, headers); res.end(body);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const ORIGIN = 'http://127.0.0.1:' + server.address().port;

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra); } };

const BUNDLED = process.env.HOME + '/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome';
const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE || (fs.existsSync(BUNDLED) ? BUNDLED : '/opt/meta-chromium/chrome'), args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await ctx.route(/^https?:\/\//, route => route.request().url().startsWith(ORIGIN) ? route.continue() : route.abort());
const page = await ctx.newPage();
page.on('pageerror', e => console.log('PAGEERROR', e.message));
const version = () => page.evaluate(() => (document.getElementById('about-version') || {}).textContent || '').catch(() => '');
async function waitVersion(want, timeout = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if ((await version()).includes(want)) return true; await page.waitForTimeout(500); }
  return false;
}

await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
check('phase1 old version loads', await waitVersion('v1.1.180'), await version());
await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 20000 }).catch(() => {});
check('phase1 SW controlling', await page.evaluate(() => !!navigator.serviceWorker.controller));
// Simulate: this tab already auto-reloaded for an earlier deploy.
await page.evaluate(() => sessionStorage.setItem('sw-reloaded-v11', '1'));

phase = 1; // deploy v1.1.181
let ok = false;
for (let i = 1; i <= 2 && !ok; i++) {
  await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
  ok = await waitVersion('v1.1.181', 12000);
  console.log(`  after reload ${i}:`, await version());
}
check('returning visitor reaches v1.1.181 within 2 normal reloads', ok, await version());

phase = 2; // deploy v1.1.182 (marker)
ok = false;
for (let i = 1; i <= 2 && !ok; i++) {
  await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
  ok = await waitVersion('v1.1.182', 12000);
  console.log(`  after reload ${i}:`, await version());
}
check('second deploy also reaches visitor within 2 reloads', ok, await version());

await browser.close(); server.close();
console.log(`sw-update: ${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);

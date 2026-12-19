import { chromium } from 'playwright-core';
const TARGET = 'https://dasheng138125-lang.github.io/tw-stock-live-web/';
const ORIGIN = new URL(TARGET).origin;
const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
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
      if (!(acao === '*' || acao === ORIGIN)) { console.log('[cors-block]', new URL(url).hostname, acao); await route.abort('failed'); return; }
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    const outHeaders = {};
    resp.headers.forEach((v, k) => { if (k !== 'content-encoding' && k !== 'content-length') outHeaders[k] = v; });
    await route.fulfill({ status: resp.status, headers: outHeaders, body: buf });
  } catch (e) { console.log('[route-fail]', url.slice(0, 90), String(e).slice(0, 80)); await route.abort('failed'); }
});
page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 250)));
page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log('[console]', m.type(), m.text().slice(0, 200)); });
await page.goto(TARGET, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 12; i++) {
  await new Promise(r => setTimeout(r, 5000));
  const st = await page.evaluate(() => ({
    rows: document.querySelectorAll('#ranking-list .stock-row').length,
    progress: (document.getElementById('progress-text') || {}).textContent || '',
    status: (document.getElementById('ranking-status') || {}).textContent || '',
    market: (document.getElementById('market-score-card') || {}).innerText?.slice(0, 80) || '',
    toast: (document.getElementById('toast') || {}).textContent || ''
  })).catch(e => ({ err: String(e).slice(0, 100) }));
  console.log('[+' + (i + 1) * 5 + 's]', JSON.stringify(st));
  if (st.rows >= 90) break;
}
await page.screenshot({ path: 'tests/diag-published.png' });
await browser.close();

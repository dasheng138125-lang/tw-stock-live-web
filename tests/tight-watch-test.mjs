// 緊盯 (close-watch) feature (user 2026-12-21; eye toggle 2026-12-24;
// 緊盯通知 card back in the watch page right column 2026-12-29):
// picker chips + selected rows + 今日緊盯事件 in the right-hand card,
// eye at each watch tile's top-right toggles the same state; 轉強/轉弱
// events (intraday signals, verdict
// upgrade, score crossing 60/40, MA10 break with 5-min confirmation)
// notify via the shared ack flow (badge + tab （N） + 我知道了）.
// Run: node tests/tight-watch-test.mjs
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
  // Minimal empty feed at the server layer: page.route does not
  // intercept service-worker fetches, and the real live_feed.json
  // carries today's actual signals, which (since v1.1.32's early
  // parallel feed fetch) merge into notification counts before the
  // fixture evaluations and dedupe the fixture tight events.
  if (p === '/data/live_feed.json') {
    const now = Math.floor(Date.now() / 1000);
    const d = new Date(); const iso = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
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
await page.waitForFunction(() => typeof window.__tightToggle === 'function' && window.TightWatch, null, { timeout: 15000 });

// ---------- engine unit checks ----------
const engFn = () => {
  const TW = window.TightWatch;
  const buy = { buy: true, type: '站上均價線', epochSec: 1000, price: 2150, reason: '站上均價線 2,140.00 且均價線上揚，量比 1.6×' };
  const base = { code: '2330', price: 2150, prevClose: 2125, score: 55, pattern: '轉強觀察', ma10Price: 2100, signals: [buy], bars5: [] };
  const r1 = TW.evaluate(base, null, []);
  const r2 = TW.evaluate(base, r1.next, r1.fired);
  const s59 = TW.evaluate({ ...base, signals: [], score: 59 }, r1.next, r1.fired);
  const s61 = TW.evaluate({ ...base, signals: [], score: 61 }, s59.next, s59.fired);
  const s62 = TW.evaluate({ ...base, signals: [], score: 62 }, s61.next, s61.fired);
  const s39 = TW.evaluate({ ...base, signals: [], score: 39 }, { score: 45, pattern: '轉強觀察' }, s62.fired);
  const vUp = TW.evaluate({ ...base, signals: [], pattern: '站回轉強（卡位）' }, { score: 55, pattern: '均線糾結' }, []);
  const vBase = TW.evaluate({ ...base, signals: [], pattern: '強勢啟動' }, null, []);
  const bars = cs => cs.map((c, i) => ({ close: c, vwap: 2100, endEpoch: 1000 + i * 300 }));
  const maBreak = TW.evaluate({ ...base, signals: [], bars5: bars([2120, 2110, 2090, 2080]) }, null, []);
  const maAllBelow = TW.evaluate({ ...base, signals: [], prevClose: 2090, bars5: bars([2095, 2090, 2085, 2080]) }, null, []);
  const maOneBelow = TW.evaluate({ ...base, signals: [], bars5: bars([2120, 2110, 2105, 2090]) }, null, []);
  const sell = TW.evaluate({ ...base, signals: [{ buy: false, type: '跌破均價線', epochSec: 2000, price: 2130, reason: '跌破均價線 2,140.00，量比 1.8×' }] }, null, []);
  const status = TW.statusLine({ ...base, bars5: bars([2150]) });
  const preserved = TW.evaluate({ ...base, signals: [], score: null, pattern: '' }, { score: 59, pattern: '均線糾結' }, []);
  return {
    r1: r1.events.map(e => e.side + '/' + e.kind + '/' + e.type),
    r2n: r2.events.length, s59n: s59.events.length,
    s61: s61.events.map(e => e.side + '/' + e.kind), s62n: s62.events.length,
    s39: s39.events.map(e => e.side + '/' + e.kind),
    vUp: vUp.events.map(e => e.side + '/' + e.kind), vBaseN: vBase.events.length,
    maBreak: maBreak.events.map(e => e.side + '/' + e.kind),
    maAllBelowN: maAllBelow.events.length, maOneBelowN: maOneBelow.events.length,
    sell: sell.events.map(e => e.side + '/' + e.kind + '/' + e.type),
    status, preservedNext: preserved.next
  };
};
// SW controllerchange may reload once mid-evaluate; retry on the fresh page.
const eng = await page.evaluate(engFn).catch(async () => {
  await page.waitForFunction(() => typeof window.__tightToggle === 'function' && window.TightWatch, null, { timeout: 15000 });
  return page.evaluate(engFn);
});
check('engine: buy signal fires UP/signal', eng.r1.join() === 'UP/signal/站上均價線', JSON.stringify(eng.r1));
check('engine: same signal deduped (once/day)', eng.r2n === 0);
check('engine: score 55→59 no cross', eng.s59n === 0);
check('engine: score 59→61 fires UP/score', eng.s61.join() === 'UP/score', JSON.stringify(eng.s61));
check('engine: score 61→62 no repeat', eng.s62n === 0);
check('engine: score 45→39 fires DOWN/score', eng.s39.join() === 'DOWN/score', JSON.stringify(eng.s39));
check('engine: verdict upgrade fires UP/verdict', eng.vUp.join() === 'UP/verdict', JSON.stringify(eng.vUp));
check('engine: already-strong baseline silent', eng.vBaseN === 0);
check('engine: MA10 break (2 bars) fires DOWN/ma10', eng.maBreak.join() === 'DOWN/ma10', JSON.stringify(eng.maBreak));
check('engine: all-day below MA10 silent', eng.maAllBelowN === 0);
check('engine: single bar below MA10 silent', eng.maOneBelowN === 0);
check('engine: sell signal fires DOWN/signal', eng.sell.join() === 'DOWN/signal/跌破均價線', JSON.stringify(eng.sell));
check('engine: status line 站上均價線・十日線之上', eng.status.includes('站上均價線') && eng.status.includes('十日線之上'), eng.status);
check('engine: partial snapshot preserves baseline', eng.preservedNext.score === 59 && eng.preservedNext.pattern === '均線糾結', JSON.stringify(eng.preservedNext));

// ---------- UI: eye toggle + persistence ----------
// The SW controllerchange auto-reload can land mid-click and bounce
// back to the home view; retry the tab click until the eye shows.
for (let attempt = 0; attempt < 4; attempt++) {
  await page.click('#tabbar .tab[data-view="watch"]').catch(() => {});
  const shown = await page.waitForSelector('#watch-list [data-tight-eye="2330"]', { timeout: 4000 }).then(() => true).catch(() => false);
  if (shown) break;
  if (attempt === 3) await page.waitForSelector('#watch-list [data-tight-eye="2330"]', { timeout: 10000 });
}
check('tight card restored on watch page, query card kept on top', await page.evaluate(() => {
  const card = document.querySelector('#view-watch #tight-card');
  const search = document.querySelector('#view-watch .watch-search-card');
  return !!card && !!document.querySelector('#tight-picker') && !!search &&
    search.getBoundingClientRect().top < card.getBoundingClientRect().top &&
    card.textContent.includes('緊盯通知') && card.textContent.includes('今日緊盯事件');
}));
check('390 tight card stacked below watchlist, no horizontal scroll', await page.evaluate(() => {
  const wl = document.querySelector('.watch-list-card').getBoundingClientRect();
  const tc = document.querySelector('#tight-card').getBoundingClientRect();
  return tc.top >= wl.bottom - 1 && document.documentElement.scrollWidth <= window.innerWidth + 1;
}));
check('eye at tile top-right, off = outline + aria-pressed false', await page.evaluate(() => {
  const tile = document.querySelector('#watch-list .watch-tile[data-code="2330"]');
  const eye = tile && tile.querySelector('[data-tight-eye="2330"]');
  if (!tile || !eye) return false;
  const tr = tile.getBoundingClientRect(), er = eye.getBoundingClientRect();
  return er.right > tr.right - 16 && er.top < tr.top + 16 &&
    !eye.classList.contains('on') && eye.getAttribute('aria-pressed') === 'false' &&
    !!eye.querySelector('svg[fill="none"]');
}));
await page.click('#watch-list [data-tight-eye="2330"]');
await page.waitForFunction(() => (JSON.parse(localStorage.getItem('twweb_tight_watch') || '[]')).includes('2330'), null, { timeout: 5000 }).catch(() => {});
check('eye toggle persists to localStorage (same tight_watch state)', await page.evaluate(() => (JSON.parse(localStorage.getItem('twweb_tight_watch') || '[]')).includes('2330')));
check('eye on = filled/highlighted + aria-pressed true, no detail opened', await page.evaluate(() => {
  const eye = document.querySelector('#watch-list [data-tight-eye="2330"]');
  const chip = document.querySelector('#tight-picker [data-tight-toggle="2330"]');
  return !!eye && eye.classList.contains('on') && eye.getAttribute('aria-pressed') === 'true' &&
    !eye.querySelector('svg[fill="none"]') && !!chip && chip.classList.contains('on') &&
    !!document.querySelector('#tight-list [data-tight-open="2330"]') &&
    document.querySelector('#view-watch') && !document.querySelector('#view-watch').classList.contains('hidden');
}));
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => typeof window.__tightToggle === 'function', null, { timeout: 15000 });
await page.click('#tabbar .tab[data-view="watch"]');
await page.waitForSelector('#watch-list [data-tight-eye="2330"].on', { timeout: 10000 }).catch(() => {});
check('selection persists across reload (eye still on)', await page.evaluate(() => window.__tightCodes().includes('2330') &&
  document.querySelector('#watch-list [data-tight-eye="2330"]').classList.contains('on')));

// ---------- events → notifications ----------
const EPOCH = Math.floor(Date.now() / 1000);
const buyFixture = { price: 2150, prevClose: 2125, score: 55, pattern: '轉強觀察', ma10Price: 2100,
  signals: [{ buy: true, type: '站上均價線', epochSec: EPOCH, price: 2150, reason: '站上均價線 2,140.00 且均價線上揚，量比 1.6×' }],
  bars5: [{ close: 2145, vwap: 2135, endEpoch: EPOCH }, { close: 2150, vwap: 2140, endEpoch: EPOCH + 300 }] };
const fired1 = await page.evaluate(fx => window.__tightEvaluate('2330', fx), buyFixture);
check('buy fixture on tight stock fires 1 event', fired1.length === 1 && fired1[0].side === 'UP', JSON.stringify(fired1));
await page.waitForFunction(() => document.title === '（1）達達即時看盤', null, { timeout: 5000 }).catch(() => {});
check('title （1）after tight event', (await page.title()) === '（1）達達即時看盤', await page.title());
check('badge 1', await page.evaluate(() => { const b = document.querySelector('.tab-penguin .tab-badge'); return b && b.textContent; }) === '1');
check('eye still on after tight event', await page.evaluate(() =>
  document.querySelector('#watch-list [data-tight-eye="2330"]').classList.contains('on')));

const firedNon = await page.evaluate(fx => window.__tightEvaluate('2317', fx), buyFixture);
check('same fixture on non-tight stock fires nothing', firedNon.length === 0);
check('title still （1）', (await page.title()) === '（1）達達即時看盤', await page.title());

// Score crossing 59 → 61 (once/day), then MA10 break.
await page.evaluate(() => window.__tightEvaluate('2330', { price: 2155, prevClose: 2125, score: 59, pattern: '轉強觀察', ma10Price: 2100, signals: [], bars5: [] }));
const firedScore = await page.evaluate(() => window.__tightEvaluate('2330', { price: 2160, prevClose: 2125, score: 61, pattern: '轉強觀察', ma10Price: 2100, signals: [], bars5: [] }));
check('score crossing fires UP/score', firedScore.length === 1 && firedScore[0].kind === 'score', JSON.stringify(firedScore));
const firedScore2 = await page.evaluate(() => window.__tightEvaluate('2330', { price: 2165, prevClose: 2125, score: 63, pattern: '轉強觀察', ma10Price: 2100, signals: [], bars5: [] }));
check('score crossing not repeated', firedScore2.length === 0);
const firedMa = await page.evaluate(ep => window.__tightEvaluate('2330', { price: 2080, prevClose: 2125, score: 63, pattern: '轉強觀察', ma10Price: 2100, signals: [],
  bars5: [{ close: 2120, vwap: 2115, endEpoch: ep }, { close: 2110, vwap: 2112, endEpoch: ep + 300 }, { close: 2090, vwap: 2105, endEpoch: ep + 600 }, { close: 2080, vwap: 2100, endEpoch: ep + 900 }] }), EPOCH);
check('MA10 break fires DOWN/ma10', firedMa.length === 1 && firedMa[0].kind === 'ma10' && firedMa[0].side === 'DOWN', JSON.stringify(firedMa));
await page.waitForFunction(() => document.title === '（3）達達即時看盤', null, { timeout: 5000 }).catch(() => {});
check('title （3）with 3 tight events', (await page.title()) === '（3）達達即時看盤', await page.title());

// ---------- watch-page 緊盯通知 list + ack flow ----------
await page.waitForSelector('#tight-card #tight-alerts-box [data-ack-btn]', { timeout: 10000 });
check('watch tight rows = 3', await page.evaluate(() => document.querySelectorAll('#tight-card #tight-alerts-box [data-tight-code]').length) === 3);
check('tight chips 轉強×2 轉弱×1', await page.evaluate(() => {
  const t = document.querySelector('#tight-alerts-box').textContent;
  return (t.match(/緊盯轉強/g) || []).length === 2 && (t.match(/緊盯轉弱/g) || []).length === 1;
}));
check('events listed without bulk-clearing tight', (await page.title()) === '（3）達達即時看盤', await page.title());
await page.click('#tight-alerts-box [data-ack-btn]');
await page.waitForFunction(() => document.title === '（2）達達即時看盤', null, { timeout: 5000 }).catch(() => {});
check('ack one tight → （2）', (await page.title()) === '（2）達達即時看盤', await page.title());
check('acked tight row dimmed', await page.evaluate(() => !!document.querySelector('#tight-alerts-box .notif-acked')));
await page.locator('#tight-alerts-box [data-tight-code] .t-reason').nth(1).click(); // 2nd row (1st was acked above)
await page.waitForFunction(() => document.title === '（1）達達即時看盤', null, { timeout: 5000 }).catch(() => {});
check('row tap acks → （1）', (await page.title()) === '（1）達達即時看盤', await page.title());
await page.click('#d-back');
await page.click('#tabbar .tab[data-view="watch"]');
await page.waitForSelector('#tight-card #tight-alerts-box [data-ack-btn]', { timeout: 10000 }).catch(() => {});
await page.click('#tight-card .ack-all-btn');
await page.waitForFunction(() => document.title === '達達即時看盤', null, { timeout: 5000 }).catch(() => {});
check('ack-all clears tight too', (await page.title()) === '達達即時看盤' &&
  await page.evaluate(() => window.__unackedNotifCount() === 0), await page.title());
await page.click('.tab-penguin');
await page.waitForTimeout(800);
check('penguin page no longer carries tight notification card', await page.evaluate(() =>
  !document.querySelector('#view-penguin #tight-alerts-box') &&
  !!document.querySelector('#view-watch #tight-card')));

// Toggle off: selection empties, event history remains.
await page.click('#tabbar .tab[data-view="watch"]');
await page.waitForSelector('#watch-list [data-tight-eye="2330"].on', { timeout: 10000 });
await page.click('#watch-list [data-tight-eye="2330"]');
await page.waitForFunction(() => window.__tightCodes().length === 0, null, { timeout: 5000 }).catch(() => {});
check('toggle off empties selection', await page.evaluate(() => window.__tightCodes().length === 0));
check('eye back to outline off, picker chip synced off', await page.evaluate(() => {
  const eye = document.querySelector('#watch-list [data-tight-eye="2330"]');
  const chip = document.querySelector('#tight-picker [data-tight-toggle="2330"]');
  return !!eye && !eye.classList.contains('on') && eye.getAttribute('aria-pressed') === 'false' &&
    !!chip && !chip.classList.contains('on');
}));
check('event history kept after toggle off', await page.evaluate(() => window.__tightState().events.length === 3));

// ---------- desktop placement ----------
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(600);
const desk = await page.evaluate(() => {
  const wl = document.querySelector('.watch-list-card').getBoundingClientRect();
  const tc = document.querySelector('#tight-card').getBoundingClientRect();
  const search = document.querySelector('.watch-search-card').getBoundingClientRect();
  const eye = document.querySelector('#watch-list [data-tight-eye="2330"]');
  return { wlX: wl.x, wlRight: wl.right, tcX: tc.x, tcTop: tc.top, wlTop: wl.top,
    searchTop: search.top, searchW: search.width, layoutW: wl.width + tc.width,
    eye: !!eye, scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth };
});
check('1440 tight card right of watchlist, search full-width on top, eye present',
  desk.tcX >= desk.wlRight - 1 && Math.abs(desk.tcTop - desk.wlTop) < 2 &&
  desk.searchTop < desk.wlTop && desk.searchW > desk.layoutW && desk.eye, JSON.stringify(desk));
check('1440 no horizontal scroll (watch+eye)', desk.scrollW <= desk.innerW + 1, JSON.stringify(desk));
await page.screenshot({ path: path.join(ROOT, 'tests/shot-tight-watch.png') });

await browser.close();
server.close();
console.log(`\ntight-watch: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

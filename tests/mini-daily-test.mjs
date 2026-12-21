// Mini 近三個月日K in ranking rows / watch tiles (user 2026-12-21:
// the old 15-min mini showed only 2–3 candles at 09:32). Fixed
// clocks + mocked Cnyes quotes / TWSE STOCK_DAY bars, same harness
// style as forming-bar-browser-test.mjs.
//   Mon 2026-12-21 09:32: 2330 has 70 completed bars through Fri
//     12/18 -> mini draws 60, last bar = today forming, MA10 amber
//     overlay on, caption 近3月， day candle still drawn.
//   Sat 2026-12-19 10:00: no phantom candle (last = 12/18); 2301
//     has only 12 bars -> caption 12日.
// Run: node tests/mini-daily-test.mjs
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

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra); } };

// ---- fixtures: deterministic weekday bars ending Fri 2026-12-18 ----
function weekdayBars(endIso, n, baseClose) {
  const out = [];
  let d = new Date(endIso + 'T00:00:00Z');
  while (out.length < n) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      const i = out.length; // 0 = newest while building
      const close = +(baseClose - i * 0.9 + Math.sin(i / 3) * 6).toFixed(2);
      const open = +(close + ((i % 3) - 1) * 4).toFixed(2); // mix of up/down bodies
      out.push({ date: d.toISOString().slice(0, 10), open, high: +(Math.max(open, close) + 2.5).toFixed(2), low: +(Math.min(open, close) - 2.5).toFixed(2), close, vol: 12000000 + i * 137000 });
    }
    d = new Date(d.getTime() - 86400000);
  }
  return out.reverse();
}
const BARS = {
  '2330': weekdayBars('2026-12-18', 70, 2100),
  '2301': weekdayBars('2026-12-18', 12, 211)
};
const LAST_CLOSE = { '2330': BARS['2330'][BARS['2330'].length - 1].close, '2301': BARS['2301'][BARS['2301'].length - 1].close };
const roc = iso => (+iso.slice(0, 4) - 1911) + '/' + iso.slice(5, 7) + '/' + iso.slice(8, 10);
function stockDayJson(code, monthYmd) {
  const ym = monthYmd.slice(0, 4) + '-' + monthYmd.slice(4, 6);
  const rows = (BARS[code] || []).filter(b => b.date.startsWith(ym)).map(b => [
    roc(b.date), String(b.vol), '1,000,000,000', b.open.toFixed(2), b.high.toFixed(2), b.low.toFixed(2), b.close.toFixed(2), '+0.50', '10,000'
  ]);
  return { stat: 'OK', fields: ['日期', '成交股數', '成交金額', '開盤價', '最高價', '最低價', '收盤價', '漲跌價差', '成交筆數'], data: rows };
}
// Monday in-session quote: 2330 opens 2110, ranges 2105–2140, last 2135.
function cnyesRow(sym, epoch) {
  const code = sym.split(':')[1] || '';
  const isIndex = sym.includes('INDEX');
  const is2330 = code === '2330', is2301 = code === '2301';
  const prev = isIndex ? 28000 : is2330 ? LAST_CLOSE['2330'] : is2301 ? LAST_CLOSE['2301'] : 100;
  const last = isIndex ? 28250 : is2330 ? 2135 : is2301 ? +(prev + 1.5).toFixed(2) : 101.5;
  const fillerIdx = /^9\d{3}$/.test(code) ? +code - 9000 : 50;
  return {
    '200010': code, '200009': is2330 ? '台積電' : is2301 ? '光寶科' : isIndex ? '指數' : '測試股' + code,
    '800013': sym, '6': last, '21': prev, '200007': epoch,
    '200013': is2330 ? 5200 : 3000,
    '19': is2330 ? 2110 : prev + 1, '12': is2330 ? 2140 : last + 1, '13': is2330 ? 2105 : prev - 1,
    '200067': is2330 ? 5000000000 : is2301 ? 4000000000 : 100000000 - fillerIdx * 100000,
    '56': ((last / prev - 1) * 100).toFixed(2)
  };
}

const BUNDLED = process.env.HOME + '/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome';
const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE || (fs.existsSync(BUNDLED) ? BUNDLED : '/opt/meta-chromium/chrome'), args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

async function scenario({ fixedMs, quoteEpoch, todayIso }) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 200)));
  await page.addInitScript(({ fixedMs, todayIso }) => {
    Date.now = () => fixedMs;
    const pool = [{ code: '2330', name: '台積電', ex: 'tse', prevValue: 5e9 }, { code: '2301', name: '光寶科', ex: 'tse', prevValue: 4e9 }];
    for (let i = 0; i < 98; i++) pool.push({ code: String(9000 + i), name: '測試' + i, ex: 'tse', prevValue: 1e8 - i });
    localStorage.setItem('twweb_watchlist', JSON.stringify(['2330', '2301']));
    localStorage.setItem('twweb_pool', JSON.stringify({ date: '2026-12-18', pool }));
    const entries = pool.map(p => ({ code: p.code, name: p.name, ex: 'tse', close: 100, tradeValue: p.prevValue, date: '2026-12-18' }));
    // Fillers carry tradeValue>0: since v1.1.28 a seeded nameindex
    // must pass trade-value coverage acceptance (>=100 & >=50% of
    // listed) or it is healed away as a poisoned cache.
    for (let i = 0; i < 500; i++) entries.push({ code: 'X' + i, name: '填充' + i, ex: 'tse', close: 10, tradeValue: 1000 + i, date: '2026-12-18' });
    localStorage.setItem('twweb_nameindex', JSON.stringify({ date: todayIso, entries }));
  }, { fixedMs, todayIso });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, async (route) => {
    const url = route.request().url();
    const json = (obj) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    try {
      if (url.includes('ws.api.cnyes.com/ws/api/v1/quote/quotes/')) {
        const syms = decodeURIComponent(url.split('/quotes/')[1]).split(',');
        return json({ data: syms.map(s => cnyesRow(s, quoteEpoch)) });
      }
      if (url.includes('STOCK_DAY')) {
        const m = url.match(/date=(\d{8})/);
        const c = url.match(/stockNo=([^&]+)/);
        return json(stockDayJson(c ? c[1] : '', m ? m[1] : '20261201'));
      }
      if (url.includes('MI_INDEX')) return json({ stat: 'OK', tables: [] });
      if (url.includes('charting/history')) return json({ statusCode: 200, data: { s: 'ok', t: [], o: [], h: [], l: [], c: [], v: [] } });
      return route.abort('failed');
    } catch (e) { return route.abort('failed'); }
  });
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#ranking-list .stock-row').length >= 50, null, { timeout: 60000 });
  await page.evaluate(() => document.querySelector('#ranking-list').scrollIntoView());
  await page.waitForTimeout(600);
  await page.evaluate(() => window.scrollBy(0, 300));
  return { ctx, page };
}
function miniState(page, scopeSel, code) {
  return page.evaluate(({ scopeSel, code }) => {
    const cv = document.querySelector(scopeSel + ' canvas.mini-kbars[data-mini-code="' + code + '"]');
    if (!cv) return null;
    const cap = cv.parentElement && cv.parentElement.querySelector('.mini-cap');
    const g = cv.getContext('2d');
    let red = 0, green = 0, amber = 0;
    if (cv.width && cv.height) {
      const img = g.getImageData(0, 0, cv.width, cv.height).data;
      for (let i = 0; i < img.length; i += 4) {
        const r = img[i], gg = img[i + 1], b = img[i + 2], a = img[i + 3];
        if (a < 40) continue;
        if (r > 200 && gg < 120 && b < 120) red++;                       // #F85149 up
        else if (r < 120 && gg > 150 && b < 120) green++;                 // #3FB950 down
        else if (r > 190 && gg > 160 && gg < 230 && b > 60 && b < 160) amber++; // #E8C766 MA10
      }
    }
    return {
      drawn: cv.classList.contains('drawn'),
      bars: cv.getAttribute('data-mini-bars'),
      last: cv.getAttribute('data-mini-last'),
      ma10: cv.getAttribute('data-mini-ma10'),
      caption: cap ? cap.textContent : null,
      red, green, amber, cw: cv.clientWidth, ch: cv.clientHeight
    };
  }, { scopeSel, code });
}

// ---------- Scenario A: Monday 2026-12-21 09:32 Taipei (in session) ----------
const MON_EPOCH = Date.UTC(2026, 11, 21, 1, 32, 0) / 1000;
{
  const { ctx, page } = await scenario({ fixedMs: MON_EPOCH * 1000, quoteEpoch: MON_EPOCH, todayIso: '2026-12-21' });
  await page.waitForFunction(() => {
    const cv = document.querySelector('#ranking-list canvas.mini-kbars[data-mini-code="2330"]');
    return cv && cv.getAttribute('data-mini-bars') === '60';
  }, null, { timeout: 90000 }).catch(async () => {
    console.log('DEBUG 2330 mini:', JSON.stringify(await miniState(page, '#ranking-list', '2330')));
    throw new Error('2330 mini never drew 60 bars');
  });
  const s = await miniState(page, '#ranking-list', '2330');
  console.log('Mon 2330:', JSON.stringify(s));
  check('(a) 2330 mini drawn', s.drawn);
  check('(a) 2330 mini bars = 60', s.bars === '60', s.bars);
  check('(a) last bar = today forming 2026-12-21', s.last === '2026-12-21', s.last);
  check('(b) MA10 overlay flag on', s.ma10 === '1', s.ma10);
  check('(b) MA10 amber pixels present', s.amber > 10, s.amber);
  check('red up-candles present', s.red > 20, s.red);
  check('green down-candles present', s.green > 20, s.green);
  check('(c) caption 近3月', s.caption === '近3月', s.caption);

  // (d) day candle beside it still drawn (2330: open 2110 -> last 2135, red body)
  const day = await page.evaluate(() => {
    const cv = document.querySelector('#ranking-list .stock-row[data-code="2330"] canvas.day-candle');
    if (!cv) return null;
    const img = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
    let red = 0;
    for (let i = 0; i < img.length; i += 4) if (img[i] > 200 && img[i + 1] < 120 && img[i + 2] < 120 && img[i + 3] >= 40) red++;
    return { drawn: cv.classList.contains('drawn'), red };
  });
  check('(d) 2330 day candle drawn', day && day.drawn);
  check('(d) 2330 day candle red body', day && day.red > 20, day && day.red);

  // 2301 on Monday: 12 completed + forming = 13 -> caption 13日
  await page.waitForFunction(() => {
    const cv = document.querySelector('#ranking-list canvas.mini-kbars[data-mini-code="2301"]');
    return cv && cv.getAttribute('data-mini-bars') === '13';
  }, null, { timeout: 90000 }).catch(() => {});
  const s2301 = await miniState(page, '#ranking-list', '2301');
  console.log('Mon 2301:', JSON.stringify(s2301));
  check('2301 Monday bars = 13 (12 + forming)', s2301.bars === '13', s2301.bars);
  check('2301 Monday last = 2026-12-21', s2301.last === '2026-12-21', s2301.last);
  check('2301 Monday caption 13日', s2301.caption === '13日', s2301.caption);

  // Layout guards
  const layout = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth,
    rowH: document.querySelector('#ranking-list .stock-row[data-code="2330"]').getBoundingClientRect().height,
    rows: document.querySelectorAll('#ranking-list .stock-row').length,
    minis: document.querySelectorAll('#ranking-list canvas.mini-kbars').length,
    caps: document.querySelectorAll('#ranking-list .mini-cap').length
  }));
  check('no horizontal overflow @390', layout.scrollW <= layout.innerW, layout.scrollW + '>' + layout.innerW);
  check('row height stays compact (<76px)', layout.rowH < 76, layout.rowH);
  check('every ranking row has mini + caption', layout.minis === layout.rows && layout.caps === layout.rows, layout.minis + '/' + layout.caps + '/' + layout.rows);

  // Watch tile mini
  await page.evaluate(() => { const t = document.querySelector('[data-view="watch"]'); if (t) t.click(); });
  await page.waitForFunction(() => {
    const cv = document.querySelector('.watch-tile[data-code="2330"] canvas.mini-kbars');
    return cv && cv.getAttribute('data-mini-bars') === '60';
  }, null, { timeout: 60000 }).catch(() => {});
  const w = await miniState(page, '.watch-tile[data-code="2330"]', '2330');
  console.log('Watch 2330:', JSON.stringify(w));
  check('watch tile 2330 mini drawn 60', w && w.drawn && w.bars === '60', w && w.bars);
  check('watch tile caption 近3月', w && w.caption === '近3月', w && w.caption);

  // Screenshot: ranking row close-up
  await page.evaluate(() => { const t = document.querySelector('[data-view="home"]'); if (t) t.click(); });
  await page.waitForTimeout(800);
  const row = await page.$('#ranking-list .stock-row[data-code="2330"]');
  await row.scrollIntoViewIfNeeded();
  await page.waitForTimeout(600);
  await row.screenshot({ path: 'tests/shot-mini-daily.png' });
  console.log('screenshot: tests/shot-mini-daily.png');

  // Row tap still opens detail
  await page.evaluate(() => document.querySelector('#ranking-list .stock-row[data-code="2330"]').click());
  await page.waitForFunction(() => {
    const d = document.querySelector('#view-detail');
    return d && !d.classList.contains('hidden') && d.textContent.includes('台積電');
  }, null, { timeout: 90000 }).catch(() => {});
  check('row tap opens detail', await page.evaluate(() => {
    const d = document.querySelector('#view-detail');
    return !!(d && !d.classList.contains('hidden') && d.textContent.includes('台積電'));
  }));
  await ctx.close();
}

// ---------- Scenario B: Saturday 2026-12-19 10:00 Taipei (weekend) ----------
const SAT_EPOCH = Date.UTC(2026, 11, 19, 2, 0, 0) / 1000;
const FRI_CLOSE_EPOCH = Date.UTC(2026, 11, 18, 5, 30, 0) / 1000;
{
  const { ctx, page } = await scenario({ fixedMs: SAT_EPOCH * 1000, quoteEpoch: FRI_CLOSE_EPOCH, todayIso: '2026-12-19' });
  await page.waitForFunction(() => {
    const cv = document.querySelector('#ranking-list canvas.mini-kbars[data-mini-code="2330"]');
    return cv && cv.getAttribute('data-mini-bars') === '60';
  }, null, { timeout: 90000 }).catch(async () => {
    console.log('DEBUG Sat 2330 mini:', JSON.stringify(await miniState(page, '#ranking-list', '2330')));
    throw new Error('Sat 2330 mini never drew');
  });
  const s = await miniState(page, '#ranking-list', '2330');
  console.log('Sat 2330:', JSON.stringify(s));
  check('(e) weekend last bar = 2026-12-18 (no phantom)', s.last === '2026-12-18', s.last);
  check('(e) weekend bars = 60', s.bars === '60', s.bars);
  check('(e) weekend caption 近3月', s.caption === '近3月', s.caption);

  await page.waitForFunction(() => {
    const cv = document.querySelector('#ranking-list canvas.mini-kbars[data-mini-code="2301"]');
    return cv && cv.getAttribute('data-mini-bars') === '12';
  }, null, { timeout: 90000 }).catch(() => {});
  const s2301 = await miniState(page, '#ranking-list', '2301');
  console.log('Sat 2301:', JSON.stringify(s2301));
  check('(f) 12-bar code bars = 12', s2301.bars === '12', s2301.bars);
  check('(f) 12-bar code caption 12日', s2301.caption === '12日', s2301.caption);
  check('(f) 12-bar code last = 2026-12-18', s2301.last === '2026-12-18', s2301.last);
  await ctx.close();
}

await browser.close();
server.close();
console.log('\nmini-daily-test: pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);

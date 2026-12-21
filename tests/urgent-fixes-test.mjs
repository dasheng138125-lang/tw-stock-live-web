// Urgent fixes v1.1.28 / SW v37 (2026-12-21 perf measurement findings):
// F1 first-visit nameindex cache poisoning (fallback never cached,
//    trade-value acceptance, poisoned-cache heal, MI_INDEX retry in
//    pool build, OTC-only pool never cached/accepted),
// F2 FinMind USStockPrice capitalized fields parse + score + cache,
// F3 FinMind bulk TaiwanStockPrice (HTTP 400) no longer attempted,
// F4 T86 unpublished-day negative cache (one probe per window),
// F7 loadOtcSnapIndex in-flight dedupe + maybeSettle quote skip.
// Run: node tests/urgent-fixes-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra != null ? '| ' + extra : ''); }
}

// ---------- fixtures ----------
const SECTOR = { industries: [
  { name: '半導體業', group: '電子', stocks: [] },
  { name: '其他業', group: '其他', stocks: [] }
]};
for (let i = 0; i < 350; i++) SECTOR.industries[0].stocks.push({ code: String(2000 + i), name: '上市' + i, ex: 'tse' });
for (let i = 0; i < 350; i++) SECTOR.industries[1].stocks.push({ code: String(6000 + i), name: '上櫃' + i, ex: 'otc' });

function miIndexFixture(nListed, withValue) {
  const data = [];
  for (let i = 0; i < nListed; i++) {
    data.push([String(2000 + i), '上市' + i, '100.00', i < withValue ? String(1000000000 - i * 1000000) : '0']);
  }
  return { tables: [{ title: '115年12月21日 每日收盤行情', fields: ['證券代號', '證券名稱', '收盤價', '成交金額'], data }] };
}
function usRows(n) {
  const rows = [];
  let d = new Date(Date.UTC(2026, 5, 1));
  let px = 200;
  while (rows.length < n) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      px = px * (1 + 0.001 + Math.sin(rows.length / 7) * 0.004);
      const iso = d.toISOString().slice(0, 10);
      // Real FinMind USStockPrice shape (verified live 2026-12-21):
      // capitalized OHLCV + Adj_Close that must not shadow Close.
      rows.push({ date: iso, stock_id: 'AAPL', Adj_Close: px * 0.5, Close: +px.toFixed(2),
        High: +(px * 1.01).toFixed(2), Low: +(px * 0.99).toFixed(2), Open: +(px * 0.998).toFixed(2),
        Volume: 40000000 + rows.length * 1000 });
    }
    d = new Date(d.getTime() + 86400000);
  }
  return rows;
}
const T86_PUBLISHED = { stat: 'OK', date: '20261218', data: [
  ['2330', '台積電', '0', '0', '1000000', '0', '0', '0', '0', '0', '500000', '200000', '0', '0', '0', '0', '0', '0', '1700000']
]};
const T86_UNPUBLISHED = { stat: '很抱歉，沒有符合條件的資料!', data: [] };

// ---------- sandbox env ----------
function makeEnv(routes) {
  const counts = {};
  const log = [];
  const lsStore = new Map();
  const idbStore = new Map();
  const fetchStub = async (url) => {
    const u = String(url);
    log.push(u);
    const key = Object.keys(routes).find(k => u.includes(k));
    counts[key || 'other'] = (counts[key || 'other'] || 0) + 1;
    const handler = key ? routes[key] : null;
    const out = handler ? await handler(u, counts[key]) : null;
    if (out == null) throw new Error('no route ' + u);
    if (out.__throw) throw new Error(out.__throw);
    return { ok: true, status: 200, text: async () => (typeof out === 'string' ? out : JSON.stringify(out)) };
  };
  const localStorage = {
    getItem: k => (lsStore.has(k) ? lsStore.get(k) : null),
    setItem: (k, v) => lsStore.set(k, String(v)),
    removeItem: k => lsStore.delete(k)
  };
  const indexedDB = {
    open() {
      const req = {};
      setTimeout(() => {
        req.result = {
          createObjectStore() {},
          transaction() {
            return { objectStore: () => ({
              get(k) { const r = {}; setTimeout(() => { r.result = idbStore.has(k) ? idbStore.get(k) : undefined; r.onsuccess && r.onsuccess(); }, 0); return r; },
              put(v, k) { const r = {}; setTimeout(() => { idbStore.set(k, v); }, 0); return r; }
            }), oncomplete: null, onerror: null, onabort: null };
          }
        };
        // fire complete for puts via microtask chain is unnecessary:
        // data.js resolves put on tx.oncomplete OR its 2s race; emulate:
        const origTx = req.result.transaction.bind(req.result);
        req.result.transaction = (...a) => { const tx = origTx(...a); setTimeout(() => tx.oncomplete && tx.oncomplete(), 1); return tx; };
        req.onsuccess && req.onsuccess();
      }, 0);
      return req;
    }
  };
  const sandbox = { console, Intl, Date, Math, JSON, Set, Map, Promise, setTimeout, clearTimeout,
    AbortController, fetch: fetchStub, localStorage, indexedDB };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const load = f => vm.runInContext(fs.readFileSync(new URL('../js/' + f, import.meta.url), 'utf8'), sandbox, { filename: f });
  for (const f of ['indicators.js', 'score.js', 'livejudge.js', 'data.js']) load(f);
  return { D: sandbox.TwData, Indicators: sandbox.Indicators, BullBear: sandbox.BullBear,
    counts, log, lsStore, idbStore };
}
const baseRoutes = {
  'sector_map.json': () => SECTOR,
  'MI_INDEX': () => miIndexFixture(600, 590),
  'otc-bars/index.json': () => ({ generatedAt: '2026-12-21T00:00:00Z', dates: ['2026-12-18', '2026-12-21'], codes: ['6000'] }),
  'T86': () => T86_UNPUBLISHED,
  'USStockPrice': () => ({ msg: 'success', status: 200, data: usRows(150) }),
  'ws.api.cnyes.com': (u) => {
    const syms = decodeURIComponent(u.split('/quotes/')[1] || '').split(',');
    return { data: syms.map(s => {
      const code = s.split(':')[1];
      return { '200010': code, '200009': '上櫃' + code, '6': 50, '21': 49, '200007': 1797830000,
        '200013': 1000, '200067': 50000000 - (parseInt(code, 10) % 350) * 100000, '800013': s,
        '19': 49.5, '12': 50.5, '13': 49.2, '56': 2.04 };
    }) };
  }
};
const poisonedEntries = () => {
  const out = [];
  for (let i = 0; i < 350; i++) out.push({ code: String(2000 + i), name: '上市' + i, ex: 'tse', close: null, tradeValue: 0, date: null });
  for (let i = 0; i < 350; i++) out.push({ code: String(6000 + i), name: '上櫃' + i, ex: 'otc', close: null, tradeValue: 0, date: null });
  return out;
};

// ---------- F1 acceptance (pure) ----------
{
  const { D } = makeEnv(baseRoutes);
  check('F1 acceptance rejects all-zero fallback', D.nameIndexAcceptable(poisonedEntries()) === false);
  const healthy = poisonedEntries().map((e, i) => e.ex === 'tse' ? { ...e, tradeValue: 1e9 - i } : e);
  check('F1 acceptance accepts healthy MI_INDEX index', D.nameIndexAcceptable(healthy) === true);
  const cov = D.nameIndexCoverage(healthy);
  check('F1 coverage counts', cov.total === 700 && cov.listed === 350 && cov.withValue === 350, JSON.stringify(cov));
  const thin = poisonedEntries().map((e, i) => (e.ex === 'tse' && i < 100) ? { ...e, tradeValue: 5 } : e);
  check('F1 acceptance rejects <50% listed coverage', D.nameIndexAcceptable(thin) === false);
  const few = poisonedEntries().slice(0, 400).map(e => ({ ...e, tradeValue: 5 }));
  check('F1 acceptance rejects <=500 entries', D.nameIndexAcceptable(few) === false);
}

// ---------- F1 poisoned cache heal ----------
{
  const env = makeEnv(baseRoutes);
  const { D, lsStore, counts } = env;
  lsStore.set('twweb_nameindex', JSON.stringify({ date: D.todayIso(), entries: poisonedEntries() }));
  const entries = await D.fetchNameIndex();
  check('F1 poisoned cache rejected, MI_INDEX refetched', counts['MI_INDEX'] === 1, JSON.stringify(counts));
  check('F1 healed entries acceptable', D.nameIndexAcceptable(entries) === true);
  const cached = JSON.parse(lsStore.get('twweb_nameindex'));
  check('F1 healed cache persisted acceptable', D.nameIndexAcceptable(cached.entries) === true);
  const again = await D.fetchNameIndex();
  check('F1 healed cache served without refetch', counts['MI_INDEX'] === 1 && again.length === entries.length);
}

// ---------- F1 fallback never cached ----------
{
  let miCalls = 0;
  const env = makeEnv({ ...baseRoutes, 'MI_INDEX': () => (++miCalls === 1 ? { __throw: 'aborted' } : miIndexFixture(600, 590)) });
  const { D, lsStore } = env;
  const first = await D.fetchNameIndex();
  check('F1 fallback returns names on MI_INDEX failure', first.length > 500);
  check('F1 fallback NOT cached', !lsStore.has('twweb_nameindex'));
  const second = await D.fetchNameIndex();
  check('F1 next call retries MI_INDEX', miCalls === 2, miCalls);
  check('F1 retry caches real index', D.nameIndexAcceptable(second) && lsStore.has('twweb_nameindex'));
}

// ---------- F1 in-flight dedupe ----------
{
  const env = makeEnv(baseRoutes);
  const [a, b, c] = await Promise.all([env.D.fetchNameIndex(), env.D.fetchNameIndex(), env.D.fetchNameIndex()]);
  check('F1 nameIndex in-flight dedupe (1 MI_INDEX)', env.counts['MI_INDEX'] === 1, JSON.stringify(env.counts));
  check('F1 dedupe shares result', a === b && b === c);
}

// ---------- F1c pool retry + F3 no bulk + pool cache guard ----------
{
  let miCalls = 0;
  const env = makeEnv({ ...baseRoutes, 'MI_INDEX': () => (++miCalls === 1 ? { __throw: 'aborted' } : miIndexFixture(600, 590)) });
  const pool = await env.D.fetchTurnoverPool();
  check('F1c pool retries MI_INDEX once', miCalls === 2, miCalls);
  check('F1c pool contains listed codes', pool.some(p => p.ex === 'tse'), 'tse=' + pool.filter(p => p.ex === 'tse').length);
  check('F1c pool size 200', pool.length === 200, pool.length);
  check('F3 no FinMind bulk attempt', !env.log.some(u => u.includes('dataset=TaiwanStockPrice&start_date')), env.log.filter(u => u.includes('finmind')).join(','));
  const cachedPool = JSON.parse(env.lsStore.get('twweb_pool'));
  check('F1c cached pool has listed entries', cachedPool.pool.some(p => p.ex === 'tse'));
}
{
  // OTC-only pool cache (poisoning artifact) must not be accepted.
  const env = makeEnv(baseRoutes);
  const otcOnly = [];
  for (let i = 0; i < 160; i++) otcOnly.push({ code: String(6000 + i), name: '上櫃' + i, ex: 'otc', prevValue: 1e8 - i });
  env.lsStore.set('twweb_pool', JSON.stringify({ date: '2026-12-21', size: 200, pool: otcOnly }));
  const pool = await env.D.fetchTurnoverPool();
  check('F1 OTC-only pool cache rejected + rebuilt', pool.some(p => p.ex === 'tse') && pool.length === 200,
    'tse=' + pool.filter(p => p.ex === 'tse').length + ' len=' + pool.length);
}
{
  // MI_INDEX permanently down: pool degrades OTC-only but is NOT cached.
  const env = makeEnv({ ...baseRoutes, 'MI_INDEX': () => ({ __throw: 'down' }) });
  const pool = await env.D.fetchTurnoverPool();
  check('F1 MI_INDEX down -> OTC-only pool returned', pool.length > 0 && !pool.some(p => p.ex === 'tse'));
  check('F1 OTC-only pool NOT cached', !env.lsStore.has('twweb_pool'));
  check('F1 MI_INDEX down -> nameindex NOT cached', !env.lsStore.has('twweb_nameindex'));
}

// ---------- F2 US bars parse + score + cache ----------
{
  const env = makeEnv(baseRoutes);
  const { D, Indicators, BullBear } = env;
  const rows = usRows(150);
  const bars = D.parseFinmindBars(rows);
  check('F2 capitalized US payload parses all rows', bars.length === 150, bars.length);
  const last = bars[bars.length - 1], src = rows[rows.length - 1];
  check('F2 fields mapped (Close not Adj_Close)', last.close === src.Close && last.open === src.Open &&
    last.high === src.High && last.low === src.Low && last.volumeShares === src.Volume,
    JSON.stringify(last));
  const twBars = D.parseFinmindBars([{ date: '2026-12-18', open: 100, max: 105, min: 99, close: 104, Trading_Volume: 12345 }]);
  check('F2 Taiwan schema still parses', twBars.length === 1 && twBars[0].high === 105 && twBars[0].volumeShares === 12345);
  const weird = D.parseFinmindBars([{ DATE: '2026-12-18', CLOSE: 10, OPEN: 9, HIGH: 11, LOW: 8, VOLUME: 777 }]);
  check('F2 case-insensitive fallback parses', weird.length === 1 && weird[0].close === 10 && weird[0].volumeShares === 777);
  const ind = Indicators.compute(bars);
  const score = BullBear.score(bars, ind, null);
  check('F2 US score computed 0-100', score && typeof score.total === 'number' && score.total >= 0 && score.total <= 100,
    JSON.stringify(score && score.total));
  const usBars = await D.fetchUsBars('AAPL', 'STOCK');
  check('F2 fetchUsBars returns bars', usBars.length === 150, usBars.length);
  const fmCount = env.counts['USStockPrice'];
  const usBars2 = await D.fetchUsBars('AAPL', 'STOCK');
  check('F2 US bars cached (no refetch)', env.counts['USStockPrice'] === fmCount && usBars2.length === 150,
    'fm=' + env.counts['USStockPrice'] + ' vs ' + fmCount);
  const q = await D.fetchUsQuote({ symbol: '^GSPC', kind: 'INDEX', yahooSymbol: '^GSPC' });
  check('F2 US index quote from capitalized bars', !!q && q.price === src.Close, JSON.stringify(q && q.price));
}

// ---------- F4 T86 negative cache ----------
{
  const env = makeEnv(baseRoutes);
  const { D, counts, lsStore } = env;
  const results = [];
  for (let i = 0; i < 5; i++) results.push(await D.fetchT86Day('2026-12-21'));
  const parallel = await Promise.all([D.fetchT86Day('2026-12-21'), D.fetchT86Day('2026-12-21'), D.fetchT86Day('2026-12-21')]);
  check('F4 unpublished date probed once', counts['T86'] === 1, JSON.stringify(counts));
  check('F4 unpublished returns null', results.every(r => r === null) && parallel.every(r => r === null));
  check('F4 negative cache hit', D.t86NegHit('2026-12-21') === true);
  const neg = JSON.parse(lsStore.get('twweb_t86_neg_v1'));
  check('F4 LS negative cache ~30min', neg['2026-12-21'] > Date.now() + 25 * 60000 && neg['2026-12-21'] < Date.now() + 31 * 60000);
  await D.fetchT86Day('2026-12-20');
  check('F4 different date gets its own probe', counts['T86'] === 2, JSON.stringify(counts));
}
{
  const env = makeEnv({ ...baseRoutes, 'T86': () => T86_PUBLISHED });
  const day = await env.D.fetchT86Day('2026-12-18');
  check('F4 published day parses', !!day && day.rows['2330'] && day.rows['2330'].foreignLots === 1000, JSON.stringify(day && day.rows['2330']));
  await env.D.fetchT86Day('2026-12-18');
  check('F4 published day cached (1 probe)', env.counts['T86'] === 1, JSON.stringify(env.counts));
  check('F4 published day not negative-cached', env.D.t86NegHit('2026-12-18') === false);
}
{
  // Transport failure (unpublished body without ACAO rejects in browser)
  const env = makeEnv({ ...baseRoutes, 'T86': () => ({ __throw: 'Failed to fetch' }) });
  const r1 = await env.D.fetchT86Day('2026-12-21');
  const r2 = await env.D.fetchT86Day('2026-12-21');
  check('F4 fetch failure -> null + single probe', r1 === null && r2 === null && env.counts['T86'] === 1, JSON.stringify(env.counts));
}

// ---------- F7 dedupes ----------
{
  const env = makeEnv(baseRoutes);
  const idx = await Promise.all(Array.from({ length: 12 }, () => env.D.loadOtcSnapIndex()));
  check('F7 loadOtcSnapIndex 12 parallel -> 1 fetch', env.counts['otc-bars/index.json'] === 1, JSON.stringify(env.counts));
  check('F7 loadOtcSnapIndex result shared', idx.every(x => x && x.codes.has('6000')));
  await env.D.loadOtcSnapIndex();
  check('F7 loadOtcSnapIndex cached after load', env.counts['otc-bars/index.json'] === 1);
}
{
  const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const settle = app.slice(app.indexOf('async function maybeSettle'), app.indexOf('async function penguinPreview'));
  check('F7 maybeSettle skips refresh <30s', settle.includes('Date.now() - lastFullQuoteAt >= 30000') && settle.includes('await refreshQuotes()'));
  check('F7 boot pool paint requires listed entries', app.includes("poolCache.pool.some(p => p.ex === 'tse')"));
  const data = fs.readFileSync(new URL('../js/data.js', import.meta.url), 'utf8');
  check('F3 finmindBulkPrices removed', !data.includes('finmindBulkPrices'));
  check('F1 fallback cache write gated', data.includes('if (miOk && nameIndexAcceptable(entries))'));
  check('F4 negative cache wired', data.includes("LS.get('t86_neg_v1'") && data.includes('t86NegSet(isoDate)'));
}

console.log(`URGENT-FIXES pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);

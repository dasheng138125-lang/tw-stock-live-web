// Service worker: caches ONLY the static shell so the app opens instantly.
// Live market data always goes to the network — never served stale as fresh.
// v9: network-first for HTML/CSS/JS so a deploy reaches returning visitors
// on the very next load (no stale-CSS layout bugs); cache is offline fallback.
// v14: 日韓股市合併一格（user 2026-12-20）.
// v13: 當沖候選 compute never blocks UI (chunked yields + light screen bars + resumable progress cache).
// v12: 當沖候選 (day-trade screen) + single daily candle in ranking rows.
// v11: mini intraday 15-min K-bars in ranking rows / watch tiles.
// v10: OTC bars snapshot (data/otc-bars/) — index network-first, per-stock
// files cache-first keyed by the exact ?g=<generatedAt> URL so a regenerated
// snapshot never mixes a new date axis with stale per-stock arrays.
// v28: day-trade picks card removed (user 2026-12-21) — card, nightly screen, stage checks and js/daytrade.js deleted; stored archive untouched.
const CACHE = 'twstock-web-v28';
const SHELL = [
  './', './index.html', './css/app.css?v=28',
  './js/indicators.js?v=28', './js/score.js?v=28', './js/verdict.js?v=28', './js/livejudge.js?v=28', './js/intradaysignals.js?v=28', './js/tightwatch.js?v=28',
  './js/weeklypicks.js?v=28', './js/paper.js?v=28', './js/data.js?v=28', './js/chart.js?v=28', './js/app.js?v=28',
  './assets/icon-180.png', './assets/icon-192.png', './assets/icon-512.png',
  './data/sector_map.json', './data/industry_map.json', './data/tdcc-snapshot.json', './data/index-bars.json', './manifest.webmanifest'
];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
  ).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return; // live data: network only
  if (url.pathname.includes('/data/otc-bars/')) {
    if (url.pathname.endsWith('index.json')) {
      e.respondWith(
        fetch(e.request).then(resp => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE).then(c => c.put(e.request, copy));
          }
          return resp;
        }).catch(() => caches.match(e.request, { ignoreSearch: true }))
      );
    } else {
      e.respondWith(
        caches.match(e.request).then(hit => hit || fetch(e.request).then(resp => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE).then(c => c.put(e.request, copy));
          }
          return resp;
        }))
      );
    }
    return;
  }
  const isShellCode = /\.(html|css|js)$/.test(url.pathname) || url.pathname.endsWith('/');
  if (isShellCode) {
    // network-first: fresh code wins; cache only when offline
    e.respondWith(
      fetch(e.request).then(resp => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
        }
        return resp;
      }).catch(() => caches.match(e.request, { ignoreSearch: true }))
    );
    return;
  }
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then(hit => {
      const net = fetch(e.request).then(resp => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
        }
        return resp;
      }).catch(() => hit);
      return hit || net;
    })
  );
});

// Service worker: caches ONLY the static shell so the app opens instantly.
// Live market data always goes to the network — never served stale as fresh.
const CACHE = 'twstock-web-v5';
const SHELL = [
  './', './index.html', './css/app.css',
  './js/indicators.js', './js/score.js', './js/verdict.js', './js/livejudge.js', './js/intradaysignals.js',
  './js/weeklypicks.js', './js/paper.js', './js/data.js', './js/chart.js', './js/app.js',
  './assets/icon-180.png', './assets/icon-192.png', './assets/icon-512.png',
  './data/sector_map.json', './data/tdcc-snapshot.json', './manifest.webmanifest'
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

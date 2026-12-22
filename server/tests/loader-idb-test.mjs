// File-backed IndexedDB shim checks (2026-12-22 tick speedup):
// data.js caches daily bars in IDB; without a shim Node refetched
// 6 months x ~200 stocks every tick. Verify the exact IDB subset
// data.js uses: open/onupgradeneeded/createObjectStore/tx get/put,
// persistence across flush + reload of the cache file.
import fs from 'node:fs';
import path from 'node:path';
import { flushLocalStorage, STATE_DIR } from '../loader.mjs';

let pass = 0, fail = 0;
const ok = (c, n) => { if (c) pass++; else { fail++; console.log('FAIL', n); } };

function openDb() {
  return new Promise(resolve => {
    const req = indexedDB.open('twweb_cache', 1);
    req.onupgradeneeded = () => { req.result.createObjectStore('kv'); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}
const db = await openDb();
ok(!!db, 'idb open resolves db');
const put = (k, v) => new Promise(resolve => {
  const tx = db.transaction('kv', 'readwrite');
  tx.objectStore('kv').put(v, k);
  tx.oncomplete = () => resolve(true);
  tx.onerror = () => resolve(false);
});
const get = k => new Promise(resolve => {
  const req = db.transaction('kv', 'readonly').objectStore('kv').get(k);
  req.onsuccess = () => resolve(req.result != null ? req.result : null);
  req.onerror = () => resolve(null);
});

ok(await get('__idb_test_missing__') === null, 'missing key -> null');
ok(await put('__idb_test__', { savedDate: '2026-12-22', bars: [{ date: '2026-12-21', close: 1 }] }), 'put completes');
const v = await get('__idb_test__');
ok(v && v.bars.length === 1 && v.bars[0].close === 1, 'get roundtrip');
flushLocalStorage();
const file = path.join(STATE_DIR, 'idb_cache.json');
const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
ok(onDisk.__idb_test__ && onDisk.__idb_test__.savedDate === '2026-12-22', 'persisted to idb_cache.json');
// Clean the probe key back out of the live cache.
delete onDisk.__idb_test__;
fs.writeFileSync(file, JSON.stringify(onDisk));
console.log(`loader-idb-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

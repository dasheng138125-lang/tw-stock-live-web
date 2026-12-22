// Open-session minute chart fix (2026-12-22 user report 09:01:
// 3715 detail header live but chart still 12/21). Root cause chain:
// Cnyes returns only today's forming bars at the open (1–4 points);
// fetchMinutes required >=5, MinuteStore save/latest required >=5,
// so the fetch was discarded and yesterday's stored session rendered
// silently; detail minutes also loaded only once on page open.
// Run: node tests/minutes-open-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra); }
}

const nowSec = Math.floor(Date.now() / 1000);
// Two forming bars "today" (relative to real clock so todayIso matches).
const payload = { data: {
  t: [nowSec - 120, nowSec - 60],
  o: [154, 154.5], h: [155, 155], l: [153.5, 154], c: [154.5, 154.5], v: [100, 80],
} };
const store = new Map();
const sandbox = {
  console, Intl, Date, Math, JSON, Set, Map, Promise, setTimeout, clearTimeout, AbortController,
  fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify(payload), json: async () => payload }),
  localStorage: {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  },
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
for (const f of ['livejudge.js', 'data.js']) {
  vm.runInContext(fs.readFileSync(new URL('../js/' + f, import.meta.url), 'utf8'), sandbox, { filename: f });
}
const D = sandbox.TwData;
check('data module exported', !!D, Object.keys(sandbox).join(','));
if (D && D.fetchTwMinutes) {
  const m = await D.fetchTwMinutes('3715', 'tse', 155.5);
  check('fetchMinutes accepts 2 forming bars today', !!(m && m.points.length === 2),
    'got ' + (m ? m.points.length : 'null'));
}

// Source-level guards for the MinuteStore / refresh halves (app.js is
// a full page script; assert the fixed gates are present).
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
check('MinuteStore.save keeps today from 1 bar', app.includes("iso === D.todayIso()) days[iso] = arr"));
check('MinuteStore.latest returns today from 1 bar', app.includes("iso === D.todayIso() && points.length >= 1"));
check('detail minutes periodic refresh wired', app.includes('S.detailMinutesRefresh') && app.includes('detailMinutesRefresh()'));
check('stale-date in-session label', app.includes('今日分時資料更新中'));

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

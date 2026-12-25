// Previous-session feed display (user 2026-12-24 00:05): after
// midnight 開口多 went 0 檔「資料未到」 because feed.date (12/23) !==
// today (12/24). Before 09:00 / weekends the previous trading day's
// feed stays displayed (labeled 前一交易日）; flips at 09:00.
// Run: node tests/feed-prev-session-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const sandbox = { console, Intl, Date, Math, JSON, Set, Map, Promise, setTimeout, clearTimeout, AbortController };
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
const load = f => vm.runInContext(
  fs.readFileSync(new URL('../js/' + f, import.meta.url), 'utf8'), sandbox, { filename: f });
for (const f of ['indicators.js', 'score.js', 'verdict.js', 'livejudge.js', 'paper.js', 'weeklypicks.js', 'data.js']) load(f);
const D = sandbox.TwData;

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra != null ? '| ' + extra : ''); }
}
// Taipei wall time -> epoch sec (Taipei = UTC+8, no DST)
const tp = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h - 8, mi) / 1000;

// 2026-12-23 Wed session, feed dated 12/23.
check('midnight 12/24 00:05 feed 12/23 = prev',
  D.feedSessionState('2026-12-23', tp(2026, 12, 24, 0, 5)) === 'prev');
check('displaySession at 00:05 = 12/23',
  D.displaySessionIso(tp(2026, 12, 24, 0, 5)) === '2026-12-23');
check('pre-open 08:59 still prev',
  D.feedSessionState('2026-12-23', tp(2026, 12, 24, 8, 59)) === 'prev');
check('09:00 no data yet: yesterday feed prev (labeled)',
  D.feedSessionState('2026-12-23', tp(2026, 12, 24, 9, 0)) === 'prev');
check('displaySession 09:00 = today',
  D.displaySessionIso(tp(2026, 12, 24, 9, 0)) === '2026-12-24');
check('in-session 10:00 today feed = today',
  D.feedSessionState('2026-12-24', tp(2026, 12, 24, 10, 0)) === 'today');
check('evening 21:00 today feed = today',
  D.feedSessionState('2026-12-23', tp(2026, 12, 23, 21, 0)) === 'today');
// Weekend: Fri 12/25 feed shown Sat/Sun, Mon pre-open; Mon 09:00 stale.
check('Sat feed Fri = prev', D.feedSessionState('2026-12-25', tp(2026, 12, 26, 15, 0)) === 'prev');
check('Sun displaySession = Fri', D.displaySessionIso(tp(2026, 12, 27, 15, 0)) === '2026-12-25');
check('Mon 08:00 feed Fri = prev', D.feedSessionState('2026-12-25', tp(2026, 12, 28, 8, 0)) === 'prev');
check('Mon 09:00 no-data-yet feed Fri = prev', D.feedSessionState('2026-12-25', tp(2026, 12, 28, 9, 0)) === 'prev');
check('holiday Thu 09:03 feed Wed = prev', D.feedSessionState('2026-12-24', tp(2026, 12, 25, 9, 3)) === 'prev');
// Holiday lag: feed Wed, Thu+Fri holiday, Sat still prev (within 7d).
check('holiday lag Sat feed Wed = prev', D.feedSessionState('2026-12-23', tp(2026, 12, 26, 12, 0)) === 'prev');
check('too old feed stale', D.feedSessionState('2026-12-14', tp(2026, 12, 24, 0, 5)) === 'stale');
check('future feed stale', D.feedSessionState('2026-12-25', tp(2026, 12, 24, 0, 5)) === 'stale');
check('null feed stale', D.feedSessionState(null, tp(2026, 12, 24, 0, 5)) === 'stale');

// Real feed at simulated midnight: gap ranking must be non-empty
// (the exact user screenshot: 開口多 0 檔 at 00:05).
const feed = D.normalizeFeed(JSON.parse(
  fs.readFileSync(new URL('../data/live_feed.json', import.meta.url), 'utf8')));
const fd = feed.date.split('-').map(Number);
const midnight = tp(fd[0], fd[1], fd[2] + 1, 9, 3); // next day 09:03, no data yet (holiday)
check('real feed prev next-day 09:03', D.feedSessionState(feed.date, midnight) === 'prev', feed.date);
const rows = (feed.pool || []).map(p => ({ code: p.code, name: p.name, ex: p.ex }));
const gr = D.gapRankings(rows, code => {
  const e = feed.signalsByCode[String(code).toUpperCase()];
  return e ? D.gapPctOfBars(e.bars5, midnight) : null;
});
check('gap long non-empty prev-session', gr.long.length > 0, gr.long.length);
check('gap short non-empty prev-session', gr.short.length > 0, gr.short.length);
console.log('gap long/short at midnight:', gr.long.length, gr.short.length,
  'top long', gr.long[0] && (gr.long[0].r.code + ' ' + gr.long[0].gap.toFixed(2) + '%'));

// app.js wiring: display gate used, live gate untouched for scans.
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
check('feedGapPctOf uses feedDisplay', /function feedGapPctOf\(code\) \{\s*\n\s*if \(!feedDisplay\(\)/.test(app));
check('ranking note labels 前一交易日', app.includes("feedDateLabel() + ' ' + S.feed.generatedAtHm"));
check('checkScans still live-gated', /function checkScans\(\) \{[\s\S]{0,400}?if \(feedFresh\(\)\) return;/.test(app));
check('signal state keyed by sessionIso', app.includes("st.date !== sessionIso()"));

console.log(pass + '/' + (pass + fail) + ' pass');
process.exit(fail ? 1 : 0);

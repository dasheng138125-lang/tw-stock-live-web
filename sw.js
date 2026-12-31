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
// v29: server sync feed (2026-12-21) — web renders shared server picks/alerts/signals/penguin when live_feed.json is fresh.
// v31: scan pool expanded 成交值 Top100 -> Top200 (user 2026-12-21 12:42) — 卡位提醒/penguin/大戶/每日精選 pools, ranking Top 200, quote batches <=40 paced, pool cache size-guarded so a Top100 cache never poses as Top200; today's picks archive untouched (wider pool from next recompute).
// v30: intraday signal quality gate (user 2026-12-21) — 30-min whipsaw guard (vol ≥2.5× + ≥0.3% beyond VWAP), range-bound （盤整洗盤） markers dimmed and excluded from notifications, buy R:R <1:1 list-only （風報比低， no badge/toast), range alternation summary on detail. (App wiring rode the v29 commit; v30 ships the engine/chart/css so caches refresh.)
// v211: 緊盯通知 back to watch page right column (original layout, user 2026-12-29) — picker chips + selected rows + 今日緊盯事件 latest5, search stays on top, penguin card removed. app v175/css v120.
// v217: 兩分搶買 marker (2026-12-30) — first 2-min gap-long trigger labeled 搶買 on detail chart when 兩分K on. chart v122.
// v216: 詳情分時兩分K (2026-12-30) — detail minute chart 3-min->2-min MA5 purple line + 兩分K toggle default OFF (new show_2min_k key). chart v121/app v180.
// v215: 兩分預警 (2026-12-30) — early warning 3-min->2-min MA5 gap, default OFF (new gap2_warn key), observation only, breakout/heavy/LINE stay 4-min; feed adds gap2 (gap3 kept for old cache). intradaysignals v86/app v179.
// v210: 三分MA5 line fix (user 2026-12-29 correction) — one purple line like 四分MA5, not candles; minutes-head wrap. chart v119/app v174/css v119.
// v209: 三分K toggle on minute chart (user 2026-12-29 test) — 3-min candles with VWAP+四分MA5, persisted default on. chart v118/app v173.
// v202: 加重提醒今日限定+最新9則+跨日清空 (user 2026-12-29 46則混昨日） — heavyAlerts date filter, prev-day feed never merges into today's list, local cross-date purge, bell/badge today-only. app v166, shell versions resynced to index.
// v192: 開口多 both-lines-rising (2026-12-28) — MA>VWAP + MA & VWAP rising vs 3 bars ago; ranking/留單/heavy/LINE/penguin same definition. intradaysignals v79/data v73/app v156.
// v191: ranking chart today-session guard — weekday >=09:00 + feed prev-session carry -> fetch today minutes, never yesterday chart under today prices (2026-12-28 09:01). rankpreview v27.
// v186: 大盤留單 badge. v185: mobile ranking name 3 chars. v184: cache-update fix — shell/live fetch cache:'no-cache' revalidate (Pages max-age=600 made network-first serve HTTP-cached old index/js), precache cache:'reload'.
// v175: mobile ranking row1 order name/day-K/price/pct/mini-last (user 2026-12-26).
// v174: mobile ranking row1 left-to-right name/day-K/mini/price/pct filled, row2 gap+score only (user 2026-12-26).
// v170: heavy badge click renders penguin page first (blank-page fix).
// v169: mobile ranking intraday chart 290x68 like desktop (was full-width 40px flat) + mobile topbar no overlap (user 2026-12-26).
// v168: 明日預測 removed everywhere (user 2026-12-26): home/detail/US forecast text + yellow candle + forecast.js; ledger history kept, workflow/cron stopped.
// v167: 加重提醒 badge moved into topbar beside brand, no sticky full-width banner (user 2026-12-26 arrow spot, 不用置頂).
// v166: detail 盤中訊號 list newest->oldest, collapsed shows latest 3 (user 2026-12-25 華通2313: not morning rows).
// v129: detail loading deadline + cache fallback labeled (user 2026-12-25 高力 stuck 載入中; TWSE month fetch 6s, retry parallel cap6, insti 6s, openDetail 25s guard).
// v158: red ▲ triangle ONLY exact 突破買 type 攻擊量突破整理 (矽力6415 merged-flag flip no triangle).
// v160: attack volume restored to original yellow ▼ above detail volume bars; wide red blocks removed (detail+mini); mini keeps red bars + ▲ only 突破買.
// v159: attack volume = wide bright-red bucket column + white top edge (detail + ranking mini); 2px red 1-min bars were invisible (中磊5388 user 2026-12-25).
// v157: attack volume = red bars only; red ▲ triangle only at 突破買 price (ranking mini + detail) (user 2026-12-25 correction).
// v156: mobile ranking remove 昨收 + compact rows (user 2026-12-25).
// v155: ranking mini chart attack-volume red ▲ triangle under bar (user 2026-12-25, mini too small).
// v153: 日K買賣點 trial — detail day-K buy/sell markers (回十日/突破整理/站回十日 vs 破十日/高檔轉弱), toggle 日K買賣 (user 2026-12-25).
// v151: mobile ranking chart 40px + score badge right of row1 (user 2026-12-25).
// v150: rankpreview v14 force cache-bust (mobile ranking intraday chart) + SW SHELL versions synced to index.
// v149: 加重提醒 banner desktop grid row1 pinned above index tiles (auto-placement hid it below) + sticky below top nav.
// v145: 加重提醒量縮門檻恢復 proj>=0.9x+30分追上補推（愛普出/大聯大09:40補）+加重列去描述行 (user 2026-12-25 02:44).
// v144: 企鵝頁去框+加重最新10則更多+移除精選/卡位區 (user 2026-12-25).
// v143: 加重提醒量縮0.9門檻移除，只排ETF/金融，科技+開口多 (user 2026-12-25 02:37).
// v142: 加重提醒量縮門檻 proj>=0.9x (user 2026-12-25 02:18).
// v141: 移動停利 only after 突破買, post-breakout high-2% (user 2026-12-25 02:14).
// v128: 縮賣降級回檔觀察 (price>VWAP+gap>0 gray no-push; true sell VWAP break/death-cross+volume) + 移動停利線 day-high-2% (user 2026-12-25 大聯大賣飛).
// v126: scan extended to 13:30/52 slots from 2026-12-28 (user 2026-12-24; 12/25 closed, no backfill/false 未執行).
// v125: 開口多 excludes 金融保險 (金融股已排除 count in header; user 2026-12-24 16:17).
// v124: forecast night blend (TXF night % -> prob/avg/candle, 夜盤調整 label; user 2026-12-24 14:07).
// v123: prev-limit arrow/triangle marks PREVIOUS day candle itself (limit day), not today (user 2026-12-24 14:01).
// v122: ranking prev-limit = small triangle only, detail chart keeps arrow (user 2026-12-24 13:58).
// v121: fix prev-limit arrow vanishing post-close (isPostClose bridge bar counted as yesterday; 光聖 6442 昨跌停 regression).
// v120: prev-limit arrow thick shaft+head outline, moderate 28px detail (user 2026-12-24 標清楚就好不用誇張).
// v119: detail 技術線型評比日K prev-limit arrow enlarged 24px + drawn last (user 2026-12-24).
// v118: prev-limit arrow red (昨漲停▲) / green (昨跌停▼), not both yellow (user 2026-12-24 13:45).
// v114: 開口多 volume filter (projected <0.7x yesterday excluded, count in header; user 2026-12-24 量縮30%不要推薦) + detail header 預估量增/量縮 badge next to score.
// v113: 開口翻多 signal (gap 空->多 flip, tech push R:R-exempt) + 強勢延續 ranking (flip+gap>=1+score>=70+price>VWAP+量增, chronological) + 翻多 badge (user 2026-12-24 11:28 信邦).
// v112: 4-min K trial (user 2026-12-24 「直接改四分K試試」) — BUCKET_SEC 300->240 shared engine (signals/gap/開口/加碼買/縮賣/緊盯/detail+mini), labels 四分MA5, thresholds unchanged; revert = BUCKET_SEC back to 300.
// v109: 緊盯 eye toggle on watch tiles (user 2026-12-24; picker card removed, state/notifications unchanged).
// v108: 大盤多空評分 breakdown collapsed behind top-right 詳細 toggle (user 2026-12-24 簡潔; score/label/bar visible, desktop alignment kept).
// v107: top 卡位 banner removed (user 2026-12-24 簡潔; penguin-page list/notifications/badge unchanged).
// v87: 花枝丸 level label badge moves to left on purple line (clear of 明日預測） + card **keyword** red-bold markup (user 2026-12-23 22:41).
// v86: desktop overview alignment — 大盤走勢 spans left stack （多空評分+花枝丸）, edges flush, canvas flex-fills (user 2026-12-23 22:39).
// v85: desktop ranking inline chart half width + today's signal points list right of it (user 2026-12-23 22:39).
// v74: 十字線 crosshair (vertical+horizontal, right-axis price badge, bottom date/time badge; touch drag scrubs, mouse hover; user 2026-12-23 15:51).
// v65: 手機排行列緊縮 (gap rows squeezed at 390px, name covered).
// v64: 開口排行 (gap ranking asc |gap|, long/short sections; user 2026-12-23).
// v62: 搶買 push gate drops R:R (attack volume + tech only; user 2026-12-23 風報比低也推).
// v61: progressive axis floor 60->90 min (user 2026-12-23: 60 stretched too wide).
// v60: progressive intraday x-axis (60-min floor, +30 steps) so early 1-min line is visible instead of compressed into 12% of a fixed 270-min axis (user 2026-12-23 09:33 2330).
// v59: high label shifted right of legend.
// v58: marker chip layout — buy-family strictly below point, sell-family above, scored lane/shift de-overlap + leader lines + legend/high/low reserved rects (user 2026-12-23 markers crowded, buy/sell unreadable).
// v57: 搶買 denominator cutoff = displayed session date, not today (next-morning view of yesterday's chart used yesterday's own volume as 攻擊量 denominator, ratio <1.5 ate 09:19 搶買; header 量增/預估量 same fix; resize re-render now passes denominator).
// v56: hotfix syntax errors in app.js/chart.js from v55 gap-lane label ternaries (missing parens broke whole app).
// v55: gap lane 開口擴大 — MA5−VWAP gap ≥1% widening to intraday high after first buy = 開口擴大・第二次買點 (orange 加碼買， push tech+R:R≥2, replay labeled); repeat buys with flat gap downgraded 開口未擴大・洗盤 list-only (user 2026-12-22 22:59 4979 vs 2313). Opt-in gapLane; paper A/C frozen.
// v54: intraday line red above prev close / green below, split at crossings (user 2026-12-22 19:10 聯發科).
// v53: 搶賣 removed (user 2026-12-22 long-only) — early lane BUY-only, legacy/feed early sells filtered.
// v52: 搶買 light-red / 搶賣 light-green chips+markers (user 2026-12-22 17:48 — both amber was confusing; distinct from solid 買/賣).
// v51: 搶買 first-class in 盤中訊號通知 — pool-wide early BUY in list (amber 搶買 chip), push only with 攻擊量 (projVolRatio≥1.5) + tech + R:R≥2.
// v50: index RR <2:1 pressure alert (crossing toast + ack list + title count, re-arm ≥2:1; feed market.indexRR).
// v49: index risk-reward on home chart + index detail (badge, 低<2:1, 60d RR sparkline, stop/target levels on index K).
// v48: early-buy 攻擊量 gate — projected volume ≥1.5× yesterday actual at trigger (user 2026-12-22 chose 1.5× to test over 2×).
// v47: intraday volume subplot (1-min bars, p98 scale) + 預估量 projected full-day volume in detail header (pace curve shared with verdict 量比; pre-09:30 range + 早期預估波動大).
// v45: open-session minute chart fix — fetchMinutes/MinuteStore accept today's first 1-4 forming bars (was >=5 gate -> yesterday's chart at open), detail minutes refresh every 45s in-session, stale-date label shows 今日分時資料更新中.
// v44: server penguin buys TECH ONLY (user 2026-12-22 07:18 「企鵝一樣改成都是買科技股」) — decide opts.techOnly8 gates buys to 電子八大類 via industry_map (非科技股・高分例外 lane removed server-side, missing-industry excluded); 明日策略預覽 mirrors the rule and pre-rule saved previews are invalidated/recomputed; local/APK penguins unchanged.
// v43: server penguin starts 09:15 (user 2026-12-22 07:09) — server decision scans 09:15–13:00 (46 slots, aligned with 卡位）, grid/labels updated, local/APK penguins unchanged; strategy paper validation card （策略紙上驗證） on the penguin page: A vs C forward paper ledgers from data/paper_validation.json, 10 trading days from 2026-12-22.
// v42: MA5×VWAP intraday signal (user 2026-12-21 20:28 「用5分K的MA5做」) — 五分MA站上/跌破均價線： MA5 of 5-min closes crossing VWAP (earliest 09:30), same whipsaw/range/follow-through/R:R gates with MA5-vs-VWAP distances; an MA cross within 30 min after a price cross confirms it （五分MA確認， range price crosses upgrade at the MA bar) instead of notifying twice; detail minute chart draws the orange 五分MA5 line with the signal toggle. Server scanner inherits via the shared engine.
// v41: low-R:R tags paint on first load (user 2026-12-21 17:37 — tags appeared only after tapping into a detail page): legacy score-cache entries without an rr field no longer take the post-close cache shortcut (recompute fills rr), recomputeWithLive persists rr on basis roll, and the server feed now publishes rrByCode (pool Top200 + picks, same verdict basis) so ranking/watch 「低」 tags render from the feed immediately; local computed/cache values override feed values.
// v40: watchlist low-R:R 「低」 tag (user 2026-12-21 17:27) — watch tiles show the same amber 低 before the name as ranking rows (verdict PriceAdvice R:R < 2:1, title/aria carries the ratio, score-cache rr fallback, no advice/資料不足 -> no tag); 緊盯 rows unchanged.
// v39: ranking low-R:R 「低」 tag (user 2026-12-21 17:14) — ranking rows (all modes) show a compact amber 低 before the name when the verdict PriceAdvice R:R < 2:1 (title/aria carries the ratio); same memoized verdict as detail, score cache carries rr, no advice/資料不足 -> no tag.
// v38: ranking sort toggle 成交值｜分數｜漲幅 (user 2026-12-21 16:46; chosen mode persisted as default 預設排行， initial 成交值； pool membership stays turnover-Top200, 資料不足 sinks last, score mode re-sorts debounced as scores resolve).
// v37: urgent correctness fixes (2026-12-21 perf measurement) — nameindex cache poisoning (sector fallback never cached as today's index, trade-value coverage acceptance >=100 & >=50% of listed, poisoned caches healed on read, MI_INDEX retried once when pool has no listed candidates, OTC-only pool never cached), FinMind USStockPrice capitalized-field parsing (US bars/scores now render + cache), T86 unpublished-day negative cache (30-min, one probe per window), loadOtcSnapIndex in-flight dedupe, maybeSettle skips quote refresh <30s old, dead FinMind bulk call (HTTP 400) removed.
// v36: performance slimming (2026-12-21 audit) — feed poll aligned to the server's 5-min cadence (120s in-session / 300s off, hidden tabs skip), recompute memoization on completed-bar basis, quote in-flight dedupe + single-symbol detail nav, visible-view-only tick renders, feed-first boot (local picks deferred), US quotes batched, minutes TTL 60s, SBL/main-force/EPS caches, dead CORS paths removed (futures institutional + ForexFactory/TPEx probes), data/*.json cache-first under versioned URLs, server feed signalsByCode slimmed (rawSignals dropped, bars5 minimal fields).
// v35: range-signal breakout upgrade (user 2026-12-21 15:17, 2317 09:45 cross was the real 卡位 entry buried by the range gate) — time-scaled range threshold (1.0%/1.2%/1.5%) + follow-through upgrade (≥1% within 60 min without a VWAP give-back → breakout-confirmed, notifies from the upgrade bar).
// v34: rebrand to 達達即時看盤 + SEO (user 2026-12-21) — title/meta/OG/JSON-LD, robots.txt + sitemap.xml, noscript intro; URL unchanged.
// v32: post-close K-bar bridge + close-bar cache (user 2026-12-21 14:15) — after 13:30 today's candle no longer vanishes while STOCK_DAY lags: synthesized from the quote OHLC, persisted to localStorage, replaced by the official bar on arrival; bars cache no longer freezes on savedDate===today.
const CACHE = 'twstock-web-v225';
const SHELL = [
  './', './index.html', './css/app.css?v=123',
  './js/indicators.js?v=62', './js/score.js?v=62', './js/verdict.js?v=62', './js/livejudge.js?v=63', './js/intradaysignals.js?v=86', './js/tightwatch.js?v=63',
  './js/weeklypicks.js?v=62', './js/paper.js?v=63', './js/data.js?v=81', './js/chart.js?v=122', './js/holdjudge.js?v=2', './js/patterns.js?v=3', './js/app.js?v=189', './js/rankpreview.js?v=28', './js/qa.js?v=1',
  './assets/icon-180.png', './assets/icon-192.png', './assets/icon-512.png',
  './data/sector_map.json?v=55', './data/industry_map.json?v=55', './data/tdcc-snapshot.json?v=55', './data/index-bars.json?v=78', './manifest.webmanifest'
];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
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
  if (url.pathname.endsWith('/data/live_feed.json')) {
    // Server sync feed: always network-first (freshness is the point);
    // cache only as offline fallback.
    e.respondWith(
      fetch(e.request, { cache: 'no-cache' }).then(resp => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
        }
        return resp;
      }).catch(() => caches.match(e.request, { ignoreSearch: true }))
    );
    return;
  }
  if (url.pathname.includes('/data/') && url.pathname.endsWith('.json')) {
    // Static data snapshots (sector/industry/tdcc/index-bars): cache-first
    // under versioned URLs (?v=55 in SHELL + data.js fetches). They only
    // change at deploy, when the CACHE name bumps — no per-load
    // revalidation traffic. (live_feed.json and otc-bars handled above.)
    e.respondWith(
      caches.match(e.request).then(hit => hit || fetch(e.request).then(resp => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
        }
        return resp;
      }).catch(() => caches.match(e.request, { ignoreSearch: true })))
    );
    return;
  }
  const isShellCode = /\.(html|css|js)$/.test(url.pathname) || url.pathname.endsWith('/');
  if (isShellCode) {
    // network-first: fresh code wins; cache only when offline
    e.respondWith(
      fetch(e.request, { cache: 'no-cache' }).then(resp => {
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

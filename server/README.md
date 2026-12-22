# 台股即時看盤 — 伺服器同步掃描

伺服器每 5 分鐘掃描一次並發布共用 feed，所有網頁裝置讀同一份資料，
精選／卡位提醒／盤中訊號／企鵝操盤在各裝置一致。

## 元件

- `scan.mjs` — 掃描器。直接載入網頁版的引擎 JS（`loader.mjs` 提供
  window/localStorage/fetch shim），規則單一來源、與網頁版永遠一致。
  每班次：成交值 Top200 池 → 報價 → 每日精選（基準日＝最後完成收盤）
  → 卡位提醒（46 班次 09:15 起、僅科技股）→ 盤中訊號全日重播
  （含盤整洗盤品質門檻，`replay(..., {prevClose})`）→ 伺服器企鵝
  （43 班次 09:30 起，公平規則：錯過班次標未執行、永不補單）→
  市場評分 → 發布 `web/data/live_feed.json`（git commit+push）。
- `loader.mjs` — Node 載入器：把 `web/js/` 的純邏輯模組載入 Node，
  localStorage 落地 `state/ls_cache.json`。
- `state/` — `server_state.json`（班次/企鵝帳本）、`ls_cache.json`、
  `scan.log`（上限約 2000 行）、`scan.lock`。
- `tests/server-test.mjs` — 班次網格/公平/結算單元測試。
- `parity-check.mjs` — feed 訊號 vs 引擎重播一致性檢查。

## 排程

Runtime hook `tw-stock-server-scan`：每 60 秒 poll，跑
`node scan.mjs --tick`；掃描器自己判斷到期班次
（週一至五 09:05–13:40 每 5 分鐘、15:05 精選重算、21:05 晚間更新，
Asia/Taipei）。班次冪等（state 記錄完成班次）＋ lockfile 防重疊；
連續 3 次失敗才喚醒 agent 處理，平常靜默。

手動：`node scan.mjs --once`（強制跑一班）、`--dry`（只印計畫）。

看門狗 hook `tw-stock-feed-watchdog`（2026-12-22 中斷後新增）：
每 60 秒檢查已發布 feed 的 `generatedAt`；交易時段（週一至五
09:20–13:45）feed 超過 15 分鐘未更新 → 通知主聊天一次（狀態檔
去重），恢復再通知一次並附今日未執行班次數。VM 本身停機時看門狗
也跑不了，開機後第一輪 poll 會補報中斷/恢復。錯過班次維持
未執行、永不補單。

Tick 速度（2026-12-22）：`loader.mjs` 提供檔案版 IndexedDB shim
（`state/idb_cache.json`），日 K 快取跨 tick 保留，不再每班重抓
200 檔×6 個月；候選/精選平行計算（保序）。工作 tick 約 19–29 秒
（原 99–127 秒），`scan.log` 的 tick done 行附 phases 分段耗時。
Lock 帶 boot_id：VM 重開後殘留 lock 不擋第一班。

## 伺服器企鵝

2026-12-22 09:30 正式啟動，NT$1,500,000 新帳本，標示「伺服器企鵝
（同步版）」。啟動前 feed 的 penguin 區段為 pending，網頁顯示
「伺服器企鵝 2026-12-22 09:30 啟動」並暫用本機企鵝。APK 企鵝獨立不變。

掃描格語意（2026-12-21 修正）：啟動日之前的企鵝班次一律
`pending`（待啟動），永不標 `missed`；`scanStatus` 發布
`alertGrid`/`paperGrid`（每班 done/missed/pending）與
done/missed/pending/lastDone/next 摘要，`penguin.scanGrid` 同步發布，
網頁企鵝頁「伺服器掃描」區塊據此顯示執行狀態，與本機企鵝掃描格分開。

## Feed

https://dasheng138125-lang.github.io/tw-stock-live-web/data/live_feed.json
（GitHub Pages CDN 延遲實測約 1–2 分鐘）。網頁端 60 秒 poll；
盤中 feed 超過 12 分鐘未更新或抓取失敗 → 退回本機計算並標示。

## GitHub Actions 遷移（2026-12-22）

VM 當日多次重啟（09:18–10:37、11:19–12:02 停機）凍結 feed，
使用者批准搬到外部主機。掃描器改跑 GitHub Actions，程式在 web
repo `server/`（與本目錄同源），workflow `.github/workflows/scan.yml`：

- 排程（UTC cron，台北 = UTC+8）：週一至五 TW 09:00–13:55 每
  5 分鐘 + 偏移 2 分鐘的備援觸發（抗 GitHub cron 延遲；班次窗
  4 分鐘內有兩次機會，冪等 tick 讓多餘觸發不做事、不 commit）、
  15:05/15:10 精選、21:05/21:10 晚間、週六 15:05 大戶合併。
  `concurrency: server-scan` 保證不重疊，排隊的舊 run 被最新取代。
- 帳本（`server/state/server_state.json` 企鵝帳本、
  `paper-validation.json`、`paper-reports/`）與 feed 同一 commit
  入庫，耐久且可稽核。快取（`idb_cache.json`、`ls_cache.json`）
  走 actions/cache，遺失只讓一班變慢（重抓），不影響帳本。
- 環境變數：`TW_WEB_DIR=<repo>`、`TW_STATE_DIR=<repo>/server/state`、
  `TW_NO_PUBLISH=1`（workflow 統一 commit，scan.mjs 不自己 push）。
  本機預設值不變，VM rollback 直接可用。
- 切換閘門：repo variable `SCAN_ENABLED`；排程 run 僅在
  `SCAN_ENABLED=true` 時執行，確保與 VM hook 永遠只有一個 writer。
- 班次語意不變：遲到 run 執行當前到期班次，先前班次標未執行、
  永不補單。GitHub cron 可能延遲數分鐘，偏移備援觸發降低漏班；
  真漏了就誠實未執行。
- 切換紀錄 2026-12-22：12:11 停 VM hook（最後一班 12:10 完成、
  feed 12:11）→ 種入當下帳本（企鵝 cash NT$1,493,006、無持股、
  2 筆交易）→ workflow_dispatch 首跑成功 → 12:12 啟用排程。
  VM 看門狗 hook `tw-stock-feed-watchdog` 維持運行，照常監看
  已發布 feed 新鮮度。

### Rollback（Actions 故障時）

1. `gh variable set SCAN_ENABLED --body false`（停排程；等進行中
   run 結束，`gh run list --workflow server-scan`）。
2. 把 repo 最新帳本同步回 VM：`git pull` 後複製
   `server/state/server_state.json`、`paper-validation.json` 到
   `~/workspace/stock-app/server/state/`（快取可留 VM 舊檔）。
3. 重新啟用 VM hook `tw-stock-server-scan`，手動跑一班
   `node scan.mjs --tick` 確認 feed 更新。
注意：rollback 前務必先停 Actions 排程，兩個 writer 同時跑會讓
帳本分叉。

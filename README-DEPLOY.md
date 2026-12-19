# 台股即時看盤・網頁版 — 部署說明（給下一步上傳用）

這個資料夾是完整的靜態網站（`index.html` + `css/` + `js/` + `assets/` + `data/` + `manifest.webmanifest` + `sw.js`），
不需要任何後端或建置步驟，解壓後把內容放到免費靜態主機即可。

## 選項 A：GitHub Pages（免費）
1. 登入 GitHub → New repository（例如 `tw-stock-web`，Public）。
2. 把本資料夾的全部檔案上傳到 repo 根目錄（`index.html` 必須在根目錄）。
3. Repo → Settings → Pages → Source 選 `main` 分支 `/ (root)` → Save。
4. 約 1 分鐘後網址為 `https://<帳號>.github.io/tw-stock-web/`。

## 選項 B：Vercel（免費）
1. 登入 vercel.com → Add New Project → Import 或拖放上傳本資料夾。
2. Framework Preset 選 `Other`，不需要 Build Command。
3. Deploy 後取得 `https://<專案>.vercel.app/` 網址。

## 給朋友的 QR Code
- 用任一 QR 產生器把上面的網址做成 QR Code（或請 Muse 產生分享卡）。
- 朋友用 iPhone 相機掃 QR → Safari 開啟 → 下方「分享」→「加入主畫面」，
  之後就能像 App 一樣全螢幕開啟（Hokii 圖示、獨立視窗）。

## 注意事項
- 必須用 HTTPS 網址開啟（GitHub Pages / Vercel 都是 HTTPS），PWA 與通知功能才會啟用。
- 所有行情資料由瀏覽器直接向證交所/鉅亨/集保等公開來源抓取，不經過任何中介伺服器；
  自選股、企鵝帳戶、精選存檔都存在使用者手機瀏覽器的 localStorage，換手機不會同步。
- 更新網站時覆蓋檔案即可；Service Worker 會自動更新靜態檔（行情永遠即時抓取，不快取）。
- 大戶（集保）最新週資料：網站會即時抓 TDCC OpenAPI；OpenAPI 落後一週時使用 `data/tdcc-snapshot.json`
  內建快照（建置日標示於檔案內）。若要更新快照，重新執行建置流程產生新快照後覆蓋該檔。

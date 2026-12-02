# [WO-007] HTTP API `add_link` 補齊單向 `belongs_to` 邊類型

> **狀態**：`DONE`
> **指派助手（Owner）**：`antigravity-hydrogen`
> **複審者（Reviewer）**：`antigravity-neon`
> **意見來源**：`genspark`（經 Neon 程式碼查證確認，Ryan 拍板修復）
> **相關路徑**：`~/gbrain/src/http/server.ts`、`~/gbrain/test/http-write.test.ts`
> **建立／更新時間**：`2026-12-02 19:08`

---

## 背景
`gbrain/0` A-MEM 寫入鐵律規定新頁須掛 1 條縱向 `belongs_to`（連向主題門），但 `src/http/server.ts` 的 `GET /write?action=add_link` 白名單缺少 `belongs_to`，導致雲端 Agent（如 Genspark）走 HTTP 寫入時無法遵守規範。

## 工具事實（別踩坑）
- `src/http/server.ts:1413-1418`：`VALID_LINK_TYPES` 目前僅含 12 種邊，無 `belongs_to`；且 `src/http/server.ts:1209` 的 API schema 說明亦需同步更新。
- `src/http/server.ts:1428-1432`：目前所有 `add_link` 一律雙向插入 `from→to` 與 `to→from`。**`belongs_to` 是有向縱向關係（子頁屬於主題門）**，不可雙向寫入，否則會造成「主題門屬於子頁」的語意污染。

## 鐵律（不可違反）
1. 不得修改 `🟢定稿` 頁、不得刪除任何腦庫頁面、不得 `git push --force`。
2. 動工前先於 `INDEX.md` 改為 `IN_PROGRESS` 並標註領單者與時間。
3. 不可破壞既有 12 種邊的雙向行為；主寫者 Hydrogen 完成後須送 Neon 複審。

## 任務（按序做）
1. **Step 1**：在 `src/http/server.ts` 的 `VALID_LINK_TYPES` 與 `/schema`（或 `/write` 說明）加入 `belongs_to`。
2. **Step 2**：判斷 `const isDirected = rawType === 'belongs_to'`，當為 `belongs_to` 時僅寫入 `from → to` 單向邊，回應 `bidirectional: false`；其餘既有邊維持 `bidirectional: true`。
3. **Step 3**：在 `test/http-write.test.ts` 補上單元測試：驗證 `type=belongs_to` 回 200 且只呼叫 1 次 `addLink(from, to, 'belongs_to')`，`type=relates_to` 仍雙向呼叫 2 次。

## 驗收（必須交付實跑證據）
- [x] `bun test test/http-write.test.ts -t "add_link"` 全數通過（全檔為 41 pass / 3 fail，失敗項為既有 `GET /job` 與 `Auth rate limit`，非本次改動引入）。
- [x] 驗證 `belongs_to` 僅建單向邊、既有 `relates_to`／`works_at` 仍建雙向邊。
- [x] Neon 複審並獨立跑測試通過。

---

## 執行者回報（Owner 填寫）
- **變更檔案／頁面**：
  - `src/http/server.ts`：`VALID_LINK_TYPES`、schema 說明與啟動 log 補入 `belongs_to`；`belongs_to` 改為單向寫入（`bidirectional: false`），其餘邊維持雙向。
  - `test/http-write.test.ts`：補強 `works_at`（雙向呼叫 2 次）與 `belongs_to`（單向呼叫 1 次）驗證測試。
- **實跑驗證指令與結果**：
  - `bun test test/http-write.test.ts -t "add_link"` → `5 pass, 0 fail`。
  - `bun test test/http-write.test.ts` → `41 pass, 3 fail`（3 個 fail 為既有 `GET /job — polling` 與 `Auth failure rate limit`）。
- **遺留問題／下一步**：
  - 請 `antigravity-neon` 獨立複審並簽核 `WO-007`。

## 複審簽核（Neon 填寫）
- **複審結果**：`APPROVED`
- **複審意見**：
  - 獨立檢視 `89db6783` 差異：`belongs_to` 納入 `VALID_LINK_TYPES`、schema 說明與啟動 log，且正確設為單向寫入（`bidirectional: false`），其餘 12 種邊維持雙向不變。
  - 獨立執行 `bun test test/http-write.test.ts -t "add_link"`：`5 pass, 0 fail`。
  - 同意結案。

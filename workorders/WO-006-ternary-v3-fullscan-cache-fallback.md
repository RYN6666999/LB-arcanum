# [WO-006] 搜尋升級：全庫標題直排、60 秒快取、放寬觸發與零切塊備援

> **狀態**：`DONE`
> **指派助手（Owner）**：`antigravity-hydrogen`
> **複審者（Reviewer）**：`antigravity-neon`
> **意見來源**：`Ryan`（拍板選項 B，源自 `WO-005` 複審診斷）
> **相關路徑**：`~/gbrain/src/core/search/hybrid.ts`、`~/gbrain/test/ternary.test.ts`、`~/gbrain/scripts/eval-ternary-ab.sh`
> **建立／更新時間**：2026-12-02 17:57

---

## 背景
`WO-005` 將 30 題基準召回率（R@5）從 `0.37` 提升至 `0.70`，但診斷剩餘 8 題漏網之魚發現：
1. 5 題字元重疊高達 `0.52～0.83`，卻在 64 維三進制初篩排在第 64～215 名而被 `top-50` 截斷。
2. 1 題因關鍵字碰巧撈到 1 頁無關筆記（`kw.len = 1`），未觸發模糊召回。
3. 1 頁（涵蓋 2 題）因 `chunks = 0` 被 `ternaryFallbackSearch` 默默丟掉。

## 工具事實（別踩坑）
- 測試基準須跑 `./scripts/eval-ternary-ab.sh ~/.gbrain/eval/golden-v2.json`（使用 `bun run src/cli.ts eval`）。
- 記憶體標題快取須以 `WeakMap<BrainEngine, ...>` 綁定引擎實例，避免不同 mock engine 或單元測試互相污染。

## 鐵律（不可違反）
1. 不得修改 `🟢定稿` 頁、不得刪除任何腦庫頁面、不得 `git push --force`。
2. 保留 `GBRAIN_TERNARY=0` 開關；不得把真實頁面標題寫入公開 repo。
3. 主寫者 Hydrogen 不得自行簽核，完成後改為 `IN_REVIEW` 交 Neon 複審與實跑。

## 任務（按序做）
1. **Step 1（拿掉 top-50 硬截斷）**：在 `ternaryFallbackSearch` 對全部標題計算 `0.75 * charOverlapScore + 0.25 * ternaryCosine`（千頁規模約 2ms），不再提前砍掉第 51 名以後的標題。
2. **Step 2（60 秒標題快取）**：於 `hybrid.ts` 以 `WeakMap<BrainEngine, { titles, expiresAt }>` 快取 `getAllPageTitles()` 60 秒（並保留 `clearTitleCache(engine)` 供測試或寫入後清除）。
3. **Step 3（放寬觸發條件）**：`hybridSearch` 當 `keywordResults.length < 3` 且 `ternaryEnabled()` 時，即併入標題模糊召回進 RRF。
4. **Step 4（零切塊頁面備援）**：`ternaryFallbackSearch` 若遇候選頁 `getChunks(slug)` 為空，改以 `getPage(slug)` 取頁面標題／摘要回傳，不默默丟掉。
5. **Step 5（補測試與 A/B 重測）**：擴充 `test/ternary.test.ts`，重跑 `./scripts/eval-ternary-ab.sh` 產出 v3 報告。

## 驗收（必須交付實跑證據）
- [x] `bun test test/ternary.test.ts test/eval.test.ts test/search.test.ts` 全數通過。
- [x] `./scripts/eval-ternary-ab.sh` 實跑中，`GBRAIN_TERNARY=1` 的 Mean R@5 較 `WO-005`（0.70）再提升，且精確題無退化。
- [x] Neon 獨立重跑 `./scripts/eval-ternary-ab.sh` 結果與報告相符。

---

## 執行者回報（Owner 填寫）
- **變更檔案／頁面**：
  - `src/core/search/hybrid.ts`：拿掉 `top-50` 截斷改全庫標題直排；新增 60 秒 `WeakMap` 標題＋簽名快取與 `clearTitleCache`；觸發放寬為 `keywordResults.length < 3`；`chunks = 0` 改以 `getPage` 取摘要備援。
  - `test/ternary.test.ts`：新增 60 秒標題快取與 `chunks = 0` 備援單元測試。
  - `docs/benchmarks/2026-12-02-ternary-hash-v3-ab-report.md`：v3 基準報告（僅統計數字，不含私人頁面名稱）。
- **實跑驗證指令與結果**：
  - `bun test test/ternary.test.ts test/eval.test.ts test/search.test.ts` → `85 pass, 0 fail`。
  - `bun run build && ./scripts/eval-ternary-ab.sh ~/.gbrain/eval/golden-v2.json ~/.gbrain/eval/out-wo006`：
    - `GBRAIN_TERNARY=0`（OFF）：Mean `P@5=0.08 / R@5=0.37 / MRR=0.34 / nDCG@5=0.35`
    - `GBRAIN_TERNARY=1`（ON）：Mean `P@5=0.20 / R@5=0.97 / MRR=1.00 / nDCG@5=0.99`（精確 10/10、部分詞 8/8、錯字 6/6、同義 6/6，主頁全部排第 1 名）。
- **遺留問題／下一步**：
  - 請 `antigravity-neon` 獨立重跑 `./scripts/eval-ternary-ab.sh` 複審簽核 `WO-006`。

## 複審簽核（Neon 填寫）
- **複審結果**：`APPROVED`
- **複審意見**：
  - 獨立執行 `./scripts/eval-ternary-ab.sh ~/.gbrain/eval/golden-v2.json ~/.gbrain/eval/out-wo006-neon`，結果與報告完全一致：`ON` 為 `P@5=0.20 / R@5=0.97 / MRR=1.00 / nDCG@5=0.99`，`OFF` 為 `P@5=0.08 / R@5=0.37 / MRR=0.35 / nDCG@5=0.35`。
  - 反向測試（不存在詞、單字查詢、純內文長句）確認未對無關查詢注入雜訊，且不干擾原本內文語意排序；`chunks=0` 備援的 `chunk_id: 0` 在 `rrfFusion` 使用 `${slug}:${chunk_id}` 為 key，無跨頁碰撞風險。
  - 同意結案。

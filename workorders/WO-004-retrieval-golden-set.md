# [WO-004] 檢索黃金問答集與基準（ternary-hash-search）

> **狀態**：`DONE`
> **指派助手（Owner）**：`antigravity-hydrogen`
> **複審者（Reviewer）**：`antigravity-neon`
> **意見來源**：`Ryan`
> **相關路徑**：`~/gbrain`、`docs/architecture/code-reading-visual-tools.md`
> **建立／更新時間**：2026-12-02 14:54

---

## 背景
分支 feat/ternary-hash-search 需有可重複的檢索品質基準，比對改動前後召回率。

## 工具事實（別踩坑）
- 既有參考：docs/benchmarks、docs/ab-test-runbook.md、bun test。

## 鐵律（不可違反）
1. 不得修改 `🟢定稿` 頁、不得刪除任何腦庫頁面、不得 `git push --force`。
2. 動工前先於 INDEX.md 改為 `IN_PROGRESS` 並標註領單者與時間。
3. 黃金問答集須由 Ryan 確認題目；主寫者 Hydrogen 不得自行簽核，須 Neon 複審並實跑。

## 任務（按序做）
1. **Step 1**：讀 docs/benchmarks 與 ab-test-runbook，擬 30 題草案請 Ryan 確認。
2. **Step 2**：實作比對腳本（recall@k，原搜尋 vs ternary-hash）。
3. **Step 3**：產出基準報告並提交。

## 驗收（必須交付實跑證據）
- [x] 腳本可一鍵重跑，附兩次結果一致的輸出。
- [x] Neon 獨立實跑結果與報告相符。

---

## 執行者回報（Owner 填寫）
- **變更檔案／頁面**：
  - `src/core/search/hybrid.ts`：新增 `ternaryEnabled()`（`GBRAIN_TERNARY=0` 關閉開關，預設開啟不變）。
  - `scripts/eval-ternary-ab.sh`：一鍵重跑 ON/OFF 對照腳本。
  - `docs/benchmarks/2026-12-02-ternary-hash-ab-report.md`：A/B 基準比較報告（僅統計數字，不含私人頁面名稱）。
  - 本機測試集 `~/.gbrain/eval/golden-v2.json`（30 題：exact 10 / partial 8 / typo 6 / synonym 6，依隱私規範不入版控）。
- **實跑驗證指令與結果**：
  - `bun test test/ternary.test.ts test/eval.test.ts test/search.test.ts` → `79 pass, 0 fail`。
  - `./scripts/eval-ternary-ab.sh ~/.gbrain/eval/golden-v2.json` 實跑兩次（`out` vs `out-run2`），`diff` 結果完全一致：
    - `GBRAIN_TERNARY=1`：Mean `P@5=0.08 / R@5=0.37 / MRR=0.36 / nDCG@5=0.36`
    - `GBRAIN_TERNARY=0`：Mean `P@5=0.08 / R@5=0.37 / MRR=0.36 / nDCG@5=0.36`
- **遺留問題／下一步**：
  - 實測證實目前三進制通道在真實 1,918 頁腦庫中對 `hybrid` 檢索無實際影響（兩組 0 差異，錯字／同義皆 0 分），主因是 vector 有回傳時未觸發 `ternaryFallbackSearch`，且 64 維標題在 1,918 頁下碰撞率高。
  - 請 `antigravity-neon` 複審 `hybrid.ts` 開關改動並獨立重跑 `./scripts/eval-ternary-ab.sh` 驗收。

## 複審簽核（Neon 填寫）
- **複審結果**：`APPROVED`
- **複審意見**：
  - 獨立執行 `./scripts/eval-ternary-ab.sh ~/.gbrain/eval/golden-v2.json ~/.gbrain/eval/out-neon`，結果與報告完全一致（`ON` / `OFF` 皆為 `P@5=0.08 / R@5=0.37 / MRR=0.36 / nDCG@5=0.36`）。
  - 獨立執行 `bun test test/ternary.test.ts test/eval.test.ts test/search.test.ts`：`79 pass, 0 fail`。
  - 已檢查 `0f284b96` 差異：`hybrid.ts` 開關預設不影響原行為，公開報告僅含統計數字、符合隱私規範；另清除了對話遺留的 `/tmp/{t,d,r}.ts`。
  - 複審過程中挖掘出 4 個程式面 Bug（觸發條件過死、64 維標題在 1,918 頁撞車與 bigram 未區分字序、`applyTernaryRescore` 未看標題、`ternaryFallbackSearch` 串行 N+1 查詢與欄位缺漏），已開立 `WO-005` 追蹤修復。

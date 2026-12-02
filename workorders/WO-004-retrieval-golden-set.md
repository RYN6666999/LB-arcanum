# [WO-004] 檢索黃金問答集與基準（ternary-hash-search）

> **狀態**：`OPEN`
> **指派助手（Owner）**：`antigravity-hydrogen`
> **複審者（Reviewer）**：`antigravity-neon`
> **意見來源**：`Ryan`
> **相關路徑**：`~/gbrain`、`docs/architecture/code-reading-visual-tools.md`
> **建立／更新時間**：2026-12-02 14:18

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
- [ ] 腳本可一鍵重跑，附兩次結果一致的輸出。
- [ ] Neon 獨立實跑結果與報告相符。

---

## 執行者回報（Owner 填寫）
- **變更檔案／頁面**：
- **實跑驗證指令與結果**：
- **遺留問題／下一步**：

## 複審簽核（Neon 填寫）
- **複審結果**：`PENDING`
- **複審意見**：

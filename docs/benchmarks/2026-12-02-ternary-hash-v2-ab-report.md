# Ternary Hash Search v2 A/B 基準報告（2026-12-02）

- **分支**：`feat/ternary-hash-search`
- **工單**：`WO-005`（接續 `WO-004` 基線報告）
- **測試集**：本機 30 題黃金問答集（`~/.gbrain/eval/golden-v2.json`，含精確 10、部分詞 8、錯字 6、同義 6，不入公開版控）
- **測試引擎**：真實腦庫（1,918 頁），`bun run src/cli.ts eval --strategy hybrid --k 5`
- **重跑腳本**：`./scripts/eval-ternary-ab.sh`

---

## 一句話結論

**修復觸發條件、雙字組 hash 與兩階段標題精排後，開啟三進制通道讓整體召回率（R@5）從 `0.37` 跳升到 `0.70`（+89%），錯字題從 `0/6` 提升到 `5/6` 命中（且全部排第 1 名），部分詞題從 `3/8` 提升到 `7/8`。**

---

## A/B 對照結果（30 題）

| 指標 | 關閉三進制 (`GBRAIN_TERNARY=0`) | 開啟三進制 (`GBRAIN_TERNARY=1`) | 提升幅度 |
|---|---:|---:|---|
| Mean P@5 | 0.08 | **0.15** | **+0.07 (+88%)** |
| Mean R@5 | 0.37 | **0.70** | **+0.33 (+89%)** |
| Mean MRR | 0.34 | **0.73** | **+0.39 (+115%)** |
| Mean nDCG@5 | 0.35 | **0.72** | **+0.37 (+106%)** |

### 各題型命中情形（R@5 > 0 題數）

| 題型 | 題數 | OFF 命中 | ON 命中 | 變化說明 |
|---|---:|---:|---:|---|
| 精確（exact） | 10 | 9 | **9** | 無退化，且 2 題由第 2 名升至第 1 名 |
| 部分詞（partial） | 8 | 3 | **7** | 新增命中 4 題，全部排第 1 名 (`MRR=1.00`) |
| 錯字（typo） | 6 | 0 | **5** | 新增命中 5 題，全部排第 1 名 (`MRR=1.00`) |
| 同義（synonym） | 6 | 0 | **1** | 新增命中 1 題，排第 1 名 |

---

## 修復重點摘要

1. **獨立候選路而非僅最後 fallback**（`src/core/search/hybrid.ts`）：當精確關鍵字 0 命中（常見於中文錯字／未分詞片語）時，即使向量搜尋有回傳噪音結果，仍將標題模糊召回作為獨立一路送入 `rrfFusion`。
2. **區分字序的 bigram + 兩階段精排**（`src/core/search/ternary.ts`）：修正雙字組獨立 hash，並對 64 維三進制初篩 top-50 標題執行 `charOverlapScore` 二次精排，破除千頁級腦庫的 hash 撞車。
3. **重排納入標題與並行抓取**（`src/core/search/hybrid.ts`、`engine.ts`）：`applyTernaryRescore` 同時比對標題與內文；`ternaryFallbackSearch` 改用 `Promise.all` 並行抓取 chunks，並支援 `offset` 與正確頁面 `type`。
4. **腳本直接執行最新原始碼**（`scripts/eval-ternary-ab.sh`）：改以 `bun run src/cli.ts eval` 執行，避免預編譯 `bin/gbrain` 過期造成誤測。

---

## 重現與驗證

```bash
# 型別檢查與單元測試
bun run typecheck
bun test test/ternary.test.ts test/eval.test.ts test/search.test.ts

# 完整 A/B 重跑（需連接腦庫與本機測試集）
./scripts/eval-ternary-ab.sh ~/.gbrain/eval/golden-v2.json
```

# Ternary Hash Search v3 A/B 基準報告（2026-12-02）

- **分支**：`feat/ternary-hash-search`
- **工單**：`WO-006`（接續 `WO-004`、`WO-005`）
- **測試集**：本機 30 題黃金問答集（`~/.gbrain/eval/golden-v2.json`，含精確 10、部分詞 8、錯字 6、同義 6，不入公開版控）
- **測試引擎**：真實腦庫（1,918 頁），`bun run src/cli.ts eval --strategy hybrid --k 5`
- **重跑腳本**：`./scripts/eval-ternary-ab.sh`

---

## 一句話結論

**拿掉 top-50 截斷、加入 60 秒標題快取、放寬觸發條件並補上零切塊頁面備援後，開啟三進制通道讓 30 題平均召回率（R@5）從 `0.37` 躍升到 `0.97`，MRR 達到滿分 `1.00`（30 題主頁全數排第 1 名）。**

---

## 三版演進對照（30 題，真實腦庫 1,918 頁）

| 指標 | 關閉 (`OFF`) | `WO-004` (初版) | `WO-005` (v2) | **`WO-006` (v3)** |
|---|---:|---:|---:|---:|
| Mean P@5 | 0.08 | 0.08 | 0.15 | **0.20** |
| Mean R@5 | 0.37 | 0.37 | 0.70 | **0.97** |
| Mean MRR | 0.34 | 0.36 | 0.73 | **1.00** |
| Mean nDCG@5 | 0.35 | 0.36 | 0.72 | **0.99** |

### 各題型命中情形（v3：`OFF` vs `ON`）

| 題型 | 題數 | OFF 命中 | **ON 命中** | 備註 |
|---|---:|---:|---:|---|
| 精確（exact） | 10 | 9 | **10** | 原本因 `chunks = 0` 漏掉的頁面透過 `getPage` 備援救回，全排第 1 名 |
| 部分詞（partial） | 8 | 3 | **8** | 全數排第 1 名 (`MRR=1.00`) |
| 錯字（typo） | 6 | 0 | **6** | 全數排第 1 名 (`MRR=1.00`) |
| 同義（synonym） | 6 | 0 | **6** | 全數排第 1 名 (`MRR=1.00`) |

---

## v3 核心改動

1. **全庫標題直排**：移除 `top-50` 提前截斷，對全庫標題直接計算 `0.75 * charOverlapScore + 0.25 * ternaryCosine`，不漏掉排名 50 名之後的高字元重疊頁。
2. **60 秒標題快取**：`WeakMap<BrainEngine, ...>` 快取 `getAllPageTitles()` 與每頁 64 維簽名 60 秒（含 `clearTitleCache`），降低雲端查詢往返並加速。
3. **放寬觸發條件**：`keywordResults.length < 3` 即並行啟動標題模糊召回進 RRF 融合，避免關鍵字撈到 1～2 筆無關雜訊時跳過補救。
4. **零切塊頁面備援**：`getChunks(slug)` 為空時改由 `getPage(slug)` 取回標題／摘要作為搜尋結果，不再默默丟棄。

---

## 重現與驗證

```bash
bun test test/ternary.test.ts test/eval.test.ts test/search.test.ts
./scripts/eval-ternary-ab.sh ~/.gbrain/eval/golden-v2.json
```

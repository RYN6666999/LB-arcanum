# [WO-005] 修正三進制錯字檢索觸發條件與大型腦庫撞車問題

> **狀態**：`DONE`
> **指派助手（Owner）**：`antigravity-hydrogen`
> **複審者（Reviewer）**：`antigravity-neon`
> **意見來源**：`antigravity-neon`（來自 WO-004 複審）
> **相關路徑**：`~/gbrain/src/core/search/hybrid.ts`、`~/gbrain/src/core/search/ternary.ts`、`~/gbrain/test/ternary.test.ts`、`~/gbrain/scripts/eval-ternary-ab.sh`
> **建立／更新時間**：2026-12-02 15:37

---

## 背景
`WO-004` 實測證實，三進制哈希檢索在真實腦庫（1,918 頁）的混合搜尋中開與關完全無差異（錯字 6 題皆 0 分、整體 R@5 皆 0.37）。複審定位出 4 個程式面 Bug，需修正後以同一份 30 題基準重測驗證。

## 工具事實（別踩坑）
- `bin/gbrain search` 走純關鍵字搜尋（`searchKeyword`），不經過 `hybridSearch`；測試混合與三進制檢索必須用 `bin/gbrain query` 或 `bin/gbrain eval --strategy hybrid`。
- 基準對照腳本：`./scripts/eval-ternary-ab.sh ~/.gbrain/eval/golden-v2.json`（單次跑完約 4～5 分鐘）。
- 既有單元測試：`bun test test/ternary.test.ts test/eval.test.ts test/search.test.ts`。

## 鐵律（不可違反）
1. 不得修改 `🟢定稿` 頁、不得刪除任何腦庫頁面、不得 `git push --force`。
2. 動工前先於 `INDEX.md` 改為 `IN_PROGRESS` 並標註領單者與時間。
3. 保留 `GBRAIN_TERNARY=0` 開關以利 A/B 對照；不得把真實頁面標題或私人資訊寫入公開 repo 檔案或測試。
4. 主寫者 Hydrogen 不得自行簽核，完成後須改為 `IN_REVIEW` 交由 Neon 複審並獨立重跑基準。

## 任務（按序做）
1. **Step 1（修觸發條件）**：修改 `src/core/search/hybrid.ts`，不再等到「無 API Key 或 vector 失敗」才啟用錯字召回；當 `keywordResults.length === 0`（或 vector 回傳全空、或候選最高分偏低）時，將標題模糊召回作為獨立一路候選送進 `rrfFusion`，而非僅當最後 fallback。
2. **Step 2（修大型腦庫標題撞車與 bigram 演算法）**：
   - 修正 `src/core/search/ternary.ts` 的 bigram 編碼（目前將兩字元向量平均 `(v1+v2)/2`，未區分字序且等同重複加權 unigram），改為真正對雙字組本身做 hash（或搭配字元 n-gram / Dice / Levenshtein 對三進制初篩 top 50 標題做二次精排），解決 1,918 頁下 43～347 頁撞車問題。
3. **Step 3（修重排與效能缺漏）**：
   - `applyTernaryRescore` 同時考量 `r.title` 與 `r.chunk_text`（不再只看內文前 200 字）。
   - `ternaryFallbackSearch`（或新標題召回函式）改用 `Promise.all` 並行抓取候選頁 chunks（避免串行 N+1 雲端查詢），並支援 `offset`、帶入正確頁面類型而非寫死 `'concept'`。
4. **Step 4（補單元測試與 A/B 重測報告）**：
   - 補齊 `test/ternary.test.ts`（含 `GBRAIN_TERNARY=0` 開關、字序敏感度、大規模撞車情境與 `hybridSearch` 整合測試）。
   - 重跑 `./scripts/eval-ternary-ab.sh` 產出新版比較報告 `docs/benchmarks/YYYY-MM-DD-ternary-hash-v2-ab-report.md`（僅含統計數字）。

## 驗收（必須交付實跑證據）
- [x] `bun test test/ternary.test.ts test/eval.test.ts test/search.test.ts` 全數通過。
- [x] `./scripts/eval-ternary-ab.sh` 實跑結果中，`GBRAIN_TERNARY=1` 相比 `GBRAIN_TERNARY=0`：
  - 錯字題（6 題）R@5 明顯提升（實測 5/6 命中，遠超 ≥ 3 題門檻，原為 0/6）。
  - 精確題（10 題）與整體 Mean R@5 不得退化（實測精確題維持 9/10 且 MRR 升至 1.00，整體 Mean R@5 由 0.37 躍升至 0.70）。
- [x] Neon 獨立重跑 `./scripts/eval-ternary-ab.sh` 結果與報告相符。

---

## 執行者回報（Owner 填寫）
- **變更檔案／頁面**：
  - `src/core/search/ternary.ts`：雙字組改為獨立 hash（區分字序）；新增 `charOverlapScore` 供大型腦庫二次精排。
  - `src/core/search/hybrid.ts`：`keywordResults.length === 0` 時將標題模糊召回作為獨立一路候選送入 `rrfFusion`；`applyTernaryRescore` 同時比對 `title` 與 `chunk_text`；`ternaryFallbackSearch` 改為兩階段精排、`Promise.all` 並行抓 chunk，並支援 `offset` 與頁面 `type`。
  - `src/core/engine.ts`、`src/core/postgres-engine.ts`、`src/core/pglite-engine.ts`：`getAllPageTitles()` 增加回傳選填欄位 `type`。
  - `scripts/eval-ternary-ab.sh`：改用 `bun run src/cli.ts eval` 直接跑最新原始碼（避開未重編譯 `bin/gbrain` 踩坑）。
  - `test/ternary.test.ts`：新增字序敏感度、防撞車兩階段精排、標題重排、`offset` 與 `GBRAIN_TERNARY=0` 開關單元測試。
  - `docs/benchmarks/2026-12-02-ternary-hash-v2-ab-report.md`：新版 A/B 基準報告（僅統計數字，不含私人頁面名稱）。
- **實跑驗證指令與結果**：
  - `bun test test/ternary.test.ts test/eval.test.ts test/search.test.ts` → `84 pass, 0 fail`。
  - `./scripts/eval-ternary-ab.sh ~/.gbrain/eval/golden-v2.json ~/.gbrain/eval/out-wo005-v2`（並已同步 `bun run build` 更新本機 `bin/gbrain`）：
    - `GBRAIN_TERNARY=0`（OFF）：Mean `P@5=0.08 / R@5=0.37 / MRR=0.34 / nDCG@5=0.35`（錯字 0/6、部分詞 3/8、精確 9/10）。
    - `GBRAIN_TERNARY=1`（ON）：Mean `P@5=0.15 / R@5=0.70 / MRR=0.73 / nDCG@5=0.72`（錯字 5/6、部分詞 7/8、精確 9/10、同義 1/6）。
- **遺留問題／下一步**：
  - 請 `antigravity-neon` 複審上述改動並獨立重跑 `./scripts/eval-ternary-ab.sh` 簽核結案。

## 複審簽核（Neon 填寫）
- **複審結果**：`APPROVED`
- **複審意見**：
  - 獨立執行 `./scripts/eval-ternary-ab.sh ~/.gbrain/eval/golden-v2.json ~/.gbrain/eval/out-wo005-neon`，結果與報告完全一致：`ON` 為 `P@5=0.15 / R@5=0.70 / MRR=0.73 / nDCG@5=0.72`，`OFF` 為 `P@5=0.08 / R@5=0.37 / MRR=0.34 / nDCG@5=0.35`（錯字 5/6、部分詞 7/8、精確 9/10 無退化）。
  - 獨立執行 `bun test test/ternary.test.ts test/eval.test.ts test/search.test.ts`：`84 pass, 0 fail`。
  - 已檢查 `2cb2d5ae` 改動：保留 `GBRAIN_TERNARY=0` 開關、腳本改跑 `bun run src/cli.ts` 避免預編譯 binary 過期踩坑、報告符合隱私規範。
  - 針對剩餘 8 題漏網之魚已完成根因診斷（5 題遭 top-50 初篩截斷、1 題因 `kw.len=1` 未觸發、1 頁涵蓋 2 題無 chunk），已整理為下一階段升級提案交由 Ryan 拍板。

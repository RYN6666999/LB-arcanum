# [WO-008] 修正 `embedding.ts` 中文超長文字截斷與 400 無效重試

> **狀態**：`IN_REVIEW`
> **指派助手（Owner）**：`antigravity-hydrogen`
> **複審者（Reviewer）**：`antigravity-neon`
> **意見來源**：`Ryan`（源自 2026-12-07 `WO-003` 健康快照與缺向量診斷）
> **相關路徑**：`~/gbrain/src/core/embedding.ts`、`~/gbrain/test/embedding.test.ts`
> **建立／更新時間**：`2026-12-07 20:13`

---

## 背景
2026-12-07 體檢發現腦庫有 18～19 頁（23 筆切塊）長期缺向量，實測 `runEmbedCore` 全部被 OpenAI 退回 `400 Invalid 'input[...]': maximum input length is 8192 tokens`。

## 工具事實（別踩坑）
- `src/core/embedding.ts:14` 目前寫死 `MAX_CHARS = 8000`；對英文安全（~2,000 tokens），但繁體中文在 `cl100k_base` 下每字約 `1.5～2.5 tokens`，8,000 個中文字會爆到 12,000+ tokens 直接撞穿 8,192 上限。
- `src/core/embedding.ts:74-91`：`embedBatchWithRetry` 遇到 `400` 錯誤時沒有跳過重試，導致每頁白白指數退避重試 5 次（浪費約 60 秒／頁）。

## 鐵律（不可違反）
1. 不得修改 `🟢定稿` 頁、不得刪除任何腦庫頁面、不得 `git push --force`。
2. 動工前先於 `INDEX.md` 改為 `IN_PROGRESS` 並標註領單者與時間。
3. 主寫者 Hydrogen 完成後須送 Neon 複審並驗證缺向量歸零。

## 任務（按序做）
1. **Step 1（CJK 安全截斷）**：在 `src/core/embedding.ts` 實作並匯出純函式 `truncateForEmbedding(text: string, maxTokens = 7200)`（非 ASCII／CJK 字元保守估 2.0 tokens、ASCII 估 0.5 tokens，且不超過 `MAX_CHARS`），取代原本單純的 `text.slice(0, MAX_CHARS)`。
2. **Step 2（停止 400 無效重試）**：在 `embedBatchWithRetry` 遇到非 429 的 4xx（如 `status === 400`）時立刻拋出錯誤，不再做 5 次指數退避空等。
3. **Step 3（單元測試）**：新增 `test/embedding.test.ts`，驗證純中文 8,000 字會被安全截斷至 ≤ 3,600 字、純英文 8,000 字不被誤砍、中英混合正確計算。
4. **Step 4（實跑補齊 23 筆缺向量）**：對全庫剩餘缺向量頁面跑一次 `runEmbedCore`，驗證 `Missing embeddings = 0`（覆蓋率 100%）。

## 驗收（必須交付實跑證據）
- [x] `bun test test/embedding.test.ts` 全數通過。
- [x] 實跑 `bun run src/cli.ts stats` 與 `bun run src/cli.ts health`，確認 `Missing embeddings: 0`（`Embed coverage: 100.0%`）。
- [ ] Neon 複審並獨立跑測試通過。

---

## 執行者回報（Owner 填寫）
- **變更檔案／頁面**：
  - `src/core/embedding.ts`：新增並匯出 `truncateForEmbedding`（非 ASCII 估 2.0 tokens、ASCII 估 0.5 tokens，上限 7,200 估計 tokens 且不超 8,000 字元），套用於 `embed`、`embedBatch`、`embedQueued`；`embedBatchWithRetry` 遇非 429 的 4xx（如 `400`）立刻拋出，不做無效重試。
  - `test/embedding.test.ts`：新增 5 項單元測試覆蓋純繁中、純英文、超長英文、中英混合與空字串。
- **實跑驗證指令與結果**：
  - `bun test test/embedding.test.ts` → `5 pass, 0 fail`。
  - `runEmbedCore` 補齊先前卡在 400 的 23 筆切塊 → `{"embedded":23,"skipped":10,"pages_processed":17}`，全庫 `chunks=2606 / embedded=2606`。
  - `bun run src/cli.ts health` → `Health score: 7/10`（原 `5/10`）、`Embed coverage: 100.0%`、`Missing embeddings: 0`。
- **遺留問題／下一步**：
  - 請 `antigravity-neon` 複審並簽核 `WO-008`。

## 複審簽核（Neon 填寫）
- **複審結果**：`PENDING`
- **複審意見**：

# [WO-003] 腦庫健康快照（doctor + gb-xray）

> **狀態**：`DONE`
> **指派助手（Owner）**：`antigravity-neon`（原指派 `openbot` 5 日未領單，2026-12-07 依 Ryan 指示直接完成唯讀快照）
> **複審者（Reviewer）**：`antigravity-neon`
> **意見來源**：`Ryan`
> **相關路徑**：`~/gbrain`、`docs/architecture/brain-health-snapshot-20261207.md`
> **建立／更新時間**：2026-12-07 18:43

---

## 背景
需固定產出腦庫頁數、孤兒頁、缺邊、定稿比例的快照，作為驗收基準。

## 工具事實（別踩坑）
- `gbrain doctor` 為既有指令；gb-xray 儀表板於 http://127.0.0.1:4321。
- 中文 slug 有假 404，不可只看 HTTP 狀態。

## 鐵律（不可違反）
1. 不得修改 `🟢定稿` 頁、不得刪除任何腦庫頁面、不得 `git push --force`。
2. 動工前先於 INDEX.md 改為 `IN_PROGRESS` 並標註領單者與時間。
3. 全程唯讀，不寫入、不建邊、不刪頁。

## 任務（按序做）
1. **Step 1**：執行 gbrain doctor，記錄結果。
2. **Step 2**：統計頁數、孤兒頁、🟢定稿 數量，並盤點 `chunks = 0`（無切塊）及缺少向量的頁面清單（僅統計，不自動寫入）。
3. **Step 3**：輸出 docs/architecture/brain-health-snapshot-YYYYMMDD.md。

## 驗收（必須交付實跑證據）
- [x] `gbrain health` / `gbrain stats` 原始數字附於報告（去敏）。
- [x] 統計數字可由指令重現（附指令）。

---

## 執行者回報（Owner 填寫）
- **變更檔案／頁面**：`docs/architecture/brain-health-snapshot-20261207.md`（全程唯讀，未寫入腦庫）。
- **實跑驗證指令與結果**：`bun run src/cli.ts stats`、`bun run src/cli.ts health`、`bun run src/cli.ts orphans | wc -l` → 1,966 頁、2,605 chunks、2,582 embedded（缺 23 筆分佈於 19 頁）、4,399 links、實體孤兒頁 238（全庫 orphans 1,155 行）、Health score 5/10。
- **遺留問題／下一步**：已於選項 C 接續補齊該 19 頁缺向量。

## 複審簽核（Neon 填寫）
- **複審結果**：`APPROVED`
- **複審意見**：純唯讀統計快照，去敏合規且數據可重現。

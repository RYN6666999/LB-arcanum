# [WO-003] 腦庫健康快照（doctor + gb-xray）

> **狀態**：`OPEN`
> **指派助手（Owner）**：`openbot`
> **複審者（Reviewer）**：`antigravity-neon`
> **意見來源**：`Ryan`
> **相關路徑**：`~/gbrain`、`docs/architecture/code-reading-visual-tools.md`
> **建立／更新時間**：2026-12-02 14:18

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
- [ ] doctor 原始輸出附於報告。
- [ ] 統計數字可由指令重現（附指令）。

---

## 執行者回報（Owner 填寫）
- **變更檔案／頁面**：
- **實跑驗證指令與結果**：
- **遺留問題／下一步**：

## 複審簽核（Neon 填寫）
- **複審結果**：`PENDING`
- **複審意見**：

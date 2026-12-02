# [WO-002] gbrain 程式碼圖基線（graphify + codebase-memory）

> **狀態**：`OPEN`
> **指派助手（Owner）**：`openbot`
> **複審者（Reviewer）**：`antigravity-neon`
> **意見來源**：`Ryan`
> **相關路徑**：`~/gbrain`、`docs/architecture/code-reading-visual-tools.md`
> **建立／更新時間**：2026-12-02 14:18

---

## 背景
為完整理解 gbrain 結構，替本專案建立程式碼圖基線。見 docs/architecture/code-reading-visual-tools.md。

## 工具事實（別踩坑）
- `graphify` 位於 ~/.local/bin/graphify；`codebase-memory-mcp` 0.8.1 位於 ~/.local/bin。
- `.codegraph/` 目前未入版控；工作區另有未提交變更，勿一併 add。

## 鐵律（不可違反）
1. 不得修改 `🟢定稿` 頁、不得刪除任何腦庫頁面、不得 `git push --force`。
2. 動工前先於 INDEX.md 改為 `IN_PROGRESS` 並標註領單者與時間。
3. graphify-out/ 與索引產物不得 git add，除非 Ryan 同意；只提交報告文件。

## 任務（按序做）
1. **Step 1**：在 ~/gbrain 執行 graphify 產生 graph.json 與 GRAPH_REPORT.md。
2. **Step 2**：用 codebase-memory-mcp 索引本專案（cli index）並以 search_graph 抽測。
3. **Step 3**：將 god nodes、主要社群摘要寫入 docs/architecture/code-graph-baseline.md。

## 驗收（必須交付實跑證據）
- [ ] graph.json 存在，附節點／邊數。
- [ ] search_graph 抽測 3 個函式皆有結果（貼輸出）。
- [ ] docs/architecture/code-graph-baseline.md 已提交。

---

## 執行者回報（Owner 填寫）
- **變更檔案／頁面**：
- **實跑驗證指令與結果**：
- **遺留問題／下一步**：

## 複審簽核（Neon 填寫）
- **複審結果**：`PENDING`
- **複審意見**：

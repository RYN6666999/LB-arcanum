# GBrain 腦庫多助手協作與工單中樞

> **所有助手（OpenBot / Antigravity / Genspark）進入新對話或開始修改腦庫前，必先閱讀本頁與 [`INDEX.md`](./INDEX.md)。**

---

## 1. 專案定錨（位址資訊）

- **GitHub 地址**：`https://github.com/RYN6666999/LB-arcanum`
- **本機位址**：`/Users/ryan/gbrain`
- **相關聯動路徑**：
  - 腦庫 CLI：`~/gbrain/bin/gbrain`
  - 腦庫 Markdown 淨化匯出：`~/graphify-brain-keep`
  - 體檢儀表板（X 光機）：`~/Library/Mobile Documents/iCloud~md~obsidian/Documents/Fun/自媒體儀表板/gb-xray`（`http://127.0.0.1:4321`）
  - 對外展示／MCP 檢索引擎：`~/Developer/hippocampus-memory-mcp`

---

## 2. 參與助手與權責邊界（避免誤會與打架）

| 助手代號 | 模型／端點 | 角色定位 | 允許權限 | 禁止事項 |
|---|---|---|---|---|
| **`openbot`** | `freellmapi (auto 端點)` | **低成本掃描與執行手（Worker）** | 依已核准工單掃庫、產生候選清單、寫草稿／`circadian/` 腳本執行、回填工單進度 | ❌ 不可修改或覆寫 `🟢定稿` 頁<br>❌ 不可刪除任何腦庫頁面<br>❌ 不可擅自改他人 `IN_PROGRESS` 工單<br>❌ 不可執行 `git push --force` |
| **`antigravity-hydrogen`** | `Antigravity (Hydrogen)` | **主架構師與核心開發（Maker / Dispatcher）** | 設計架構、開立／拆分工單、修改核心程式與設定、整合審查結果 | ❌ 不可自己寫完又自己簽核通過（高風險／核心改動需送 Neon 複審） |
| **`antigravity-neon`** | `Antigravity (Neon)` | **獨立複審與驗收官（Reviewer）** | 複審 `Hydrogen` 與 `OpenBot` 產出、實跑驗收指令、核准或退回工單 | ❌ 不可在同張工單中既當主寫又當複審 |
| **`genspark`** | `Genspark（偶爾介入）` | **外部顧問（Advisor）** | 僅在 [`ADVISORY/`](./ADVISORY/README.md) 留下建議筆記或審查意見 | ❌ 不可直接修改 `~/gbrain` 主程式、DB 或未經轉單直接動工 |

---

## 3. 防打架協作鐵律

1. **單一領單鎖（Single-Owner Lock）**：
   - 任何工單同一時間只能有一位 `Owner`。
   - 動工前，必須先將工單狀態改為 `IN_PROGRESS` 並於 `INDEX.md` 標註領單者與時間；未領單前禁止動手改檔案。
2. **意見轉單制**：
   - `genspark` 或任何外部建議先放進 `ADVISORY/`，經 Ryan 或 `Antigravity` 確認後，才開立正式 `WO-XXX` 工單進入執行。
3. **寫入腦庫 DB 鐵律（A-MEM）**：
   - `put_page` 的 `auto_link` 在此環境回傳 `skipped:remote`，`[[wikilinks]]` **不會自動建邊**。
   - 建邊前先用 `gbrain get <slug>` 驗證目標頁存在（注意中文 slug 假 404 問題，勿只看 HTTP 狀態），建邊後用 `gbrain backlinks <slug>` 驗證邊真的存在。
4. **雙向交接**：
   - 結束工作或切換對話前，必須在該工單底部的「執行者回報」寫清楚：**改了什麼檔案、實跑了什麼驗證指令與結果、目前卡點與下一步**，並更新 [`INDEX.md`](./INDEX.md)。

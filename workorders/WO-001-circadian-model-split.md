# [WO-001] GBrain 晝夜模型分工（貧窮架構）——從決議到實作

> **狀態**：`IN_PROGRESS`
> **指派助手（Owner）**：`openbot` (`freellmapi auto 端點`)
> **複審者（Reviewer）**：`antigravity-neon`
> **意見來源**：`openbot` / `Steelman`
> **相關路徑**：`~/gbrain/circadian/`、`~/gbrain/bin/gbrain`、`~/graphify-brain-keep`
> **建立／更新時間**：`2026-12-02 14:06`

---

## 背景
GBrain 腦庫（`~/graphify-brain-keep`，約 1,895 頁 / 1,151 條語意邊）要上「貧窮／末日架構」：
- 低規 worker（免費／低額度模型）24/7 掃庫，產生候選連結。
- 高規 reviewer 每天只跑一次，做准駁／合併；中等信心候選日限 10 則，超出直接丟棄不堆疊。

決議已完成設計，全文先讀以下兩頁：
- `wiki/projects/gbrain-circadian`（原始晝夜設計：夜間批次＋日報、3 信度層）
- `wiki/projects/gbrain-circadian-模型分工待辦`（決議＋架構＋5 步待辦）

## 工具事實（別踩坑）
- CLI 在 `~/gbrain/bin/gbrain`；腦庫 markdown 在 `~/graphify-brain-keep`（兩者不同東西）。
- `put_page` 的 `auto_link` 回 `skipped:remote`：`[[ ]]` 不會自動成邊，必須手動 `gbrain link <from> <to> [--type T]`。
- 建邊前先 `gbrain get <slug>` 驗證目標頁存在，再 `gbrain backlinks` 驗證邊真的建上。
- `gbrain dream` 目前是純規則（`lint/backlinks/sync/extract/embed/orphans`），零 LLM。
- OpenBot Dreamer routine（02:00）寫進 `brain_vault` 表，回寫 GBrain 的路徑還沒建。
- 審核佇列 `gbrain/inbox-pending` 不存在（`minion_inbox` 是機器訊息箱，不是審核用）；Canary 板 `127.0.0.1:4321` 目前待審 0。
- 中文 slug 有假 404 問題，驗證頁存在別只看 HTTP 狀態。

## 鐵律（不可違反）
1. worker 不得寫 `🟢定稿` 頁、不得刪任何頁。
2. 高信心候選直接建邊不送審；只有中等信心進 `inbox-pending` 等人審。
3. 每日硬上限 10 則中等信心候選；低信心直接丟棄。
4. 每頁寫入後都要手動 `add_link` / `gbrain link` 補真實圖譜邊。

## 任務（按序做）
1. **【今日第一步，Steelman 指定】**：從現有自動候選中抽 20 則高信心，逐則人工核對 `from/to` 是否語意成立，據此定「高信心直連」門檻（例：準確率 ≥95% 才允許直連）。產出：20 則核對表＋門檻數字。
2. **建審核佇列**：新增 `gbrain/inbox-pending` 頁（或決定接 Canary 板），定義候選條目格式（`from/to/信心/理由/日期`）。
3. **建回寫路徑**：Dreamer 候選 → `gbrain put` + `gbrain link` 落進腦庫。
4. **概念升級層**：Dreamer L2 情境 → L3 概念頁（現只有 L0 原子 / L1 / L2）。
5. **排程**：reviewer 每日一次（autopilot 或 cron），審核動作限准駁／合併，硬上限 10。

## 驗收（必須交付實跑證據）
- [ ] 20 則核對表：每則列 `from / to / 連結類型 / 對或錯 / 一句理由`
- [ ] 所有新建邊用 `gbrain backlinks` 驗證存在
- [ ] 全程不新增 `🟢定稿` 頁、不刪頁

---

## 執行者回報（Owner 填寫）
- **變更檔案／頁面**：目前 `~/gbrain/circadian/` 已建置基礎掃描腳本（`worker_scan.sh`、`worker_config.json`、`worker_history.log`、`worker/`、`reviewer/`、`shared/`），待依序交付 Step 1（20 則核對表）。
- **實跑驗證指令與結果**：`（待執行後填入）`
- **遺留問題／下一步**：`（待執行後填入）`

## 複審簽核（Neon 填寫）
- **複審結果**：`PENDING`
- **複審意見**：`（待 Owner 提交執行回報後由 antigravity-neon 實測複審）`

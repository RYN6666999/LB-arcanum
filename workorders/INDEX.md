# GBrain 工單追蹤總表（INDEX）

> 狀態定義：`OPEN`（待領單）｜`IN_PROGRESS`（執行中，已鎖定 Owner）｜`IN_REVIEW`（待 Neon 複審）｜`DONE`（已驗收結案）｜`BLOCKED`（卡關待 Ryan 拍板）

## 進行中／待辦工單

| 工單編號 | 任務標題 | 狀態 | 指派助手 (Owner) | 複審者 (Reviewer) | 最後更新 | 檔案連結 |
|---|---|---|---|---|---|---|
| `WO-001` | GBrain 晝夜模型分工（貧窮架構） | `IN_PROGRESS` | `openbot` (`freellmapi auto`) | `antigravity-neon` | 2026-12-02 | [`WO-001-circadian-model-split.md`](./WO-001-circadian-model-split.md) |
| `WO-002` | gbrain 程式碼圖基線（graphify + codebase-memory） | `OPEN` | `openbot` (`freellmapi auto`) | `antigravity-neon` | 2026-12-02 | [`WO-002-code-graph-baseline.md`](./WO-002-code-graph-baseline.md) |
| `WO-003` | 腦庫健康快照（doctor + gb-xray） | `DONE` | `antigravity-neon` | `antigravity-neon` | 2026-12-07 18:43 | [`WO-003-brain-health-snapshot.md`](./WO-003-brain-health-snapshot.md) |
| `WO-004` | 檢索黃金問答集與基準（ternary-hash-search） | `DONE` | `antigravity-hydrogen` | `antigravity-neon` | 2026-12-02 14:54 | [`WO-004-retrieval-golden-set.md`](./WO-004-retrieval-golden-set.md) |
| `WO-005` | 修正三進制錯字檢索觸發條件與大型腦庫撞車問題 | `DONE` | `antigravity-hydrogen` | `antigravity-neon` | 2026-12-02 15:37 | [`WO-005-fix-ternary-retrieval-recall.md`](./WO-005-fix-ternary-retrieval-recall.md) |
| `WO-006` | 搜尋升級：全庫標題直排、60 秒快取、放寬觸發與零切塊備援 | `DONE` | `antigravity-hydrogen` | `antigravity-neon` | 2026-12-02 17:57 | [`WO-006-ternary-v3-fullscan-cache-fallback.md`](./WO-006-ternary-v3-fullscan-cache-fallback.md) |
| `WO-007` | HTTP API `add_link` 補齊單向 `belongs_to` 邊類型 | `DONE` | `antigravity-hydrogen` | `antigravity-neon` | 2026-12-02 19:08 | [`WO-007-http-add-link-belongs-to.md`](./WO-007-http-add-link-belongs-to.md) |
| `WO-008` | 修正 `embedding.ts` 中文超長文字截斷與 400 無效重試 | `IN_REVIEW` | `antigravity-hydrogen` | `antigravity-neon` | 2026-12-07 20:13 | [`WO-008-embedding-cjk-token-truncation.md`](./WO-008-embedding-cjk-token-truncation.md) |

---

## 顧問意見收件箱（Advisory）

- 請見 [`ADVISORY/README.md`](./ADVISORY/README.md)（專門存放 `genspark` 等外部顧問意見，待轉正式工單）。

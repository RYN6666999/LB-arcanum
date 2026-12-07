# GBrain 腦庫健康快照（2026-12-07）

> 工單：`WO-003`（全程唯讀統計，依 `AGENTS.md` 隱私規範不含任何真實人名或私人頁名）。

## 核心指標（補向量前基線）

| 指標 | 數值 | 說明 |
|---|---:|---|
| 總頁數 (`Pages`) | **1,966** | 較 2026-12-02（1,918 頁）增加 48 頁 |
| 總切塊 (`Chunks`) | **2,605** | — |
| 已建向量 (`Embedded`) | **2,582** | 覆蓋率 **99.1%** |
| 缺向量 (`Missing embeddings`) | **23** | 分佈於 **19 個頁面** |
| 過期頁 (`Stale pages`) | **0** | — |
| 總圖譜邊 (`Links`) | **4,399** | — |
| 實體孤兒頁 (`Orphan pages`, `health`) | **238** | 全庫 `gbrain orphans` 輸出共 1,155 行 |
| 實體連結覆蓋率 (`Link coverage`) | **6.4%** | — |
| 實體時間軸覆蓋率 (`Timeline coverage`) | **0.0%** | `timeline_entry_count = 1` |
| 標題含 `🟢`／`定稿` 頁數 | **0** | （定稿標記主要位於內文／標籤，非標題） |
| 綜合健康分數 (`Health score`) | **5 / 10** | 扣分主因：缺向量 (-2)、孤兒頁 (-1)、連結覆蓋率 <50% (-1)、時間軸覆蓋率 <50% (-1) |

## 依類型分佈 (`pages_by_type`)

- `concept`: 1,574
- `person`: 235
- `project`: 105
- `media`: 27
- `log`: 15
- `spec`: 5
- `resource`: 3
- `skill`: 1
- `tool`: 1

## 重現指令

```bash
cd ~/gbrain
bun run src/cli.ts stats
bun run src/cli.ts health
bun run src/cli.ts orphans | wc -l
```

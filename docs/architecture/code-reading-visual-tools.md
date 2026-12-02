# 本機「輔助 AI 讀程式碼／知識」工具地圖

> 整理自本機 skill 與 CLI（2026-12-02 實測存在）。分兩類：**程式碼結構圖**（讀 code）與 **知識庫檢索**（讀文件／筆記／腦庫）。

```mermaid
flowchart TD
    AI["AI 助手<br/>Antigravity / OpenBot / Claude"]

    subgraph CODE["A. 程式碼結構視覺化（讀 code）"]
        G["graphify<br/>skill + ~/.local/bin/graphify<br/>→ graphify-out/graph.json、互動 HTML、GRAPH_REPORT.md<br/>god nodes・社群偵測・path / explain / query"]
        C["codebase-memory-mcp 0.8.1<br/>MCP + ~/.local/bin/codebase-memory-mcp<br/>search_graph・trace_path・get_code_snippet・query_graph<br/>--ui=true 開 HTTP 圖形介面"]
        CG[".codegraph/<br/>gbrain 專案內的程式碼圖索引"]
    end

    subgraph KB["B. 知識庫／文件檢索（讀筆記、腦庫）"]
        R["gbrain-recall<br/>點・線・面 一鍵聯想（gb-xray/recall.ts）"]
        Q["qmd<br/>本機 Markdown 語意+關鍵字混合搜尋"]
        K["karpathy-llm-wiki<br/>raw/ → wiki/ 編譯式知識庫"]
        X["gb-xray 儀表板<br/>http://127.0.0.1:4321 腦庫體檢"]
    end

    subgraph AUX["C. 輔助（非主要圖譜）"]
        O["obsidian-cli / obsidian-markdown<br/>wikilink 圖、Vault 操作"]
        CR["code-review<br/>多維度程式審查"]
    end

    AI --> G
    AI --> C
    AI --> R
    AI --> Q
    G -.互補: 跨模態(文件/圖/影片).-> C
    C -.讀同一份 code.-> CG
    R --> X
    K --> O
    Q --> O
```

## 速查表

| 工具 | 類型 | 輸入 | 輸出／能力 | 何時用 |
|---|---|---|---|---|
| `graphify` | 知識圖譜 | 程式碼、文件、論文、圖、影片 | `graph.json`、互動 HTML、`GRAPH_REPORT.md`；`path` / `explain` / query | 想看整體架構、模組關係、跨媒體資料 |
| `codebase-memory-mcp` | 程式碼圖 MCP | 原始碼 | 函式／類別／路由搜尋、呼叫鏈追蹤、Cypher 查詢、HTTP 圖形 UI | 查「誰呼叫誰」、精準讀函式原始碼（rules 預設優先） |
| `.codegraph/` | 程式碼圖索引 | gbrain 原始碼 | 專案本地索引（未入版控） | 供上述工具離線查詢 |
| `gbrain-recall` | 腦庫檢索 | 白話問題 | 種子頁＋共振頁＋主題門脈絡 | 問過往經驗、腦庫內容 |
| `qmd` | 文件檢索 | Markdown 庫 | 混合搜尋 | 搜筆記、文件、記憶 |
| `karpathy-llm-wiki` | 知識編譯 | raw 素材 | wiki 條目 | 建立／維護個人 wiki |

## 選用口訣
- 讀**程式碼**：先 `codebase-memory-mcp`（精準）→ 再 `graphify`（全局圖）。
- 讀**腦庫／筆記**：`gbrain-recall` → `qmd`。
- 只有 `graphify` 與 `codebase-memory-mcp` 是真正的「圖形化」程式碼閱讀輔助；其餘屬檢索類。

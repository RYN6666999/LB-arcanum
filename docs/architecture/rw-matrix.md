# GBrain × gb-xray 讀寫拓撲矩陣（AI 可視化基準）

> 自動產生時間：2026-12-27 20:27:12｜掃描檔案數：140 支 `.ts`
> 用途：供 AI 快速偵測「只讀不寫（孤島表）」「只寫不讀（死 log）」「多寫入源衝突（雙頭馬車）」，無需盲讀全庫程式碼。

## 1. 讀寫矩陣總表

| 資源節點 | 類型 | 寫入源 (Writers) | 讀取端 (Readers) | 拓撲診斷 |
|---|---|---|---|---|
| **DB: pages** | table | `gbrain/scripts/classify-notes.ts`<br/>`gbrain/scripts/trash-sweep.ts`<br/>`gbrain/scripts/migrate-resume-safe.ts`<br/>`gbrain/scripts/trash-confirm.ts`<br/>`gbrain/src/core/enrichment-service.ts`<br/>`gbrain/src/core/postgres-engine.ts`<br/>`gbrain/src/core/scent/store.ts`<br/>`gbrain/src/core/output/writer.ts`<br/>`gbrain/src/core/engine.ts`<br/>`gbrain/src/core/pglite-engine.ts`<br/>`gbrain/src/core/import-file.ts`<br/>`gb-xray/canary-sync.ts` | `gbrain/scripts/reconcile-state.ts`<br/>`gbrain/scripts/list-notes-slugs.ts`<br/>`gbrain/scripts/classify-notes.ts`<br/>`gbrain/scripts/trash-sweep.ts`<br/>`gbrain/scripts/nightly-dream.ts`<br/>`gbrain/scripts/trash-confirm.ts`<br/>`gbrain/src/core/enrichment-service.ts`<br/>`gbrain/src/core/postgres-engine.ts`<br/>`gbrain/src/core/scent/sniff.ts`<br/>`gbrain/src/core/scent/audn-gate.ts`<br/>`gbrain/src/core/scent/metabolize.ts`<br/>`gbrain/src/core/scent/store.ts`<br/>`gbrain/src/core/output/post-write.ts`<br/>`gbrain/src/core/output/slug-registry.ts`<br/>`gbrain/src/core/output/writer.ts`<br/>`gbrain/src/core/output/validators/link.ts`<br/>`gbrain/src/core/engine.ts`<br/>`gbrain/src/core/link-extraction.ts`<br/>`gbrain/src/core/pglite-engine.ts`<br/>`gbrain/src/core/operations.ts`<br/>`gbrain/src/core/search/hybrid.ts`<br/>`gbrain/src/core/recall.ts`<br/>`gbrain/src/core/import-file.ts`<br/>`gbrain/src/core/routes/definition-route.ts`<br/>`gb-xray/canary-sync.ts`<br/>`gb-xray/canary-scan.ts`<br/>`gb-xray/server.ts` | 🟠 MULTI_WRITER (12 個寫入源) |
| **DB: links** | table | `gbrain/scripts/copy-links-resume.ts`<br/>`gbrain/scripts/nightly-dream.ts`<br/>`gbrain/scripts/copy-links.ts`<br/>`gbrain/src/core/enrichment-service.ts`<br/>`gbrain/src/core/postgres-engine.ts`<br/>`gbrain/src/core/migrate.ts`<br/>`gbrain/src/core/output/writer.ts`<br/>`gbrain/src/core/engine.ts`<br/>`gbrain/src/core/pglite-engine.ts`<br/>`gbrain/src/core/operations.ts`<br/>`gb-xray/canary-scan.ts`<br/>`gb-xray/server.ts` | `gbrain/scripts/copy-links-resume.ts`<br/>`gbrain/scripts/trash-sweep.ts`<br/>`gbrain/scripts/nightly-dream.ts`<br/>`gbrain/scripts/copy-links.ts`<br/>`gbrain/src/core/postgres-engine.ts`<br/>`gbrain/src/core/migrate.ts`<br/>`gbrain/src/core/scent/metabolize.ts`<br/>`gbrain/src/core/scent/store.ts`<br/>`gbrain/src/core/output/validators/back-link.ts`<br/>`gbrain/src/core/engine.ts`<br/>`gbrain/src/core/pglite-engine.ts`<br/>`gbrain/src/core/operations.ts`<br/>`gbrain/src/core/recall.ts`<br/>`gb-xray/canary-scan.ts`<br/>`gb-xray/server.ts` | 🟠 MULTI_WRITER (12 個寫入源) |
| **DB: content_chunks** | table | `gbrain/src/core/postgres-engine.ts`<br/>`gbrain/src/core/migrate.ts`<br/>`gbrain/src/core/pglite-engine.ts` | `gbrain/scripts/nightly-dream.ts`<br/>`gbrain/src/core/postgres-engine.ts`<br/>`gbrain/src/core/migrate.ts`<br/>`gbrain/src/core/pglite-engine.ts`<br/>`gbrain/src/core/recall.ts`<br/>`gb-xray/canary-scan.ts` | 🟠 MULTI_WRITER (3 個寫入源) |
| **DB: gb_page_meta** | table | `gbrain/src/core/recall.ts`<br/>`gb-xray/canary-scan.ts`<br/>`gb-xray/server.ts` | `gbrain/scripts/nightly-dream.ts`<br/>`gbrain/src/core/recall.ts`<br/>`gb-xray/canary-scan.ts`<br/>`gb-xray/server.ts` | 🟠 MULTI_WRITER (3 個寫入源) |
| **DB: gb_link_weights** | table | `gbrain/src/core/recall.ts` | `gbrain/src/core/recall.ts`<br/>`gb-xray/server.ts` | 🟢 閉環正常 |
| **DB: gb_canary_queue** | table | `gb-xray/canary-scan.ts`<br/>`gb-xray/server.ts` | `gbrain/src/core/recall.ts`<br/>`gb-xray/canary-sync.ts`<br/>`gb-xray/canary-scan.ts`<br/>`gb-xray/server.ts` | 🟢 閉環正常 |
| **Page: gbrain/now** | state | `gbrain/scripts/trash-sweep.ts`<br/>`gbrain/scripts/trash-confirm.ts` | `gbrain/scripts/reconcile-state.ts`<br/>`gbrain/scripts/trash-sweep.ts`<br/>`gbrain/scripts/trash-confirm.ts`<br/>`gb-xray/canary-sync.ts` | 🟢 閉環正常 |
| **Page: gbrain/trash** | state | `gbrain/scripts/trash-confirm.ts` | `gbrain/scripts/reconcile-state.ts`<br/>`gbrain/scripts/trash-sweep.ts`<br/>`gbrain/scripts/trash-confirm.ts` | 🟢 閉環正常 |
| **File: TODO_CANARY.md** | state | `gb-xray/canary-sync.ts` | _無_ | 🟡 OUT_DEGREE_0 (無人讀取) |
| **File: iCloud Todolist** | state | `gbrain/scripts/reconcile-state.ts` | `gbrain/scripts/reconcile-state.ts` | 🟢 閉環正常 |
| **File: daily_sync_last_run.json** | state | _無_ | `gb-xray/server.ts` | 🔴 IN_DEGREE_0 (無寫入源) |

## 2. 核心狀態流拓撲圖（Mermaid）

```mermaid
flowchart LR
  pages["DB: pages"]
  w_gbrain_scripts_classify_notes_ts["gbrain/scripts/classify-notes.ts"] -->|WRITE| pages
  w_gbrain_scripts_trash_sweep_ts["gbrain/scripts/trash-sweep.ts"] -->|WRITE| pages
  w_gbrain_scripts_migrate_resume_safe_ts["gbrain/scripts/migrate-resume-safe.ts"] -->|WRITE| pages
  w_gbrain_scripts_trash_confirm_ts["gbrain/scripts/trash-confirm.ts"] -->|WRITE| pages
  pages -->|READ| w_gbrain_scripts_reconcile_state_ts["gbrain/scripts/reconcile-state.ts"]
  pages -->|READ| w_gbrain_scripts_list_notes_slugs_ts["gbrain/scripts/list-notes-slugs.ts"]
  pages -->|READ| w_gbrain_scripts_classify_notes_ts["gbrain/scripts/classify-notes.ts"]
  pages -->|READ| w_gbrain_scripts_trash_sweep_ts["gbrain/scripts/trash-sweep.ts"]
  links["DB: links"]
  w_gbrain_scripts_copy_links_resume_ts["gbrain/scripts/copy-links-resume.ts"] -->|WRITE| links
  w_gbrain_scripts_nightly_dream_ts["gbrain/scripts/nightly-dream.ts"] -->|WRITE| links
  w_gbrain_scripts_copy_links_ts["gbrain/scripts/copy-links.ts"] -->|WRITE| links
  w_gbrain_src_core_enrichment_service_ts["gbrain/src/core/enrichment-service.ts"] -->|WRITE| links
  links -->|READ| w_gbrain_scripts_copy_links_resume_ts["gbrain/scripts/copy-links-resume.ts"]
  links -->|READ| w_gbrain_scripts_trash_sweep_ts["gbrain/scripts/trash-sweep.ts"]
  links -->|READ| w_gbrain_scripts_nightly_dream_ts["gbrain/scripts/nightly-dream.ts"]
  links -->|READ| w_gbrain_scripts_copy_links_ts["gbrain/scripts/copy-links.ts"]
  content_chunks["DB: content_chunks"]
  w_gbrain_src_core_postgres_engine_ts["gbrain/src/core/postgres-engine.ts"] -->|WRITE| content_chunks
  w_gbrain_src_core_migrate_ts["gbrain/src/core/migrate.ts"] -->|WRITE| content_chunks
  w_gbrain_src_core_pglite_engine_ts["gbrain/src/core/pglite-engine.ts"] -->|WRITE| content_chunks
  content_chunks -->|READ| w_gbrain_scripts_nightly_dream_ts["gbrain/scripts/nightly-dream.ts"]
  content_chunks -->|READ| w_gbrain_src_core_postgres_engine_ts["gbrain/src/core/postgres-engine.ts"]
  content_chunks -->|READ| w_gbrain_src_core_migrate_ts["gbrain/src/core/migrate.ts"]
  content_chunks -->|READ| w_gbrain_src_core_pglite_engine_ts["gbrain/src/core/pglite-engine.ts"]
  gb_page_meta["DB: gb_page_meta"]
  w_gbrain_src_core_recall_ts["gbrain/src/core/recall.ts"] -->|WRITE| gb_page_meta
  w_gb_xray_canary_scan_ts["gb-xray/canary-scan.ts"] -->|WRITE| gb_page_meta
  w_gb_xray_server_ts["gb-xray/server.ts"] -->|WRITE| gb_page_meta
  gb_page_meta -->|READ| w_gbrain_scripts_nightly_dream_ts["gbrain/scripts/nightly-dream.ts"]
  gb_page_meta -->|READ| w_gbrain_src_core_recall_ts["gbrain/src/core/recall.ts"]
  gb_page_meta -->|READ| w_gb_xray_canary_scan_ts["gb-xray/canary-scan.ts"]
  gb_page_meta -->|READ| w_gb_xray_server_ts["gb-xray/server.ts"]
  gb_link_weights["DB: gb_link_weights"]
  w_gbrain_src_core_recall_ts["gbrain/src/core/recall.ts"] -->|WRITE| gb_link_weights
  gb_link_weights -->|READ| w_gbrain_src_core_recall_ts["gbrain/src/core/recall.ts"]
  gb_link_weights -->|READ| w_gb_xray_server_ts["gb-xray/server.ts"]
  gb_canary_queue["DB: gb_canary_queue"]
  w_gb_xray_canary_scan_ts["gb-xray/canary-scan.ts"] -->|WRITE| gb_canary_queue
  w_gb_xray_server_ts["gb-xray/server.ts"] -->|WRITE| gb_canary_queue
  gb_canary_queue -->|READ| w_gbrain_src_core_recall_ts["gbrain/src/core/recall.ts"]
  gb_canary_queue -->|READ| w_gb_xray_canary_sync_ts["gb-xray/canary-sync.ts"]
  gb_canary_queue -->|READ| w_gb_xray_canary_scan_ts["gb-xray/canary-scan.ts"]
  gb_canary_queue -->|READ| w_gb_xray_server_ts["gb-xray/server.ts"]
  gbrain_now["Page: gbrain/now"]
  w_gbrain_scripts_trash_sweep_ts["gbrain/scripts/trash-sweep.ts"] -->|WRITE| gbrain_now
  w_gbrain_scripts_trash_confirm_ts["gbrain/scripts/trash-confirm.ts"] -->|WRITE| gbrain_now
  gbrain_now -->|READ| w_gbrain_scripts_reconcile_state_ts["gbrain/scripts/reconcile-state.ts"]
  gbrain_now -->|READ| w_gbrain_scripts_trash_sweep_ts["gbrain/scripts/trash-sweep.ts"]
  gbrain_now -->|READ| w_gbrain_scripts_trash_confirm_ts["gbrain/scripts/trash-confirm.ts"]
  gbrain_now -->|READ| w_gb_xray_canary_sync_ts["gb-xray/canary-sync.ts"]
  gbrain_trash["Page: gbrain/trash"]
  w_gbrain_scripts_trash_confirm_ts["gbrain/scripts/trash-confirm.ts"] -->|WRITE| gbrain_trash
  gbrain_trash -->|READ| w_gbrain_scripts_reconcile_state_ts["gbrain/scripts/reconcile-state.ts"]
  gbrain_trash -->|READ| w_gbrain_scripts_trash_sweep_ts["gbrain/scripts/trash-sweep.ts"]
  gbrain_trash -->|READ| w_gbrain_scripts_trash_confirm_ts["gbrain/scripts/trash-confirm.ts"]
  todo_canary["File: TODO_CANARY.md"]
  w_gb_xray_canary_sync_ts["gb-xray/canary-sync.ts"] -->|WRITE| todo_canary
  icloud_todolist["File: iCloud Todolist"]
  w_gbrain_scripts_reconcile_state_ts["gbrain/scripts/reconcile-state.ts"] -->|WRITE| icloud_todolist
  icloud_todolist -->|READ| w_gbrain_scripts_reconcile_state_ts["gbrain/scripts/reconcile-state.ts"]
  daily_sync_log["File: daily_sync_last_run.json"]
  daily_sync_log -->|READ| w_gb_xray_server_ts["gb-xray/server.ts"]
```

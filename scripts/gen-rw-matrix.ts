#!/usr/bin/env bun
/**
 * gen-rw-matrix.ts — AI 可視化：GBrain 程式碼 × 資料表與狀態檔讀寫拓撲產生器
 *
 * 掃描 ~/gbrain/scripts、~/gbrain/src/core 與 gb-xray 下所有 .ts 腳本，
 * 自動抽取對核心資料表與狀態檔的 READ / WRITE 關係，抓出：
 *   - 入度 = 0（只讀無寫入源）
 *   - 出度 = 0（只寫無人讀）
 *   - 多寫入源（需確認 SSOT 與衝突風險）
 * 產出：docs/architecture/rw-matrix.md
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = os.homedir();
const GBRAIN_ROOT = path.join(HOME, "gbrain");
const XRAY_ROOT = path.join(
  HOME,
  "Library/Mobile Documents/iCloud~md~obsidian/Documents/Fun/自媒體儀表板/gb-xray"
);
const OUT_PATH = path.join(GBRAIN_ROOT, "docs/architecture/rw-matrix.md");

interface TargetSpec {
  id: string;
  label: string;
  kind: "table" | "state";
  readPatterns: RegExp[];
  writePatterns: RegExp[];
}

const TARGETS: TargetSpec[] = [
  {
    id: "pages",
    label: "DB: pages",
    kind: "table",
    readPatterns: [/FROM\s+pages\b/i, /JOIN\s+pages\b/i, /gbrain\s+get/i, /getPage\(/],
    writePatterns: [/INSERT\s+INTO\s+pages\b/i, /UPDATE\s+pages\b/i, /DELETE\s+FROM\s+pages\b/i, /putPage\(/, /"put"/],
  },
  {
    id: "links",
    label: "DB: links",
    kind: "table",
    readPatterns: [/FROM\s+links\b/i, /JOIN\s+links\b/i, /getLinks\(/, /getBacklinks\(/],
    writePatterns: [/INSERT\s+INTO\s+links\b/i, /DELETE\s+FROM\s+links\b/i, /addLink\(/, /removeLink\(/],
  },
  {
    id: "content_chunks",
    label: "DB: content_chunks",
    kind: "table",
    readPatterns: [/FROM\s+(?:anchor,\s*)?content_chunks\b/i, /JOIN\s+content_chunks\b/i],
    writePatterns: [/INSERT\s+INTO\s+content_chunks\b/i, /UPDATE\s+content_chunks\b/i, /DELETE\s+FROM\s+content_chunks\b/i],
  },
  {
    id: "gb_page_meta",
    label: "DB: gb_page_meta",
    kind: "table",
    readPatterns: [/FROM\s+gb_page_meta\b/i, /JOIN\s+gb_page_meta\b/i],
    writePatterns: [/INSERT\s+INTO\s+gb_page_meta\b/i, /UPDATE\s+gb_page_meta\b/i],
  },
  {
    id: "gb_link_weights",
    label: "DB: gb_link_weights",
    kind: "table",
    readPatterns: [/FROM\s+gb_link_weights\b/i, /JOIN\s+gb_link_weights\b/i],
    writePatterns: [/INSERT\s+INTO\s+gb_link_weights\b/i, /UPDATE\s+gb_link_weights\b/i],
  },
  {
    id: "gb_canary_queue",
    label: "DB: gb_canary_queue",
    kind: "table",
    readPatterns: [/FROM\s+gb_canary_queue\b/i],
    writePatterns: [/INSERT\s+INTO\s+gb_canary_queue\b/i, /UPDATE\s+gb_canary_queue\b/i],
  },
  {
    id: "gbrain_now",
    label: "Page: gbrain/now",
    kind: "state",
    readPatterns: [/gbrain\/now/],
    writePatterns: [/NOW_SLUG.*UPDATE|UPDATE\s+pages[\s\S]{0,120}NOW_SLUG|gbrain\/now[\s\S]{0,160}UPDATE\s+pages/i],
  },
  {
    id: "gbrain_trash",
    label: "Page: gbrain/trash",
    kind: "state",
    readPatterns: [/gbrain\/trash/],
    writePatterns: [/TRASH_SLUG[\s\S]{0,120}INSERT|UPDATE\s+pages[\s\S]{0,120}TRASH_SLUG/i],
  },
  {
    id: "todo_canary",
    label: "File: TODO_CANARY.md",
    kind: "state",
    readPatterns: [/readFileSync\([^)]*TODO_CANARY/],
    writePatterns: [/writeFileSync\([^)]*TODO_CANARY|TODO_PATH/],
  },
  {
    id: "icloud_todolist",
    label: "File: iCloud Todolist",
    kind: "state",
    readPatterns: [/readFileSync\([^)]*ICLOUD_TODOLIST_PATH/],
    writePatterns: [/writeFileSync\([^)]*ICLOUD_TODOLIST_PATH/],
  },
  {
    id: "daily_sync_log",
    label: "File: daily_sync_last_run.json",
    kind: "state",
    readPatterns: [/readFileSync\([^)]*DAILY_SYNC_JSON|daily_sync_last_run\.json/],
    writePatterns: [/writeFileSync\([^)]*daily_sync_last_run\.json/],
  },
];

function collectTsFiles(dir: string, prefix: string): Array<{ name: string; fullPath: string }> {
  if (!fs.existsSync(dir)) return [];
  const out: Array<{ name: string; fullPath: string }> = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const fp = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(fp, `${prefix}/${entry.name}`));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      out.push({ name: `${prefix}/${entry.name}`, fullPath: fp });
    }
  }
  return out;
}

function main() {
  const files = [
    ...collectTsFiles(path.join(GBRAIN_ROOT, "scripts"), "gbrain/scripts"),
    ...collectTsFiles(path.join(GBRAIN_ROOT, "src/core"), "gbrain/src/core"),
    ...collectTsFiles(XRAY_ROOT, "gb-xray"),
  ];

  const skippedFiles = new Set<string>();
  const rows = TARGETS.map((t) => {
    const readers: string[] = [];
    const writers: string[] = [];
    for (const f of files) {
      if (f.name.endsWith("gen-rw-matrix.ts")) continue;
      let code: string;
      try {
        code = fs.readFileSync(f.fullPath, "utf8");
      } catch {
        skippedFiles.add(f.name);
        continue;
      }
      const hasWrite = t.writePatterns.some((re) => re.test(code));
      const hasRead = t.readPatterns.some((re) => re.test(code));
      if (hasWrite) writers.push(f.name);
      if (hasRead) readers.push(f.name);
    }
    const flags: string[] = [];
    if (writers.length === 0) flags.push("🔴 IN_DEGREE_0 (無寫入源)");
    if (readers.length === 0) flags.push("🟡 OUT_DEGREE_0 (無人讀取)");
    if (writers.length >= 3) flags.push(`🟠 MULTI_WRITER (${writers.length} 個寫入源)`);
    if (flags.length === 0) flags.push("🟢 閉環正常");
    return { target: t, readers, writers, flags };
  });

  const md: string[] = [
    "# GBrain × gb-xray 讀寫拓撲矩陣（AI 可視化基準）",
    "",
    `> 自動產生時間：${new Date().toISOString().slice(0, 19).replace("T", " ")}｜掃描檔案數：${files.length} 支 \`.ts\``,
    "> 用途：供 AI 快速偵測「只讀不寫（孤島表）」「只寫不讀（死 log）」「多寫入源衝突（雙頭馬車）」，無需盲讀全庫程式碼。",
    "",
    "## 1. 讀寫矩陣總表",
    "",
    "| 資源節點 | 類型 | 寫入源 (Writers) | 讀取端 (Readers) | 拓撲診斷 |",
    "|---|---|---|---|---|",
  ];

  for (const r of rows) {
    const w = r.writers.length ? r.writers.map((x) => `\`${x}\``).join("<br/>") : "_無_";
    const rd = r.readers.length ? r.readers.map((x) => `\`${x}\``).join("<br/>") : "_無_";
    md.push(`| **${r.target.label}** | ${r.target.kind} | ${w} | ${rd} | ${r.flags.join(" / ")} |`);
  }

  md.push("", "## 2. 核心狀態流拓撲圖（Mermaid）", "", "```mermaid", "flowchart LR");
  for (const r of rows) {
    const nodeId = r.target.id;
    md.push(`  ${nodeId}["${r.target.label}"]`);
    for (const w of r.writers.slice(0, 4)) {
      const wId = "w_" + w.replace(/[^a-zA-Z0-9]/g, "_");
      md.push(`  ${wId}["${w}"] -->|WRITE| ${nodeId}`);
    }
    for (const rd of r.readers.slice(0, 4)) {
      const rId = "w_" + rd.replace(/[^a-zA-Z0-9]/g, "_");
      md.push(`  ${nodeId} -->|READ| ${rId}["${rd}"]`);
    }
  }
  md.push("```", "");

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, md.join("\n"), "utf8");
  console.log(`Generated ${OUT_PATH} (${files.length} files scanned, ${rows.length} targets).`);
}

main();

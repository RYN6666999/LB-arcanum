#!/usr/bin/env bun
/**
 * nightly-dream.ts — GBrain 夜間做夢閉環腳本（純引擎＋pgvector＋Canary，零 LLM 幻覺）
 *
 * 排程：每日 03:30（於 03:00 DB 真備份完成後執行）
 * 流程：
 *   1. 補齊缺漏向量（gbrain embed --stale）
 *   2. 高信心語意突觸編織（pgvector cos >= 0.85，每晚最多 20 條 manual related_to 邊，不改任何內文）
 *   3. Canary >= 0.75 自動「字數多蓋字數少」裁決與同步
 *   4. 刷新 AI 讀寫拓撲矩陣（docs/architecture/rw-matrix.md）
 *   5. 寫入 ~/.gbrain/dream_last_run.json 供 X 光機頂部心跳列監控
 */

import { SQL } from "bun"; // 保留型別引用
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = os.homedir();
const CONFIG_PATH = path.join(HOME, ".gbrain/config.json");
const DREAM_LOG_PATH = path.join(HOME, ".gbrain/dream_last_run.json");
const CANARY_SCAN_PATH = path.join(
  HOME,
  "Library/Mobile Documents/iCloud~md~obsidian/Documents/Fun/自媒體儀表板/gb-xray/canary-scan.ts"
);
const RW_MATRIX_PATH = path.join(HOME, "gbrain/scripts/gen-rw-matrix.ts");
const BUN_BIN = "/opt/homebrew/bin/bun";

const MAX_NEW_LINKS_PER_NIGHT = 20;
const LINK_MIN_COS = 0.85;

async function weaveSemanticLinks(db: { unsafe: (s: string) => Promise<any[]>; query: (s: string, p?: any[]) => Promise<{ rows: any[] }> }): Promise<number> {
  // 為低連線／孤島頁面找高相似度（>= 0.85）非紅燈鄰居，補建 manual related_to 邊
  const candidates = await db.unsafe(`
    WITH low_link_pages AS (
      SELECT p.id, p.slug, c.embedding
      FROM pages p
      JOIN content_chunks c ON c.page_id = p.id AND c.chunk_index = 0 AND c.embedding IS NOT NULL
      LEFT JOIN gb_page_meta m ON m.page_id = p.id
      LEFT JOIN (SELECT from_page_id, COUNT(*)::int AS cnt FROM links GROUP BY from_page_id) lc ON lc.from_page_id = p.id
      WHERE COALESCE(lc.cnt, 0) <= 2
        AND COALESCE(m.confidence, 'yellow') <> 'red'
        AND p.slug NOT LIKE 'atlas/%'
        AND p.slug NOT LIKE 'gbrain/%'
        AND p.slug NOT LIKE 'mem/%'
        AND p.slug NOT LIKE 'log/%'
      ORDER BY p.updated_at DESC
      LIMIT 40
    )
    SELECT
      lp.id AS from_id,
      lp.slug AS from_slug,
      nb.id AS to_id,
      nb.slug AS to_slug,
      ROUND((1 - (lp.embedding <=> nc.embedding))::numeric, 4)::real AS sim
    FROM low_link_pages lp
    JOIN LATERAL (
      SELECT c2.page_id, c2.embedding
      FROM content_chunks c2
      JOIN pages p2 ON p2.id = c2.page_id
      LEFT JOIN gb_page_meta m2 ON m2.page_id = p2.id
      WHERE c2.chunk_index = 0
        AND c2.embedding IS NOT NULL
        AND c2.page_id <> lp.id
        AND COALESCE(m2.confidence, 'yellow') <> 'red'
        AND p2.slug NOT LIKE 'atlas/%'
        AND p2.slug NOT LIKE 'gbrain/%'
        AND p2.slug NOT LIKE 'mem/%'
        AND p2.slug NOT LIKE 'log/%'
        AND NOT EXISTS (
          SELECT 1 FROM links l
          WHERE (l.from_page_id = lp.id AND l.to_page_id = p2.id)
             OR (l.from_page_id = p2.id AND l.to_page_id = lp.id)
        )
      ORDER BY lp.embedding <=> c2.embedding
      LIMIT 1
    ) nc ON TRUE
    JOIN pages nb ON nb.id = nc.page_id
    WHERE (1 - (lp.embedding <=> nc.embedding)) >= ${LINK_MIN_COS}
    ORDER BY sim DESC
    LIMIT ${MAX_NEW_LINKS_PER_NIGHT}
  `);

  let created = 0;
  for (const c of candidates) {
    await db.query(
      `INSERT INTO links (from_page_id, to_page_id, link_type, context, link_source)
       SELECT $1, $2, 'related_to', $3, 'manual'
       WHERE NOT EXISTS (
         SELECT 1 FROM links
         WHERE from_page_id = $1 AND to_page_id = $2 AND link_type = 'related_to'
       )`,
      [Number(c.from_id), Number(c.to_id), `nightly-dream cos=${c.sim}`]
    );
    created++;
  }
  return created;
}

async function ensureOpenAiKey(): Promise<void> {
  if (process.env.OPENAI_API_KEY) return;
  try {
    const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    if (cfg.openai_api_key) {
      process.env.OPENAI_API_KEY = String(cfg.openai_api_key);
    }
  } catch { /* 留給下游報錯 */ }
}

async function main() {
  const t0 = Date.now();
  // cron 環境沒有 .zshrc 的 Keychain export，embed 會因缺 key 全數失敗。
  await ensureOpenAiKey();
  const errors: string[] = [];
  let embeddedOk = false;
  let linksCreated = 0;
  let canaryResolved = 0;
  let rwMatrixOk = false;

  // 1. 補齊缺漏向量
  try {
    // 預編譯 binary（~/.bun/bin/gbrain）在 PGLite 上會噴
    // "ENOENT: /$bunfs/root/pglite.data"，必須走 bun run src/cli.ts。
    const embProc = Bun.spawnSync([BUN_BIN, "run", path.join(HOME, "gbrain/src/cli.ts"), "embed", "--stale"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    embeddedOk = embProc.exitCode === 0;
    if (!embeddedOk) {
      errors.push(`embed: ${new TextDecoder().decode(embProc.stderr).slice(0, 150)}`);
    }
  } catch (e: any) {
    errors.push(`embed: ${String(e?.message || e)}`);
  }

  // 2. 高信心語意突觸編織
  // 2026-12-10: 引擎已從 Railway Postgres 遷回本機 PGLite。
  // bun 的 SQL client 不吃 PGLite，改用 gbrain 的 engine 抽象層（同一份 SQL，
  // PGLite 已實測支援 pgvector 的 <=> 運算子）。
  try {
    linksCreated = await weaveSemanticLinksPglite();
  } catch (e: any) {
    errors.push(`weaveLinks: ${String(e?.message || e)}`);
  }

  // 3. Canary >= 0.75 自動「多的蓋少的」
  try {
    // 若 macOS iCloud Drive 將 gb-xray/*.ts 驅逐成 dataless stub，先喚回本機避免 EDEADLK
    Bun.spawnSync(["/usr/bin/brctl", "download", path.dirname(CANARY_SCAN_PATH)], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const canProc = Bun.spawnSync([BUN_BIN, "run", CANARY_SCAN_PATH, "--days=7", "--sim=0.75"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (canProc.exitCode === 0) {
      const parsed = JSON.parse(new TextDecoder().decode(canProc.stdout));
      canaryResolved = Number(parsed.autoResolvedCount || 0);
    } else {
      errors.push(`canary: ${new TextDecoder().decode(canProc.stderr).slice(0, 150)}`);
    }
  } catch (e: any) {
    errors.push(`canary: ${String(e?.message || e)}`);
  }

  // 4. 刷新 AI 讀寫拓撲矩陣
  try {
    const rwProc = Bun.spawnSync([BUN_BIN, "run", RW_MATRIX_PATH], {
      stdout: "pipe",
      stderr: "pipe",
    });
    rwMatrixOk = rwProc.exitCode === 0;
    if (!rwMatrixOk) {
      errors.push(`rwMatrix: ${new TextDecoder().decode(rwProc.stderr).slice(0, 150)}`);
    }
  } catch (e: any) {
    errors.push(`rwMatrix: ${String(e?.message || e)}`);
  }

  const summary = {
    at: new Date().toISOString(),
    ok: errors.length === 0,
    durationMs: Date.now() - t0,
    embeddedOk,
    linksCreated,
    canaryResolved,
    rwMatrixOk,
    errors,
  };

  fs.mkdirSync(path.dirname(DREAM_LOG_PATH), { recursive: true });
  fs.writeFileSync(DREAM_LOG_PATH, JSON.stringify(summary, null, 2), "utf8");
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error("nightly-dream failed:", err);
  process.exit(1);
});

// 2026-12-10: PGLite 版突觸編織。用 gbrain 的 engine 抽象層取代 bun SQL client，
// SQL 本体與 weaveSemanticLinks 完全相同（PGLite 已實測支援 pgvector <=>）。
async function weaveSemanticLinksPglite(): Promise<number> {
  const { createEngine } = await import("../src/core/engine-factory.ts");
  const { loadConfig } = await import("../src/core/config.ts");
  const cfg = loadConfig();
  if (!cfg) throw new Error("no config");
  const engine = await createEngine(cfg);
  await engine.connect(cfg);
  const pglite = (engine as any).db;
  // 適配：weaveSemanticLinks 用 db.unsafe()，PGLite 只有 query()
  const adapter = {
    unsafe: async (s: string) => (await pglite.query(s)).rows,
    query: async (s: string, p?: any[]) => (await pglite.query(s, p)),
  };
  const result = await weaveSemanticLinks(adapter);
  await engine.disconnect();
  return result;
}

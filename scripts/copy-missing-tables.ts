#!/usr/bin/env bun
/**
 * 補齊 PGLite schema 缺少的 4 張表（files / gb_canary_queue / gb_link_weights / gb_page_meta）
 * 並從來源 postgres 複製資料。這些表被 recall.ts JOIN，缺了 recall 會失敗。
 * 冪等：CREATE TABLE IF NOT EXISTS + INSERT ON CONFLICT DO NOTHING。
 *
 * 2026-12-10 修正：原本直接 PGlite.create() 繞過 .gbrain-lock，與常駐 MCP
 * 同時寫同一目錄造成 pg_toast 損壞。現在目標端一律走 createEngine()，
 * 沒拿到鎖就等／失敗，不會再併發寫入。
 *
 * 來源（Railway Postgres）已於 2026-12-10 退役。若無來源可用，只建表不複製：
 *   SOURCE_DATABASE_URL=postgres://... bun run scripts/copy-missing-tables.ts
 *   bun run scripts/copy-missing-tables.ts --tables-only
 */
import postgres from 'postgres';
import { createEngine } from '../src/core/engine-factory.ts';
import { loadConfig, toEngineConfig } from '../src/core/config.ts';

const TABLES = ['files', 'gb_canary_queue', 'gb_link_weights', 'gb_page_meta'];

// executeRaw 走 prepared statement，一次只吃一條指令，所以逐句建表
const DDL_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS files (
  id serial PRIMARY KEY, page_slug text, filename text NOT NULL,
  storage_path text, mime_type text, size_bytes bigint, content_hash text,
  metadata jsonb DEFAULT '{}'::jsonb, created_at timestamptz DEFAULT now()
)`,
  `CREATE TABLE IF NOT EXISTS gb_canary_queue (
  id serial PRIMARY KEY, newer_page_id integer, older_page_id integer,
  similarity real, reason text, status text NOT NULL DEFAULT 'pending',
  created_at timestamptz DEFAULT now(), resolved_at timestamptz
)`,
  `CREATE TABLE IF NOT EXISTS gb_link_weights (
  link_id integer PRIMARY KEY, weight real DEFAULT 0, hit_count integer DEFAULT 0,
  last_activated_at timestamptz
)`,
  `CREATE TABLE IF NOT EXISTS gb_page_meta (
  page_id integer PRIMARY KEY, confidence text, is_pinned boolean DEFAULT false,
  domain_slug text, l0_abstract text, aliases text, hit_count integer DEFAULT 0,
  last_hit_at timestamptz, breadcrumb text
)`,
];

const tablesOnly = process.argv.includes('--tables-only');
const sourceUrl = process.env.SOURCE_DATABASE_URL?.trim();

const cfg = loadConfig();
if (!cfg) {
  console.error('No gbrain config found. Run: gbrain init');
  process.exit(1);
}

// 目標端：走 engine，因此會正確取得 .gbrain-lock
const targetCfg = toEngineConfig(cfg);
const target = await createEngine(targetCfg);

try {
  await target.connect(targetCfg);
} catch (e) {
  const msg = e instanceof Error ? e.message : String(e);
  console.error(`[abort] 無法取得 PGLite 鎖，可能是常駐 MCP 正在使用資料庫：\n  ${msg}`);
  console.error('  先停 MCP：launchctl bootout "gui/$(id -u)/com.ryan.gbrain-mcp"');
  process.exit(1);
}

try {
  for (const stmt of DDL_STATEMENTS) {
    await target.executeRaw(stmt);
  }
  console.log('tables created');

  if (tablesOnly || !sourceUrl) {
    if (!tablesOnly) {
      console.log('[skip copy] 未提供 SOURCE_DATABASE_URL（Railway 已退役）。只建表。');
    }
    for (const t of TABLES) {
      const rows = await target.executeRaw<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`);
      console.log(`  ${t}: ${rows[0]?.n ?? 0} rows`);
    }
  } else {
    const pg = postgres(sourceUrl, { max: 1, connect_timeout: 25, idle_timeout: 3 });
    let total = 0;
    try {
      for (const t of TABLES) {
        const rows = await pg`SELECT * FROM ${pg(t)}`;
        if (rows.length === 0) {
          console.log(`${t}: 0 rows`);
          continue;
        }
        const cols = Object.keys(rows[0]);
        const placeholders = cols.map((_, i) => `$${i + 1}`).join(',');
        for (const r of rows) {
          const vals = cols.map(c => (r[c] === undefined ? null : r[c]));
          try {
            await target.executeRaw(
              `INSERT INTO ${t} (${cols.join(',')}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`,
              vals,
            );
            total++;
          } catch (e) {
            console.log(`  skip ${t}: ${String((e as Error)?.message).slice(0, 80)}`);
          }
        }
        console.log(`${t}: ${rows.length} rows scanned`);
      }
      console.log(`total copied: ${total}`);

      for (const t of TABLES) {
        const a = await pg`SELECT count(*)::int n FROM ${pg(t)}`;
        const b = await target.executeRaw<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`);
        const sv = a[0].n as number;
        const tv = b[0]?.n ?? 0;
        console.log(`${sv === tv ? 'OK' : 'DIFF'} ${t}: source=${sv} target=${tv}`);
      }
    } finally {
      await pg.end({ timeout: 3 }).catch(() => {});
    }
  }
} finally {
  await target.disconnect();
}

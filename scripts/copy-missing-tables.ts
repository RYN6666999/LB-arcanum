#!/usr/bin/env bun
/**
 * 補齊 PGLite schema 缺少的 4 張表（files / gb_canary_queue / gb_link_weights / gb_page_meta）
 * 並從來源 postgres 复制資料。這些表被 recall.ts JOIN，缺了 recall 會失敗。
 * 冪等：CREATE TABLE IF NOT EXISTS + INSERT ON CONFLICT DO NOTHING。
 */
import postgres from 'postgres';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import fs from 'fs'; import os from 'os';

const cfg = JSON.parse(fs.readFileSync(os.homedir()+'/.gbrain/config.json.bak-20261209-2120','utf8'));
const pg = postgres(cfg.database_url, { max: 1, connect_timeout: 25, idle_timeout: 3 });
const db = await PGlite.create({ dataDir: os.homedir()+'/.gbrain/brain.pglite', extensions:{vector,pg_trgm} });

// 1. 建表（照來源結構）
await db.exec(`
CREATE TABLE IF NOT EXISTS files (
  id serial PRIMARY KEY, page_slug text NOT NULL, filename text NOT NULL,
  storage_path text, mime_type text, size_bytes bigint, content_hash text,
  metadata jsonb DEFAULT '{}'::jsonb, created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS gb_canary_queue (
  id serial PRIMARY KEY, newer_page_id integer, older_page_id integer,
  similarity real, reason text, status text NOT NULL DEFAULT 'pending',
  created_at timestamptz DEFAULT now(), resolved_at timestamptz
);
CREATE TABLE IF NOT EXISTS gb_link_weights (
  link_id integer PRIMARY KEY, weight real DEFAULT 0, hit_count integer DEFAULT 0,
  last_activated_at timestamptz
);
CREATE TABLE IF NOT EXISTS gb_page_meta (
  page_id integer PRIMARY KEY, confidence text, is_pinned boolean DEFAULT false,
  domain_slug text, l0_abstract text, aliases text, hit_count integer DEFAULT 0,
  last_hit_at timestamptz, breadcrumb text
);
`);
console.log('tables created');

// 2. 複製資料
let total = 0;
for (const t of ['files','gb_canary_queue','gb_link_weights','gb_page_meta']) {
  const rows = await pg`SELECT * FROM ${pg(t)}`;
  if (rows.length === 0) { console.log(`${t}: 0 rows`); continue; }
  const cols = Object.keys(rows[0]);
  const placeholders = cols.map((_,i)=>`$${i+1}`).join(',');
  for (const r of rows) {
    const vals = cols.map(c => r[c] === undefined ? null : r[c]);
    try {
      await db.query(
        `INSERT INTO ${t} (${cols.join(',')}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`,
        vals
      );
      total++;
    } catch (e) { console.log(`  skip ${t}: ${String(e?.message).slice(0,60)}`); }
  }
  console.log(`${t}: ${rows.length} rows copied`);
}
console.log(`total copied: ${total}`);

// 3. 核對
for (const t of ['files','gb_canary_queue','gb_link_weights','gb_page_meta']) {
  const a = await pg`SELECT count(*)::int n FROM ${pg(t)}`;
  const b = await db.query(`SELECT count(*)::int n FROM ${t}`);
  console.log(`${a[0].n===b.rows[0].n?'OK':'DIFF'} ${t}: source=${a[0].n} target=${b.rows[0].n}`);
}
await db.close();
await pg.end({timeout:3}).catch(()=>{});

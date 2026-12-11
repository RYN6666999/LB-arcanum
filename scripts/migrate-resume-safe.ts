#!/usr/bin/env bun
/**
 * 續傳 gbrain migrate（postgres → pglite），修補 validateSlug lowercase bug。
 *
 * 背景：migrate-engine.ts 的迴圈用原始 page.slug 查 chunks/tags/timeline，
 * 但 putPage 內部經 validateSlug() 已把 slug 轉成小寫，
 * 導致含大寫字元的頁面在 upsertChunks 拋 "Page not found"。
 *
 * 本腳本把 slug 統一為小寫後再操作，使 putPage 與後續查詢一致。
 * 已完成的頁面由 ~/.gbrain/migrate-manifest.json 續傳，不重跑。
 *
 * 用法：bun run scripts/migrate-resume-safe.ts [--dry-run]
 */
import { createEngine } from '../src/core/engine-factory.ts';
import { loadConfig, toEngineConfig, saveConfig, type GBrainConfig } from '../src/core/config.ts';
import { homedir } from 'os';
import { join } from 'path';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'fs';

const MANIFEST = join(homedir(), '.gbrain', 'migrate-manifest.json');
const TARGET_DIR = join(homedir(), '.gbrain', 'brain.pglite');
const DRY = process.argv.includes('--dry-run');

function loadManifest(): { completed_slugs: string[] } | null {
  try { return JSON.parse(readFileSync(MANIFEST, 'utf-8')); } catch { return null; }
}
function saveManifest(m: { completed_slugs: string[] }): void {
  writeFileSync(MANIFEST, JSON.stringify(m, null, 2));
}

const config = loadConfig();
if (!config || config.engine !== 'postgres') {
  console.error('config.engine 必須是 postgres（來源）。目前:', config?.engine);
  process.exit(1);
}

const source = await createEngine(toEngineConfig(config));
await source.connect(toEngineConfig(config));

const target = await createEngine({ engine: 'pglite' });
await target.connect({ engine: 'pglite', database_path: TARGET_DIR });
await target.initSchema();

const manifest = loadManifest() ?? { completed_slugs: [] };
const done = new Set(manifest.completed_slugs);

const allPages = await source.listPages({ limit: 100000 });
console.log(`來源總頁數: ${allPages.length}`);
console.log(`已完成: ${done.size}`);

let migrated = 0, skipped = 0, failed = 0;
const failures: string[] = [];

for (const page of allPages) {
  // 關鍵修正：slug 一律小寫，與 putPage 內部的 validateSlug 一致
  const slug = page.slug.toLowerCase();

  if (done.has(page.slug)) { skipped++; continue; }

  try {
    await target.putPage(slug, {
      type: page.type,
      title: page.title,
      compiled_truth: page.compiled_truth,
      timeline: page.timeline,
      frontmatter: page.frontmatter,
      content_hash: page.content_hash,
    });

    const chunks = await source.getChunksWithEmbeddings(page.slug);
    if (chunks.length > 0) {
      await target.upsertChunks(slug, chunks.map(c => ({
        chunk_index: c.chunk_index,
        chunk_text: c.chunk_text,
        chunk_source: c.chunk_source,
        embedding: c.embedding || undefined,
        model: c.model,
        token_count: c.token_count || undefined,
      })));
    }

    const tags = await source.getTags(page.slug);
    for (const tag of tags) await target.addTag(slug, tag);

    const timeline = await source.getTimeline(page.slug);
    for (const entry of timeline) {
      await target.addTimelineEntry(slug, {
        date: entry.date, source: entry.source,
        summary: entry.summary, detail: entry.detail,
      });
    }

    const rawData = await source.getRawData(page.slug);
    for (const rd of rawData) await target.putRawData(slug, rd.source, rd.data);

    manifest.completed_slugs.push(page.slug);
    saveManifest(manifest);
    migrated++;
    if (migrated % 50 === 0) console.log(`  ${migrated} 頁完成`);
  } catch (e) {
    failed++;
    failures.push(`${page.slug}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

console.log(`\n完成: ${migrated} / 跳過: ${skipped} / 失敗: ${failed}`);
if (failed) console.log('失敗清單:\n' + failures.slice(0, 20).join('\n'));

// 只有全部成功才改 config，避免中途失敗留下壞設定
const targetStats = await target.getStats();
if (failed === 0 && targetStats.page_count === allPages.length) {
  const newConfig: GBrainConfig = {
    ...config,
    engine: 'pglite',
    database_path: TARGET_DIR,
  };
  delete (newConfig as Record<string, unknown>).database_url;
  saveConfig(newConfig);
  console.log(`config.json 已更新: engine=pglite（保留 sync/storage）`);
  try { unlinkSync(MANIFEST); } catch { /* 已清理 */ }
  console.log(`目標頁數: ${targetStats.page_count}`);
} else {
  console.log(`⚠️ 未更新 config.json（頁數不符或有失敗）。目標目前 ${targetStats.page_count} 頁。`);
}

await target.disconnect();
await source.disconnect();

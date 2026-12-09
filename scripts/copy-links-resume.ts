#!/usr/bin/env bun
/**
 * 補齊 links（來源 postgres → 目標 pglite），含續傳。
 * 用 manifest 記錄已處理的 page，斷網後可重跑。
 * addLink 有 ON CONFLICT DO UPDATE，重跑冪等。
 */
import { createEngine } from '../src/core/engine-factory.ts';
import { loadConfig, type GBrainConfig } from '../src/core/config.ts';
import { homedir } from 'os';
import { join } from 'path';
import { readFileSync, writeFileSync } from 'fs';

const MANIFEST = join(homedir(), '.gbrain', 'copy-links-manifest.json');
const BAK = join(homedir(), '.gbrain', 'config.json.bak-20261209-2120');

function loadManifest(): { done_slugs: string[] } {
  try { return JSON.parse(readFileSync(MANIFEST, 'utf-8')); }
  catch { return { done_slugs: [] }; }
}
function saveManifest(m: { done_slugs: string[] }): void {
  writeFileSync(MANIFEST, JSON.stringify(m, null, 2));
}

const srcCfg: GBrainConfig = JSON.parse(readFileSync(BAK, 'utf-8'));
const source = await createEngine({ engine: 'postgres', database_url: srcCfg.database_url });
await source.connect({ engine: 'postgres', database_url: srcCfg.database_url });

const target = await createEngine({ engine: 'pglite' });
await target.connect({ engine: 'pglite', database_path: join(homedir(), '.gbrain', 'brain.pglite') });

const manifest = loadManifest();
const done = new Set(manifest.done_slugs);

const pages = await source.listPages({ limit: 100000 });
let copied = 0, skipped = 0, failed = 0;

for (const page of pages) {
  if (done.has(page.slug)) { skipped++; continue; }
  try {
    const links = await source.getLinks(page.slug);
    for (const l of links) {
      const from = (l.from_slug ?? '').toLowerCase();
      const to = (l.to_slug ?? '').toLowerCase();
      if (!from || !to) continue;
      await target.addLink(from, to, l.context, l.link_type, l.link_source);
      copied++;
    }
    manifest.done_slugs.push(page.slug);
    saveManifest(manifest);
  } catch (e) {
    failed++;
    console.log(`FAIL ${page.slug}: ${e instanceof Error ? e.message : String(e)}`);
    // 斷線時重試一次
    try {
      const links = await source.getLinks(page.slug);
      for (const l of links) {
        const from = (l.from_slug ?? '').toLowerCase();
        const to = (l.to_slug ?? '').toLowerCase();
        if (!from || !to) continue;
        await target.addLink(from, to, l.context, l.link_type, l.link_source);
        copied++;
      }
      manifest.done_slugs.push(page.slug);
      saveManifest(manifest);
      failed--;
    } catch { /* 放弃本页 */ }
  }
}
console.log(`links copied=${copied} skipped=${skipped} failed=${failed}`);
const stats = await target.getStats();
console.log(`target page_count=${stats.page_count}`);
await target.disconnect();
await source.disconnect();

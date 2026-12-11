#!/usr/bin/env bun
/** 補齊 links：來源 postgres → 目標 pglite。slug 一律小寫以符合 pages 表現況。 */
import { createEngine } from '../src/core/engine-factory.ts';
import { loadConfig, type GBrainConfig } from '../src/core/config.ts';
import { homedir } from 'os';
import { join } from 'path';
import { saveConfig } from '../src/core/config.ts';

const cfg = loadConfig();
if (!cfg) { console.error('no config'); process.exit(1); }

// 來源用備份檔的 connection string
const srcCfg: GBrainConfig = JSON.parse(
  require('fs').readFileSync(join(homedir(), '.gbrain/config.json.bak-20261209-2120'), 'utf-8')
);
const source = await createEngine({ engine: 'postgres', database_url: srcCfg.database_url });
await source.connect({ engine: 'postgres', database_url: srcCfg.database_url });

const target = await createEngine({ engine: 'pglite' });
await target.connect({ engine: 'pglite', database_path: join(homedir(), '.gbrain', 'brain.pglite') });

const pages = await source.listPages({ limit: 100000 });
let copied = 0, skipped = 0;
for (const page of pages) {
  const links = await source.getLinks(page.slug);
  for (const l of links) {
    const from = (l.from_slug ?? '').toLowerCase();
    const to = (l.to_slug ?? '').toLowerCase();
    if (!from || !to) { skipped++; continue; }
    await target.addLink(from, to, l.context, l.link_type, l.link_source);
    copied++;
  }
  if ((copied + skipped) % 500 === 0) console.log(`  processed, copied=${copied}`);
}
console.log(`links copied=${copied} skipped=${skipped}`);

const stats = await target.getStats();
console.log(`target page_count=${stats.page_count}`);

await target.disconnect();
await source.disconnect();

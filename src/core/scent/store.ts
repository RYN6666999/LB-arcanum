/**
 * SPEC-0005 M1: Additive Sidecar Store (`page_scents` & `scent_quarantine`)
 *
 * All persistence goes through BrainEngine.executeRaw so core engines
 * (postgres-engine.ts / pglite-engine.ts) stay untouched and L3 rollback is
 * a single DROP TABLE with zero impact on pages/content_chunks/links.
 */

import type { BrainEngine } from '../engine.ts';
import type {
  PageScentRecord,
  ScentQuarantineInput,
  ScentStatus,
  UpsertPageScentInput,
} from './types.ts';

function parseStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((x): x is string => typeof x === 'string');
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) {
        return parsed.filter((x): x is string => typeof x === 'string');
      }
    } catch {
      return [];
    }
  }
  return [];
}

function normalizeRow(row: Record<string, unknown>): PageScentRecord {
  const statusRaw = String(row.status ?? 'ACTIVE');
  const status: ScentStatus =
    statusRaw === 'SUPERSEDED' || statusRaw === 'COLD' ? statusRaw : 'ACTIVE';

  return {
    page_id: Number(row.page_id),
    slug: String(row.slug ?? ''),
    title: row.title != null ? String(row.title) : undefined,
    namespace: String(row.namespace ?? 'public'),
    status,
    superseded_by_slug: row.superseded_by_slug != null ? String(row.superseded_by_slug) : null,
    proximal_cues: parseStringArray(row.proximal_cues),
    scent_bridges: parseStringArray(row.scent_bridges),
    base_importance: Number(row.base_importance ?? 0.5),
    empathy_weight: Number(row.empathy_weight ?? 0.5),
    historical_gain: Number(row.historical_gain ?? 0.5),
    hit_count: Number(row.hit_count ?? 0),
    last_hit_at:
      row.last_hit_at instanceof Date
        ? row.last_hit_at.toISOString()
        : String(row.last_hit_at ?? new Date().toISOString()),
    updated_at:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at ?? new Date().toISOString()),
  };
}

/**
 * Batch fetch page_scents for a list of slugs (single query, not N+1).
 * When `allowedNamespaces` is provided, enforces Fail-Closed ACL filtering at SQL layer.
 */
export async function getScentsForSlugs(
  engine: BrainEngine,
  slugs: string[],
  allowedNamespaces?: string[],
): Promise<Map<string, PageScentRecord>> {
  const result = new Map<string, PageScentRecord>();
  if (slugs.length === 0) return result;
  if (allowedNamespaces && allowedNamespaces.length === 0) return result;

  const uniqueSlugs = Array.from(new Set(slugs));
  const slugPlaceholders = uniqueSlugs.map((_, i) => `$${i + 1}`).join(', ');
  const params: unknown[] = [...uniqueSlugs];

  let nsClause = '';
  if (allowedNamespaces && allowedNamespaces.length > 0) {
    const startIdx = params.length + 1;
    const nsPlaceholders = allowedNamespaces.map((_, i) => `$${startIdx + i}`).join(', ');
    nsClause = ` AND ps.namespace IN (${nsPlaceholders})`;
    params.push(...allowedNamespaces);
  }

  const rows = await engine.executeRaw<Record<string, unknown>>(
    `SELECT ps.page_id, p.slug, p.title, ps.namespace, ps.status,
            ps.superseded_by_slug, ps.proximal_cues, ps.scent_bridges,
            ps.base_importance, ps.empathy_weight, ps.historical_gain,
            ps.hit_count, ps.last_hit_at, ps.updated_at
       FROM page_scents ps
       JOIN pages p ON p.id = ps.page_id
      WHERE p.slug IN (${slugPlaceholders})${nsClause}`,
    params,
  );

  for (const row of rows) {
    const rec = normalizeRow(row);
    if (rec.slug) result.set(rec.slug, rec);
  }
  return result;
}

/**
 * Upsert a page_scents sidecar row by slug. Returns false if the target page does not exist.
 */
export async function upsertPageScent(
  engine: BrainEngine,
  input: UpsertPageScentInput,
): Promise<boolean> {
  const pages = await engine.executeRaw<{ id: number }>(
    `SELECT id FROM pages WHERE slug = $1 LIMIT 1`,
    [input.slug],
  );
  if (pages.length === 0) return false;

  const pageId = Number(pages[0].id);
  const namespace = input.namespace ?? 'public';
  const status: ScentStatus = input.status ?? 'ACTIVE';
  const supersededBy = input.superseded_by_slug ?? null;
  const cuesJson = JSON.stringify(input.proximal_cues ?? []);
  const bridgesJson = JSON.stringify(input.scent_bridges ?? []);
  const baseImportance = input.base_importance ?? 0.5;
  const empathyWeight = input.empathy_weight ?? 0.5;
  const historicalGain = input.historical_gain ?? 0.5;

  await engine.executeRaw(
    `INSERT INTO page_scents (
       page_id, namespace, status, superseded_by_slug,
       proximal_cues, scent_bridges,
       base_importance, empathy_weight, historical_gain,
       updated_at
     )
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9, now())
     ON CONFLICT (page_id) DO UPDATE SET
       namespace          = EXCLUDED.namespace,
       status             = EXCLUDED.status,
       superseded_by_slug = EXCLUDED.superseded_by_slug,
       proximal_cues      = EXCLUDED.proximal_cues,
       scent_bridges      = EXCLUDED.scent_bridges,
       base_importance    = EXCLUDED.base_importance,
       empathy_weight     = EXCLUDED.empathy_weight,
       historical_gain    = EXCLUDED.historical_gain,
       updated_at         = now()`,
    [
      pageId,
      namespace,
      status,
      supersededBy,
      cuesJson,
      bridgesJson,
      baseImportance,
      empathyWeight,
      historicalGain,
    ],
  );
  return true;
}

/**
 * Mark an existing page as SUPERSEDED without mutating or deleting the original page row.
 */
export async function markPageSuperseded(
  engine: BrainEngine,
  oldSlug: string,
  supersededBySlug: string,
): Promise<boolean> {
  const pages = await engine.executeRaw<{ id: number }>(
    `SELECT id FROM pages WHERE slug = $1 LIMIT 1`,
    [oldSlug],
  );
  if (pages.length === 0) return false;

  const pageId = Number(pages[0].id);
  await engine.executeRaw(
    `INSERT INTO page_scents (page_id, status, superseded_by_slug, updated_at)
     VALUES ($1, 'SUPERSEDED', $2, now())
     ON CONFLICT (page_id) DO UPDATE SET
       status             = 'SUPERSEDED',
       superseded_by_slug = EXCLUDED.superseded_by_slug,
       updated_at         = now()`,
    [pageId, supersededBySlug],
  );
  // SPEC-0031 Wiring 2: sync superseded_by into pages.frontmatter so recall.ts
  // automatically demotes superseded pages (0.35x) and emits the breadcrumb.
  await engine.executeRaw(
    `UPDATE pages
     SET frontmatter = COALESCE(frontmatter, '{}'::jsonb) || jsonb_build_object('superseded_by', $2::text),
         updated_at  = now()
     WHERE id = $1`,
    [pageId, supersededBySlug],
  );
  return true;
}

/**
 * Record an AUDN quarantine entry (for NONE / SUSPECT_POISON / CONFLICT audits).
 */
export async function recordQuarantine(
  engine: BrainEngine,
  entry: ScentQuarantineInput,
): Promise<void> {
  const payloadJson = JSON.stringify(entry.raw_payload ?? {});
  await engine.executeRaw(
    `INSERT INTO scent_quarantine (
       target_slug, actor, verdict, reason, payload_hash, raw_payload
     )
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      entry.target_slug,
      entry.actor ?? 'unknown',
      entry.verdict,
      entry.reason,
      entry.payload_hash,
      payloadJson,
    ],
  );
}

/**
 * Derive initial proximal cues deterministically from slug, title, and tags.
 */
export function deriveInitialCues(slug: string, title: string, tags: string[]): string[] {
  const raw: string[] = [];
  if (title.trim()) raw.push(title.trim());
  for (const seg of slug.split('/')) {
    const clean = seg.trim().replace(/[-_]+/g, ' ');
    if (clean.length >= 2) raw.push(clean);
  }
  for (const t of tags) {
    if (t.trim()) raw.push(t.trim());
  }

  const seen = new Set<string>();
  const cues: string[] = [];
  for (const item of raw) {
    const key = item.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      cues.push(item);
      if (cues.length >= 8) break;
    }
  }
  return cues;
}

/**
 * Idempotent backfill: creates missing `page_scents` rows from existing `pages`, `tags`, and `links`.
 * Never overwrites already-initialized rows unless `force` is true.
 */
export async function backfillPageScents(
  engine: BrainEngine,
  opts?: { force?: boolean; defaultNamespace?: string },
): Promise<{ scanned: number; created: number; skipped: number }> {
  const force = opts?.force === true;
  const defaultNs = opts?.defaultNamespace ?? 'public';

  const pages = await engine.executeRaw<{ id: number; slug: string; title: string }>(
    `SELECT id, slug, title FROM pages ORDER BY id ASC`,
  );
  const existingRows = force
    ? []
    : await engine.executeRaw<{ page_id: number }>(`SELECT page_id FROM page_scents`);
  const existingSet = new Set(existingRows.map(r => Number(r.page_id)));

  let created = 0;
  let skipped = 0;

  for (const page of pages) {
    const pageId = Number(page.id);
    if (!force && existingSet.has(pageId)) {
      skipped++;
      continue;
    }

    const tagRows = await engine.executeRaw<{ tag: string }>(
      `SELECT tag FROM tags WHERE page_id = $1 ORDER BY tag ASC LIMIT 8`,
      [pageId],
    );
    const bridgeRows = await engine.executeRaw<{ slug: string }>(
      `SELECT DISTINCT p.slug
         FROM links l
         JOIN pages p ON p.id = l.to_page_id
        WHERE l.from_page_id = $1
        LIMIT 5`,
      [pageId],
    );

    const cues = deriveInitialCues(
      page.slug,
      page.title,
      tagRows.map(t => t.tag),
    );
    const bridges = bridgeRows.map(b => b.slug);

    await upsertPageScent(engine, {
      slug: page.slug,
      namespace: defaultNs,
      status: 'ACTIVE',
      proximal_cues: cues,
      scent_bridges: bridges,
    });
    created++;
  }

  return { scanned: pages.length, created, skipped };
}

/**
 * L3 Rollback helper: cleanly drops sidecar scent tables without touching core tables.
 */
export async function dropScentTables(engine: BrainEngine): Promise<void> {
  await engine.executeRaw(`DROP TABLE IF EXISTS scent_quarantine CASCADE`);
  await engine.executeRaw(`DROP TABLE IF EXISTS page_scents CASCADE`);
}

/**
 * SPEC-0005 M2-B: Two-Stage Information Scent Sniff (`scent_sniff`)
 *
 * Returns a lightweight (< 3 KB) proximal scent map so agents can inspect
 * candidate slugs, cues, bridges, and patch-switching evictions before
 * paying full-page / chunk token costs via `get_page`.
 *
 * Security Invariant (Fail-Closed ACL):
 *   Rows outside `allowedNamespaces` are excluded in SQL WHERE before scoring;
 *   locked/unauthorized namespaces never leak `proximal_cues`.
 */

import type { BrainEngine } from '../engine.ts';
import { computeScentScore, loadScentConfig } from './scorer.ts';
import type { PageScentRecord, ScentConfig, ScentStatus } from './types.ts';

export const DEFAULT_SNIFF_LIMIT = 5;
export const MAX_SNIFF_LIMIT = 10;
export const MAX_SNIFF_BYTES = 3072; // Hard 3 KB cap per SPEC-0005

export interface ScentSniffOpts {
  query: string;
  activeSlugs?: string[];
  allowedNamespaces?: string[];
  limit?: number;
  includeSuperseded?: boolean;
  maxBytes?: number;
  config?: ScentConfig;
  nowMs?: number;
}

export interface ScentSniffCandidate {
  slug: string;
  title: string;
  scent_score: number;
  status: ScentStatus;
  proximal_cues: string[];
  scent_bridges: string[];
}

export interface ScentSniffResult {
  query: string;
  patch_switch_threshold: number;
  candidates: ScentSniffCandidate[];
  evict_slugs: string[];
  truncated: boolean;
  bytes: number;
}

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

function rowToRecord(row: Record<string, unknown>): PageScentRecord {
  const statusRaw = String(row.status ?? 'ACTIVE');
  const status: ScentStatus =
    statusRaw === 'SUPERSEDED' || statusRaw === 'COLD' ? statusRaw : 'ACTIVE';
  return {
    page_id: Number(row.page_id),
    slug: String(row.slug ?? ''),
    title: row.title != null ? String(row.title) : '',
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

function clampSniffLimit(limit?: number): number {
  if (limit === undefined || !Number.isFinite(limit) || limit <= 0) return DEFAULT_SNIFF_LIMIT;
  return Math.min(Math.floor(limit), MAX_SNIFF_LIMIT);
}

/**
 * Enforce strict byte budget (< 3 KB) by trimming cues/bridges first, then popping tail candidates.
 */
function enforceByteBudget(
  payload: Omit<ScentSniffResult, 'bytes'>,
  maxBytes: number,
): ScentSniffResult {
  let truncated = false;
  const measure = (obj: Omit<ScentSniffResult, 'bytes'>) =>
    Buffer.byteLength(JSON.stringify({ ...obj, bytes: maxBytes }), 'utf8');

  if (measure(payload) > maxBytes) {
    truncated = true;
    // Pass 1: tighten cues/bridges per candidate
    for (const c of payload.candidates) {
      if (c.proximal_cues.length > 3) c.proximal_cues = c.proximal_cues.slice(0, 3);
      if (c.scent_bridges.length > 2) c.scent_bridges = c.scent_bridges.slice(0, 2);
    }
  }

  // Pass 2: pop lowest-ranked candidates until within budget
  while (payload.candidates.length > 1 && measure(payload) > maxBytes) {
    truncated = true;
    payload.candidates.pop();
  }

  const finalObj: ScentSniffResult = {
    ...payload,
    truncated,
    bytes: 0,
  };
  finalObj.bytes = Buffer.byteLength(JSON.stringify(finalObj), 'utf8');
  return finalObj;
}

/**
 * Two-stage proximal scent sniff.
 * Reads ONLY `page_scents` + `pages(slug, title)` — never touches `compiled_truth` or `content_chunks`.
 */
export async function scentSniff(
  engine: BrainEngine,
  opts: ScentSniffOpts,
): Promise<ScentSniffResult> {
  const config = opts.config ?? loadScentConfig();
  const threshold = config.patch_switch_threshold;
  const maxBytes = Math.min(opts.maxBytes ?? MAX_SNIFF_BYTES, MAX_SNIFF_BYTES);
  const limit = clampSniffLimit(opts.limit);
  const nowMs = opts.nowMs ?? Date.now();
  const allowedNamespaces = opts.allowedNamespaces ?? ['public'];
  const activeSlugs = Array.from(new Set((opts.activeSlugs ?? []).filter(Boolean)));

  // Fail-Closed ACL: empty allowlist returns zero rows and evicts all active slugs
  if (allowedNamespaces.length === 0) {
    return enforceByteBudget(
      {
        query: opts.query,
        patch_switch_threshold: threshold,
        candidates: [],
        evict_slugs: activeSlugs,
        truncated: false,
      },
      maxBytes,
    );
  }

  const nsPlaceholders = allowedNamespaces.map((_, i) => `$${i + 1}`).join(', ');
  const rows = await engine.executeRaw<Record<string, unknown>>(
    `SELECT ps.page_id, p.slug, p.title, ps.namespace, ps.status,
            ps.superseded_by_slug, ps.proximal_cues, ps.scent_bridges,
            ps.base_importance, ps.empathy_weight, ps.historical_gain,
            ps.hit_count, ps.last_hit_at, ps.updated_at
       FROM page_scents ps
       JOIN pages p ON p.id = ps.page_id
      WHERE ps.namespace IN (${nsPlaceholders})`,
    allowedNamespaces,
  );

  const scoredBySlug = new Map<string, { rec: PageScentRecord; score: number }>();
  for (const row of rows) {
    const rec = rowToRecord(row);
    if (!rec.slug) continue;
    const bd = computeScentScore(opts.query, rec, config, nowMs);
    scoredBySlug.set(rec.slug, { rec, score: bd.scentScore });
  }

  // Patch Switching: evict active slugs whose scent fell below threshold,
  // became SUPERSEDED, or are no longer visible in allowedNamespaces.
  const evictSlugs: string[] = [];
  for (const slug of activeSlugs) {
    const entry = scoredBySlug.get(slug);
    if (!entry || entry.rec.status === 'SUPERSEDED' || entry.score < threshold) {
      evictSlugs.push(slug);
    }
  }

  // Rank candidates (exclude SUPERSEDED by default)
  const includeSuperseded = opts.includeSuperseded === true;
  const ranked = Array.from(scoredBySlug.values())
    .filter(({ rec }) => includeSuperseded || rec.status !== 'SUPERSEDED')
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ rec, score }): ScentSniffCandidate => ({
      slug: rec.slug,
      title: rec.title ?? rec.slug,
      scent_score: Number(score.toFixed(4)),
      status: rec.status,
      proximal_cues: rec.proximal_cues.slice(0, 6),
      scent_bridges: rec.scent_bridges.slice(0, 3),
    }));

  return enforceByteBudget(
    {
      query: opts.query,
      patch_switch_threshold: threshold,
      candidates: ranked,
      evict_slugs: evictSlugs,
      truncated: false,
    },
    maxBytes,
  );
}

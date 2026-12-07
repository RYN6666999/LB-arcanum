/**
 * SPEC-0005 M4: Nightly Information Scent Metabolism (`metabolize.ts`)
 *
 * Called as Phase 7 (`scent-metabolize`) inside `runCycle` (`gbrain dream`):
 *   1. Recalculate decayed `historical_gain` and cool stale ACTIVE pages (>90d) -> COLD.
 *   2. Refresh `scent_bridges` (Top-3 outbound graph links) for active pages.
 *   3. Export compressed Hot-Layer Capsule (`~/.gbrain/scent-capsule.json`, <= 2400 chars / ~800 tokens)
 *      for `:7677` Slime Fleet Console 15-min short-lived memory capsules (public namespace only).
 */

import { mkdirSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { dirname } from 'path';
import type { BrainEngine } from '../engine.ts';
import { computeScentScore, loadScentConfig } from './scorer.ts';
import type { PageScentRecord, ScentStatus } from './types.ts';

const MS_PER_DAY = 86_400_000;
export const DEFAULT_CAPSULE_PATH = `${homedir()}/.gbrain/scent-capsule.json`;
export const MAX_CAPSULE_CHARS = 2400; // ~800 tokens ceiling per SPEC-0004 / SPEC-0005

export interface MetabolizeOpts {
  dryRun?: boolean;
  coldAfterDays?: number;
  capsulePath?: string;
  allowedCapsuleNamespaces?: string[];
  nowMs?: number;
}

export interface MetabolizeReport {
  scanned: number;
  cooled_to_cold: number;
  bridges_updated: number;
  capsule_entries: number;
  capsule_chars: number;
  capsule_path: string;
  dryRun: boolean;
}

export interface ScentCapsuleEntry {
  slug: string;
  title: string;
  score: number;
  cues: string[];
  bridges: string[];
}

export interface ScentCapsule {
  schema_version: '1';
  generated_at: string;
  namespaces: string[];
  entries: ScentCapsuleEntry[];
}

export function isScentMetabolizeEnabled(envVal = process.env.GBRAIN_SCENT_METABOLIZE): boolean {
  const raw = (envVal ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'on';
}

function parseJsonStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((x): x is string => typeof x === 'string');
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.filter((x): x is string => typeof x === 'string');
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Build a token-budgeted (<800 tokens / <=2400 chars) hot-layer capsule.
 */
function buildBudgetedCapsule(
  candidates: ScentCapsuleEntry[],
  namespaces: string[],
  nowIso: string,
  maxChars = MAX_CAPSULE_CHARS,
): { capsule: ScentCapsule; jsonText: string } {
  const entries = candidates.map(c => ({
    ...c,
    cues: c.cues.slice(0, 4),
    bridges: c.bridges.slice(0, 2),
  }));

  const makePayload = (list: ScentCapsuleEntry[]): ScentCapsule => ({
    schema_version: '1',
    generated_at: nowIso,
    namespaces,
    entries: list,
  });

  while (entries.length > 1) {
    const json = JSON.stringify(makePayload(entries));
    if (json.length <= maxChars) {
      return { capsule: makePayload(entries), jsonText: json };
    }
    entries.pop();
  }

  const capsule = makePayload(entries);
  return { capsule, jsonText: JSON.stringify(capsule) };
}

export async function metabolizeScents(
  engine: BrainEngine,
  opts?: MetabolizeOpts,
): Promise<MetabolizeReport> {
  const dryRun = !!opts?.dryRun;
  const coldAfterDays = opts?.coldAfterDays ?? 90;
  const capsulePath = opts?.capsulePath ?? DEFAULT_CAPSULE_PATH;
  const capsuleNamespaces = opts?.allowedCapsuleNamespaces ?? ['public'];
  const nowMs = opts?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const config = loadScentConfig();

  const rows = await engine.executeRaw<Record<string, unknown>>(
    `SELECT ps.page_id, p.slug, p.title, ps.namespace, ps.status,
            ps.superseded_by_slug, ps.proximal_cues, ps.scent_bridges,
            ps.base_importance, ps.empathy_weight, ps.historical_gain,
            ps.hit_count, ps.last_hit_at, ps.updated_at
       FROM page_scents ps
       JOIN pages p ON p.id = ps.page_id`,
  );

  let cooledToCold = 0;
  let bridgesUpdated = 0;
  const capsuleCandidates: ScentCapsuleEntry[] = [];

  for (const row of rows) {
    const pageId = Number(row.page_id);
    const slug = String(row.slug ?? '');
    if (!slug) continue;

    const statusRaw = String(row.status ?? 'ACTIVE');
    let status: ScentStatus =
      statusRaw === 'SUPERSEDED' || statusRaw === 'COLD' ? statusRaw : 'ACTIVE';

    const lastHitMs = Date.parse(
      row.last_hit_at instanceof Date
        ? row.last_hit_at.toISOString()
        : String(row.last_hit_at ?? nowIso),
    );
    const deltaDays = Number.isFinite(lastHitMs) ? Math.max(0, (nowMs - lastHitMs) / MS_PER_DAY) : 0;

    // 1. Cool stale ACTIVE pages (> coldAfterDays without hits)
    if (status === 'ACTIVE' && deltaDays > coldAfterDays) {
      status = 'COLD';
      cooledToCold++;
      if (!dryRun) {
        await engine.executeRaw(
          `UPDATE page_scents SET status = 'COLD', updated_at = now() WHERE page_id = $1`,
          [pageId],
        );
      }
    }

    // 2. Refresh Top-3 outbound scent_bridges from links graph
    let bridges = parseJsonStringArray(row.scent_bridges);
    if (status === 'ACTIVE') {
      const linkRows = await engine.executeRaw<{ slug: string }>(
        `SELECT DISTINCT p.slug
           FROM links l
           JOIN pages p ON p.id = l.to_page_id
          WHERE l.from_page_id = $1
          ORDER BY p.slug ASC
          LIMIT 3`,
        [pageId],
      );
      const nextBridges = linkRows.map(l => l.slug);
      if (JSON.stringify(nextBridges) !== JSON.stringify(bridges)) {
        bridges = nextBridges;
        bridgesUpdated++;
        if (!dryRun) {
          await engine.executeRaw(
            `UPDATE page_scents SET scent_bridges = $1::jsonb, updated_at = now() WHERE page_id = $2`,
            [JSON.stringify(nextBridges), pageId],
          );
        }
      }
    }

    // 3. Collect ACTIVE pages in allowed capsule namespaces (ACL Fail-Closed)
    const ns = String(row.namespace ?? 'public');
    if (status === 'ACTIVE' && capsuleNamespaces.includes(ns)) {
      const rec: PageScentRecord = {
        page_id: pageId,
        slug,
        title: row.title != null ? String(row.title) : slug,
        namespace: ns,
        status,
        superseded_by_slug: row.superseded_by_slug != null ? String(row.superseded_by_slug) : null,
        proximal_cues: parseJsonStringArray(row.proximal_cues),
        scent_bridges: bridges,
        base_importance: Number(row.base_importance ?? 0.5),
        empathy_weight: Number(row.empathy_weight ?? 0.5),
        historical_gain: Number(row.historical_gain ?? 0.5),
        hit_count: Number(row.hit_count ?? 0),
        last_hit_at: nowIso,
        updated_at: nowIso,
      };
      const bd = computeScentScore('', rec, config, nowMs);
      capsuleCandidates.push({
        slug,
        title: rec.title ?? slug,
        score: Number(bd.scentScore.toFixed(4)),
        cues: rec.proximal_cues,
        bridges,
      });
    }
  }

  capsuleCandidates.sort((a, b) => b.score - a.score);
  const topCandidates = capsuleCandidates.slice(0, 20);
  const { capsule, jsonText } = buildBudgetedCapsule(topCandidates, capsuleNamespaces, nowIso);

  if (!dryRun) {
    mkdirSync(dirname(capsulePath), { recursive: true });
    writeFileSync(capsulePath, jsonText, 'utf-8');
  }

  return {
    scanned: rows.length,
    cooled_to_cold: cooledToCold,
    bridges_updated: bridgesUpdated,
    capsule_entries: capsule.entries.length,
    capsule_chars: jsonText.length,
    capsule_path: capsulePath,
    dryRun,
  };
}

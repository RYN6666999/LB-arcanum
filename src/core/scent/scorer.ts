/**
 * SPEC-0005 M2-A: Information Scent Scorer & Hybrid Search Rescore Hook
 *
 * Formula:
 *   S_i(Q) = alpha * Sim(Q, Cues_i)
 *          + beta  * exp(-lambda * delta_t_days)
 *          + gamma * (base_importance * empathy_weight)
 *          + eta   * historical_gain
 *          - delta * P_obsolete
 *
 * Feature flag: GBRAIN_SCENT_RESCORE = off (default) | shadow | 1 | enforce
 */

import { readFileSync } from 'fs';
import { homedir } from 'os';
import type { SearchResult } from '../types.ts';
import {
  DEFAULT_SCENT_CONFIG,
  type PageScentRecord,
  type ScentConfig,
  type ScentRescoreMode,
  type ScentScoreBreakdown,
} from './types.ts';

const MS_PER_DAY = 86_400_000;

let _cachedConfig: ScentConfig | null = null;

/**
 * Resolve runtime mode from GBRAIN_SCENT_RESCORE env var.
 * Default is 'off' so upgrades never alter ranking unexpectedly.
 */
export function getScentRescoreMode(envVal = process.env.GBRAIN_SCENT_RESCORE): ScentRescoreMode {
  const raw = (envVal ?? '').trim().toLowerCase();
  if (raw === '1' || raw === 'enforce' || raw === 'true' || raw === 'on') return 'enforce';
  if (raw === 'shadow') return 'shadow';
  return 'off';
}

export function loadScentConfig(configPath?: string): ScentConfig {
  if (!configPath && _cachedConfig) return _cachedConfig;
  const target = configPath ?? `${homedir()}/.gbrain/scent-config.json`;
  try {
    const raw = readFileSync(target, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<ScentConfig>;
    const merged: ScentConfig = {
      patch_switch_threshold:
        typeof parsed.patch_switch_threshold === 'number'
          ? parsed.patch_switch_threshold
          : DEFAULT_SCENT_CONFIG.patch_switch_threshold,
      weights: {
        ...DEFAULT_SCENT_CONFIG.weights,
        ...(parsed.weights ?? {}),
      },
    };
    if (!configPath) _cachedConfig = merged;
    return merged;
  } catch {
    return DEFAULT_SCENT_CONFIG;
  }
}

export function resetScentConfigCache(): void {
  _cachedConfig = null;
}

/**
 * Lightweight bilingual (CJK + Latin) lexical similarity between query and proximal cues.
 * Returns a normalized score in [0, 1]. Zero external calls, sub-millisecond.
 */
export function computeCueSimilarity(query: string, cues: string[]): number {
  const qNorm = query.trim().toLowerCase();
  if (!qNorm || cues.length === 0) return 0;

  let exactMatches = 0;
  let partialScore = 0;

  // Split query into Latin words and CJK bigrams/terms
  const qTokens = qNorm
    .split(/[\s,.;:!?/\\|()[\]{}'"`~，。；：！？、]+/)
    .filter(t => t.length >= 2);

  for (const cue of cues) {
    const cNorm = cue.trim().toLowerCase();
    if (!cNorm) continue;

    if (qNorm.includes(cNorm) || cNorm.includes(qNorm)) {
      exactMatches += 1;
      continue;
    }

    // Token / bigram overlap fallback
    let best = 0;
    for (const tok of qTokens) {
      if (cNorm.includes(tok) || tok.includes(cNorm)) {
        best = Math.max(best, 0.75);
      }
    }
    if (best === 0 && cNorm.length >= 2) {
      let overlap = 0;
      const chars = Array.from(new Set(cNorm.replace(/\s+/g, '')));
      for (const ch of chars) {
        if (qNorm.includes(ch)) overlap++;
      }
      best = chars.length > 0 ? (overlap / chars.length) * 0.5 : 0;
    }
    partialScore += best;
  }

  const raw = (exactMatches * 1.0 + partialScore * 0.5) / Math.min(cues.length, 3);
  return Math.max(0, Math.min(1, raw));
}

/**
 * Compute Information Scent score S_i(Q) and component breakdown for a single page.
 */
export function computeScentScore(
  query: string,
  record: PageScentRecord,
  config: ScentConfig = DEFAULT_SCENT_CONFIG,
  nowMs: number = Date.now(),
): ScentScoreBreakdown {
  const w = config.weights;
  const sim = computeCueSimilarity(query, record.proximal_cues);

  const lastHitMs = Date.parse(record.last_hit_at);
  const deltaDays = Number.isFinite(lastHitMs)
    ? Math.max(0, (nowMs - lastHitMs) / MS_PER_DAY)
    : 0;
  const recency = Math.exp(-w.decay_lambda * deltaDays);

  const valEmp = Math.max(0, Math.min(1, record.base_importance * record.empathy_weight));
  const histGain = Math.max(0, Math.min(1, record.historical_gain));

  let obsoletePenalty = 0;
  if (record.status === 'SUPERSEDED') {
    obsoletePenalty = w.delta_obsolete;
  } else if (record.status === 'COLD') {
    obsoletePenalty = w.delta_cold;
  }

  const scentScore =
    w.alpha_sim * sim +
    w.beta_recency * recency +
    w.gamma_val_emp * valEmp +
    w.eta_hist_gain * histGain -
    obsoletePenalty;

  return {
    slug: record.slug,
    sim,
    recency,
    valEmp,
    histGain,
    obsoletePenalty,
    scentScore,
    status: record.status,
  };
}

export interface ApplyScentRescoreOpts {
  mode?: ScentRescoreMode;
  config?: ScentConfig;
  nowMs?: number;
  debug?: boolean;
}

/**
 * Pure in-place rescore hook called after applyBacklinkBoost/applyTagBoost and before dedupResults.
 * - mode='off': no-op.
 * - mode='shadow': computes breakdown (and logs when debug=true) without mutating scores.
 * - mode='enforce': adjusts r.score using Information Scent multiplier and heavily suppresses SUPERSEDED rows.
 */
export function applyScentRescore(
  results: SearchResult[],
  query: string,
  scentMap: Map<string, PageScentRecord>,
  opts?: ApplyScentRescoreOpts,
): ScentScoreBreakdown[] {
  const mode = opts?.mode ?? getScentRescoreMode();
  if (mode === 'off' || results.length === 0 || scentMap.size === 0) {
    return [];
  }

  const config = opts?.config ?? loadScentConfig();
  const nowMs = opts?.nowMs ?? Date.now();
  const debug = opts?.debug ?? process.env.GBRAIN_SEARCH_DEBUG === '1';

  const breakdowns: ScentScoreBreakdown[] = [];
  const computedBySlug = new Map<string, ScentScoreBreakdown>();

  for (const r of results) {
    const rec = scentMap.get(r.slug);
    if (!rec) continue;

    let bd = computedBySlug.get(r.slug);
    if (!bd) {
      bd = computeScentScore(query, rec, config, nowMs);
      computedBySlug.set(r.slug, bd);
      breakdowns.push(bd);
    }

    if (mode === 'enforce') {
      if (rec.status === 'SUPERSEDED') {
        // Hard suppression: keep score > 0 for deterministic tie-breaking, but sink below ACTIVE hits.
        r.score *= 0.15;
      } else {
        // Map scentScore (~[-0.25, 1.0]) into a smooth multiplier [0.65, 1.45]
        const multiplier = Math.max(0.65, Math.min(1.45, 0.85 + bd.scentScore * 0.6));
        r.score *= multiplier;
      }
    }
  }

  if (debug && breakdowns.length > 0) {
    const summary = breakdowns
      .map(b => `${b.slug}:${b.status}:${b.scentScore.toFixed(3)}`)
      .join(', ');
    console.error(`[scent-rescore mode=${mode}] ${summary}`);
  }

  return breakdowns;
}

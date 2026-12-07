/**
 * SPEC-0005: Information Scent Core Types & Default Config
 *
 * Pure data contracts shared by M1 (store), M2 (scorer/sniff),
 * M3 (audn-gate), and M4 (metabolize).
 */

export type ScentStatus = 'ACTIVE' | 'SUPERSEDED' | 'COLD';

export type ScentRescoreMode = 'off' | 'shadow' | 'enforce';

export interface PageScentRecord {
  page_id: number;
  slug: string;
  title?: string;
  namespace: string;
  status: ScentStatus;
  superseded_by_slug: string | null;
  proximal_cues: string[];
  scent_bridges: string[];
  base_importance: number;
  empathy_weight: number;
  historical_gain: number;
  hit_count: number;
  last_hit_at: string;
  updated_at: string;
}

export interface UpsertPageScentInput {
  slug: string;
  namespace?: string;
  status?: ScentStatus;
  superseded_by_slug?: string | null;
  proximal_cues?: string[];
  scent_bridges?: string[];
  base_importance?: number;
  empathy_weight?: number;
  historical_gain?: number;
}

export interface ScentQuarantineInput {
  target_slug: string;
  actor?: string;
  verdict: 'NONE' | 'SUSPECT_POISON' | 'CONFLICT';
  reason: string;
  payload_hash: string;
  raw_payload?: Record<string, unknown>;
}

export interface ScentWeights {
  alpha_sim: number;
  beta_recency: number;
  gamma_val_emp: number;
  eta_hist_gain: number;
  delta_obsolete: number;
  delta_cold: number;
  decay_lambda: number;
}

export interface ScentConfig {
  patch_switch_threshold: number;
  weights: ScentWeights;
}

export const DEFAULT_SCENT_CONFIG: ScentConfig = {
  patch_switch_threshold: 0.42,
  weights: {
    alpha_sim: 0.35,
    beta_recency: 0.25,
    gamma_val_emp: 0.25,
    eta_hist_gain: 0.15,
    delta_obsolete: 0.80,
    delta_cold: 0.25,
    decay_lambda: 0.015,
  },
};

export interface ScentScoreBreakdown {
  slug: string;
  sim: number;
  recency: number;
  valEmp: number;
  histGain: number;
  obsoletePenalty: number;
  scentScore: number;
  status: ScentStatus;
}

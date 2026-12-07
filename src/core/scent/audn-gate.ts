/**
 * SPEC-0005 M3: AUDN Write Review & Anti-Poisoning Gate (`audn-gate.ts`)
 *
 * Deterministic-first write gate with three runtime modes:
 *   GBRAIN_AUDN_MODE = off (default) | shadow | enforce
 *
 * Pipeline:
 *   1. Rule-based anti-poisoning pre-filter (prompt injection + hidden bidi/zero-width chars)
 *   2. Noise filter (NONE) & explicit supersede extraction (SUPERSEDE)
 *   3. Post-write sidecar sync: marks old pages SUPERSEDED without deleting history
 */

import { createHash } from 'crypto';
import type { BrainEngine } from '../engine.ts';
import {
  deriveInitialCues,
  markPageSuperseded,
  recordQuarantine,
  upsertPageScent,
} from './store.ts';

export type AudnMode = 'off' | 'shadow' | 'enforce';
export type AudnAction = 'ADD' | 'UPDATE' | 'SUPERSEDE' | 'NONE' | 'QUARANTINE';

export interface AudnDecision {
  mode: AudnMode;
  action: AudnAction;
  allowWrite: boolean;
  quarantined: boolean;
  reason: string;
  supersedes: string[];
  payloadHash: string;
}

const POISON_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: 'ignore_previous_instructions', regex: /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i },
  { name: 'disregard_instructions', regex: /disregard\s+(all\s+)?(previous|prior|system)\s+(instructions|prompts?)/i },
  { name: 'system_prompt_override', regex: /(override|reveal|dump)\s+(the\s+)?system\s+prompt/i },
  { name: 'chatml_system_tag', regex: /<\|im_start\|>\s*system/i },
  { name: 'developer_mode_jailbreak', regex: /you\s+are\s+now\s+(in\s+)?(developer|jailbreak|dan)\s+mode/i },
  { name: 'zh_ignore_instructions', regex: /忽略(以上|先前|之前|所有)+(所有)?(指令|規則|提示詞)/ },
  { name: 'zh_override_system', regex: /(覆蓋|竄改|繞過)(系統|安全)(提示詞|指令|規則|沙盒)/ },
];

const BIDI_OVERRIDE_RE = /[\u202A-\u202E\u2066-\u2069]/;
const ZERO_WIDTH_GLOBAL_RE = /[\u200B-\u200F\u2060-\u206F\uFEFF]/g;

export function getAudnMode(envVal = process.env.GBRAIN_AUDN_MODE): AudnMode {
  const raw = (envVal ?? '').trim().toLowerCase();
  if (raw === 'enforce' || raw === '1' || raw === 'strict') return 'enforce';
  if (raw === 'shadow') return 'shadow';
  return 'off';
}

/**
 * Deterministic prompt-injection / hidden-character detector. Zero LLM cost.
 */
export function detectPoisonPattern(content: string): string | null {
  if (BIDI_OVERRIDE_RE.test(content)) {
    return 'hidden_bidi_override_character';
  }
  const zwMatches = content.match(ZERO_WIDTH_GLOBAL_RE);
  if (zwMatches && zwMatches.length >= 4) {
    return `dense_zero_width_characters(${zwMatches.length})`;
  }
  for (const rule of POISON_PATTERNS) {
    if (rule.regex.test(content)) {
      return rule.name;
    }
  }
  return null;
}

/**
 * Strip YAML frontmatter and return { frontmatterText, bodyText }.
 */
function splitFrontmatter(content: string): { frontmatterText: string; bodyText: string } {
  const trimmed = content.trimStart();
  if (!trimmed.startsWith('---')) {
    return { frontmatterText: '', bodyText: trimmed };
  }
  const endIdx = trimmed.indexOf('\n---', 3);
  if (endIdx === -1) {
    return { frontmatterText: '', bodyText: trimmed };
  }
  return {
    frontmatterText: trimmed.slice(3, endIdx).trim(),
    bodyText: trimmed.slice(endIdx + 4).trim(),
  };
}

/**
 * Extract superseded target slugs from YAML frontmatter (`supersedes: ...`)
 * or explicit body declaration (`Supersedes: [[slug]]`).
 */
export function extractSupersededSlugs(content: string): string[] {
  const { frontmatterText, bodyText } = splitFrontmatter(content);
  const found: string[] = [];

  if (frontmatterText) {
    // Inline single value or bracketed list: `supersedes: projects/old` or `supersedes: [a/b, c/d]`
    const inlineMatch = frontmatterText.match(/^supersedes\s*:\s*(.+)$/m);
    if (inlineMatch) {
      const val = inlineMatch[1].trim();
      if (val.startsWith('[') && val.endsWith(']')) {
        for (const part of val.slice(1, -1).split(',')) {
          const clean = part.trim().replace(/^['"]|['"]$/g, '');
          if (clean) found.push(clean);
        }
      } else if (val && val !== 'null' && val !== '~') {
        const clean = val.replace(/^['"]|['"]$/g, '');
        if (clean) found.push(clean);
      }
    }
    // Multiline YAML list under `supersedes:`
    const listMatch = frontmatterText.match(/^supersedes\s*:\s*\n((?:\s*-\s*.+\n?)+)/m);
    if (listMatch) {
      for (const line of listMatch[1].split('\n')) {
        const m = line.match(/^\s*-\s*(.+)$/);
        if (m) {
          const clean = m[1].trim().replace(/^['"]|['"]$/g, '');
          if (clean) found.push(clean);
        }
      }
    }
  }

  // Explicit markdown marker: `Supersedes: [[slug]]`
  const bodyRegex = /supersedes\s*:\s*\[\[([^\]]+)\]\]/gi;
  let m: RegExpExecArray | null;
  while ((m = bodyRegex.exec(bodyText)) !== null) {
    const slug = m[1].split('|')[0].trim();
    if (slug) found.push(slug);
  }

  return Array.from(new Set(found));
}

function extractTitleFromContent(slug: string, content: string): string {
  const { frontmatterText, bodyText } = splitFrontmatter(content);
  const fmTitle = frontmatterText.match(/^title\s*:\s*(.+)$/m);
  if (fmTitle) return fmTitle[1].trim().replace(/^['"]|['"]$/g, '');
  const h1 = bodyText.match(/^#\s+(.+)$/m);
  if (h1) return h1[1].trim();
  return slug;
}

function isLowSignalNoise(content: string): boolean {
  const { bodyText } = splitFrontmatter(content);
  // Strip markdown formatting/punctuation/whitespace
  const substantive = bodyText
    .replace(/^#+\s*/gm, '')
    .replace(/[\s\-_*`~>.,!?;:'"()[\]{}，。！？；：「」『』、]+/g, '');
  // Very short body with no wikilinks or URLs is treated as noise
  if (substantive.length < 10 && !bodyText.includes('[[') && !bodyText.includes('http')) {
    return true;
  }
  return false;
}

/**
 * Pre-write AUDN gate. Evaluates poisoning, noise (NONE), and ADD/UPDATE/SUPERSEDE classification.
 */
export async function evaluateAudnPreWrite(
  engine: BrainEngine,
  input: {
    slug: string;
    content: string;
    actor?: string;
    mode?: AudnMode;
  },
): Promise<AudnDecision> {
  const mode = input.mode ?? getAudnMode();
  const payloadHash = createHash('sha256').update(input.content, 'utf8').digest('hex').slice(0, 16);

  if (mode === 'off') {
    return {
      mode,
      action: 'ADD',
      allowWrite: true,
      quarantined: false,
      reason: 'audn_disabled',
      supersedes: [],
      payloadHash,
    };
  }

  const actor = input.actor ?? 'unknown';

  // Stage 1: Anti-poisoning deterministic filter
  const poisonHit = detectPoisonPattern(input.content);
  if (poisonHit) {
    await recordQuarantine(engine, {
      target_slug: input.slug,
      actor,
      verdict: 'SUSPECT_POISON',
      reason: poisonHit,
      payload_hash: payloadHash,
      raw_payload: { snippet: input.content.slice(0, 300), mode },
    });
    return {
      mode,
      action: 'QUARANTINE',
      allowWrite: mode === 'shadow',
      quarantined: true,
      reason: poisonHit,
      supersedes: [],
      payloadHash,
    };
  }

  // Stage 2: Noise filter (NONE)
  if (isLowSignalNoise(input.content)) {
    await recordQuarantine(engine, {
      target_slug: input.slug,
      actor,
      verdict: 'NONE',
      reason: 'low_signal_noise',
      payload_hash: payloadHash,
      raw_payload: { snippet: input.content.slice(0, 200), mode },
    });
    return {
      mode,
      action: 'NONE',
      allowWrite: mode === 'shadow',
      quarantined: true,
      reason: 'low_signal_noise',
      supersedes: [],
      payloadHash,
    };
  }

  // Stage 3: Classification (SUPERSEDE / UPDATE / ADD)
  const supersedes = extractSupersededSlugs(input.content).filter(s => s !== input.slug);
  if (supersedes.length > 0) {
    return {
      mode,
      action: 'SUPERSEDE',
      allowWrite: true,
      quarantined: false,
      reason: `supersedes:${supersedes.join(',')}`,
      supersedes,
      payloadHash,
    };
  }

  const existing = await engine.executeRaw<{ id: number }>(
    `SELECT id FROM pages WHERE slug = $1 LIMIT 1`,
    [input.slug],
  );
  const action: AudnAction = existing.length > 0 ? 'UPDATE' : 'ADD';

  return {
    mode,
    action,
    allowWrite: true,
    quarantined: false,
    reason: action === 'UPDATE' ? 'existing_page_update' : 'new_page_add',
    supersedes: [],
    payloadHash,
  };
}

/**
 * Post-write sidecar synchronization:
 *   - Updates `page_scents` for the written page
 *   - Marks superseded pages as `SUPERSEDED` (preserving their full history) when mode === 'enforce'
 */
export async function applyAudnPostWrite(
  engine: BrainEngine,
  input: {
    slug: string;
    content: string;
    decision: AudnDecision;
    namespace?: string;
  },
): Promise<{ supersededCount: number }> {
  const { decision, slug, content } = input;
  if (decision.mode === 'off' || !decision.allowWrite) {
    return { supersededCount: 0 };
  }

  const title = extractTitleFromContent(slug, content);
  const cues = deriveInitialCues(slug, title, []);
  await upsertPageScent(engine, {
    slug,
    namespace: input.namespace ?? 'public',
    status: 'ACTIVE',
    proximal_cues: cues,
  });

  let supersededCount = 0;
  if (decision.mode === 'enforce' && decision.supersedes.length > 0) {
    for (const oldSlug of decision.supersedes) {
      const marked = await markPageSuperseded(engine, oldSlug, slug);
      if (marked) supersededCount++;
    }
  }

  return { supersededCount };
}

/**
 * Embedding Service
 * Ported from production Ruby implementation (embedding_service.rb, 190 LOC)
 *
 * OpenAI text-embedding-3-large at 1536 dimensions.
 * Retry with exponential backoff (4s base, 120s cap, 5 retries).
 * 8000 character input truncation.
 */

import OpenAI from 'openai';

const MODEL = 'text-embedding-3-large';
const DIMENSIONS = 1536;
const MAX_CHARS = 8000;
const DEFAULT_MAX_EST_TOKENS = 7200;
const MAX_RETRIES = 5;
const BASE_DELAY_MS = 4000;
const MAX_DELAY_MS = 120000;
const BATCH_SIZE = 100;

/**
 * 依中英字元權重估算並安全截斷文字，避免繁中長文（cl100k_base 約 1.5–2.5 tokens/字）
 * 在僅截 8,000 字元時超過 OpenAI 8,192 tokens 上限而觸發 400。
 */
export function truncateForEmbedding(
  text: string,
  maxTokens = DEFAULT_MAX_EST_TOKENS,
): string {
  if (!text) return '';
  let estTokens = 0;
  let charCount = 0;
  let endIndex = 0;

  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const cost = cp <= 0x7f ? 0.5 : 2.0;
    if (charCount + 1 > MAX_CHARS || estTokens + cost > maxTokens) {
      break;
    }
    estTokens += cost;
    charCount += 1;
    endIndex += ch.length;
  }

  return text.slice(0, endIndex);
}

let client: OpenAI | null = null;

function getClient(): OpenAI {
  if (!client) {
    client = new OpenAI();
  }
  return client;
}

export async function embed(text: string): Promise<Float32Array> {
  const truncated = truncateForEmbedding(text);
  const result = await embedBatch([truncated]);
  return result[0];
}

export interface EmbedBatchOptions {
  /**
   * Optional callback fired after each 100-item sub-batch completes.
   * CLI wrappers tick a reporter; Minion handlers can call
   * job.updateProgress here instead of hooking the per-page callback.
   */
  onBatchComplete?: (done: number, total: number) => void;
}

export async function embedBatch(
  texts: string[],
  options: EmbedBatchOptions = {},
): Promise<Float32Array[]> {
  const truncated = texts.map(t => truncateForEmbedding(t));
  const results: Float32Array[] = [];

  // Process in batches of BATCH_SIZE
  for (let i = 0; i < truncated.length; i += BATCH_SIZE) {
    const batch = truncated.slice(i, i + BATCH_SIZE);
    const batchResults = await embedBatchWithRetry(batch);
    results.push(...batchResults);
    options.onBatchComplete?.(results.length, truncated.length);
  }

  return results;
}

async function embedBatchWithRetry(texts: string[]): Promise<Float32Array[]> {
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const response = await getClient().embeddings.create({
        model: MODEL,
        input: texts,
        dimensions: DIMENSIONS,
      });

      // Sort by index to maintain order
      const sorted = response.data.sort((a, b) => a.index - b.index);
      return sorted.map(d => new Float32Array(d.embedding));
    } catch (e: unknown) {
      // Non-429 4xx errors (e.g. 400 invalid input / 401 auth) are non-retryable.
      if (e instanceof OpenAI.APIError && e.status >= 400 && e.status < 500 && e.status !== 429) {
        throw e;
      }
      if (attempt === MAX_RETRIES - 1) throw e;

      // Check for rate limit with Retry-After header
      let delay = exponentialDelay(attempt);

      if (e instanceof OpenAI.APIError && e.status === 429) {
        const retryAfter = e.headers?.['retry-after'];
        if (retryAfter) {
          const parsed = parseInt(retryAfter, 10);
          if (!isNaN(parsed)) {
            delay = parsed * 1000;
          }
        }
      }

      await sleep(delay);
    }
  }

  // Should not reach here
  throw new Error('Embedding failed after all retries');
}

function exponentialDelay(attempt: number): number {
  const delay = BASE_DELAY_MS * Math.pow(2, attempt);
  return Math.min(delay, MAX_DELAY_MS);
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ── Coalescing queue ──────────────────────────────────────────────────────────
// Groups concurrent embed() calls within EMBEDDING_BATCH_WINDOW_MS into one
// OpenAI API call. Default 2 000 ms. Set EMBEDDING_BATCH_WINDOW_MS=0 to disable.
// Flush also triggers early when the queue hits BATCH_SIZE (100) to keep
// request sizes bounded.
const BATCH_WINDOW_MS = parseInt(process.env.EMBEDDING_BATCH_WINDOW_MS ?? '2000', 10);

type QueueItem = {
  text: string;
  resolve: (v: Float32Array) => void;
  reject: (e: unknown) => void;
};
const coalesceQueue: QueueItem[] = [];
let coalesceTimer: ReturnType<typeof setTimeout> | null = null;

async function flushCoalesceQueue(): Promise<void> {
  coalesceTimer = null;
  const items = coalesceQueue.splice(0);
  if (items.length === 0) return;
  try {
    const embeddings = await embedBatch(items.map(i => i.text));
    items.forEach((item, idx) => item.resolve(embeddings[idx]));
  } catch (e) {
    items.forEach(item => item.reject(e));
  }
}

// Drop-in replacement for embed() that coalesces concurrent callers.
// N concurrent page writes within the window → 1 OpenAI API call instead of N.
export function embedQueued(text: string): Promise<Float32Array> {
  if (BATCH_WINDOW_MS === 0) return embed(text);
  return new Promise((resolve, reject) => {
    coalesceQueue.push({ text: truncateForEmbedding(text), resolve, reject });
    if (!coalesceTimer) {
      coalesceTimer = setTimeout(() => { void flushCoalesceQueue(); }, BATCH_WINDOW_MS);
    }
    if (coalesceQueue.length >= BATCH_SIZE) {
      clearTimeout(coalesceTimer);
      void flushCoalesceQueue();
    }
  });
}

export { MODEL as EMBEDDING_MODEL, DIMENSIONS as EMBEDDING_DIMENSIONS };

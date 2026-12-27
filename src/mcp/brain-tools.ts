import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { McpToolDef } from './tool-defs.ts';
import { recallQuery, formatRecallText } from '../core/recall.ts';
import { isSidecarReady, sidecarRecall, scheduleSidecarRefresh } from '../core/sqlite-sidecar.ts';
import type { BrainEngine } from '../core/engine.ts';

const WM_SCRIPT = process.env.WORK_MEMORY_SCRIPT
  || path.join(os.homedir(), 'Projects', 'work-memory', 'scripts', 'wm');
const WM_REPO = path.resolve(path.dirname(WM_SCRIPT), '..');
const SUITE_REPO = path.join(os.homedir(), 'Projects', 'gemini-hands-suite');

// --- B1: In-memory LRU cache for gbrain_recall (disable with GBRAIN_CACHE=0) ---
const RECALL_CACHE_MAX = Math.max(16, parseInt(process.env.GBRAIN_CACHE_MAX || '128', 10));
const RECALL_CACHE_TTL_MS = Math.max(5_000, parseInt(process.env.GBRAIN_CACHE_TTL_MS || '300000', 10));

interface RecallCacheEntry {
  text: string;
  ts: number;
}

const recallCache = new Map<string, RecallCacheEntry>();
let recallCacheHits = 0;
let recallCacheMisses = 0;
let recallCacheInvalidations = 0;

export function isRecallCacheEnabled(): boolean {
  return process.env.GBRAIN_CACHE !== '0';
}

export function invalidateRecallCache(): void {
  recallCache.clear();
  recallCacheInvalidations += 1;
}

export function getRecallCacheStats(): {
  enabled: boolean;
  size: number;
  max: number;
  hits: number;
  misses: number;
  invalidations: number;
} {
  return {
    enabled: isRecallCacheEnabled(),
    size: recallCache.size,
    max: RECALL_CACHE_MAX,
    hits: recallCacheHits,
    misses: recallCacheMisses,
    invalidations: recallCacheInvalidations,
  };
}

// --- B2: File-fingerprinted snapshot cache for wm boot (instant write invalidation) ---
const WM_BOOT_TTL_MS = Math.max(2_000, parseInt(process.env.WM_BOOT_TTL_MS || '10000', 10));

interface WmBootCacheEntry {
  fingerprint: string;
  output: string;
  ts: number;
}

const wmBootCache = new Map<string, WmBootCacheEntry>();
let wmBootHits = 0;
let wmBootMisses = 0;

function statSig(p: string): string {
  try {
    const st = fs.statSync(p);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return 'missing';
  }
}

function computeWmFingerprint(): string {
  const parts: string[] = [
    statSig(path.join(WM_REPO, 'memory', 'STATE.json')),
    statSig(path.join(WM_REPO, 'memory', 'ACTIVE.md')),
    statSig(path.join(WM_REPO, '.git', 'HEAD')),
    statSig(path.join(WM_REPO, '.git', 'index')),
    statSig(path.join(WM_REPO, 'specs')),
    statSig(path.join(WM_REPO, 'timeline')),
    statSig(path.join(SUITE_REPO, '.git', 'HEAD')),
    statSig(path.join(SUITE_REPO, '.git', 'index')),
  ];
  try {
    const tlDir = path.join(WM_REPO, 'timeline');
    const files = fs.readdirSync(tlDir).filter(f => f.endsWith('.jsonl')).sort();
    if (files.length > 0) {
      parts.push(statSig(path.join(tlDir, files[files.length - 1])));
    }
  } catch {
    // ignore
  }
  return parts.join('|');
}

export function invalidateWmBootCache(): void {
  wmBootCache.clear();
}

export function getWmBootCacheStats(): { enabled: boolean; entries: number; hits: number; misses: number } {
  return {
    enabled: process.env.WM_BOOT_CACHE !== '0',
    entries: wmBootCache.size,
    hits: wmBootHits,
    misses: wmBootMisses,
  };
}

function runWm(args: string[], extraEnv?: Record<string, string>): { ok: boolean; stdout: string; stderr: string } {
  if (!fs.existsSync(WM_SCRIPT)) {
    return { ok: false, stdout: '', stderr: `work-memory script not found at ${WM_SCRIPT}` };
  }
  const res = spawnSync('python3', [WM_SCRIPT, ...args], {
    encoding: 'utf8',
    timeout: 15_000,
    env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
  });
  return {
    ok: res.status === 0,
    stdout: (res.stdout || '').trimEnd(),
    stderr: (res.stderr || '').trim(),
  };
}

export function getWmBootSnapshot(
  mode: 'fast' | 'full',
  tail = 3,
): { ok: boolean; output: string; stderr: string; cache: 'HIT' | 'MISS' | 'BYPASS' } {
  const cacheEnabled = process.env.WM_BOOT_CACHE !== '0';
  const key = mode === 'fast' ? 'fast' : `full:${tail}`;
  const fp = computeWmFingerprint();
  const now = Date.now();

  if (cacheEnabled) {
    const hit = wmBootCache.get(key);
    if (hit && hit.fingerprint === fp && (now - hit.ts) < WM_BOOT_TTL_MS) {
      wmBootHits += 1;
      return { ok: true, output: hit.output, stderr: '', cache: 'HIT' };
    }
  }

  const args = mode === 'fast' ? ['boot', '--fast'] : ['boot', '--tail', String(tail)];
  // Force direct computation inside subprocess to prevent recursion back into :4242
  const r = runWm(args, { WM_BOOT_CACHE: '0' });
  if (!r.ok) {
    return { ok: false, output: r.stdout, stderr: r.stderr || 'wm boot failed', cache: 'MISS' };
  }
  if (cacheEnabled) {
    wmBootMisses += 1;
    wmBootCache.set(key, { fingerprint: computeWmFingerprint(), output: r.stdout, ts: Date.now() });
    return { ok: true, output: r.stdout, stderr: '', cache: 'MISS' };
  }
  return { ok: true, output: r.stdout, stderr: '', cache: 'BYPASS' };
}

export function startWmBootBackgroundRefresh(): ReturnType<typeof setInterval> | null {
  if (process.env.WM_BOOT_CACHE === '0') return null;
  // Warm fast snapshot once shortly after startup, then refresh every 8s
  const warm = () => {
    try {
      const fp = computeWmFingerprint();
      const prev = wmBootCache.get('fast');
      if (prev && prev.fingerprint === fp) {
        prev.ts = Date.now();
        return;
      }
      const r = runWm(['boot', '--fast'], { WM_BOOT_CACHE: '0' });
      if (r.ok) {
        wmBootCache.set('fast', { fingerprint: fp, output: r.stdout, ts: Date.now() });
      }
    } catch {
      // non-fatal
    }
  };
  const initTimer = setTimeout(warm, 500);
  initTimer.unref?.();
  const interval = setInterval(warm, 8_000);
  interval.unref?.();
  return interval;
}

export const BRAIN_EXTRA_TOOL_DEFS: McpToolDef[] = [
  {
    name: 'gbrain_recall',
    description: '查詢 GBrain 知識庫（預設精簡模式＋2500 字上限，需展開脈絡時傳 deep=true）。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '關鍵字或問題' },
        limit: { type: 'number', description: '核心頁上限（預設 3）' },
        deep: { type: 'boolean', description: '展開完整關聯線與主題面（預設 false）' },
        full: { type: 'boolean', description: '附帶內文長摘錄（預設 false）' },
        max_chars: { type: 'number', description: '回傳字數上限（預設 2500）' },
        read_only: { type: 'boolean', description: '唯讀不更新熱度（預設 false）' },
        format: {
          type: 'string',
          enum: ['text', 'json'],
          description: '格式：text（預設）或 json',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'wm_boot',
    description: '讀取 work-memory 的 ACTIVE.md 與最近時間軸以快速接手進度。',
    inputSchema: {
      type: 'object',
      properties: {
        tail: { type: 'number', description: '時間軸筆數（預設 3）' },
      },
      required: [],
    },
  },
  {
    name: 'wm_log',
    description: '寫入一句事件摘要到 work-memory 今日時間軸（禁寫密碼／Token）。',
    inputSchema: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: ['ship', 'fork', 'debug', 'distill', 'incident', 'verify', 'research', 'ticket'],
          description: '事件類型',
        },
        summary: { type: 'string', description: '一句話摘要' },
        actor: { type: 'string', description: '署名（預設 Ryan+Gemini）' },
        ref: { type: 'string', description: '關聯 ADR/Commit（預設 N/A）' },
        commit: { type: 'boolean', description: '附帶 git commit（預設 false）' },
        push: { type: 'boolean', description: '附帶 git push（預設 false）' },
      },
      required: ['type', 'summary'],
    },
  },
  {
    name: 'wm_check',
    description: '驗證 work-memory 行數上限、JSONL 格式、ADR 連號與機敏掃描。',
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
];

const EXTRA_TOOL_NAMES = new Set(BRAIN_EXTRA_TOOL_DEFS.map(t => t.name));

export function isBrainExtraTool(name: string): boolean {
  return EXTRA_TOOL_NAMES.has(name);
}

export async function callBrainExtraTool(
  name: string,
  params: Record<string, unknown>,
  engine?: BrainEngine,
): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  try {
    if (name === 'gbrain_recall') {
      const query = String(params.query || '').trim();
      if (!query) {
        return { content: [{ type: 'text', text: 'Missing required parameter: query' }], isError: true };
      }
      const limit = typeof params.limit === 'number' ? Math.max(1, Math.min(20, params.limit)) : 3;
      const deep = Boolean(params.deep);
      const full = Boolean(params.full);
      const readOnly = Boolean(params.read_only);
      const maxChars = typeof params.max_chars === 'number'
        ? Math.max(400, Math.min(20000, Math.floor(params.max_chars)))
        : 2500;
      const fmt = params.format === 'json' ? 'json' : 'text';

      const cacheEnabled = isRecallCacheEnabled();
      const cacheKey = JSON.stringify([query, limit, deep, full, readOnly, maxChars, fmt]);
      if (cacheEnabled) {
        const hit = recallCache.get(cacheKey);
        if (hit && (Date.now() - hit.ts) < RECALL_CACHE_TTL_MS) {
          // Promote to MRU position
          recallCache.delete(cacheKey);
          recallCache.set(cacheKey, hit);
          recallCacheHits += 1;
          return { content: [{ type: 'text', text: hit.text }] };
        }
        if (hit) recallCache.delete(cacheKey);
      }

      let res = (!deep && !full && isSidecarReady())
        ? await sidecarRecall(query, { limit })
        : null;
      if (!res || res.seeds.length === 0) {
        res = await recallQuery(query, { limit, full, readOnly, engine });
      }
      let text = fmt === 'json'
        ? JSON.stringify(res)
        : formatRecallText(res, { deep });
      if (res.seeds.length === 0 && fmt !== 'json') {
        const gbrainBin = process.env.GBRAIN_BIN || path.join(os.homedir(), '.bun', 'bin', 'gbrain');
        if (fs.existsSync(gbrainBin)) {
          const fb = spawnSync(gbrainBin, ['query', query, '--no-expand'], { encoding: 'utf8', timeout: 20_000 });
          if (fb.status === 0 && fb.stdout.trim()) {
            text += `\n\n【備援語意檢索 (gbrain query)】\n${fb.stdout.trim()}`;
          }
        }
      }
      if (text.length > maxChars) {
        const omitted = text.length - maxChars;
        text = `${text.slice(0, maxChars)}\n...[truncated ${omitted} chars; use get_page(slug) or deep=true]`;
      }
      if (cacheEnabled) {
        recallCacheMisses += 1;
        if (recallCache.size >= RECALL_CACHE_MAX) {
          const oldestKey = recallCache.keys().next().value;
          if (oldestKey !== undefined) recallCache.delete(oldestKey);
        }
        recallCache.set(cacheKey, { text, ts: Date.now() });
      }
      return { content: [{ type: 'text', text }] };
    }

    if (name === 'wm_boot') {
      const tail = typeof params.tail === 'number' ? Math.max(0, Math.floor(params.tail)) : 3;
      const snap = getWmBootSnapshot('full', tail);
      if (!snap.ok) {
        return { content: [{ type: 'text', text: snap.stderr || snap.output || 'wm boot failed' }], isError: true };
      }
      return { content: [{ type: 'text', text: snap.output }] };
    }

    if (name === 'wm_log') {
      const type = String(params.type || '').trim();
      const summary = String(params.summary || '').trim();
      if (!type || !summary) {
        return { content: [{ type: 'text', text: 'Missing required parameters: type and summary' }], isError: true };
      }
      const args = [
        'log',
        type,
        summary,
        '--actor', String(params.actor || 'Ryan+Gemini'),
        '--ref', String(params.ref || 'N/A'),
      ];
      if (params.commit) args.push('--commit');
      if (params.push) args.push('--push');
      const r = runWm(args);
      if (!r.ok) {
        return { content: [{ type: 'text', text: r.stderr || r.stdout || 'wm log failed' }], isError: true };
      }
      invalidateWmBootCache();
      if (engine) scheduleSidecarRefresh(engine);
      return { content: [{ type: 'text', text: r.stdout }] };
    }

    if (name === 'wm_check') {
      const r = runWm(['check']);
      if (!r.ok) {
        return { content: [{ type: 'text', text: r.stderr || r.stdout || 'wm check failed' }], isError: true };
      }
      return { content: [{ type: 'text', text: r.stdout }] };
    }

    return { content: [{ type: 'text', text: `Unknown extra tool: ${name}` }], isError: true };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    return { content: [{ type: 'text', text: `Error: ${msg}` }], isError: true };
  }
}

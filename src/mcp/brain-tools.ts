import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { McpToolDef } from './tool-defs.ts';
import { recallQuery, formatRecallText } from '../core/recall.ts';
import type { BrainEngine } from '../core/engine.ts';

const WM_SCRIPT = process.env.WORK_MEMORY_SCRIPT
  || path.join(os.homedir(), 'Projects', 'work-memory', 'scripts', 'wm');

function runWm(args: string[]): { ok: boolean; stdout: string; stderr: string } {
  if (!fs.existsSync(WM_SCRIPT)) {
    return { ok: false, stdout: '', stderr: `work-memory script not found at ${WM_SCRIPT}` };
  }
  const res = spawnSync('python3', [WM_SCRIPT, ...args], {
    encoding: 'utf8',
    timeout: 15_000,
  });
  return {
    ok: res.status === 0,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim(),
  };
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
      const res = await recallQuery(query, { limit, full, readOnly, engine });
      let text = params.format === 'json'
        ? JSON.stringify(res)
        : formatRecallText(res, { deep });
      if (res.seeds.length === 0 && params.format !== 'json') {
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
      return { content: [{ type: 'text', text }] };
    }

    if (name === 'wm_boot') {
      const tail = typeof params.tail === 'number' ? String(Math.max(0, Math.floor(params.tail))) : '3';
      const r = runWm(['boot', '--tail', tail]);
      if (!r.ok) {
        return { content: [{ type: 'text', text: r.stderr || r.stdout || 'wm boot failed' }], isError: true };
      }
      return { content: [{ type: 'text', text: r.stdout }] };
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

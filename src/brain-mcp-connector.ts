#!/usr/bin/env bun
import { timingSafeEqual } from 'crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { loadConfig, toEngineConfig } from './core/config.ts';
import { createEngine } from './core/engine-factory.ts';
import type { BrainEngine } from './core/engine.ts';
import { operations, OperationError } from './core/operations.ts';
import type { Operation, OperationContext } from './core/operations.ts';
import { buildToolDefs } from './mcp/tool-defs.ts';
import {
  BRAIN_EXTRA_TOOL_DEFS,
  isBrainExtraTool,
  callBrainExtraTool,
  invalidateRecallCache,
  getRecallCacheStats,
  getWmBootSnapshot,
  getWmBootCacheStats,
  startWmBootBackgroundRefresh,
} from './mcp/brain-tools.ts';
import {
  isSidecarEnabled,
  rebuildSidecar,
  scheduleSidecarRefresh,
  getSidecarStats,
  closeSidecar,
} from './core/sqlite-sidecar.ts';

const WRITE_OPS = new Set([
  'put_page',
  'delete_page',
  'add_link',
  'remove_link',
  'update_page',
  'ingest',
  'sync',
]);
import { OAuthProvider, loadOrCreateOwnerToken, isAllowedOrigin } from './http/oauth.ts';
import { VERSION } from './version.ts';

// Ensure gbrain embedding calls hit OpenAI directly rather than any local proxy
process.env.OPENAI_BASE_URL = 'https://api.openai.com/v1';

// This process is the long-lived owner of the PGlite directory, so it is the one
// case where waiting for the lock is correct (a restarting predecessor may still
// be flushing the heap). One-shot CLI calls keep the fail-fast 300ms default.
process.env.GBRAIN_LOCK_TIMEOUT_MS ||= '30000';

const PORT = parseInt(process.env.GBRAIN_MCP_PORT || '4242', 10);
const HOST = process.env.GBRAIN_MCP_HOST || '127.0.0.1';
const PUBLIC_URL = (process.env.GBRAIN_PUBLIC_URL || `http://127.0.0.1:${PORT}`).replace(/\/+$/, '');
const STATIC_TOKEN = process.env.GBRAIN_HTTP_TOKEN?.trim() || undefined;
const FULL_TOOLS = process.env.GBRAIN_MCP_FULL_TOOLS === '1' || process.env.GBRAIN_MCP_FULL_TOOLS === 'true';
const SCENT_TOOLS = process.env.GBRAIN_SCENT_TOOLS === '1' || process.env.GBRAIN_SCENT_TOOLS === 'true';
// Context budget matters more than completeness here: a personal brain needs
// read / write / search, not all 42 operations. Every operation stays callable
// via /local-op (the CLI path) — only the MCP tool *list* is trimmed, so the
// model never pays for schemas it will not use.
// Override per-need: GBRAIN_MCP_TOOLS="get_page,search,scent_sniff"
const SLIM_CORE_OPS = new Set(
  (process.env.GBRAIN_MCP_TOOLS?.trim()
    ? process.env.GBRAIN_MCP_TOOLS.split(',').map((s) => s.trim()).filter(Boolean)
    : [
        'get_page',
        'put_page',
        'search',
        'list_pages',
        'get_stats',
        'get_links',
        'add_link',
        ...(SCENT_TOOLS ? ['scent_sniff'] : []),
      ]),
);
const MAX_OP_RESULT_CHARS = Math.max(500, parseInt(process.env.GBRAIN_MAX_RESULT_CHARS || '6000', 10));

function getExposedOperations(): Operation[] {
  return FULL_TOOLS ? operations : operations.filter(o => SLIM_CORE_OPS.has(o.name));
}

function truncateResultText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const omitted = text.length - maxChars;
  return `${text.slice(0, maxChars)}\n...[truncated ${omitted} chars; narrow query or fetch specific slug]`;
}

function verifyStaticToken(expected: string | undefined, provided: string): boolean {
  if (!expected || !provided) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function validateParams(op: Operation, params: Record<string, unknown>): string | null {
  for (const [key, def] of Object.entries(op.params)) {
    if (def.required && (params[key] === undefined || params[key] === null)) {
      return `Missing required parameter: ${key}`;
    }
    if (params[key] !== undefined && params[key] !== null) {
      const val = params[key];
      const expected = def.type;
      if (expected === 'string' && typeof val !== 'string') return `Parameter "${key}" must be a string`;
      if (expected === 'number' && typeof val !== 'number') return `Parameter "${key}" must be a number`;
      if (expected === 'boolean' && typeof val !== 'boolean') return `Parameter "${key}" must be a boolean`;
      if (expected === 'object' && (typeof val !== 'object' || Array.isArray(val))) return `Parameter "${key}" must be an object`;
      if (expected === 'array' && !Array.isArray(val)) return `Parameter "${key}" must be an array`;
    }
  }
  return null;
}

function createConnectorMcpServer(engine: BrainEngine): Server {
  const server = new Server(
    { name: 'gbrain', version: VERSION },
    { capabilities: { tools: {} } },
  );

  const allToolDefs = [...buildToolDefs(getExposedOperations()), ...BRAIN_EXTRA_TOOL_DEFS];

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: allToolDefs,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request: any) => {
    const { name, arguments: params } = request.params;
    const safeParams = (params || {}) as Record<string, unknown>;

    if (isBrainExtraTool(name)) {
      return callBrainExtraTool(name, safeParams, engine);
    }

    const op = getExposedOperations().find(o => o.name === name);
    if (!op) {
      return { content: [{ type: 'text', text: `Error: Unknown tool: ${name}` }], isError: true };
    }

    const ctx: OperationContext = {
      engine,
      config: loadConfig() || { engine: 'postgres' },
      logger: {
        info: (msg: string) => process.stderr.write(`[info] ${msg}\n`),
        warn: (msg: string) => process.stderr.write(`[warn] ${msg}\n`),
        error: (msg: string) => process.stderr.write(`[error] ${msg}\n`),
      },
      dryRun: !!(safeParams.dry_run),
      remote: true,
    };

    const validationError = validateParams(op, safeParams);
    if (validationError) {
      return {
        content: [{ type: 'text', text: JSON.stringify({ error: 'invalid_params', message: validationError }, null, 2) }],
        isError: true,
      };
    }

    try {
      const result = await op.handler(ctx, safeParams);
      if (WRITE_OPS.has(op.name)) {
        invalidateRecallCache();
        scheduleSidecarRefresh(engine);
      }
      return { content: [{ type: 'text', text: truncateResultText(JSON.stringify(result), MAX_OP_RESULT_CHARS) }] };
    } catch (e: unknown) {
      if (e instanceof OperationError) {
        return { content: [{ type: 'text', text: JSON.stringify(e.toJSON()) }], isError: true };
      }
      const msg = e instanceof Error ? e.message : String(e);
      return { content: [{ type: 'text', text: `Error: ${msg}` }], isError: true };
    }
  });

  return server;
}

async function main() {
  const cfg = loadConfig();
  if (!cfg) {
    console.error('No gbrain config found. Run: gbrain init');
    process.exit(1);
  }
  // SPEC-0031 Wiring 1: propagate openai_api_key from config.json to process.env
  // so LaunchAgent daemon enables put_page auto-embedding and hybrid vector search.
  if (!process.env.OPENAI_API_KEY && cfg.openai_api_key) {
    process.env.OPENAI_API_KEY = cfg.openai_api_key;
  }
  const engineCfg = toEngineConfig(cfg);
  const engine = await createEngine(engineCfg);
  await engine.connect(engineCfg);

  if (isSidecarEnabled()) {
    void rebuildSidecar(engine).then((r) => {
      if (r.ok) {
        console.error(`[gbrain-sidecar] ready: ${r.gbrainDocs} gbrain + ${r.wmDocs} wm docs, ${r.vectors} vecs (${(r.fileSizeBytes / 1048576).toFixed(2)} MB) in ${r.buildMs}ms`);
      } else {
        console.error(`[gbrain-sidecar] initial build failed (fallback to PGLite): ${r.error}`);
      }
    });
  }

  const ownerToken = loadOrCreateOwnerToken();
  const oauth = new OAuthProvider({
    ownerToken,
    approvalBase: PUBLIC_URL,
    resourceUrls: [
      `${PUBLIC_URL}/mcp`,
      `http://127.0.0.1:${PORT}/mcp`,
      `http://localhost:${PORT}/mcp`,
    ],
  });

  const totalTools = getExposedOperations().length + BRAIN_EXTRA_TOOL_DEFS.length;

  const server = Bun.serve({
    port: PORT,
    hostname: HOST,
    idleTimeout: 120,
    async fetch(req) {
      const url = new URL(req.url);
      const p = url.pathname;

      if (p === '/health' && req.method === 'GET') {
        return Response.json({
          ok: true,
          status: 'ok',
          service: 'gbrain-mcp-connector',
          version: VERSION,
          engine: engine.kind,
          tools: totalTools,
          oauth: true,
          public_url: PUBLIC_URL,
          cache: {
            recall: getRecallCacheStats(),
            wm_boot: getWmBootCacheStats(),
          },
          sidecar: getSidecarStats(),
        });
      }

      // Loopback-only instant snapshot for `wm boot --fast` / `wm boot`
      if (p === '/local-wm-boot' && req.method === 'GET') {
        const fwd = req.headers.get('x-forwarded-for') || req.headers.get('cf-connecting-ip');
        const hostHeader = (req.headers.get('host') || '').trim().toLowerCase();
        const allowedLocalHosts = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`]);
        if (fwd || !allowedLocalHosts.has(hostHeader)) {
          return Response.json(
            { ok: false, error: { code: 'forbidden', message: 'local-wm-boot is loopback-only' } },
            { status: 403 },
          );
        }
        const modeParam = url.searchParams.get('mode') === 'full' ? 'full' : 'fast';
        const tailParam = Math.max(0, parseInt(url.searchParams.get('tail') || '3', 10) || 3);
        const snap = getWmBootSnapshot(modeParam, tailParam);
        if (!snap.ok) {
          return new Response(snap.stderr || 'wm boot failed', { status: 500 });
        }
        return new Response(snap.output + '\n', {
          status: 200,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'X-WM-Boot-Cache': snap.cache,
          },
        });
      }

      const oauthResp = await oauth.handleRequest(req, url);
      if (oauthResp) return oauthResp;

      // Local CLI fast path.
      //
      // `gbrain <op>` used to open its own PGLite engine every invocation (~1.0s:
      // 0.77s open + migrations) while this daemon already holds the DB warm
      // (~20ms per op). /local-op lets the CLI reuse it. Unlike /mcp this is
      // loopback-only and runs the operation with ctx.remote = FALSE, so local
      // CLI semantics (auto-links, auto-timeline, loose upload paths) are
      // byte-for-byte what they were before — the daemon is just the process
      // that happens to own the engine.
      if (p === '/local-op') {
        if (req.method !== 'POST') {
          return Response.json({ ok: false, error: { code: 'method', message: 'POST only' } }, { status: 405 });
        }
        // Loopback only. Belt and braces: the port is bound to 127.0.0.1, but a
        // cloudflared tunnel could still reach it, so refuse anything that did
        // not originate on this machine.
        const fwd = req.headers.get('x-forwarded-for') || req.headers.get('cf-connecting-ip');
        if (fwd) {
          return Response.json(
            { ok: false, error: { code: 'forbidden', message: 'local-op is loopback-only' } },
            { status: 403 },
          );
        }
        const authHeader = req.headers.get('Authorization') || '';
        const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
        if (!(oauth.verifyAccessToken(bearer) || verifyStaticToken(STATIC_TOKEN, bearer))) {
          return Response.json(
            { ok: false, error: { code: 'unauthorized', message: 'bearer token required' } },
            { status: 401 },
          );
        }
        let payload: { op?: string; params?: Record<string, unknown> };
        try {
          payload = (await req.json()) as typeof payload;
        } catch {
          return Response.json(
            { ok: false, error: { code: 'bad_request', message: 'invalid JSON body' } },
            { status: 400 },
          );
        }
        const opName = payload?.op;
        if (!opName) {
          return Response.json(
            { ok: false, error: { code: 'bad_request', message: 'op is required' } },
            { status: 400 },
          );
        }
        const op = operations.find((o) => o.name === opName);
        if (!op) {
          return Response.json(
            { ok: false, error: { code: 'unknown_op', message: `Unknown operation: ${opName}` } },
            { status: 404 },
          );
        }
        const safeParams = (payload.params || {}) as Record<string, unknown>;
        const validationError = validateParams(op, safeParams);
        if (validationError) {
          return Response.json(
            { ok: false, error: { code: 'invalid_params', message: validationError } },
            { status: 400 },
          );
        }
        const localCtx: OperationContext = {
          engine,
          config: loadConfig() || { engine: 'postgres' },
          logger: {
            info: (msg: string) => process.stderr.write(`[info] ${msg}\n`),
            warn: (msg: string) => process.stderr.write(`[warn] ${msg}\n`),
            error: (msg: string) => process.stderr.write(`[error] ${msg}\n`),
          },
          dryRun: !!safeParams.dry_run,
          remote: false,
        };
        try {
          const result = await op.handler(localCtx, safeParams);
          if (WRITE_OPS.has(op.name)) {
            invalidateRecallCache();
            scheduleSidecarRefresh(engine);
          }
          // No truncation here: a local CLI caller is trusted and formatResult()
          // needs the whole object (get_page would render a cut-off page).
          return Response.json({ ok: true, result });
        } catch (e: unknown) {
          if (e instanceof OperationError) {
            return Response.json({ ok: false, error: e.toJSON() }, { status: 200 });
          }
          const msg = e instanceof Error ? e.message : String(e);
          return Response.json(
            { ok: false, error: { code: 'handler_error', message: msg } },
            { status: 200 },
          );
        }
      }

      if (p === '/mcp') {
        const allowedOrigin = isAllowedOrigin(req.headers.get('origin'));
        const corsHeaders: Record<string, string> = allowedOrigin
          ? { 'Access-Control-Allow-Origin': allowedOrigin, Vary: 'Origin' }
          : { Vary: 'Origin' };
        if (req.method === 'OPTIONS') {
          return new Response(null, {
            status: 204,
            headers: {
              ...corsHeaders,
              'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
              'Access-Control-Allow-Headers': 'Content-Type, Authorization, MCP-Protocol-Version, Mcp-Session-Id',
            },
          });
        }

        const authHeader = req.headers.get('Authorization') || '';
        const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
        const ok = oauth.verifyAccessToken(bearer) || verifyStaticToken(STATIC_TOKEN, bearer);

        if (!ok) {
          console.error(`[gbrain-mcp] /mcp 401 method=${req.method} has_auth=${Boolean(bearer)}`);
          return Response.json(
            { error: 'unauthorized', message: 'OAuth 2.1 or Bearer token required' },
            {
              status: 401,
              headers: {
                'WWW-Authenticate': oauth.wwwAuthenticateHeader(PUBLIC_URL),
                ...corsHeaders,
              },
            },
          );
        }

        const transport = new WebStandardStreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
        });
        const mcpServer = createConnectorMcpServer(engine);
        await mcpServer.connect(transport);
        return transport.handleRequest(req);
      }

      return Response.json({ error: 'not_found' }, { status: 404 });
    },
  });

  const wmBootTimer = startWmBootBackgroundRefresh();
  console.error(`[gbrain-mcp-connector] listening on http://${HOST}:${PORT} (public: ${PUBLIC_URL}, tools: ${totalTools})`);

  // Graceful shutdown: launchctl bootout sends SIGTERM. Without this handler the
  // process vanishes and PGLite never checkpoints, leaving a half-written WAL that
  // the next start crashes on (observed 2026-12-11). Always disconnect the engine.
  let closing = false;
  const shutdown = async (sig: string) => {
    if (closing) return;
    closing = true;
    console.error(`[gbrain-mcp-connector] ${sig} received, closing engine`);
    const force = setTimeout(() => {
      console.error('[gbrain-mcp-connector] close timeout, forcing exit');
      process.exit(1);
    }, 10_000);
    force.unref?.();
    try { server.stop(true); } catch { /* already stopped */ }
    try { closeSidecar(); } catch { /* ignore */ }
    try {
      await engine.disconnect();
      console.error('[gbrain-mcp-connector] engine closed cleanly');
    } catch (err) {
      console.error('[gbrain-mcp-connector] engine close failed:', err);
    }
    clearTimeout(force);
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('[gbrain-mcp-connector] fatal:', err);
  process.exit(1);
});

/**
 * Remote CLI fast path.
 *
 * Problem: every `gbrain <op>` invocation used to spin up a fresh PGLite engine,
 * which costs ~1.0s wall clock (0.77s open + migrations) while the actual
 * operation takes ~20ms. Meanwhile a long-lived `gbrain-mcp-connector` daemon
 * already holds the database open and the PGLite file lock.
 *
 * Solution: if that daemon is listening on the local port, forward the operation
 * to its `/local-op` endpoint (loopback-only, token-authenticated, ctx.remote
 * stays FALSE so local CLI semantics are preserved — auto-links, auto-timeline
 * and loose upload paths behave exactly as before). Otherwise fall back to the
 * original in-process engine.
 *
 * This module must stay dependency-free: it is imported by cli.ts before any
 * engine is created, and importing heavy modules here would defeat the purpose.
 */

import { existsSync, readFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

export interface RemoteResult {
  ok: boolean;
  result?: unknown;
  error?: { code: string; message: string; suggestion?: string };
}

const DEFAULT_PORT = 4242;
const PROBE_TIMEOUT_MS = 250;
const CALL_TIMEOUT_MS = 120_000;

/** Resolve the daemon port. `GBRAIN_REMOTE_PORT` overrides the plist default. */
export function remotePort(): number {
  const raw = process.env.GBRAIN_REMOTE_PORT || process.env.GBRAIN_MCP_PORT || '';
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_PORT;
}

/** Read the owner token the connector writes on first boot. */
function readOwnerToken(): string | undefined {
  const envToken = process.env.GBRAIN_HTTP_TOKEN?.trim();
  if (envToken) return envToken;
  try {
    const p = join(homedir(), '.gbrain', 'oauth-owner-token');
    if (!existsSync(p)) return undefined;
    const t = readFileSync(p, 'utf-8').trim();
    return t || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Should this invocation try the daemon at all?
 * Explicit opt-out via GBRAIN_NO_REMOTE=1. Commands that must own the engine
 * (serve/http-serve/autopilot/migrate/init/doctor/...) never reach here because
 * cli.ts routes CLI_ONLY commands elsewhere.
 */
export function remoteEnabled(): boolean {
  const flag = (process.env.GBRAIN_NO_REMOTE || '').toLowerCase();
  return !(flag === '1' || flag === 'true' || flag === 'yes');
}

/**
 * Cheap liveness probe. Returns true only when the daemon answers /health with
 * `service: gbrain-mcp-connector` — so a random process squatting on 4242 does
 * not get handed our operations.
 */
export async function probeDaemon(): Promise<boolean> {
  if (!remoteEnabled()) return false;
  const port = remotePort();
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return false;
    const body = (await res.json()) as { service?: string; engine?: string };
    return body?.service === 'gbrain-mcp-connector';
  } catch {
    return false;
  }
}

/**
 * Forward one operation to the daemon. Throws nothing: every failure is reported
 * through the returned object so the caller can fall back to a local engine.
 */
export async function callRemoteOp(
  opName: string,
  params: Record<string, unknown>,
): Promise<RemoteResult> {
  const token = readOwnerToken();
  if (!token) return { ok: false, error: { code: 'no_token', message: 'owner token not found' } };

  const port = remotePort();
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CALL_TIMEOUT_MS);
    const res = await fetch(`http://127.0.0.1:${port}/local-op`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ op: opName, params }),
      signal: ctrl.signal,
    });
    clearTimeout(timer);

    if (res.status === 401 || res.status === 403) {
      return { ok: false, error: { code: 'unauthorized', message: 'daemon rejected token' } };
    }
    const body = (await res.json()) as RemoteResult;
    return body;
  } catch (e: unknown) {
    return {
      ok: false,
      error: { code: 'transport', message: e instanceof Error ? e.message : String(e) },
    };
  }
}

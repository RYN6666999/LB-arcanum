import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

const ACCESS_TTL_SEC = 60 * 60;
const REFRESH_TTL_SEC = 30 * 24 * 60 * 60;
const REFRESH_GRACE_SEC = 5 * 60;
const CODE_TTL_SEC = 5 * 60;
const PENDING_TTL_SEC = 10 * 60;
const MAX_CLIENTS = 256;
const MAX_PENDING = 256;
const MAX_TOKENS = 512;
const MAX_APPROVE_ATTEMPTS = 5;

const ALLOWED_HOSTS = new Set([
  'gemini.google.com',
  'oauth-redirect.googleusercontent.com',
  'oauth-redirect-sandbox.googleusercontent.com',
  'oauth-redirect-test.googleusercontent.com',
  'callback.mistral.ai',
  'chat.mistral.ai',
  'claude.ai',
  'claude.com',
  'www.perplexity.ai',
  'perplexity.ai',
  'grok.com',
  'x.ai',
  'accounts.x.ai',
  'manus.im',
  'www.manus.im',
  'app.lindy.ai',
  'lindy.ai',
  'www.genspark.ai',
  'genspark.ai',
  'chatgpt.com',
  'www.cursor.com',
  'localhost',
  '127.0.0.1',
  '::1',
]);

const GOOGLE_REDIRECT_RE = /^oauth-redirect(?:-[a-z0-9]+)?\.googleusercontent\.com$/i;

export function isAllowedOrigin(origin: string | null): string | null {
  if (!origin) return null;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const host = u.hostname.toLowerCase();
    if (ALLOWED_HOSTS.has(host) || GOOGLE_REDIRECT_RE.test(host)) {
      return origin;
    }
  } catch {
    return null;
  }
  return null;
}

export interface OAuthClient {
  client_id: string;
  client_name?: string;
  redirect_uris: string[];
}

interface PendingAuth {
  client: OAuthClient;
  scopes: string[];
  redirect_uri: string;
  code_challenge: string;
  resource: string;
  state: string;
  expires_at: number;
  attempts: number;
}

interface AuthCode {
  code: string;
  client_id: string;
  scopes: string[];
  expires_at: number;
  redirect_uri: string;
  code_challenge: string;
  resource: string;
  state: string;
}

interface OAuthToken {
  token: string;
  client_id: string;
  scopes: string[];
  expires_at: number;
  resource: string;
}

interface PersistedState {
  clients: Record<string, OAuthClient>;
  pending?: Record<string, PendingAuth>;
  codes?: Record<string, AuthCode>;
  access: Record<string, OAuthToken>;
  refresh: Record<string, OAuthToken>;
}

function randomSecret(bytes = 24): string {
  return randomBytes(bytes).toString('base64url');
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function constantTimeEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

function pkceVerify(verifier: string, challenge: string): boolean {
  if (!challenge) return false;
  const computed = createHash('sha256').update(verifier).digest('base64url');
  return constantTimeEquals(computed, challenge);
}

export function redirectAllowed(raw: string): boolean {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    if (!host) return false;
    if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1') {
      return u.protocol === 'http:' || u.protocol === 'https:';
    }
    if (u.protocol !== 'https:') return false;
    if (ALLOWED_HOSTS.has(host)) return true;
    return GOOGLE_REDIRECT_RE.test(host);
  } catch {
    return false;
  }
}

export function loadOrCreateOwnerToken(tokenPath?: string): string {
  if (process.env.GBRAIN_OAUTH_OWNER_TOKEN?.trim()) {
    return process.env.GBRAIN_OAUTH_OWNER_TOKEN.trim();
  }
  const p = tokenPath || path.join(os.homedir(), '.gbrain', 'oauth-owner-token');
  if (fs.existsSync(p)) {
    const existing = fs.readFileSync(p, 'utf8').trim();
    if (existing.length >= 16) return existing;
  }
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const generated = randomBytes(16).toString('hex');
  fs.writeFileSync(p, generated + '\n', { mode: 0o600 });
  return generated;
}

export class OAuthProvider {
  private ownerToken: string;
  private approvalBase: string;
  private statePath: string;
  private graceSeconds: number;
  private resourceUrls: Set<string>;
  private clients = new Map<string, OAuthClient>();
  private pending = new Map<string, PendingAuth>();
  private codes = new Map<string, AuthCode>();
  private access = new Map<string, OAuthToken>();
  private refresh = new Map<string, OAuthToken>();
  private grace = new Map<string, { token: OAuthToken; until: number }>();

  constructor(opts: {
    ownerToken: string;
    approvalBase: string;
    statePath?: string;
    resourceUrls?: string[];
    graceSeconds?: number;
  }) {
    this.ownerToken = opts.ownerToken;
    this.approvalBase = opts.approvalBase.replace(/\/+$/, '');
    this.statePath = opts.statePath || path.join(os.homedir(), '.gbrain', 'oauth-state.json');
    this.graceSeconds = typeof opts.graceSeconds === 'number' && opts.graceSeconds >= 0 ? opts.graceSeconds : REFRESH_GRACE_SEC;
    this.resourceUrls = new Set(opts.resourceUrls || [`${this.approvalBase}/mcp`]);
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.statePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8')) as Partial<PersistedState>;
      const now = Math.floor(Date.now() / 1000);
      for (const [id, c] of Object.entries(raw.clients || {})) {
        this.clients.set(id, c);
      }
      for (const [tok, t] of Object.entries(raw.access || {})) {
        if (t.expires_at > now) this.access.set(tok, t);
      }
      for (const [tok, t] of Object.entries(raw.refresh || {})) {
        if (t.expires_at > now) this.refresh.set(tok, t);
      }
    } catch {
      // ignore corrupt state file
    }
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      const payload: PersistedState = {
        clients: Object.fromEntries(this.clients),
        access: Object.fromEntries(this.access),
        refresh: Object.fromEntries(this.refresh),
      };
      fs.writeFileSync(this.statePath, JSON.stringify(payload, null, 2), { mode: 0o600 });
    } catch {
      // ignore write failure
    }
  }

  private prune(): void {
    const now = Math.floor(Date.now() / 1000);
    for (const [k, p] of this.pending) {
      if (p.expires_at <= now) this.pending.delete(k);
    }
    for (const [k, c] of this.codes) {
      if (c.expires_at <= now) this.codes.delete(k);
    }
    for (const [k, t] of this.access) {
      if (t.expires_at <= now) this.access.delete(k);
    }
    for (const [k, t] of this.refresh) {
      if (t.expires_at <= now) this.refresh.delete(k);
    }
    for (const [k, g] of this.grace) {
      if (g.until <= now) this.grace.delete(k);
    }
  }

  private resourceAllowed(resource: string): boolean {
    if (!resource) return true;
    if (this.resourceUrls.has(resource)) return true;
    try {
      const u = new URL(resource);
      return (u.protocol === 'http:' || u.protocol === 'https:') && u.pathname === '/mcp';
    } catch {
      return false;
    }
  }

  verifyAccessToken(token: string): boolean {
    if (!token) return false;
    const item = this.access.get(token);
    if (!item) return false;
    const now = Math.floor(Date.now() / 1000);
    if (item.expires_at <= now) {
      this.access.delete(token);
      return false;
    }
    return true;
  }

  wwwAuthenticateHeader(publicOrigin?: string): string {
    const base = (publicOrigin || this.approvalBase).replace(/\/+$/, '');
    return `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`;
  }

  private corsHeaders(methods: string): Record<string, string> {
    return {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': methods,
      'Access-Control-Allow-Headers': 'Content-Type, MCP-Protocol-Version, Authorization',
    };
  }

  private json(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
    return new Response(JSON.stringify(data), {
      status,
      headers: {
        'Content-Type': 'application/json',
        ...extraHeaders,
      },
    });
  }

  private oauthErr(code: string, description: string, status = 400, extraHeaders?: Record<string, string>): Response {
    return this.json({ error: code, error_description: description }, status, extraHeaders);
  }

  private resolveClientIdFromTokenReq(req: Request, params: URLSearchParams): string {
    const bodyId = params.get('client_id');
    if (bodyId) return bodyId;
    const auth = req.headers.get('Authorization') || '';
    if (auth.toLowerCase().startsWith('basic ')) {
      try {
        const decoded = Buffer.from(auth.slice(6).trim(), 'base64').toString('utf8');
        const idx = decoded.indexOf(':');
        return idx >= 0 ? decoded.slice(0, idx) : decoded;
      } catch {
        return '';
      }
    }
    return '';
  }

  async handleRequest(req: Request, url: URL): Promise<Response | null> {
    const p = url.pathname;
    const base = this.approvalBase;

    if (p === '/.well-known/oauth-authorization-server') {
      const headers = this.corsHeaders('GET, OPTIONS');
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      if (req.method !== 'GET') return new Response('Method Not Allowed', { status: 405 });
      return this.json({
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
        code_challenge_methods_supported: ['S256'],
        scopes_supported: ['gbrain'],
      }, 200, headers);
    }

    if (p === '/.well-known/oauth-protected-resource' || p === '/.well-known/oauth-protected-resource/mcp') {
      const headers = this.corsHeaders('GET, OPTIONS');
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      if (req.method !== 'GET') return new Response('Method Not Allowed', { status: 405 });
      return this.json({
        resource: `${base}/mcp`,
        authorization_servers: [base],
        scopes_supported: ['gbrain'],
        bearer_methods_supported: ['header'],
      }, 200, headers);
    }

    if (p === '/register') {
      const headers = this.corsHeaders('POST, OPTIONS');
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
      let body: any;
      try {
        body = await req.json();
      } catch {
        return this.oauthErr('invalid_client_metadata', 'body is not JSON', 400, headers);
      }
      const redirects: string[] = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
      for (const uri of redirects) {
        if (!redirectAllowed(uri)) {
          return this.oauthErr('invalid_redirect_uri', `Redirect host is not allowed: ${uri}`, 400, headers);
        }
      }
      this.prune();
      if (this.clients.size >= MAX_CLIENTS) {
        const firstKey = this.clients.keys().next().value;
        if (firstKey) this.clients.delete(firstKey);
      }
      const clientId = (typeof body.client_id === 'string' && body.client_id) || randomSecret(24);
      const client: OAuthClient = {
        client_id: clientId,
        client_name: typeof body.client_name === 'string' ? body.client_name : undefined,
        redirect_uris: redirects,
      };
      this.clients.set(clientId, client);
      this.save();

      const method = body.token_endpoint_auth_method || 'client_secret_post';
      const resp: Record<string, unknown> = {
        client_id: client.client_id,
        redirect_uris: client.redirect_uris,
        grant_types: Array.isArray(body.grant_types) && body.grant_types.length ? body.grant_types : ['authorization_code', 'refresh_token'],
        response_types: Array.isArray(body.response_types) && body.response_types.length ? body.response_types : ['code'],
        token_endpoint_auth_method: method,
        client_id_issued_at: Math.floor(Date.now() / 1000),
      };
      if (client.client_name) resp.client_name = client.client_name;
      if (body.scope) resp.scope = body.scope;
      if (method !== 'none') {
        resp.client_secret = randomSecret(32);
        resp.client_secret_expires_at = 0;
      }
      return this.json(resp, 201, headers);
    }

    if (p === '/authorize') {
      const headers = this.corsHeaders('GET, POST, OPTIONS');
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      if (req.method !== 'GET' && req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });

      const q = new URLSearchParams(url.search);
      if (req.method === 'POST') {
        const raw = await req.text();
        const ct = (req.headers.get('Content-Type') || '').toLowerCase();
        if (ct.includes('json') || raw.trim().startsWith('{')) {
          try {
            const obj = JSON.parse(raw);
            for (const [k, v] of Object.entries(obj)) {
              if (v !== null && v !== undefined) q.set(k, Array.isArray(v) ? v.join(' ') : String(v));
            }
          } catch { /* ignore */ }
        } else {
          const parsed = new URLSearchParams(raw);
          for (const [k, v] of parsed) q.set(k, v);
        }
      }

      const clientId = q.get('client_id') || '';
      const client = this.clients.get(clientId);
      if (!client) return new Response('unknown client', { status: 400, headers });

      const redirect = q.get('redirect_uri') || '';
      if (!redirectAllowed(redirect)) {
        return this.oauthErr('invalid_request', 'Redirect host is not allowed', 400, headers);
      }
      const resource = q.get('resource') || '';
      if (!this.resourceAllowed(resource)) {
        return this.oauthErr('invalid_target', 'Unknown OAuth resource', 400, headers);
      }

      this.prune();
      if (this.pending.size >= MAX_PENDING) {
        return this.oauthErr('temporarily_unavailable', 'Too many pending authorization requests', 400, headers);
      }

      const txn = randomSecret(24);
      const scopes = (q.get('scope') || '').split(/\s+/).filter(Boolean);
      this.pending.set(txn, {
        client,
        scopes: scopes.length ? scopes : ['gbrain'],
        redirect_uri: redirect,
        code_challenge: q.get('code_challenge') || '',
        resource,
        state: q.get('state') || '',
        expires_at: Math.floor(Date.now() / 1000) + PENDING_TTL_SEC,
        attempts: 0,
      });

      return Response.redirect(`${base}/oauth/approve?txn=${encodeURIComponent(txn)}`, 302);
    }

    if (p === '/oauth/approve') {
      if (req.method === 'GET') {
        const txn = url.searchParams.get('txn') || '';
        return new Response(this.renderApprovalPage(txn, ''), {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      if (req.method === 'POST') {
        const form = new URLSearchParams(await req.text());
        const txn = form.get('txn') || '';
        const pwd = form.get('owner_token') || '';
        this.prune();
        const item = this.pending.get(txn);
        if (!item) {
          return new Response(this.renderApprovalPage(txn, '授權請求已過期，請重新發起連線。'), {
            status: 400,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }
        if (!constantTimeEquals(pwd.trim(), this.ownerToken)) {
          item.attempts += 1;
          if (item.attempts >= MAX_APPROVE_ATTEMPTS) {
            this.pending.delete(txn);
            return new Response('<p>密碼錯誤次數過多，請重新發起授權。</p>', {
              status: 403,
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
            });
          }
          return new Response(this.renderApprovalPage(txn, 'Owner Token 驗證失敗，請再試一次。'), {
            status: 401,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }

        this.pending.delete(txn);
        const code = randomSecret(24);
        this.codes.set(code, {
          code,
          client_id: item.client.client_id,
          scopes: item.scopes,
          expires_at: Math.floor(Date.now() / 1000) + CODE_TTL_SEC,
          redirect_uri: item.redirect_uri,
          code_challenge: item.code_challenge,
          resource: item.resource,
          state: item.state,
        });

        const dest = new URL(item.redirect_uri);
        dest.searchParams.set('code', code);
        if (item.state) dest.searchParams.set('state', item.state);
        return Response.redirect(dest.toString(), 302);
      }
      return new Response('Method Not Allowed', { status: 405 });
    }

    if (p === '/token') {
      const headers = this.corsHeaders('POST, OPTIONS');
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });

      const raw = await req.text();
      const params = new URLSearchParams(raw);
      if ((req.headers.get('Content-Type') || '').toLowerCase().includes('json')) {
        try {
          const obj = JSON.parse(raw);
          for (const [k, v] of Object.entries(obj)) {
            if (v !== null && v !== undefined) params.set(k, String(v));
          }
        } catch { /* ignore */ }
      }

      const grantType = params.get('grant_type') || '';
      const clientId = this.resolveClientIdFromTokenReq(req, params);
      this.prune();

      if (grantType === 'authorization_code') {
        const codeStr = params.get('code') || '';
        const verifier = params.get('code_verifier') || '';
        const rec = this.codes.get(codeStr);
        this.codes.delete(codeStr);
        if (!rec || rec.expires_at <= Math.floor(Date.now() / 1000)) {
          console.error(`[gbrain-oauth] /token 400 grant=authorization_code reason=expired_or_unknown client=${clientId.slice(0, 8)}`);
          return this.oauthErr('invalid_grant', 'invalid or expired code', 400, headers);
        }
        if (rec.client_id !== clientId) {
          console.error(`[gbrain-oauth] /token 400 grant=authorization_code reason=client_mismatch client=${clientId.slice(0, 8)}`);
          return this.oauthErr('invalid_grant', 'client_id mismatch', 400, headers);
        }
        if (rec.code_challenge && !pkceVerify(verifier, rec.code_challenge)) {
          console.error(`[gbrain-oauth] /token 400 grant=authorization_code reason=pkce_failed client=${clientId.slice(0, 8)}`);
          return this.oauthErr('invalid_grant', 'PKCE verification failed', 400, headers);
        }
        const issued = this.issueTokens(rec.client_id, rec.scopes, rec.resource);
        return this.json(issued, 200, headers);
      }

      if (grantType === 'refresh_token') {
        const now = Math.floor(Date.now() / 1000);
        const rtStr = params.get('refresh_token') || '';
        const activeRec = this.refresh.get(rtStr);
        const graceRec = !activeRec ? this.grace.get(rtStr) : undefined;
        const rec = activeRec && activeRec.expires_at > now
          ? activeRec
          : graceRec && graceRec.until >= now
            ? graceRec.token
            : undefined;
        if (!rec) {
          console.error(`[gbrain-oauth] /token 400 grant=refresh_token reason=expired_or_unknown client=${clientId.slice(0, 8)}`);
          return this.oauthErr('invalid_grant', 'invalid or expired refresh_token', 400, headers);
        }
        if (rec.client_id !== clientId) {
          console.error(`[gbrain-oauth] /token 400 grant=refresh_token reason=client_mismatch client=${clientId.slice(0, 8)}`);
          return this.oauthErr('invalid_grant', 'client_id mismatch', 400, headers);
        }
        const until = graceRec ? graceRec.until : now + this.graceSeconds;
        this.refresh.delete(rtStr);
        if (this.graceSeconds > 0) {
          this.grace.set(rtStr, { token: rec, until });
        }
        const scopesParam = (params.get('scope') || '').split(/\s+/).filter(Boolean);
        const issued = this.issueTokens(rec.client_id, scopesParam.length ? scopesParam : rec.scopes, rec.resource);
        return this.json(issued, 200, headers);
      }

      console.error(`[gbrain-oauth] /token 400 grant=${grantType} reason=unsupported_grant_type client=${clientId.slice(0, 8)}`);
      return this.oauthErr('unsupported_grant_type', grantType, 400, headers);
    }

    return null;
  }

  private issueTokens(clientId: string, scopes: string[], resource: string) {
    const now = Math.floor(Date.now() / 1000);
    if (this.access.size >= MAX_TOKENS) {
      const k = this.access.keys().next().value;
      if (k) this.access.delete(k);
    }
    const accessToken = randomSecret(32);
    const refreshToken = randomSecret(32);
    this.access.set(accessToken, {
      token: accessToken,
      client_id: clientId,
      scopes,
      expires_at: now + ACCESS_TTL_SEC,
      resource,
    });
    this.refresh.set(refreshToken, {
      token: refreshToken,
      client_id: clientId,
      scopes,
      expires_at: now + REFRESH_TTL_SEC,
      resource,
    });
    this.save();
    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: ACCESS_TTL_SEC,
      scope: scopes.join(' '),
      refresh_token: refreshToken,
    };
  }

  private renderApprovalPage(txn: string, message: string): string {
    this.prune();
    const item = this.pending.get(txn);
    if (!item) {
      return '<!doctype html><meta charset="utf-8"><p>授權請求已過期或不存在。</p>';
    }
    const label = item.client.client_name || item.client.client_id || 'Unknown client';
    const errHtml = message ? `<p style="color:#c0392b">${escapeHtml(message)}</p>` : '';
    return `<!doctype html>
<meta charset="utf-8">
<title>GBrain MCP 授權確認</title>
<main style="font-family:system-ui,-apple-system,sans-serif;max-width:460px;margin:48px auto;padding:24px;border:1px solid #ddd;border-radius:12px">
  <h1 style="margin-top:0">GBrain 腦庫授權</h1>
  ${errHtml}
  <dl>
    <dt>用戶端</dt><dd><code>${escapeHtml(label)}</code></dd>
    <dt>Redirect</dt><dd><code>${escapeHtml(item.redirect_uri)}</code></dd>
    <dt>Scopes</dt><dd><code>${escapeHtml(item.scopes.join(' '))}</code></dd>
  </dl>
  <p>請在本機執行 <code>cat ~/.gbrain/oauth-owner-token | pbcopy</code> 取得 Owner Token：</p>
  <form method="post">
    <input type="hidden" name="txn" value="${escapeHtml(txn)}">
    <label>Owner Token <input name="owner_token" type="password" autofocus required style="width:100%;padding:8px;margin:8px 0"></label>
    <button type="submit" style="padding:10px 16px;cursor:pointer">核准連線</button>
  </form>
</main>`;
  }
}

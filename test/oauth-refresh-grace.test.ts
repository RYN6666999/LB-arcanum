import { describe, expect, test } from 'bun:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { OAuthProvider } from '../src/http/oauth.ts';

function makeTempStatePath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gbrain-oauth-test-'));
  return path.join(dir, 'oauth-state.json');
}

async function issueInitialRefreshToken(oauth: OAuthProvider, clientId: string): Promise<string> {
  const regReq = new Request('http://127.0.0.1:4242/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: clientId,
      client_name: 'Google',
      redirect_uris: ['https://oauth-redirect.googleusercontent.com/r/test'],
    }),
  });
  const regResp = await oauth.handleRequest(regReq, new URL(regReq.url));
  expect(regResp?.status).toBe(201);

  const authReq = new Request(
    `http://127.0.0.1:4242/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent('https://oauth-redirect.googleusercontent.com/r/test')}&response_type=code&scope=gbrain`,
    { method: 'GET' },
  );
  const authResp = await oauth.handleRequest(authReq, new URL(authReq.url));
  expect(authResp?.status).toBe(302);
  const approveLoc = authResp!.headers.get('Location')!;
  const txn = new URL(approveLoc).searchParams.get('txn')!;

  const approveReq = new Request('http://127.0.0.1:4242/oauth/approve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ txn, owner_token: 'owner-secret-token-1234' }).toString(),
  });
  const approveResp = await oauth.handleRequest(approveReq, new URL(approveReq.url));
  expect(approveResp?.status).toBe(302);
  const code = new URL(approveResp!.headers.get('Location')!).searchParams.get('code')!;

  const tokReq = new Request('http://127.0.0.1:4242/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
    }).toString(),
  });
  const tokResp = await oauth.handleRequest(tokReq, new URL(tokReq.url));
  expect(tokResp?.status).toBe(200);
  const data = (await tokResp!.json()) as { access_token: string; refresh_token: string };
  expect(oauth.verifyAccessToken(data.access_token)).toBe(true);
  return data.refresh_token;
}

describe('OAuthProvider refresh_token grace window', () => {
  test('accepts concurrent/retried refresh with previous refresh_token within grace window', async () => {
    const statePath = makeTempStatePath();
    const oauth = new OAuthProvider({
      ownerToken: 'owner-secret-token-1234',
      approvalBase: 'https://example.test',
      statePath,
      graceSeconds: 300,
    });

    const rt1 = await issueInitialRefreshToken(oauth, 'google-client-1');

    const callRefresh = async (rt: string, cid = 'google-client-1') => {
      const req = new Request('http://127.0.0.1:4242/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: rt,
          client_id: cid,
        }).toString(),
      });
      return oauth.handleRequest(req, new URL(req.url));
    };

    const r1 = await callRefresh(rt1);
    expect(r1?.status).toBe(200);
    const d1 = (await r1!.json()) as { access_token: string; refresh_token: string };
    expect(oauth.verifyAccessToken(d1.access_token)).toBe(true);

    // Concurrent retry using the SAME old refresh token must succeed during grace window
    const r2 = await callRefresh(rt1);
    expect(r2?.status).toBe(200);
    const d2 = (await r2!.json()) as { access_token: string; refresh_token: string };
    expect(oauth.verifyAccessToken(d2.access_token)).toBe(true);
    expect(d2.access_token).not.toBe(d1.access_token);

    // Wrong client_id must still be rejected even during grace window
    const rBadClient = await callRefresh(rt1, 'other-client');
    expect(rBadClient?.status).toBe(400);

    // New refresh token also works
    const r3 = await callRefresh(d2.refresh_token);
    expect(r3?.status).toBe(200);
  });

  test('rejects reused refresh_token when graceSeconds is 0', async () => {
    const statePath = makeTempStatePath();
    const oauth = new OAuthProvider({
      ownerToken: 'owner-secret-token-1234',
      approvalBase: 'https://example.test',
      statePath,
      graceSeconds: 0,
    });

    const rt1 = await issueInitialRefreshToken(oauth, 'google-client-2');
    const req1 = new Request('http://127.0.0.1:4242/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: rt1, client_id: 'google-client-2' }).toString(),
    });
    expect((await oauth.handleRequest(req1, new URL(req1.url)))?.status).toBe(200);

    const req2 = new Request('http://127.0.0.1:4242/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: rt1, client_id: 'google-client-2' }).toString(),
    });
    expect((await oauth.handleRequest(req2, new URL(req2.url)))?.status).toBe(400);
  });
});

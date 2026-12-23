import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { apiTokens } from './schema/index.js';
import { setup } from './helpers.js';

const REDIRECT = 'https://claude.example/api/mcp/auth_callback';
const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');

async function kita() {
  const t = await setup();
  const post = (path: string, body: unknown, form = false) =>
    t.app.request(path, {
      method: 'POST',
      headers: { 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json', origin: 'https://claude.example' },
      body: form ? new URLSearchParams(body as Record<string, string>).toString() : JSON.stringify(body),
    });
  const register = async (redirect_uris = [REDIRECT]) => {
    const res = await post('/api/oauth/register', { client_name: 'Claude', redirect_uris });
    return { res, body: await res.json() };
  };
  const params = (clientId: string, extra: Record<string, string> = {}) => ({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'xyz',
    ...extra,
  });
  /** Consent in the app (with a session), gives the code */
  const authorize = async (who: Awaited<ReturnType<typeof t.as>>, clientId: string, decision: Record<string, unknown> = {}, extra: Record<string, string> = {}) => {
    const res = await who.post('/oauth/decision', { params: params(clientId, extra), allow: true, readOnly: true, ...decision });
    expect(res.status).toBe(200);
    return new URL((await res.json()).redirectTo);
  };
  const token = (body: Record<string, string>) => post('/api/oauth/token', body, true);
  const exchange = async (clientId: string, code: string) =>
    token({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId });
  const mcp = (access: string, method: string, params?: unknown) =>
    t.app.request('/api/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json', origin: 'https://claude.example' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }),
    });
  return { ...t, post, register, params, authorize, token, exchange, mcp };
}

describe('OAuth for MCP', () => {
  it('metadata, and 401 pointing to the sign-in', async () => {
    const t = await kita();
    const prm = await (await t.app.request('/.well-known/oauth-protected-resource/api/mcp')).json();
    expect(prm.resource).toMatch(/\/api\/mcp$/);
    const as = await (await t.app.request('/.well-known/oauth-authorization-server')).json();
    expect(as.code_challenge_methods_supported).toEqual(['S256']);
    expect(as.registration_endpoint).toMatch(/\/api\/oauth\/register$/);
    expect(prm.authorization_servers).toEqual([as.issuer]);

    const res = await t.app.request('/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('resource_metadata="');
    // CORS for clients in the browser
    const pre = await t.app.request('/api/mcp', { method: 'OPTIONS', headers: { origin: 'https://claude.example', 'access-control-request-method': 'POST' } });
    expect(pre.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('register → consent → token → MCP → refresh → revoke', async () => {
    const t = await kita();
    const { res, body: client } = await t.register();
    expect(res.status).toBe(201);
    expect(client.client_id).toMatch(/^kc_/);

    const vorstand = await t.as('vorstand@test.local');
    // consent page: name of the app and target address
    const info = await (await vorstand.get(`/oauth/request?${new URLSearchParams(t.params(client.client_id))}`)).json();
    expect(info.client).toEqual({ name: 'Claude', redirectHost: 'claude.example' });

    const back = await t.authorize(vorstand, client.client_id, { readOnly: true });
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get('state')).toBe('xyz');
    const code = back.searchParams.get('code')!;

    // wrong verifier
    expect((await t.token({ grant_type: 'authorization_code', code, code_verifier: 'x'.repeat(43), redirect_uri: REDIRECT, client_id: client.client_id })).status).toBe(400);
    const tok = await (await t.exchange(client.client_id, code)).json();
    expect(tok).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'kita.read' });

    const tools = (await (await t.mcp(tok.access_token, 'tools/list')).json()).result.tools.map((x: { name: string }) => x.name);
    expect(tools).toContain('list_calendar');
    expect(tools).not.toContain('create_task'); // read only

    // connected apps; the list of personal keys stays empty
    expect((await (await vorstand.get('/integrations/grants')).json()).map((g: { app: string }) => g.app)).toEqual(['Claude']);
    expect(await (await vorstand.get('/integrations/tokens')).json()).toEqual([]);

    // refresh: a new pair, the old access and refresh tokens are invalid
    const next = await (await t.token({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: client.client_id })).json();
    expect(next.access_token).not.toBe(tok.access_token);
    expect((await t.mcp(tok.access_token, 'ping')).status).toBe(401);
    expect((await t.mcp(next.access_token, 'ping')).status).toBe(200);
    expect((await t.token({ grant_type: 'refresh_token', refresh_token: tok.refresh_token })).status).toBe(400);

    // disconnect in the interface
    const [g] = await (await vorstand.get('/integrations/grants')).json();
    expect((await vorstand.del(`/integrations/grants/${g.id}`)).status).toBe(204);
    expect((await t.mcp(next.access_token, 'ping')).status).toBe(401);
    expect((await t.token({ grant_type: 'refresh_token', refresh_token: next.refresh_token })).status).toBe(400);
  });

  it('a code works once; a second use revokes the connection', async () => {
    const t = await kita();
    const { body: client } = await t.register();
    const eb = await t.as('eb@test.local');
    const code = (await t.authorize(eb, client.client_id)).searchParams.get('code')!;
    const tok = await (await t.exchange(client.client_id, code)).json();
    expect((await t.exchange(client.client_id, code)).status).toBe(400);
    expect((await t.mcp(tok.access_token, 'ping')).status).toBe(401);
  });

  it('write access only on request; an app that asks for read access gets only that', async () => {
    const t = await kita();
    const { body: client } = await t.register();
    const vorstand = await t.as('vorstand@test.local');
    const w = await (await t.exchange(client.client_id, (await t.authorize(vorstand, client.client_id, { readOnly: false })).searchParams.get('code')!)).json();
    expect(w.scope).toBe('kita.read kita.write');
    const tools = (await (await t.mcp(w.access_token, 'tools/list')).json()).result.tools.map((x: { name: string }) => x.name);
    expect(tools).toContain('create_task');

    const r = await (await t.exchange(client.client_id, (await t.authorize(vorstand, client.client_id, { readOnly: false }, { scope: 'kita.read' })).searchParams.get('code')!)).json();
    expect(r.scope).toBe('kita.read');
  });

  it('denied, wrong redirect address, no PKCE, no session', async () => {
    const t = await kita();
    const { body: client } = await t.register();
    const eb = await t.as('eb@test.local');
    const denied = new URL((await (await eb.post('/oauth/decision', { params: t.params(client.client_id), allow: false })).json()).redirectTo);
    expect(denied.searchParams.get('error')).toBe('access_denied');
    // foreign redirect address: no redirect, only an error
    const bad = await eb.post('/oauth/decision', { params: t.params(client.client_id, { redirect_uri: 'https://evil.example/cb' }), allow: true });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(await bad.json())).not.toContain('evil');
    const noPkce = await (await eb.post('/oauth/decision', { params: { ...t.params(client.client_id), code_challenge_method: 'plain' }, allow: true })).json();
    expect(new URL(noPkce.redirectTo).searchParams.get('error')).toBe('invalid_request');
    // deciding needs a session and the app's own page
    expect((await t.post('/api/oauth/decision', { params: t.params(client.client_id), allow: true })).status).toBe(403);
    // registration: unsafe addresses refused, localhost allowed
    expect((await t.register(['http://evil.example/cb'])).res.status).toBe(400);
    expect((await t.register(['http://127.0.0.1:33418/callback'])).res.status).toBe(201);
  });

  it('deactivated person: refreshing fails', async () => {
    const t = await kita();
    const { body: client } = await t.register();
    const eb = await t.as('eb@test.local');
    const tok = await (await t.exchange(client.client_id, (await t.authorize(eb, client.client_id)).searchParams.get('code')!)).json();
    const vorstand = await t.as('vorstand@test.local');
    await vorstand.patch(`/users/${t.users.eb.id}`, { active: false });
    expect((await t.mcp(tok.access_token, 'ping')).status).toBe(401);
    expect((await t.token({ grant_type: 'refresh_token', refresh_token: tok.refresh_token })).status).toBe(400);
    expect((await t.db.select().from(apiTokens).all()).every((r) => r.revokedAt)).toBe(true);
  });
});

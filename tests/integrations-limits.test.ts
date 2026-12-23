/**
 * Limits of keys, webhooks and OAuth, also when requests arrive at the same time.
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLog, oauthClients, oauthGrants } from './schema/index.js';
import { setup } from './helpers.js';

const REDIRECT = 'https://claude.example/callback';
const verifier = randomBytes(32).toString('base64url');
const statuses = (all: Response[]) => all.map((r) => r.status).sort();

async function kita(opts: Parameters<typeof setup>[0] = {}) {
  const t = await setup(opts);
  const vorstand = await t.as('vorstand@test.local');
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    t.app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const register = (uri = REDIRECT) => post('/api/oauth/register', { client_name: 'App', redirect_uris: [uri] });
  const token = (body: Record<string, string>) => post('/api/oauth/token', body);
  const code = async (clientId: string) => {
    const params = {
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    };
    const { redirectTo } = await (await vorstand.post('/oauth/decision', { params, allow: true })).json();
    return new URL(redirectTo).searchParams.get('code')!;
  };
  const exchange = (clientId: string, c: string) => token({ grant_type: 'authorization_code', code: c, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId });
  return { ...t, vorstand, post, register, token, code, exchange };
}

describe('Limits at the same time', () => {
  it('a code works for one of several requests, and the others withdraw the connection', async () => {
    const t = await kita();
    const { client_id } = await (await t.register()).json();
    const code = await t.code(client_id);
    const all = await Promise.all(Array.from({ length: 6 }, () => t.exchange(client_id, code)));
    expect(statuses(all)).toEqual([200, 400, 400, 400, 400, 400]);
    const { access_token } = await all.find((r) => r.status === 200)!.json();
    expect((await t.post('/api/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: `Bearer ${access_token}` })).status).toBe(401);
    expect(await (await t.vorstand.get('/integrations/grants')).json()).toEqual([]);
  });

  it('a refresh token works for one of several requests', async () => {
    const t = await kita();
    const { client_id } = await (await t.register()).json();
    const first = await (await t.exchange(client_id, await t.code(client_id))).json();
    const all = await Promise.all(Array.from({ length: 6 }, () => t.token({ grant_type: 'refresh_token', refresh_token: first.refresh_token })));
    expect(statuses(all)).toEqual([200, 400, 400, 400, 400, 400]);
    const next = await all.find((r) => r.status === 200)!.json();
    expect((await t.token({ grant_type: 'refresh_token', refresh_token: next.refresh_token })).status).toBe(200);
  });

  it('an old refresh token ends the connection, unless it was replaced only just now', async () => {
    const t = await kita();
    const { client_id } = await (await t.register()).json();
    const refresh = async (refresh_token: string) => {
      const res = await t.token({ grant_type: 'refresh_token', refresh_token });
      return { status: res.status, body: await res.json() };
    };
    const first = await (await t.exchange(client_id, await t.code(client_id))).json();
    const second = (await refresh(first.refresh_token)).body;
    // the app repeats its request because the answer got lost: refused, nothing else happens
    expect((await refresh(first.refresh_token)).status).toBe(400);
    const third = (await refresh(second.refresh_token)).body;
    const ping = (access: string) => t.post('/api/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: `Bearer ${access}` });
    expect((await ping(third.access_token)).status).toBe(200);

    // two minutes later, and with the oldest token, not only the one before the last
    const [grant] = await t.db.select().from(oauthGrants);
    const earlier = new Date(Date.parse(grant!.refreshExpiresAt!) - 120_000).toISOString();
    await t.db.update(oauthGrants).set({ refreshExpiresAt: earlier }).where(eq(oauthGrants.id, grant!.id));
    // an invented token of no known family changes nothing
    expect((await refresh('kkr_AAAAAAAAAAAAAAAAAAAAAA.x')).status).toBe(400);
    expect((await ping(third.access_token)).status).toBe(200);
    const reused = await refresh(first.refresh_token);
    expect(reused).toMatchObject({ status: 400, body: { error: 'invalid_grant' } });
    expect(reused.body.error_description).toMatch(/getrennt/);
    expect((await ping(third.access_token)).status).toBe(401);
    expect((await refresh(third.refresh_token)).status).toBe(400);
    expect(await (await t.vorstand.get('/integrations/grants')).json()).toEqual([]);
    const log = await t.db.select().from(auditLog).where(eq(auditLog.action, 'oauth.reuse_detected'));
    expect(log.map((e) => [e.actorId, e.entityId])).toEqual([[null, String(grant!.id)]]);
    expect(JSON.stringify(log)).not.toContain('kkr_');
  });

  it('a refresh token from before families still works once and gets one', async () => {
    const t = await kita();
    const { client_id } = await (await t.register()).json();
    await t.exchange(client_id, await t.code(client_id));
    const old = 'kkr_oldtoken';
    await t.db.update(oauthGrants).set({ refreshHash: createHash('sha256').update(old).digest('hex'), refreshFamilyHash: null });
    const res = await t.token({ grant_type: 'refresh_token', refresh_token: old });
    expect(res.status).toBe(200);
    expect((await res.json()).refresh_token).toMatch(/^kkr_[\w-]+\.[\w-]+$/);
    const [grant] = await t.db.select().from(oauthGrants);
    expect(grant!.refreshFamilyHash).toBeTruthy();
  });

  it('20 registrations per hour from one address; refused ones do not count', async () => {
    const t = await kita();
    expect((await t.register('http://evil.example/cb')).status).toBe(400);
    const all = await Promise.all(Array.from({ length: 22 }, () => t.register()));
    expect(statuses(all)).toEqual([...Array(20).fill(201), 429, 429]);
    expect(await all.find((r) => r.status === 429)!.json()).toMatchObject({ error: 'temporarily_unavailable' });
  });

  it('a full list makes room for new apps, but keeps connected and new ones', async () => {
    const t = await kita();
    const { client_id: connected } = await (await t.register()).json();
    await t.exchange(connected, await t.code(connected));
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
    await t.db.update(oauthClients).set({ createdAt: hoursAgo(5) });
    const row = (i: number, createdAt: string) => ({ clientId: `kc_fill${i}`, name: 'Fill', redirectUris: '[]', createdAt });
    const fresh = Array.from({ length: 498 }, (_, i) => row(i, hoursAgo(0)));
    for (let i = 0; i < fresh.length; i += 100) await t.db.insert(oauthClients).values(fresh.slice(i, i + 100));
    await t.db.insert(oauthClients).values(row(999, hoursAgo(2)));
    // 500: the one from two hours ago goes
    expect((await t.register()).status).toBe(201);
    const left = (await t.db.select({ id: oauthClients.clientId }).from(oauthClients)).map((c) => c.id);
    expect(left).toHaveLength(500);
    expect(left).toContain(connected);
    expect(left).not.toContain('kc_fill999');
    // 500 again, nothing old enough
    expect((await t.register()).status).toBe(503);
  });

  it('20 keys per person, 20 keys of the kita, 20 webhooks', async () => {
    const t = await kita();
    const bodies: [string, object][] = [
      ['/integrations/tokens', { name: 'X', scopes: null }],
      ['/integrations/kita-keys', { name: 'X', scopes: ['wiki.view'] }],
      ['/integrations/webhooks', { name: 'X', url: 'https://example.org/hook', events: ['*'] }],
    ];
    for (const [path, body] of bodies) {
      for (let i = 0; i < 18; i++) expect((await t.vorstand.post(path, body)).status).toBe(201);
      const last = await Promise.all(Array.from({ length: 5 }, () => t.vorstand.post(path, body)));
      expect(statuses(last)).toEqual([201, 201, 400, 400, 400]);
      expect(await (await t.vorstand.get(path)).json()).toHaveLength(20);
    }
  });
});

describe('OAuth registration', () => {
  it('refuses broken and unsafe return addresses', async () => {
    const t = await kita();
    for (const uri of ['a.b://[', 'com.example.app:/callback', 'javascript:alert(1)', 'https://a.example/#x', 'http://localhost.example/', 'x']) {
      const res = await t.register(uri);
      expect([uri, res.status]).toEqual([uri, 400]);
      expect((await res.json()).error).toBe('invalid_redirect_uri');
    }
  });
});

describe('Webhooks', () => {
  it('delivers signed events and Slack texts, and only what is subscribed', async () => {
    const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
    const t = await kita({
      webhookFetch: async (url, init) => {
        sent.push({ url: String(url), headers: init!.headers as Record<string, string>, body: String(init!.body) });
        return new Response('ok');
      },
    });
    const hook = async (body: object) => (await t.vorstand.post('/integrations/webhooks', { name: 'X', ...body })).json();
    const plain = await hook({ url: 'https://example.org/hook', events: ['event.created'] });
    await hook({ url: 'https://hooks.slack.com/services/T0/B0/xyz', format: 'slack', events: ['event.created'] });
    const flow = await hook({ url: 'https://hooks.slack.com/triggers/T0/1/abc', format: 'slack', events: ['task.created'] });
    await t.vorstand.post('/events', { title: 'Fest <Sonnen> & Co', startDate: '2027-01-12', endDate: '2027-01-12' });
    await t.vorstand.post('/tasks', { title: 'Sandkasten auffüllen', dueDate: '2027-03-01' });
    await t.app.webhooks.flush();
    const to = (part: string) => sent.filter((s) => s.url.includes(part));
    expect(sent).toHaveLength(3);

    const [event] = to('example.org');
    const [, time, signature] = event!.headers['x-kita-signature']!.match(/^t=(\d+),v1=([0-9a-f]+)$/)!;
    expect(signature).toBe(createHmac('sha256', plain.secret).update(`${time}.${event!.body}`).digest('hex'));
    const slack = JSON.parse(to('/services/')[0]!.body);
    expect(slack.text).toBe('Termin angelegt · Fest <Sonnen> & Co · 12.01.2027');
    expect(slack.blocks[0].text.text).toBe('*Termin angelegt* · Fest &lt;Sonnen&gt; &amp; Co · 12.01.2027');
    expect(JSON.parse(to('/triggers/')[0]!.body)).toMatchObject({ event: 'task.created', title: 'Sandkasten auffüllen', date: '01.03.2027' });

    const [delivery] = await (await t.vorstand.get(`/integrations/webhooks/${plain.id}/deliveries`)).json();
    expect(delivery).toMatchObject({ eventType: 'event.created', lastStatus: 200, deliveredAt: expect.any(String) });
    expect(JSON.stringify(await (await t.vorstand.get('/integrations/webhooks')).json())).not.toContain(plain.secret);

    // a change of the name keeps the format; Slack only takes Slack addresses
    const patch = (body: object) => t.vorstand.patch(`/integrations/webhooks/${flow.id}`, body);
    expect((await (await patch({ name: 'Neu' })).json()).format).toBe('slack');
    expect((await patch({ format: 'standard', url: 'https://example.org/hook' })).status).toBe(200);
    expect((await patch({ format: 'slack' })).status).toBe(400);
    // the test server allows http and internal addresses, but nothing else
    expect((await t.vorstand.post('/integrations/webhooks', { name: 'X', url: 'ftp://example.org', events: ['*'] })).status).toBe(400);
  });

  it('a change without fields changes nothing', async () => {
    const t = await kita();
    const { secret, ...hook } = await (await t.vorstand.post('/integrations/webhooks', { name: 'X', url: 'https://example.org/hook', events: ['*'] })).json();
    expect(secret).toMatch(/^whsec_[\w-]{32}$/);
    const res = await t.vorstand.patch(`/integrations/webhooks/${hook.id}`, {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(hook);
  });
});

describe('Rate limit', () => {
  it('counts every message of a JSON-RPC batch', async () => {
    const t = await kita();
    const { token } = await (await t.vorstand.post('/integrations/tokens', { name: 'X', scopes: null })).json();
    const batch = (n: number) => t.post('/api/mcp', Array.from({ length: n }, (_, id) => ({ jsonrpc: '2.0', id, method: 'ping' })), { authorization: `Bearer ${token}` });
    const ok = await batch(200);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toHaveLength(200);
    const refused = await batch(101);
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('60');
    // the key is used up for this minute, for every way in
    expect((await t.app.request('/api/v1/me', { headers: { authorization: `Bearer ${token}` } })).status).toBe(429);
  });
});

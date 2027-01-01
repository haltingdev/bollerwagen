/** Subscription of a hosted kita: a provider of our own answers, the kita becomes read-only by what it says */
import type { AddressInfo } from 'node:net';
import { createServer as createHttp } from 'node:http';
import { describe, expect, it, onTestFinished } from 'vitest';
import { setup } from './helpers.js';
import { startServer } from './server.js';

const TOKEN = 'kita-token-1';
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

async function hosted() {
  const provider = {
    status: 200,
    answer: { phase: 'trial', readOnlyFrom: inDays(20), trialEndsAt: inDays(20), periodEnd: null, cancelled: false } as Record<string, unknown>,
    sessionUrl: '',
    calls: [] as { method: string; path: string; token: string; body: string }[],
  };
  const http = createHttp(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    provider.calls.push({ method: req.method!, path: req.url!, token: req.headers.authorization ?? '', body });
    res.writeHead(provider.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.method === 'POST' ? { url: provider.sessionUrl } : provider.answer));
  });
  await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
  onTestFinished(() => void http.close());
  const origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  provider.sessionUrl = `${origin}/abo#secret`;
  const { url } = await startServer({ SUBSCRIPTION_URL: `${origin}/api/v1/subscription`, SUBSCRIPTION_TOKEN: TOKEN });
  const t = await setup({}, url);
  const vorstand = await t.as('vorstand@test.local');
  const anna = await t.as('anna@test.local');
  const lapse = async (answer: Record<string, unknown> = { phase: 'trial_expired', readOnlyFrom: inDays(-1) }) => {
    provider.answer = { ...provider.answer, ...answer };
    await t.runJob('subscription.refresh');
  };
  return { ...t, url, origin, provider, vorstand, anna, lapse };
}

const subscriptionOf = async (c: { get: (p: string) => Promise<Response> }) => ((await (await c.get('/settings')).json()) as any).subscription;

describe('Subscription', () => {
  it('does not exist for a kita that hosts itself', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    expect(await subscriptionOf(vorstand)).toBeUndefined();
    expect((await vorstand.post('/subscription/refresh')).status).toBe(404);
    expect((await vorstand.post('/subscription/session')).status).toBe(404);
  });

  it('tells everyone about read-only and only the board about the rest', async () => {
    const t = await hosted();
    expect(await subscriptionOf(t.vorstand)).toBeUndefined(); // not asked yet
    await t.runJob('subscription.refresh');
    expect(t.provider.calls.at(-1)).toMatchObject({ method: 'GET', path: '/api/v1/subscription', token: `Bearer ${TOKEN}` });
    expect(await subscriptionOf(t.vorstand)).toMatchObject({ readOnly: false, phase: 'trial', cancelled: false });
    expect(await subscriptionOf(t.anna)).toEqual({ readOnly: false });
    expect((await t.anna.post('/subscription/refresh')).status).toBe(403);
    expect((await t.anna.post('/subscription/session')).status).toBe(403);
  });

  it('can only be read once the subscription has lapsed, until there is one again', async () => {
    const t = await hosted();
    const task = { title: 'Schaukel reparieren' };
    expect((await t.vorstand.post('/tasks', task)).ok).toBe(true);
    await t.lapse();

    const refused = await t.vorstand.post('/tasks', task);
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as any).error).toContain('Lesemodus');
    expect((await t.vorstand.patch('/settings', { admissionsOpen: false })).status).toBe(403);
    expect((await t.vorstand.upload('a.txt', 'a', 'text/plain')).status).toBe(403);
    const outside = await t.app.request('/api/admissions/public/apply', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(outside.status).toBe(403);
    expect(((await outside.json()) as any).error).not.toContain('Abo');

    // reading, signing in and out, the export, and taking access away
    expect((await t.vorstand.get('/tasks')).status).toBe(200);
    expect((await t.vorstand.get('/export')).status).toBe(200);
    expect(await subscriptionOf(t.anna)).toEqual({ readOnly: true });
    const again = await t.as('ben@test.local');
    expect((await again.post('/auth/logout')).status).toBe(200);
    expect((await t.vorstand.patch(`/users/${t.users.ben.id}`, { active: false })).status).toBe(200);

    // booked: the page asks at once
    t.provider.answer = { ...t.provider.answer, phase: 'active', readOnlyFrom: null, periodEnd: inDays(365) };
    expect(await (await t.vorstand.post('/subscription/refresh')).json()).toMatchObject({ readOnly: false, phase: 'active' });
    expect((await t.vorstand.post('/tasks', task)).ok).toBe(true);
  });

  it('holds for the public API and assistants, too', async () => {
    const t = await hosted();
    const created = (await (await t.vorstand.post('/integrations/tokens', { name: 'Test', scopes: null })).json()) as any;
    const headers = { authorization: `Bearer ${created.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    const v1 = (method: string, path: string, body?: unknown) => fetch(`${t.url}/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const tool = async (name: string, args: unknown) => {
      const res = await fetch(`${t.url}/api/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      return { status: res.status, text: await res.text() };
    };
    const task = { title: 'Über die Schnittstelle' };
    expect((await v1('POST', '/tasks', task)).ok).toBe(true);
    await t.lapse();
    expect((await v1('POST', '/tasks', task)).status).toBe(403);
    expect((await v1('GET', '/tasks')).status).toBe(200);
    expect((await tool('list_tasks', {})).text).toContain('Über die Schnittstelle');
    expect((await tool('create_task', task)).text).toContain('Lesemodus');
    expect((await tool('upload_file', { name: 'a.txt', text: 'a' })).text).toContain('Lesemodus');
  });

  it('locks nobody out because the provider is away', async () => {
    const t = await hosted();
    await t.lapse({ phase: 'trial', readOnlyFrom: new Date(Date.now() + 1_500).toISOString() });
    t.provider.status = 500;
    await new Promise((r) => setTimeout(r, 1_600));
    expect(await t.runJob('subscription.refresh')).toContain('500');
    expect((await t.vorstand.post('/tasks', { title: 'Geht noch' })).ok).toBe(true);
    expect((await t.vorstand.post('/subscription/refresh')).status).toBe(502);
    t.provider.status = 200;
    await t.runJob('subscription.refresh');
    expect((await t.vorstand.post('/tasks', { title: 'Geht nicht mehr' })).status).toBe(403);
  });

  it('opens the page of the provider, also while read-only, and no other', async () => {
    const t = await hosted();
    await t.lapse();
    expect(await (await t.vorstand.post('/subscription/session')).json()).toEqual({ url: t.provider.sessionUrl });
    const call = t.provider.calls.at(-1)!;
    expect(call).toMatchObject({ method: 'POST', path: '/api/v1/subscription/session', token: `Bearer ${TOKEN}` });
    expect(Object.keys(JSON.parse(call.body))).toEqual(['children']);
    t.provider.sessionUrl = 'https://example.org/abo';
    expect((await t.vorstand.post('/subscription/session')).status).toBe(502);
  });
});

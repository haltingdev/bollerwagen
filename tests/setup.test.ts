import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { controlOf, requestTo } from './helpers.js';
import { startServer } from './server.js';

const TOKEN = 'einrichtung-test-token-0123456789abcdef';
const hash = (t: string) => createHash('sha256').update(t).digest('hex');
const body = (over: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ token: TOKEN, name: 'Erste Vorständin', email: 'Vorstand@Sonne.example', password: 'sehr-geheim-123', ...over }),
});

/** A server without accounts */
async function fresh(env: Record<string, string> = {}) {
  const { url } = await startServer({ SETUP_TOKEN_HASH: hash(TOKEN), ...env });
  const request = (path: string, init?: RequestInit) => requestTo(url, path, init);
  const accounts = async () => (await controlOf(url)<{ rows: unknown[] }>('/sql', { sql: 'SELECT id FROM users', params: [], method: 'all' })).rows.length;
  return { request, accounts };
}

describe('First set-up with a token', () => {
  it('the right token creates the first account, for the board, and signs it in', async () => {
    const { request } = await fresh();
    expect(await (await request('/api/setup')).json()).toEqual({ open: true });
    const res = await request('/api/setup', body());
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    const me = await (await request('/api/auth/me', { headers: { cookie } })).json();
    expect(me).toMatchObject({ email: 'vorstand@sonne.example', name: 'Erste Vorständin', roles: ['vorstand'] });
    expect(me.permissions).toContain('users.manage');
    // closed from now on, the token is worthless
    expect(await (await request('/api/setup')).json()).toEqual({ open: false });
    expect((await request('/api/setup', body({ email: 'zweite@sonne.example' }))).status).toBe(409);
  });

  it('fills in known details, only with the right token, and takes over the name of the kita', async () => {
    const { request } = await fresh({ SETUP_KITA_NAME: 'Kita Regenbogen', SETUP_CONTACT_NAME: 'Alex Beispiel', SETUP_CONTACT_EMAIL: 'alex@regenbogen.example' });
    expect(await (await request('/api/setup')).json()).toEqual({ open: true });
    expect(await (await request('/api/setup?token=falsches-token-0123456789abcdef')).json()).toEqual({ open: true });
    expect(await (await request(`/api/setup?token=${TOKEN}`)).json()).toEqual({
      open: true,
      prefill: { kitaName: 'Kita Regenbogen', name: 'Alex Beispiel', email: 'alex@regenbogen.example' },
    });
    expect((await request('/api/setup', body({ kitaName: 'Kinderladen Regenbogen' }))).status).toBe(200);
    expect((await (await request('/api/kita/public')).json()).name).toBe('Kinderladen Regenbogen');
    // nothing filled in any more
    expect(await (await request(`/api/setup?token=${TOKEN}`)).json()).toEqual({ open: false });
  });

  it('refuses a wrong token and creates nothing', async () => {
    const { request, accounts } = await fresh();
    expect((await request('/api/setup', body({ token: 'falsches-token-0123456789abcdef' }))).status).toBe(400);
    expect(await accounts()).toBe(0);
    expect(await (await request('/api/setup')).json()).toEqual({ open: true });
  });

  it('is closed without a valid hash and when the token has expired', async () => {
    for (const env of <Record<string, string>[]>[{ SETUP_TOKEN_HASH: '' }, { SETUP_TOKEN_HASH: 'kein-hex' }, { SETUP_TOKEN_EXPIRES_AT: '2020-01-01T00:00:00Z' }]) {
      const { request, accounts } = await fresh(env);
      expect(await (await request('/api/setup')).json(), JSON.stringify(env)).toEqual({ open: false });
      expect((await request('/api/setup', body())).status, JSON.stringify(env)).toBe(409);
      expect(await accounts()).toBe(0);
    }
  });

  it('blocks after repeated wrong tokens', async () => {
    const { request } = await fresh();
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await request('/api/setup', body({ token: `falsch-${i}-0123456789abcdefghij` }))).status;
    expect(last).toBe(429);
  });
});

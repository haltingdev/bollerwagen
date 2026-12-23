import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PW, requestTo, setup, testServer } from './helpers.js';
import { startServer } from './server.js';

const json = (body: unknown, headers: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
});

describe('Origin of writing requests', () => {
  it('refuses POST from another origin, also from a sibling subdomain', async () => {
    const { app } = await setup();
    for (const origin of ['https://evil.example', 'https://andere-kita.example.org', 'null']) {
      const res = await app.request('/api/auth/login', json({ email: 'vorstand@test.local', password: PW }, { origin, host: 'sonne.example.org' }));
      expect(res.status, origin).toBe(403);
      expect(res.headers.get('set-cookie')).toBeNull();
    }
  });

  it('accepts POST from its own origin: the host of the request or APP_URL', async () => {
    const login = (origin: string) => json({ email: 'vorstand@test.local', password: PW }, { origin });
    const { app } = await setup();
    expect((await app.request('/api/auth/login', login(testServer()))).status).toBe(200);

    const { url } = await startServer({ APP_URL: 'http://sonne.example.org' });
    const own = await setup({}, url);
    expect((await own.app.request('/api/auth/login', login('http://sonne.example.org'))).status).toBe(200);
    expect((await own.app.request('/api/auth/login', login(url))).status).toBe(200);
    expect((await own.app.request('/api/auth/login', login('http://mond.example.org'))).status).toBe(403);
  });

  it('looks at Sec-Fetch-Site when Origin is missing', async () => {
    const { app } = await setup();
    const sameSite = await app.request('/api/auth/login', json({ email: 'vorstand@test.local', password: PW }, { 'sec-fetch-site': 'same-site' }));
    expect(sameSite.status).toBe(403);
    const sameOrigin = await app.request('/api/auth/login', json({ email: 'vorstand@test.local', password: PW }, { 'sec-fetch-site': 'same-origin' }));
    expect(sameOrigin.status).toBe(200);
  });

  it('lets reading requests and those without browser headers through', async () => {
    const { app } = await setup();
    expect((await app.request('/api/health', { headers: { origin: 'https://evil.example' } })).status).toBe(200);
    expect((await app.request('/api/auth/login', json({ email: 'vorstand@test.local', password: PW }))).status).toBe(200);
  });
});

describe('Session cookie in production', () => {
  it('is called __Host-kita_session, with Secure and Path=/, without Domain', async () => {
    const token = 'einrichtung-test-token-0123456789abcdef';
    const { url } = await startServer({ KITA_TEST_API: '0', KITA_ENV: 'production', SETUP_TOKEN_HASH: createHash('sha256').update(token).digest('hex') });
    const first = await requestTo(url, '/api/setup', json({ token, name: 'Erste Vorständin', email: 'vorstand@sonne.example', password: PW }));
    expect(first.status).toBe(200);
    const login = await requestTo(url, '/api/auth/login', json({ email: 'vorstand@sonne.example', password: PW }));
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^__Host-kita_session=/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).not.toMatch(/Domain=/i);
  });
});

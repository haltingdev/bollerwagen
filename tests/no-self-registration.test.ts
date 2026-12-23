/**
 * Nobody can create an account or get access without an invitation (ADR 18).
 * Accounts are only created by people with the right to do so (users.manage, members.manage, families.manage …), with a
 * valid invitation, or in the first set-up with its token, as long as there are no accounts.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { count, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { invitations, loginTokens, userRoles, users } from './schema/index.js';
import openapi from '../openapi.json' with { type: 'json' };
import { OPERATIONS } from './catalogue.js';
import { PW, setup } from './helpers.js';
import { startServer } from './server.js';

const json = (body: unknown, cookie?: string) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const fakeToken = () => randomBytes(32).toString('base64url');

/** What somebody without an invitation could send to get an account */
const ATTEMPTS = (): unknown[] => [
  {},
  { email: 'eindringling@example.org', name: 'Eindringling', password: `x-${PW}`, roles: ['vorstand'] },
  { email: 'eindringling@example.org', name: 'Eindringling', password: `x-${PW}`, token: fakeToken(), invite: true },
  { person: { name: 'Eindringling', email: 'eindringling@example.org' }, invite: true, roles: ['vorstand'] },
  { token: fakeToken(), name: 'Eindringling', email: 'eindringling@example.org', password: `x-${PW}`, roleKey: 'vorstand', kind: 'link' },
];

async function counts(db: Awaited<ReturnType<typeof setup>>['db']) {
  return { users: (await db.select({ n: count() }).from(users).get())!.n, roles: (await db.select({ n: count() }).from(userRoles).get())!.n };
}

/** Every operation of the internal and the public API, with 1 for each parameter */
const ROUTES = [
  ...Object.entries(openapi.paths as Record<string, object>).flatMap(([path, methods]) => Object.keys(methods).map((m) => ({ method: m.toUpperCase(), path: `/api${path}` }))),
  ...OPERATIONS.map((o) => ({ method: o.method, path: `/api/v1${o.path}` })),
  { method: 'POST', path: '/api/mcp' },
].map((r) => ({ ...r, path: r.path.replace(/\{[^/]+\}/g, '1') }));

describe('No account without an invitation', () => {
  it('not signed in: no route creates an account or gives a role', async () => {
    const t = await setup();
    const before = await counts(t.db);
    expect(ROUTES.length).toBeGreaterThan(400);
    for (const r of ROUTES)
      for (const body of ATTEMPTS()) {
        const res = await t.app.request(r.path, r.method === 'GET' || r.method === 'HEAD' ? { method: r.method } : { ...json(body), method: r.method });
        // no session cookie for strangers; signing out may delete it
        await res.body?.cancel();
        const cookie = res.headers.get('set-cookie') ?? '';
        if (cookie && !/Max-Age=0|expires=Thu, 01 Jan 1970/i.test(cookie)) throw new Error(`${r.method} ${r.path} sets a cookie without an invitation: ${cookie.split(';')[0]}`);
      }
    expect(await counts(t.db)).toEqual(before);
    expect(await t.db.select().from(users).where(eq(users.email, 'eindringling@example.org')).get()).toBeUndefined();
  }, 120_000);

  it('signed in with the fewest rights, as a guardian: no route does either', async () => {
    const t = await setup();
    const { cookie } = await t.login('eb@test.local');
    const before = await counts(t.db);
    for (const r of ROUTES) {
      if (r.path === '/api/auth/logout') continue; // would end the session
      for (const body of ATTEMPTS()) {
        const res = await t.app.request(r.path, r.method === 'GET' || r.method === 'HEAD' ? { method: r.method, headers: { cookie: cookie! } } : { ...json(body, cookie), method: r.method });
        // a stream would stay open
        await res.body?.cancel();
      }
    }
    expect(await counts(t.db)).toEqual(before);
  }, 120_000);

  it('registering takes a valid invitation, everything else is refused', async () => {
    const t = await setup();
    const before = await counts(t.db);
    const v = await t.as('vorstand@test.local');
    const reg = (body: Record<string, unknown>) => t.app.request('/api/auth/register', json({ name: 'Eindringling', email: 'eindringling@example.org', password: `x-${PW}`, ...body }));

    // missing, empty, too short, invented, manipulated
    for (const token of [undefined, '', 'x', fakeToken(), `${fakeToken()}'; --`, 'A'.repeat(200), 'A'.repeat(201)]) expect((await reg(token === undefined ? {} : { token })).status).toBe(400);

    // the token of a sign-in link is no invitation
    const loginToken = fakeToken();
    await t.db.insert(loginTokens).values({ id: createHash('sha256').update(loginToken).digest('hex'), userId: 1, expiresAt: new Date(Date.now() + 60_000) }).run();
    expect((await reg({ token: loginToken })).status).toBe(400);

    // used, revoked, expired
    const link = async () => {
      const r = (await (await v.post('/invite-links', { roleKey: 'mitarbeiter' })).json()) as { id: number; url: string };
      return { id: r.id, token: r.url.split('token=')[1]! };
    };
    const used = await link();
    expect((await reg({ token: used.token, email: 'erlaubt@example.org' })).status).toBe(200);
    expect((await reg({ token: used.token })).status).toBe(400);
    const revoked = await link();
    await v.del(`/invite-links/${revoked.id}`);
    expect((await reg({ token: revoked.token })).status).toBe(400);
    const expired = await link();
    await t.db.update(invitations).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(invitations.id, expired.id)).run();
    expect((await reg({ token: expired.token })).status).toBe(400);

    // a link for the board, which the API would not create: refused when used, too
    const sneaky = fakeToken();
    await t.db.insert(invitations).values({ tokenHash: createHash('sha256').update(sneaky).digest('hex'), kind: 'link', roleKey: 'vorstand', createdAt: new Date(), expiresAt: new Date(Date.now() + 60_000) }).run();
    expect((await reg({ token: sneaky, email: 'vorstand-per-link@example.org' })).status).toBe(400);
    expect(await t.db.select().from(users).where(eq(users.email, 'vorstand-per-link@example.org')).get()).toBeUndefined();

    // one account more: the one with the valid link
    expect(await counts(t.db)).toEqual({ users: before.users + 1, roles: before.roles + 1 });
    expect(await t.db.select().from(users).where(eq(users.email, 'eindringling@example.org')).get()).toBeUndefined();
  });

  it('a link used several times at once gives one account', async () => {
    const t = await setup();
    const v = await t.as('vorstand@test.local');
    const { url } = (await (await v.post('/invite-links', { roleKey: 'mitarbeiter' })).json()) as { url: string };
    const token = url.split('token=')[1]!;
    const before = (await counts(t.db)).users;
    const results = await Promise.all(
      ['a', 'b', 'c', 'd', 'e'].map((x) => t.app.request('/api/auth/register', json({ token, name: x, email: `${x}@example.org`, password: `x-${PW}` }))),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await counts(t.db)).users).toBe(before + 1);
  });

  it('the invitation to an account ends when it is deactivated; without a password nobody signs in', async () => {
    const t = await setup();
    const v = await t.as('vorstand@test.local');
    await v.post('/users', { email: 'neu@example.org', name: 'Neu', roles: [] });
    const token = t.mailer.sent.at(-1)!.text.match(/token=([\w-]+)/)![1]!;
    // no password yet: an empty one does not work either
    expect((await t.login('neu@example.org', '')).res.status).toBe(401);
    const id = (await t.db.select().from(users).where(eq(users.email, 'neu@example.org')).get())!.id;
    await v.patch(`/users/${id}`, { active: false });
    expect((await t.app.request('/api/auth/register', json({ token, name: 'Neu', password: `x-${PW}` }))).status).toBe(400);
  });

  it('first set-up: once there are accounts, even the right token creates none', async () => {
    const token = fakeToken();
    const { url } = await startServer({ SETUP_TOKEN_HASH: createHash('sha256').update(token).digest('hex') });
    const t = await setup({}, url);
    const before = await counts(t.db);
    const res = await t.app.request('/api/setup', json({ token, name: 'Eindringling', email: 'eindringling@example.org', password: `x-${PW}` }));
    expect(res.status).toBe(409);
    expect(await counts(t.db)).toEqual(before);
  });

  it('in the code, accounts are created only in the known, protected places', () => {
    const src = join(import.meta.dirname, '../server/src');
    const sources = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.rs'));
    /** files whose code, without the unit tests at the end, contains this */
    const hits = (re: RegExp) => sources.filter((f) => re.test(readFileSync(join(src, f), 'utf8').split(/#\[cfg\(test\)\]\n(?:#\[[^\n]*\]\n)*mod /)[0]!)).sort();
    // A new place? Check on purpose that it is behind a sign-in and a right, or behind an invitation, and add it here.
    // demo.rs: a command for an empty database, refuses in production.
    // import.rs: behind the right import.run, people without sign-in. setup.rs: only with the setup token.
    // testing.rs: only on the test server, which does not start in production.
    expect(hits(/INSERT INTO users\b/)).toEqual(['demo.rs', 'import.rs', 'integrations/mod.rs', 'invitations.rs', 'people.rs', 'setup.rs', 'testing.rs', 'users.rs']);
    // commands.rs: only whoever runs the server
    expect(hits(/\bcreate_user\(/)).toEqual(['commands.rs', 'testing.rs', 'users.rs']);
  });
});

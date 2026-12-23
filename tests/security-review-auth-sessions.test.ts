/**
 * From the security review before the code became public: sign-in, sessions, invitations and roles.
 * Only made-up data.
 */
import { describe, expect, it } from 'vitest';
import { PW, setup } from './helpers.js';
import { startServer } from './server.js';

const pw = (who: string) => `${who}-${PW}`;
const json = (body: unknown, headers: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
});
const inviteToken = (text: string) => text.match(/\/registrieren\?token=([\w-]+)/)![1]!;
const linkToken = (text: string) => text.match(/\/login\/link\?token=([\w-]+)/)![1]!;

describe('review auth: a changed mail address', () => {
  it('ends the sessions of the person, also when the board changes it under /api/users (ADR 18)', async () => {
    const t = await setup();
    const v = await t.as('vorstand@test.local');
    const anna = await t.as('anna@test.local');
    expect((await anna.get('/auth/me')).status).toBe(200);
    expect((await v.patch(`/users/${t.users.anna.id}`, { email: 'anna-neu@test.local' })).status).toBe(200);
    // the same change under /api/people/:id ends them; this route does not
    expect((await anna.get('/auth/me')).status).toBe(401);
  });

  it('makes the open invitation that went to the old address invalid', async () => {
    const t = await setup();
    const v = await t.as('vorstand@test.local');
    // a typing mistake: the invitation goes to a stranger
    const created = await v.post('/users', { email: 'nora@fremde-domain.example', name: 'Nora', roles: ['mitarbeiter', 'leitung'] });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: number };
    const token = inviteToken(t.mailer.sent.find((m) => m.to.includes('nora@fremde-domain.example'))!.text);
    // the board corrects the address
    expect((await v.patch(`/users/${id}`, { email: 'nora@richtig.example' })).status).toBe(200);
    // the stranger still holds a link that sets the password of Nora's account and signs in
    const res = await t.app.request('/api/auth/register', json({ token, name: 'Nora', password: pw('fremd') }));
    expect(res.status).toBe(400);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('makes sign-in links and codes that went to the old address invalid', async () => {
    const t = await setup();
    const v = await t.as('vorstand@test.local');
    expect((await t.app.request('/api/auth/link', json({ email: 'eb@test.local' }))).status).toBe(200);
    await t.app.outbox.flush();
    const token = linkToken(t.mailer.sent.at(-1)!.text);
    expect((await v.patch(`/people/${t.users.eb.id}`, { email: 'eb-neu@test.local' })).status).toBe(200);
    const res = await t.app.request('/api/auth/link/verify', json({ token }));
    expect(res.status).toBe(400);
    expect(res.headers.get('set-cookie')).toBeNull();
  });
});

describe('review auth: a new password by invitation', () => {
  it('ends the sessions that existed before, like every other way to set a password', async () => {
    const t = await setup();
    const v = await t.as('vorstand@test.local');
    const before = await t.as('anna@test.local');
    // "send the invitation again" is the way to give somebody a new password
    expect((await v.post(`/users/${t.users.anna.id}/invite`)).status).toBe(200);
    const token = inviteToken(t.mailer.sent.at(-1)!.text);
    expect((await t.app.request('/api/auth/register', json({ token, name: 'anna', password: pw('anna') }))).status).toBe(200);
    expect((await before.get('/auth/me')).status).toBe(401);
  });
});

describe('review auth: sign-in codes', () => {
  it('only the code of the newest mail is valid, so that asking for more mails does not make guessing easier', async () => {
    const t = await setup();
    const codes: string[] = [];
    for (let i = 0; i < 2; i++) {
      expect((await t.app.request('/api/auth/link', json({ email: 'anna@test.local' }))).status).toBe(200);
      await t.app.outbox.flush();
      codes.push(t.mailer.sent.at(-1)!.subject.match(/\d{6}/)![0]);
    }
    // made-up codes can collide once in a million runs
    if (codes[0] !== codes[1]) {
      const old = await t.app.request('/api/auth/link/code', json({ email: 'anna@test.local', code: codes[0] }));
      expect(old.status).toBe(400);
    }
  });
});

describe('review auth: limits per client', () => {
  it('addresses from one IPv6 /64 share the limit of 30 failures', async () => {
    const { url } = await startServer({ TRUST_PROXY: '1' });
    const statuses: number[] = [];
    for (let i = 1; i <= 31; i++) {
      const res = await fetch(`${url}/api/auth/login`, json({ email: `niemand-${i}@test.local`, password: 'falsch-falsch' }, { 'x-forwarded-for': `2001:db8:1:2::${i.toString(16)}` }));
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 30).every((s) => s === 401)).toBe(true);
    expect(statuses[30]).toBe(429);
  });

  it('wrong set-up tokens of a stranger do not lock the set-up for the person with the right token', async () => {
    const token = 'review-einrichtung-token-0123456789';
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    const hex = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
    const { url } = await startServer({ KITA_TEST_API: '0', TRUST_PROXY: '1', SETUP_TOKEN_HASH: hex });
    const body = (tok: string) => ({ token: tok, name: 'Vera', email: 'vera@test.local', password: pw('vera'), kitaName: 'Kita Probe' });
    for (let i = 0; i < 5; i++) {
      const res = await fetch(`${url}/api/setup`, json(body(`falsch-falsch-falsch-falsch-${i}`), { 'x-forwarded-for': '198.51.100.7' }));
      expect(res.status).toBe(400);
    }
    const res = await fetch(`${url}/api/setup`, json(body(token), { 'x-forwarded-for': '203.0.113.9' }));
    expect(res.status).toBe(200);
  });
});

describe('review auth: the last member of the board', () => {
  it('two board members who remove each other at the same moment leave one of them', async () => {
    for (let round = 0; round < 15; round++) {
      const t = await setup();
      const second = await t.createUser({ email: 'zweite@test.local', password: PW, roles: ['vorstand'] });
      // `admin` has user management by the default rules, too: take it out, so that only the two count
      await t.db.run(`DELETE FROM user_roles WHERE role_key = 'admin'`);
      const a = await t.as('vorstand@test.local');
      const b = await t.as('zweite@test.local');
      await Promise.all([a.put(`/users/${second.id}/roles`, { roles: ['mitarbeiter'] }), b.put(`/users/${t.users.vorstand.id}/roles`, { roles: ['mitarbeiter'] })]);
      const left = (await t.db.all(`SELECT user_id FROM user_roles WHERE role_key = 'vorstand'`)) as unknown[];
      expect(left.length, `round ${round}`).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('review auth: roles are given by the board only', () => {
  it('an import does not hand out the role of the head without user management', async () => {
    const t = await setup();
    await t.createUser({ email: 'lea@test.local', password: PW, roles: ['leitung'] });
    const lea = await t.as('lea@test.local');
    // the head may not manage accounts
    expect((await lea.put(`/users/${t.users.anna.id}/roles`, { roles: ['mitarbeiter', 'leitung'] })).status).toBe(403);
    // the import does it for her: for an existing colleague and for an address of her choice
    const r = await lea.post('/import', {
      kind: 'team',
      headers: ['Name', 'E-Mail', 'Rolle'],
      rows: [
        ['Anna', 'anna@test.local', 'Leitung'],
        ['Neu', 'zweitkonto@fremd.example', 'Leitung'],
      ],
      mapping: ['person.name', 'person.email', 'person.role'],
      createGroups: false,
    });
    expect([201, 403]).toContain(r.status);
    const roles = (await t.db.all(
      `SELECT u.email, r.role_key FROM user_roles r JOIN users u ON u.id = r.user_id WHERE r.role_key = 'leitung' AND u.email != 'lea@test.local'`,
    )) as unknown[];
    expect(roles).toEqual([]);
  });
});

describe('review auth: invitation links', () => {
  it('give no role that manages accounts, whatever the role is called (ADR 18: never the board by link)', async () => {
    const t = await setup();
    const v = await t.as('vorstand@test.local');
    expect((await v.put('/settings/permissions', { matrix: { leitung: ['users.manage', 'calendar.view'] } })).status).toBe(200);
    const res = await v.post('/invite-links', { roleKey: 'leitung' });
    expect(res.status).toBe(400);
  });
});

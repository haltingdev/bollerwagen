/** Sign-in, session, `/auth/me` and the inbox */
import { describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { notifications, sessions, users } from './schema/index.js';
import { defaultPermissions } from './permissions.js';
import { PW, setup } from './helpers.js';

const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('Health', () => {
  it('reports the state without sign-in', async () => {
    const t = await setup();
    const res = await t.app.request('/api/health');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, database: { status: 'ok' } });
    expect(body.database.migrations).toBeGreaterThan(20);
    expect(body.database.lastMigration).toMatch(/^\d{4}_/);
  });
});

describe('Sign-in and session', () => {
  it('wrong password and unknown address: same answer, no session', async () => {
    const t = await setup();
    for (const body of [
      { email: 'anna@test.local', password: 'falsch-falsch' },
      { email: 'niemand@test.local', password: PW },
    ]) {
      const res = await t.app.request('/api/auth/login', json(body));
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'E-Mail oder Passwort falsch' });
      expect(res.headers.get('set-cookie')).toBeNull();
    }
    expect(await t.db.$count(sessions)).toBe(0);
  });

  it("signing in sets a session cookie; case and spaces in the address don't matter", async () => {
    const t = await setup();
    const res = await t.app.request('/api/auth/login', json({ email: '  Anna@Test.Local ', password: PW }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toMatch(/^kita_session=[A-Za-z0-9_-]{43};/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//);
    // only the hash of the token is stored, valid for 30 days
    const [row] = await t.db.select().from(sessions).all();
    expect(row!.id).toMatch(/^[0-9a-f]{64}$/);
    expect(row!.userId).toBe(t.users.anna.id);
    const days = (row!.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
  });

  it('/auth/me: person, roles and permissions; 401 without a session', async () => {
    const t = await setup();
    const none = await t.app.request('/api/auth/me');
    expect(none.status).toBe(401);
    expect(await none.json()).toEqual({ error: 'Nicht angemeldet' });

    for (const who of ['vorstand', 'anna', 'eb', 'admin'] as const) {
      const me = await (await (await t.as(`${who}@test.local`)).get('/auth/me')).json();
      const u = t.users[who];
      expect({ ...me, permissions: me.permissions.sort() }).toEqual({ id: u.id, email: u.email, name: u.name, roles: u.roles, permissions: defaultPermissions(u.roles), teamGroupIds: [] });
    }
  });

  it('permissions follow the matrix and the areas the Kita switched off', async () => {
    const t = await setup();
    await t.db.run(sql`insert into app_settings (key, value) values ('rolePermissions', ${JSON.stringify({ mitarbeiter: ['wiki.view', 'tasks.create', 'gibt.es.nicht'] })})`);
    await t.db.run(sql`insert into app_settings (key, value) values ('modulesOff', ${JSON.stringify(['wiki'])})`);
    const anna = await t.as('anna@test.local');
    expect((await (await anna.get('/auth/me')).json()).permissions).toEqual(['tasks.create']);
    // the board always keeps user management, settings and data export
    await t.db.run(sql`update app_settings set value = ${JSON.stringify({ vorstand: [] })} where key = 'rolePermissions'`);
    const vorstand = await t.as('vorstand@test.local');
    const others = defaultPermissions(['erziehungsberechtigt', 'vereinsmitglied']).filter((p) => !p.startsWith('wiki.'));
    expect((await (await vorstand.get('/auth/me')).json()).permissions.sort()).toEqual([...others, 'data.export', 'settings.manage', 'users.manage'].sort());
  });

  it('signing out ends the session; expired sessions and deactivated people are refused', async () => {
    const t = await setup();
    const anna = await t.as('anna@test.local');
    expect((await anna.get('/auth/me')).status).toBe(200);
    expect(await (await anna.post('/auth/logout')).json()).toEqual({ ok: true });
    expect((await anna.get('/auth/me')).status).toBe(401);
    expect(await t.db.$count(sessions)).toBe(0);

    const ben = await t.as('ben@test.local');
    await t.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.userId, t.users.ben.id)).run();
    expect((await ben.get('/auth/me')).status).toBe(401);

    const eb = await t.as('eb@test.local');
    await t.db.update(users).set({ active: false }).where(eq(users.id, t.users.eb.id)).run();
    expect((await eb.get('/auth/me')).status).toBe(401);
    expect((await t.login('eb@test.local')).res.status).toBe(401);
  });

  it('new accounts can sign in, but not without a password', async () => {
    const t = await setup();
    const lea = await t.createUser({ email: 'lea@test.local', name: 'Lea', password: PW, roles: ['leitung'] });
    expect(lea).toMatchObject({ email: 'lea@test.local', name: 'Lea', active: true, hasLogin: true, roles: ['leitung'] });
    expect((await (await (await t.as('lea@test.local')).get('/auth/me')).json()).roles).toEqual(['leitung']);
    const withoutPassword = await t.createUser({ email: 'kontakt@test.local', name: 'Kontakt', roles: ['erziehungsberechtigt'] });
    expect(withoutPassword.hasLogin).toBe(false);
    expect((await t.login('kontakt@test.local', '')).res.status).toBe(401);
  });
});

describe('Inbox', () => {
  it('own entries, newest first, count unread, mark as read', async () => {
    const t = await setup();
    const add = (userId: number, title: string) =>
      t.db.insert(notifications).values({ userId, category: 'urlaub', kind: 'vacation.decided', title, link: '/urlaub' }).returning().get();
    const a1 = await add(t.users.anna.id, 'eins');
    const a2 = await add(t.users.anna.id, 'zwei');
    const foreign = await add(t.users.ben.id, 'für Ben');
    const anna = await t.as('anna@test.local');

    const list = await (await anna.get('/notifications')).json();
    expect(list.unread).toBe(2);
    expect(list.items.map((n: { title: string }) => n.title)).toEqual(['zwei', 'eins']);
    expect(list.items[0]).toEqual({
      id: a2.id,
      userId: t.users.anna.id,
      category: 'urlaub',
      kind: 'vacation.decided',
      subjectId: null,
      title: 'zwei',
      body: null,
      link: '/urlaub',
      createdAt: a2.createdAt,
      readAt: null,
    });
    expect((await (await anna.get(`/notifications?before=${a2.id}`)).json()).items.map((n: { id: number }) => n.id)).toEqual([a1.id]);

    expect(await (await anna.post(`/notifications/${a1.id}/read`)).json()).toEqual({ unread: 1 });
    // the entry of somebody else stays untouched
    expect(await (await anna.post(`/notifications/${foreign.id}/read`)).json()).toEqual({ unread: 1 });
    expect((await t.db.select().from(notifications).where(eq(notifications.id, foreign.id)).get())!.readAt).toBeNull();
    expect(await (await anna.get('/notifications/unread')).json()).toEqual({ unread: 1 });
    expect(await (await anna.post('/notifications/read-all')).json()).toEqual({ unread: 0 });
    expect((await (await anna.get('/notifications')).json()).items.every((n: { readAt: string | null }) => n.readAt)).toBe(true);

    expect((await t.app.request('/api/notifications')).status).toBe(401);
  });
});

import { describe, expect, it } from 'vitest';
import { PW, setup } from './helpers.js';

describe('Sign-in', () => {
  it('sign in, me, sign out', async () => {
    const t = await setup();
    const { res, cookie } = await t.login('ANNA@test.local ', PW);
    expect(res.status).toBe(200);
    const me = await t.app.request('/api/auth/me', { headers: { cookie: cookie! } });
    expect(await me.json()).toMatchObject({ email: 'anna@test.local', roles: ['mitarbeiter'] });
    await t.app.request('/api/auth/logout', { method: 'POST', headers: { cookie: cookie! } });
    expect((await t.app.request('/api/auth/me', { headers: { cookie: cookie! } })).status).toBe(401);
  });

  it('wrong password and unknown e-mail address: 401', async () => {
    const t = await setup();
    expect((await t.login('anna@test.local', 'falsch-falsch')).res.status).toBe(401);
    expect((await t.login('niemand@test.local', PW)).res.status).toBe(401);
  });

  it('change the password', async () => {
    const t = await setup();
    const anna = await t.as('anna@test.local');
    expect((await anna.put('/auth/password', { currentPassword: 'x', newPassword: 'neues-passwort-1' })).status).toBe(400);
    expect((await anna.put('/auth/password', { currentPassword: PW, newPassword: 'neues-passwort-1' })).status).toBe(200);
    expect((await t.login('anna@test.local', 'neues-passwort-1')).res.status).toBe(200);
  });
});

describe('Managing users', () => {
  it("the board manages users, others can't", async () => {
    const t = await setup();
    expect((await (await t.as('eb@test.local')).get('/users')).status).toBe(403);
    expect((await (await t.as('anna@test.local')).get('/users')).status).toBe(403);
    const admin = await t.as('vorstand@test.local');
    const list = await (await admin.get('/users')).json();
    expect(list).toHaveLength(5);
    expect(list.find((u: any) => u.email === 'vorstand@test.local').roles.sort()).toEqual(['erziehungsberechtigt', 'vereinsmitglied', 'vorstand']);
  });

  it('create a user with several roles, change roles, deactivate', async () => {
    const t = await setup();
    const admin = await t.as('admin@test.local');
    const res = await admin.post('/users', { email: 'Neu@Test.local', name: 'Neu', password: PW, roles: ['erziehungsberechtigt', 'vereinsmitglied'] });
    expect(res.status).toBe(201);
    const u = await res.json();
    expect(u).toMatchObject({ email: 'neu@test.local', roles: ['erziehungsberechtigt', 'vereinsmitglied'], active: true });

    expect((await admin.post('/users', { email: 'neu@test.local', name: 'X', password: PW })).status).toBe(409);
    expect((await admin.put(`/users/${u.id}/roles`, { roles: ['gibtsnicht'] })).status).toBe(400);

    const upd = await (await admin.put(`/users/${u.id}/roles`, { roles: ['mitarbeiter'] })).json();
    expect(upd.roles).toEqual(['mitarbeiter']);

    const created = await t.as('neu@test.local');
    await admin.patch(`/users/${u.id}`, { active: false });
    expect((await created.get('/auth/me')).status).toBe(401);
    expect((await t.login('neu@test.local')).res.status).toBe(401);
  });

  it("admins can't lock themselves out", async () => {
    const t = await setup();
    const admin = await t.as('admin@test.local');
    expect((await admin.put(`/users/${t.users.admin.id}/roles`, { roles: ['erziehungsberechtigt'] })).status).toBe(400);
    expect((await admin.patch(`/users/${t.users.admin.id}`, { active: false })).status).toBe(400);
  });

  it('create further roles', async () => {
    const t = await setup();
    const admin = await t.as('admin@test.local');
    expect((await admin.post('/roles', { key: 'kassenwart', label: 'Kassenwart' })).status).toBe(201);
    expect((await admin.post('/roles', { key: 'kassenwart', label: 'X' })).status).toBe(409);
    const roles = await (await (await t.as('eb@test.local')).get('/roles')).json();
    expect(roles.map((r: any) => r.key)).toContain('kassenwart');
  });
});

describe('Format of errors', () => {
  it('validation errors and unknown paths answer with { error }', async () => {
    const t = await setup();
    const res = await t.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(typeof body.error).toBe('string');
    expect(body.error).toMatch(/^email: /);
    expect((await t.app.request('/api/gibtsnicht')).status).toBe(404);
    // a known path with another method is just as unknown
    const vorstand = await t.as('vorstand@test.local');
    const wrong = await vorstand.put('/auth/me');
    expect(wrong.status).toBe(404);
    expect((await wrong.json()).error).toBe('Nicht gefunden');
  });

  it('against locking everybody out: the last active board member, your own user management', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const self = t.users.vorstand.id;
    // can't take user management away from yourself
    expect((await vorstand.put(`/users/${self}/roles`, { roles: ['erziehungsberechtigt'] })).status).toBe(400);
    // last active board member: neither lose the role (through others) nor be deactivated
    const admin = await t.as('admin@test.local');
    expect((await admin.put(`/users/${self}/roles`, { roles: ['erziehungsberechtigt'] })).status).toBe(409);
    expect((await admin.patch(`/users/${self}`, { active: false })).status).toBe(409);
    // both work with a successor
    await admin.put(`/users/${t.users.anna.id}/roles`, { roles: ['mitarbeiter', 'vorstand'] });
    expect((await admin.put(`/users/${self}/roles`, { roles: ['erziehungsberechtigt'] })).status).toBe(200);
    expect((await (await t.as('anna@test.local')).get('/users')).status).toBe(200);
  });

  it('the board keeps user management and settings even if the matrix is changed', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const m = (await (await vorstand.get('/settings/permissions')).json());
    expect(m.locked.vorstand).toEqual(['users.manage', 'settings.manage', 'data.export']);
    expect(m.locked.admin).toBeUndefined();
    expect((await (await vorstand.get('/roles')).json()).find((r: any) => r.key === 'admin')).toMatchObject({ builtin: false });
    await vorstand.put('/settings/permissions', { matrix: { ...m.matrix, vorstand: [] } });
    const me = await (await vorstand.get('/auth/me')).json();
    expect(me.permissions).toEqual(expect.arrayContaining(['users.manage', 'settings.manage']));
  });

  it('deleting a user removes personal data and keeps shared content', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    // leave of Anna, entered by the board (created_by has no ON DELETE from an old migration)
    expect((await vorstand.post('/vacation/requests', { userId: t.users.anna.id, startDate: '2027-03-03', endDate: '2027-03-03', approve: true })).status).toBe(201);
    const ev = await (await vorstand.post('/events', { title: 'Fest', startDate: '2027-06-05' })).json();

    expect((await vorstand.del(`/users/${t.users.vorstand.id}`)).status).toBe(400); // not yourself
    expect((await (await t.as('anna@test.local')).del(`/users/${t.users.ben.id}`)).status).toBe(403);

    // Anna: her leave is deleted with her
    expect((await vorstand.del(`/users/${t.users.anna.id}`)).status).toBe(204);
    expect((await vorstand.get(`/users/${t.users.anna.id}`)).status).toBe(404);
    expect((await t.login('anna@test.local')).cookie).toBeFalsy();

    // a second board member deletes the first: the event stays without an author
    const ben = await t.as('ben@test.local');
    await vorstand.put(`/users/${t.users.ben.id}/roles`, { roles: ['mitarbeiter', 'vorstand'] });
    expect((await ben.del(`/users/${t.users.vorstand.id}`)).status).toBe(204);
    expect((await ben.get(`/events/${ev.id}`)).status).toBe(200);
    // the last board member stays
    expect((await (await t.as('admin@test.local')).del(`/users/${t.users.ben.id}`)).status).toBe(409);
  });
});

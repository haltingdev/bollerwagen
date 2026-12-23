import { describe, expect, it } from 'vitest';
import { PW, setup } from './helpers.js';

const newPerson = (name: string, email: string, extra: Record<string, unknown> = {}) => ({
  name,
  email,
  phone: '0221 123',
  street: 'Kitaweg 1',
  postalCode: '50667',
  city: 'Köln',
  ...extra,
});

describe('Members', () => {
  it('add a new person as a member: no sign-in, with personal data and membership', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const res = await vorstand.post('/members', {
      person: newPerson('Mara Mitglied', 'Mara@Test.local'),
      membership: { memberNumber: 'M-001', type: 'foerdernd', joinedAt: '2026-01-01' },
    });
    expect(res.status).toBe(201);
    const m = await res.json();
    expect(m).toMatchObject({
      name: 'Mara Mitglied',
      email: 'mara@test.local',
      hasLogin: false,
      city: 'Köln',
      roles: ['vereinsmitglied'],
      status: 'aktiv',
      membership: { memberNumber: 'M-001', type: 'foerdernd', joinedAt: '2026-01-01' },
    });
    // can't sign in
    expect((await t.login('mara@test.local', '')).res.status).toBe(401);
    expect((await t.login('mara@test.local', 'irgendwas-123')).res.status).toBe(401);

    // same e-mail address: points to the existing person
    const dup = await vorstand.post('/members', { person: newPerson('X', 'mara@test.local') });
    expect(dup.status).toBe(409);
    expect((await dup.json()).error).toMatch(/Bestehende Person/);
    // same member number
    expect((await vorstand.post('/members', { userId: t.users.anna.id, membership: { memberNumber: 'M-001' } })).status).toBe(409);
  });

  it('existing person as a member, edit, leave, remove', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const res = await vorstand.post('/members', { userId: t.users.anna.id });
    expect(res.status).toBe(201);
    expect((await res.json()).membership.joinedAt).toBeTruthy(); // default: today
    expect((await vorstand.post('/members', { userId: t.users.anna.id })).status).toBe(409);

    const upd = await (await vorstand.patch(`/members/${t.users.anna.id}`, { leftAt: '2020-12-31', memberNumber: 'M-7' })).json();
    expect(upd).toMatchObject({ status: 'ausgetreten', membership: { leftAt: '2020-12-31', memberNumber: 'M-7' } });

    const list = await (await vorstand.get('/members')).json();
    expect(list.map((m: any) => m.name).sort()).toEqual(['anna', 'vorstand']);

    expect((await vorstand.del(`/members/${t.users.anna.id}`)).status).toBe(204);
    expect((await (await vorstand.get('/members')).json()).map((m: any) => m.name)).toEqual(['vorstand']);
  });

  it('only board and admin', async () => {
    const t = await setup();
    expect((await (await t.as('anna@test.local')).get('/members')).status).toBe(403);
    expect((await (await t.as('admin@test.local')).get('/members')).status).toBe(200);
  });
});

describe('Children and guardians', () => {
  it('create a child, assign new and existing guardians', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const sonnen = await (await vorstand.post('/groups', { name: 'Sonnen' })).json();
    const kid = await (
      await vorstand.post('/families/children', { firstName: 'Mia', lastName: 'Muster', birthDate: '2023-04-12', groupId: sonnen.id, careHours: 35, startDate: '' })
    ).json();
    expect(kid).toMatchObject({ firstName: 'Mia', group: { name: 'Sonnen' }, careHours: 35, startDate: null, guardians: [] });
    expect((await vorstand.post('/families/children', { firstName: '', lastName: 'X' })).status).toBe(400);
    expect((await vorstand.post('/families/children', { firstName: 'A', lastName: 'B', birthDate: '2023-02-30' })).status).toBe(400);

    // a new person as guardian of the child
    const g = await (
      await vorstand.post('/families/guardians', { person: newPerson('Marta Muster', 'marta@test.local'), childId: kid.id, relation: 'Mutter' })
    ).json();
    expect(g).toMatchObject({ name: 'Marta Muster', hasLogin: false, roles: ['erziehungsberechtigt'], children: [{ firstName: 'Mia', relation: 'Mutter' }] });

    // an existing person (the board member is a guardian already)
    const linked = await (await vorstand.put(`/families/children/${kid.id}/guardians/${t.users.vorstand.id}`, { relation: 'Vater' })).json();
    expect(linked.guardians.map((x: any) => [x.name, x.relation])).toEqual([
      ['Marta Muster', 'Mutter'],
      ['vorstand', 'Vater'],
    ]);

    // Ben (staff) gets the role by being assigned
    await vorstand.put(`/families/children/${kid.id}/guardians/${t.users.ben.id}`, { relation: 'Onkel' });
    const me = await (await (await t.as('ben@test.local')).get('/auth/me')).json();
    expect(me.roles).toContain('erziehungsberechtigt');

    const detail = await (await (await t.as('anna@test.local')).get(`/families/children/${kid.id}`)).json();
    expect(detail.guardians.find((x: any) => x.name === 'Marta Muster').phone).toBe('0221 123');

    // remove the assignment, delete the child
    expect((await vorstand.del(`/families/children/${kid.id}/guardians/${t.users.ben.id}`)).status).toBe(200);
    expect((await vorstand.del(`/families/children/${kid.id}`)).status).toBe(204);
    const guardians = await (await vorstand.get('/families/guardians')).json();
    expect(guardians.find((x: any) => x.name === 'Marta Muster').children).toEqual([]);
  });

  it("staff look, the head edits, guardians can't", async () => {
    const t = await setup();
    await t.createUser({ email: 'lea@test.local', name: 'lea', password: PW, roles: ['mitarbeiter', 'leitung'] });
    const anna = await t.as('anna@test.local');
    const lea = await t.as('lea@test.local');
    const eb = await t.as('eb@test.local');

    expect((await anna.get('/families/children')).status).toBe(200);
    expect((await anna.get('/families/guardians')).status).toBe(200);
    expect((await anna.post('/families/children', { firstName: 'A', lastName: 'B' })).status).toBe(403);
    expect((await lea.post('/families/children', { firstName: 'A', lastName: 'B' })).status).toBe(201);
    expect((await eb.get('/families/children')).status).toBe(403);
    expect((await lea.get('/members')).status).toBe(403);
  });
});

describe('Personal data', () => {
  it('view and edit with the right permissions', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const anna = await t.as('anna@test.local');
    const ebId = t.users.eb.id;

    // staff see guardians, but can't change them
    const view = await (await anna.get(`/people/${ebId}`)).json();
    expect(view).toMatchObject({ isGuardian: true, canEdit: false, children: [] });
    expect((await anna.patch(`/people/${ebId}`, { phone: '1' })).status).toBe(403);
    // staff don't see the personal data of other staff
    expect((await anna.get(`/people/${t.users.ben.id}`)).status).toBe(403);
    // your own data is visible
    expect((await anna.get(`/people/${t.users.anna.id}`)).status).toBe(200);

    const upd = await (await vorstand.patch(`/people/${ebId}`, { name: 'Emil Weber', phone: '0170 555', city: '' })).json();
    expect(upd).toMatchObject({ name: 'Emil Weber', phone: '0170 555', city: null });
    expect((await vorstand.patch(`/people/${ebId}`, { email: 'anna@test.local' })).status).toBe(409);

    const found = await (await vorstand.get('/people?q=weber')).json();
    expect(found).toEqual([{ id: ebId, name: 'Emil Weber', email: 'eb@test.local', roles: ['erziehungsberechtigt'] }]);
    expect((await anna.get('/people?q=a')).status).toBe(403);
  });

  it('the list of users shows who can sign in', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    await vorstand.post('/members', { person: newPerson('Ohne Login', 'ohne@test.local') });
    const users = await (await (await t.as('admin@test.local')).get('/users')).json();
    expect(users.find((u: any) => u.email === 'ohne@test.local').hasLogin).toBe(false);
    expect(users.find((u: any) => u.email === 'anna@test.local').hasLogin).toBe(true);
  });
});

describe('Changing the e-mail address of a person', () => {
  it('without managing accounts only for people with no further role; audited, and signs them out', async () => {
    const t = await setup();
    await t.createUser({ email: 'lea@test.local', name: 'lea', password: PW, roles: ['mitarbeiter', 'leitung'] });
    const leitung = await t.as('lea@test.local');
    const vorstand = await t.as('vorstand@test.local');

    // the board member is a guardian, too: the head may edit personal data, but not the address (account takeover)
    const takeover = await leitung.patch(`/people/${t.users.vorstand.id}`, { email: 'lea-zweit@test.local' });
    expect(takeover.status).toBe(403);
    expect((await (await vorstand.get(`/people/${t.users.vorstand.id}`)).json()).email).toBe('vorstand@test.local');
    // adding the role afterwards doesn't open that way either
    expect((await leitung.post('/families/guardians', { userId: t.users.anna.id })).status).toBe(201);
    expect((await leitung.patch(`/people/${t.users.anna.id}`, { email: 'lea-zweit@test.local' })).status).toBe(403);
    // sending the unchanged address is allowed
    expect((await leitung.patch(`/people/${t.users.vorstand.id}`, { email: 'vorstand@test.local', phone: '0221 9' })).status).toBe(200);

    // only a guardian: allowed, audited, sessions end
    const eb = await t.as('eb@test.local');
    expect((await eb.get('/auth/me')).status).toBe(200);
    expect((await leitung.patch(`/people/${t.users.eb.id}`, { email: 'eb-neu@test.local' })).status).toBe(200);
    expect((await eb.get('/auth/me')).status).toBe(401);
    const log = await (await vorstand.get(`/audit?entityType=user&entityId=${t.users.eb.id}`)).json();
    expect(JSON.stringify(log)).toContain('eb-neu@test.local');

    // the board (users.manage) may change every address
    expect((await vorstand.patch(`/people/${t.users.anna.id}`, { email: 'anna-neu@test.local' })).status).toBe(200);
  });
});

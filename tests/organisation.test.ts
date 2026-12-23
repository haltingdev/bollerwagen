import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { addDays, today } from '@bollerwagen/shared/dates';
import { PW, setup } from './helpers.js';
import { startServer } from './server.js';

const SOURCE = 'https://github.com/haltingdev/bollerwagen/tree/HEAD';

describe('Profile of the Kita', () => {
  it('only the name is public, the board edits, bank details only with permission', async () => {
    const t = await setup();
    expect(await (await t.app.request('/api/kita/public')).json()).toEqual({ name: 'Kita', logoUrl: null, hello: false, sourceUrl: SOURCE });

    const vorstand = await t.as('vorstand@test.local');
    const anna = await t.as('anna@test.local');
    expect((await anna.patch('/kita', { name: 'X' })).status).toBe(403);
    const res = await vorstand.patch('/kita', { name: 'Kinderladen Sonnenschein', city: 'Köln', iban: 'DE02 1234', email: '' });
    expect(await res.json()).toMatchObject({ name: 'Kinderladen Sonnenschein', city: 'Köln', iban: 'DE02 1234', email: null });
    expect((await vorstand.patch('/kita', { name: '' })).status).toBe(400);

    expect(await (await anna.get('/kita')).json()).toMatchObject({ name: 'Kinderladen Sonnenschein', iban: null });
    expect(await (await t.app.request('/api/kita/public')).json()).toEqual({ name: 'Kinderladen Sonnenschein', logoUrl: null, hello: false, sourceUrl: SOURCE });
  });

  it('e-mails carry the name of the Kita as sender and signature', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    await vorstand.patch('/kita', { name: 'Kinderladen Sonnenschein' });
    await (await t.as('anna@test.local')).post('/vacation/requests', { startDate: '2027-03-01', endDate: '2027-03-05' });
    const mail = t.mailer.sent.at(-1)!;
    expect(mail.fromName).toBe('Kinderladen Sonnenschein');
    expect(mail.text.endsWith('-- \nKinderladen Sonnenschein')).toBe(true);
  });
});

describe('Public page', () => {
  const hello = (over: Record<string, unknown> = {}) => ({
    enabled: true,
    indexed: false,
    greeting: '  Wir sind ein kleiner Kinderladen.  ',
    fields: { address: true, openingHours: true, phone: false, email: true, website: true, registerNumber: false },
    legalNotice: 'Vertreten durch den Vorstand',
    privacyUrl: '',
    ...over,
  });

  it('off by default, needs an address to be switched on, shows only what is released', async () => {
    const t = await setup();
    expect((await t.app.request('/api/kita/hello')).status).toBe(404);
    const vorstand = await t.as('vorstand@test.local');
    const anna = await t.as('anna@test.local');
    expect((await anna.patch('/settings', { helloPage: hello() })).status).toBe(403);
    // no legal notice without an address
    expect((await vorstand.patch('/settings', { helloPage: hello() })).status).toBe(400);
    await vorstand.patch('/kita', {
      name: 'Kinderladen Sonnenschein', associationName: 'Sonnenschein e. V.', registerNumber: 'VR 123', street: 'Weg 1', postalCode: '10115', city: 'Berlin',
      phone: '030 123', email: 'kita@example.org', openingHours: 'Mo–Fr 8–16', iban: 'DE02 1234',
    });
    expect((await vorstand.patch('/settings', { helloPage: hello({ privacyUrl: 'javascript:alert(1)' }) })).status).toBe(400);
    expect((await vorstand.patch('/settings', { helloPage: hello() })).status).toBe(200);

    expect(await (await t.app.request('/api/kita/public')).json()).toMatchObject({ hello: true });
    const res = await t.app.request('/api/kita/hello');
    const body = await res.json();
    expect(body).toMatchObject({
      name: 'Kinderladen Sonnenschein',
      greeting: 'Wir sind ein kleiner Kinderladen.',
      address: { street: 'Weg 1', postalCode: '10115', city: 'Berlin' },
      openingHours: 'Mo–Fr 8–16',
      phone: null,
      email: 'kita@example.org',
      applyOpen: true,
      imprint: { provider: 'Sonnenschein e. V.', phone: '030 123', registerNumber: null, legalNotice: 'Vertreten durch den Vorstand' },
      privacyUrl: null,
    });
    expect(JSON.stringify(body)).not.toContain('DE02');

    // application form closed: no link to apply
    await vorstand.patch('/settings', { admissionsOpen: false });
    expect(await (await t.app.request('/api/kita/hello')).json()).toMatchObject({ applyOpen: false });

    await vorstand.patch('/settings', { helloPage: hello({ enabled: false }) });
    expect((await t.app.request('/api/kita/hello')).status).toBe(404);
  });

  it('noindex until the Kita allows search engines', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hallo-'));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>x</title>');
    const { url } = await startServer({ STATIC_DIR: dir });
    const t = await setup({}, url);
    const { app } = t;
    const r1 = await app.request('/hallo');
    expect(r1.status).toBe(200);
    expect(r1.headers.get('x-robots-tag')).toBe('noindex');
    const vorstand = await t.as('vorstand@test.local');
    await vorstand.patch('/kita', { street: 'Weg 1', postalCode: '10115', city: 'Berlin' });
    await vorstand.patch('/settings', { helloPage: hello({ indexed: true }) });
    expect((await app.request('/hallo')).headers.get('x-robots-tag')).toBeNull();
  });
});

describe('Groups', () => {
  it('create, edit, archive: only head, board and admin', async () => {
    const t = await setup();
    await t.createUser({ email: 'lea@test.local', name: 'lea', password: PW, roles: ['mitarbeiter', 'leitung'] });
    const lea = await t.as('lea@test.local');
    const anna = await t.as('anna@test.local');

    expect((await anna.post('/groups', { name: 'Sonnen' })).status).toBe(403);
    const g = await (await lea.post('/groups', { name: ' Sonnen ', color: 'amber', ageRange: 'elementar', capacity: 15 })).json();
    expect(g).toMatchObject({ name: 'Sonnen', color: 'amber', ageRange: 'elementar', capacity: 15, archivedAt: null });
    expect((await lea.post('/groups', { name: 'Sonnen' })).status).toBe(409);
    expect((await lea.post('/groups', { name: 'X', color: 'pink' })).status).toBe(400);

    const w = await (await lea.post('/groups', { name: 'Wolken' })).json();
    expect((await lea.patch(`/groups/${w.id}`, { name: 'Sonnen' })).status).toBe(409);
    expect(await (await lea.patch(`/groups/${w.id}`, { capacity: null, description: 'Krippe' })).json()).toMatchObject({ capacity: null, description: 'Krippe' });

    // everybody signed in sees the groups
    expect((await (await anna.get('/groups')).json()).map((x: any) => x.name)).toEqual(['Sonnen', 'Wolken']);
    await lea.post(`/groups/${w.id}/archive`, { archived: true });
    expect((await (await anna.get('/groups')).json()).map((x: any) => x.name)).toEqual(['Sonnen']);
    expect(await (await anna.get('/groups?archived=1')).json()).toHaveLength(2);
  });

  it('a child changes the group: history with periods', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const wolken = await (await vorstand.post('/groups', { name: 'Wolken' })).json();
    const sonnen = await (await vorstand.post('/groups', { name: 'Sonnen' })).json();
    const archived = await (await vorstand.post('/groups', { name: 'Alt' })).json();
    await vorstand.post(`/groups/${archived.id}/archive`, { archived: true });

    const kid = await (await vorstand.post('/families/children', { firstName: 'Mia', lastName: 'M', groupId: wolken.id, startDate: '2024-08-01' })).json();
    expect(kid.groupHistory).toEqual([{ validFrom: '2024-08-01', validTo: null, groupId: wolken.id, name: 'Wolken', color: 'brand' }]);

    // change from today: the old period ends yesterday
    const moved = await (await vorstand.patch(`/families/children/${kid.id}`, { groupId: sonnen.id })).json();
    expect(moved.group).toMatchObject({ name: 'Sonnen' });
    expect(moved.groupHistory.map((h: any) => [h.name, h.validFrom, h.validTo])).toEqual([
      ['Wolken', '2024-08-01', addDays(today(), -1)],
      ['Sonnen', today(), null],
    ]);
    // again on the same day: replaces the entry
    const again = await (await vorstand.patch(`/families/children/${kid.id}`, { groupId: wolken.id })).json();
    expect(again.groupHistory).toHaveLength(2);
    expect(again.group).toMatchObject({ name: 'Wolken' });

    expect((await vorstand.patch(`/families/children/${kid.id}`, { groupId: sonnen.id, groupFrom: '2024-01-01' })).status).toBe(400);
    expect((await vorstand.patch(`/families/children/${kid.id}`, { groupId: archived.id, groupFrom: addDays(today(), 10) })).status).toBe(400);

    // leave the group
    const ended = await (await vorstand.patch(`/families/children/${kid.id}`, { groupId: null, groupFrom: addDays(today(), 30) })).json();
    expect(ended.groupHistory.at(-1).validTo).toBe(addDays(today(), 29));
  });

  it('groups of the team, and a group per shift in the roster', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const g = await (await vorstand.post('/groups', { name: 'Sonnen' })).json();
    const annaId = t.users.anna.id;

    expect((await (await t.as('anna@test.local')).put(`/vacation/staff/${annaId}/groups/${g.id}`, {})).status).toBe(403);
    expect(await (await vorstand.put(`/vacation/staff/${annaId}/groups/${g.id}`, { kind: 'springer' })).json()).toMatchObject([{ groupId: g.id, kind: 'springer' }]);
    expect((await vorstand.put(`/vacation/staff/${t.users.eb.id}/groups/${g.id}`, {})).status).toBe(404); // not staff
    const staff = await (await vorstand.get('/vacation/staff')).json();
    expect(staff.find((s: any) => s.id === annaId).groups).toEqual([{ groupId: g.id, kind: 'springer', validFrom: null, validTo: null }]);

    // a template with a group carries it into the week
    await vorstand.put(`/roster/template/${annaId}/1`, { shifts: [{ start: '08:00', end: '12:00', groupId: g.id }] });
    expect((await vorstand.put(`/roster/template/${annaId}/2`, { shifts: [{ start: '08:00', end: '12:00', groupId: 999 }] })).status).toBe(400);
    await vorstand.post('/roster/week/2027-03-01/create');
    const week = await (await vorstand.get('/roster/week/2027-03-01')).json();
    expect(week.shifts[0]).toMatchObject({ userId: annaId, groupId: g.id });
    expect(week.staff.find((s: any) => s.id === annaId).groups).toEqual([{ groupId: g.id, kind: 'springer' }]);

    expect((await vorstand.del(`/vacation/staff/${annaId}/groups/${g.id}`)).status).toBe(200);
    expect((await vorstand.del(`/vacation/staff/${annaId}/groups/${g.id}`)).status).toBe(404);
  });
});


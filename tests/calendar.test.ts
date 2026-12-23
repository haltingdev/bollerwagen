import { describe, expect, it } from 'vitest';
import { PW, setup } from './helpers.js';

const range = '?from=2027-03-01&to=2027-03-31';

async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  const sonnen = await (await vorstand.post('/groups', { name: 'Sonnen' })).json();
  const wolken = await (await vorstand.post('/groups', { name: 'Wolken' })).json();
  const mia = await (await vorstand.post('/families/children', { firstName: 'Mia', lastName: 'M', groupId: sonnen.id })).json();
  await vorstand.put(`/families/children/${mia.id}/guardians/${t.users.eb.id}`, {});
  await vorstand.put(`/vacation/staff/${t.users.anna.id}/groups/${sonnen.id}`, { kind: 'stamm' });
  await t.createUser({ email: 'lea@test.local', name: 'lea', password: PW, roles: ['mitarbeiter', 'leitung'] });
  const titles = async (who: { get: (p: string) => Promise<Response> | Response }) =>
    (await (await who.get(`/calendar${range}`)).json()).map((i: any) => i.title);
  return { ...t, vorstand, sonnen, wolken, anna: await t.as('anna@test.local'), ben: await t.as('ben@test.local'), eb: await t.as('eb@test.local'), lea: await t.as('lea@test.local'), titles };
}

describe('Events', () => {
  it('tags: free text, one spelling, suggestions, shown in the calendar', async () => {
    const t = await kita();
    await t.vorstand.post('/events', { title: 'Zoo', tags: ['Ausflug'], startDate: '2027-03-10' });
    const e = await (await t.vorstand.post('/events', { title: 'Wald', tags: ['ausflug', 'Natur', 'Natur'], startDate: '2027-03-12' })).json();
    expect(e.tags).toEqual(['Ausflug', 'Natur']);
    expect(await (await t.eb.get('/events/tags')).json()).toEqual([
      { tag: 'Ausflug', count: 2 },
      { tag: 'Natur', count: 1 },
    ]);
    const items = await (await t.eb.get(`/calendar${range}`)).json();
    expect(items.find((i: any) => i.title === 'Wald').tags).toEqual(['Ausflug', 'Natur']);
    // the team can't choose participants
    expect((await t.anna.post('/events', { title: 'X', startDate: '2027-03-02', groupIds: [t.sonnen.id], participantIds: [t.users.ben.id] })).status).toBe(403);
  });

  it('visible by role and group', async () => {
    const t = await kita();
    await t.vorstand.post('/events', { title: 'Sommerfest', startDate: '2027-03-05' });
    await t.vorstand.post('/events', { title: 'Teamsitzung', startDate: '2027-03-08', allDay: false, startTime: '16:00', endTime: '18:00', audience: [{ kind: 'rolle', roleKey: 'mitarbeiter' }] });
    const teamAndFamilies = (g: number) => [{ kind: 'rolle', roleKey: 'mitarbeiter' }, { kind: 'gruppe_familien', groupId: g }];
    await t.vorstand.post('/events', { title: 'Ausflug Zoo', tags: ['Ausflug'], startDate: '2027-03-10', groupIds: [t.sonnen.id], audience: teamAndFamilies(t.sonnen.id) });
    await t.vorstand.post('/events', { title: 'Wolken-Elternabend', startDate: '2027-03-11', groupIds: [t.wolken.id], audience: teamAndFamilies(t.wolken.id) });
    // only the team of Sonnen (Anna), not Ben
    await t.vorstand.post('/events', { title: 'Sonnen-Teamrunde', startDate: '2027-03-12', audience: [{ kind: 'gruppe_team', groupId: t.sonnen.id }] });
    // a single person
    await t.vorstand.post('/events', { title: 'Für Ben', startDate: '2027-03-13', audience: [{ kind: 'person', userId: t.users.ben.id }] });

    expect(await t.titles(t.eb)).toEqual(['Sommerfest', 'Ausflug Zoo']); // neither team nor the other group
    expect(await t.titles(t.ben)).toEqual(['Sommerfest', 'Teamsitzung', 'Ausflug Zoo', 'Wolken-Elternabend', 'Für Ben']);
    expect(await t.titles(t.anna)).toContain('Sonnen-Teamrunde');
    expect(await t.titles(t.lea)).toContain('Sonnen-Teamrunde'); // the head (events.manage) sees everything that isn't private
    const zoo = (await (await t.vorstand.get(`/calendar${range}`)).json()).find((i: any) => i.title === 'Ausflug Zoo');
    expect((await (await t.vorstand.get(`/events/${zoo.ref.id}`)).json()).audience).toEqual(teamAndFamilies(t.sonnen.id));
    expect((await t.ben.get('/calendar?from=2027-01-01&to=2027-12-31')).status).toBe(200); // a whole year
    expect((await t.ben.get('/calendar?from=2027-01-01&to=2028-01-03')).status).toBe(400); // period too long
  });

  it('staff create events only for their own groups and edit only their own', async () => {
    const t = await kita();
    expect((await t.anna.post('/events', { title: 'Ohne Gruppe', startDate: '2027-03-02' })).status).toBe(403);
    expect((await t.anna.post('/events', { title: 'Wolken', startDate: '2027-03-02', groupIds: [t.wolken.id] })).status).toBe(403);
    // audience: only own groups or the team, not everybody or families of other groups
    expect((await t.anna.post('/events', { title: 'X', startDate: '2027-03-02', groupIds: [t.sonnen.id], audience: [{ kind: 'alle' }] })).status).toBe(403);
    expect((await t.anna.post('/events', { title: 'X', startDate: '2027-03-02', groupIds: [t.sonnen.id], audience: [{ kind: 'gruppe_familien', groupId: t.wolken.id }] })).status).toBe(403);
    const e = await (await t.anna.post('/events', { title: 'Waldtag', tags: ['ausflug', 'Natur'], startDate: '2027-03-02', groupIds: [t.sonnen.id], location: 'Stadtwald' })).json();
    expect(e).toMatchObject({ title: 'Waldtag', canEdit: true, createdBy: t.users.anna.id });

    expect((await t.ben.put(`/events/${e.id}`, { title: 'X', startDate: '2027-03-02', groupIds: [t.sonnen.id] })).status).toBe(403);
    const upd = await (await t.lea.put(`/events/${e.id}`, { title: 'Waldtag (verschoben)', startDate: '2027-03-03', groupIds: [t.sonnen.id] })).json();
    expect(upd.title).toBe('Waldtag (verschoben)');
    expect((await t.eb.get(`/events/${e.id}`)).status).toBe(200);
    expect((await t.eb.del(`/events/${e.id}`)).status).toBe(403);
    expect((await t.anna.del(`/events/${e.id}`)).status).toBe(204);
  });

  it('private events are visible only to participants, not even to head or board', async () => {
    const t = await kita();
    const e = await (
      await t.vorstand.post('/events', {
        title: 'Jahresgespräch Anna',
        isPrivate: true,
        tags: ['Mitarbeitergespräch'],
        startDate: '2027-03-15',
        allDay: false,
        startTime: '10:00',
        participantIds: [t.users.anna.id],
        audience: [{ kind: 'rolle', roleKey: 'erziehungsberechtigt' }],
      })
    ).json();
    expect(e).toMatchObject({ isPrivate: true, audience: null });
    expect(await t.titles(t.anna)).toContain('Jahresgespräch Anna');
    expect(await t.titles(t.vorstand)).toContain('Jahresgespräch Anna'); // creator
    expect(await t.titles(t.lea)).not.toContain('Jahresgespräch Anna'); // head, but not a participant
    expect(await t.titles(t.ben)).not.toContain('Jahresgespräch Anna');
    expect(await t.titles(t.eb)).not.toContain('Jahresgespräch Anna');
    expect((await t.lea.get(`/events/${e.id}`)).status).toBe(404);
    const item = (await (await t.anna.get(`/calendar${range}`)).json()).find((i: any) => i.title === 'Jahresgespräch Anna');
    expect(item).toMatchObject({ kind: 'termin', private: true, tags: ['Mitarbeitergespräch'] });
    // not private without participants
    expect((await t.vorstand.post('/events', { title: 'X', isPrivate: true, startDate: '2027-03-15' })).status).toBe(400);
  });

  it('recurring events (weekly, monthly)', async () => {
    const t = await kita();
    await t.vorstand.post('/events', { title: 'Morgenkreis', startDate: '2027-02-22', repeat: 'weekly', repeatUntil: '2027-03-22' });
    await t.vorstand.post('/events', { title: 'Vorstandssitzung', startDate: '2027-01-31', repeat: 'monthly', audience: [{ kind: 'rolle', roleKey: 'vorstand' }] });
    const items = await (await t.vorstand.get(`/calendar${range}`)).json();
    expect(items.filter((i: any) => i.title === 'Morgenkreis').map((i: any) => i.startDate)).toEqual(['2027-03-01', '2027-03-08', '2027-03-15', '2027-03-22']);
    expect(items.filter((i: any) => i.title === 'Vorstandssitzung').map((i: any) => i.startDate)).toEqual(['2027-03-31']);
    expect(await t.titles(t.ben)).not.toContain('Vorstandssitzung');
  });
});

describe('Calendar from all sources', () => {
  it('public holidays, closing days, leave and own shifts, depending on the role', async () => {
    const t = await kita();
    await t.vorstand.put('/vacation/holidays/2027-03-26', { name: 'Karfreitag' });
    await t.vorstand.post('/vacation/closures', { startDate: '2027-03-29', endDate: '2027-03-31', name: 'Osterschließzeit' });
    await t.vorstand.post('/vacation/requests', { userId: t.users.ben.id, startDate: '2027-03-15', endDate: '2027-03-16', approve: true });
    await t.anna.post('/vacation/requests', { startDate: '2027-03-18', endDate: '2027-03-19' });

    // shifts only from published weeks
    await t.vorstand.put(`/roster/template/${t.users.anna.id}/1`, { shifts: [{ start: '08:00', end: '14:00' }] });
    await t.vorstand.post('/roster/week/2027-03-01/create');
    await t.vorstand.post('/roster/week/2027-03-08/create');
    await t.vorstand.post('/roster/week/2027-03-01/publish', { published: true });

    const anna = await (await t.anna.get(`/calendar${range}`)).json();
    const kinds = (items: any[]) => items.map((i) => `${i.kind}:${i.title}`);
    expect(kinds(anna)).toEqual([
      'dienst:Dienst',
      'urlaub:Urlaub ben',
      'urlaub:Mein Urlaub',
      'feiertag:Karfreitag',
      'schliesszeit:Osterschließzeit',
    ]);
    expect(anna[0]).toMatchObject({ startDate: '2027-03-01', startTime: '08:00', groupIds: [t.sonnen.id] });
    expect(anna[2].status).toBe('beantragt');

    // Ben doesn't see Anna's requested leave, the board does; guardians see only holidays and closing days
    expect(kinds(await (await t.ben.get(`/calendar${range}`)).json())).not.toContain('urlaub:Urlaub anna');
    expect(kinds(await (await t.vorstand.get(`/calendar${range}`)).json())).toContain('urlaub:Urlaub anna');
    expect(kinds(await (await t.eb.get(`/calendar${range}`)).json())).toEqual(['feiertag:Karfreitag', 'schliesszeit:Osterschließzeit']);
  });
});

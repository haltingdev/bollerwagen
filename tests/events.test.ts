import { describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  const group = async (name: string) => (await (await vorstand.post('/groups', { name })).json()).id as number;
  return { ...t, vorstand, admin: await t.as('admin@test.local'), anna: await t.as('anna@test.local'), ben: await t.as('ben@test.local'), group };
}

describe('Events', () => {
  it('making the event of someone else private saves it, invites and logs, and hides it from the person saving', async () => {
    const t = await kita();
    const sun = await t.group('Sonnen');
    await t.vorstand.put(`/vacation/staff/${t.users.anna.id}/groups/${sun}`, { kind: 'stamm' });
    const e = await (await t.anna.post('/events', { title: 'Gespräch', startDate: '2027-03-02', groupIds: [sun] })).json();
    const res = await t.vorstand.put(`/events/${e.id}`, { title: 'Gespräch', startDate: '2027-03-02', isPrivate: true, participantIds: [t.users.ben.id] });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ isPrivate: true, participantIds: [t.users.ben.id], audience: null });
    expect((await (await t.ben.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'event.invited', link: `/kalender?termin=${e.id}` });
    const log = await (await t.vorstand.get(`/audit?entityType=event&entityId=${e.id}`)).json();
    expect(log.map((x: any) => x.action)).toEqual(['event.updated', 'event.created']);
    expect((await t.vorstand.get(`/events/${e.id}`)).status).toBe(404);
  });

  it('download and feed: escaped text, UTC times, no description, only own rights', async () => {
    const t = await kita();
    const [sun, clouds] = [await t.group('Sonnen'), await t.group('Wolken')];
    await t.vorstand.post('/events', { title: 'Fest, groß', startDate: '2027-07-01', allDay: false, startTime: '15:00', location: 'Hof; hinten', description: 'geheim', groupIds: [sun], tags: ['Fest'] });
    await t.vorstand.post('/events', { title: 'Wolkentag', startDate: '2027-07-02', groupIds: [clouds] });
    await t.vorstand.post('/events', { title: 'Nur Vorstand', startDate: '2027-07-03', audience: [{ kind: 'rolle', roleKey: 'vorstand' }] });
    const res = await t.anna.get(`/calendar/export.ics?from=2027-07-01&to=2027-07-31&groupId=${sun}`);
    expect(res.headers.get('content-type')).toBe('text/calendar; charset=utf-8');
    expect(res.headers.get('content-disposition')).toContain('Kalender%20Sonnen%202027-07-01%20bis%202027-07-31.ics');
    const ics = (await res.text()).replaceAll('\r\n ', '');
    expect(ics).toContain('SUMMARY:Fest\\, groß\r\nDTSTART:20270701T130000Z\r\nDTEND:20270701T140000Z\r\nLOCATION:Hof\\; hinten\r\n');
    expect(ics).toContain('CATEGORIES:Termin,Fest');
    for (const hidden of ['geheim', 'Wolkentag', 'Nur Vorstand']) expect(ics).not.toContain(hidden);
    expect((await t.anna.get('/calendar/export.ics?from=2027-07-01&to=2027-07-31&groupId=999')).status).toBe(404);

    const { url, webcal } = await (await t.anna.post('/calendar/feed')).json();
    expect(webcal).toMatch(/^webcal:\/\/.*\/api\/ical\/[\w-]{32}\.ics$/);
    const feed = await t.app.request(new URL(url).pathname);
    expect(feed.status).toBe(200);
    expect(feed.headers.get('cache-control')).toBe('private, max-age=300');
    await t.anna.post('/calendar/feed'); // a new link ends the old one
    expect((await t.app.request(new URL(url).pathname)).status).toBe(404);
  });
});

describe('Events by staff without events.manage', () => {
  it('the account names the active own groups; an event for them is saved, one for others or for everyone is not', async () => {
    const t = await kita();
    const [sun, clouds, old] = [await t.group('Sonnen'), await t.group('Wolken'), await t.group('Alte')];
    for (const g of [sun, old]) await t.vorstand.put(`/vacation/staff/${t.users.anna.id}/groups/${g}`, { kind: 'stamm' });
    expect((await t.vorstand.post(`/groups/${old}/archive`, { archived: true })).status).toBeLessThan(300);
    expect((await (await t.anna.get('/auth/me')).json()).teamGroupIds).toEqual([sun]);
    expect((await (await t.ben.get('/auth/me')).json()).teamGroupIds).toEqual([]);
    const event = { title: 'Ausflug', startDate: '2027-03-02' };
    const team = { kind: 'rolle', roleKey: 'mitarbeiter' };
    const own = { ...event, groupIds: [sun], audience: [team, { kind: 'gruppe_familien', groupId: sun }] };
    expect((await t.anna.post('/events', own)).status).toBeLessThan(300);
    expect((await t.anna.post('/events', { ...event, groupIds: [clouds], audience: [team] })).status).toBe(403);
    expect((await t.anna.post('/events', { ...event, groupIds: [], audience: [] })).status).toBe(403);
  });
});

describe('Participants', () => {
  it('unknown people are refused, nothing is saved', async () => {
    const t = await kita();
    const res = await t.vorstand.post('/events', { title: 'X', startDate: '2027-07-01', participantIds: [t.users.ben.id, 9999] });
    expect(res.status).toBe(400);
    expect(await (await t.vorstand.get('/calendar?from=2027-07-01&to=2027-07-01')).json()).toEqual([]);
  });
});

describe('Wiki: requests at the same time', () => {
  it('of two saves on the same version one wins', async () => {
    const t = await kita();
    const page = await (await t.vorstand.post('/wiki', { title: 'Seite' })).json();
    const saves = await Promise.all([1, 2, 3].map((n) => t.vorstand.put(`/wiki/${page.id}`, { title: 'Seite', body: `Text ${n}`, baseVersion: 1 })));
    expect(saves.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(await (await t.vorstand.get(`/wiki/${page.id}/revisions`)).json()).toHaveLength(2);
  });

  it('two moves cannot put pages below each other', async () => {
    const t = await kita();
    const [a, b] = [await (await t.vorstand.post('/wiki', { title: 'A' })).json(), await (await t.vorstand.post('/wiki', { title: 'B' })).json()];
    const moves = await Promise.all([t.vorstand.post(`/wiki/${a.id}/move`, { parentId: b.id }), t.vorstand.post(`/wiki/${b.id}/move`, { parentId: a.id })]);
    expect(moves.map((r) => r.status).sort()).toEqual([200, 400]);
    expect((await (await t.vorstand.get('/wiki')).json()).pages).toHaveLength(2);
  });
});

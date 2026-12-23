// From the security review before the code became public (ADR 30).
// A key with a selection of permissions must not reach operations outside that selection (ADR 10: "limited to a selection").
import { describe, expect, it } from 'vitest';
import { PW, setup, testServer } from './helpers.js';

async function kita() {
  const t = await setup();
  // somebody else with the calendar and announcements
  await t.createUser({ email: 'lea@test.local', name: 'Lea Leitung', password: PW, roles: ['leitung'] });
  const other = await t.as('lea@test.local');
  const board = await t.as('vorstand@test.local');
  // the key may manage groups and nothing else
  const res = await board.post('/integrations/tokens', { name: 'groups only', scopes: ['groups.manage'] });
  expect(res.status).toBe(201);
  const key = (await res.json()).token as string;
  const v1 = (method: string, path: string, body?: unknown) =>
    fetch(`${testServer()}/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { t, other, board, v1 };
}

describe('review api: a key with a selection of permissions', () => {
  it('is what the test assumes: no calendar, no announcements', async () => {
    const { v1 } = await kita();
    const me = await (await v1('GET', '/me')).json();
    expect(me.permissions).toEqual(['groups.manage']);
    expect((await v1('GET', '/calendar?from=2027-03-01&to=2027-03-31')).status).toBe(403);
    expect((await v1('GET', '/announcements')).status).toBe(403);
  });

  it('does not read an event of somebody else by its id', async () => {
    const { other, v1 } = await kita();
    const created = await other.post('/events', { title: 'Teamsitzung', startDate: '2027-03-01', description: 'Tagesordnung: Personal' });
    expect(created.status).toBe(201);
    const ev = await created.json();
    const res = await v1('GET', `/events/${ev.id}`);
    expect(res.status).toBe(403);
  });

  it('neither reads nor writes comments and attachments of that event', async () => {
    const { other, v1 } = await kita();
    const ev = await (await other.post('/events', { title: 'Teamsitzung', startDate: '2027-03-01' })).json();
    expect((await other.post(`/subjects/${ev.subjectId}/comments`, { body: 'Bitte vertraulich behandeln' })).status).toBe(201);
    expect((await v1('GET', `/subjects/${ev.subjectId}/comments`)).status).not.toBe(200);
    expect((await v1('GET', `/subjects/${ev.subjectId}/attachments`)).status).not.toBe(200);
    expect((await v1('POST', `/subjects/${ev.subjectId}/comments`, { body: 'vom Schlüssel' })).status).not.toBe(201);
  });

  it('does not list notifications from areas outside the selection', async () => {
    const { other, v1 } = await kita();
    expect((await other.post('/announcements', { title: 'Streik am Montag', body: 'Text', publish: true })).status).toBe(201);
    const res = await v1('GET', '/notifications');
    const text = await res.text();
    expect(res.status === 403 || !text.includes('Streik am Montag')).toBe(true);
  });

  it('does not remind about or delete an announcement, though its person wrote it (the catalogue names announcements.create/send)', async () => {
    const { board, v1 } = await kita();
    const a = await (await board.post('/announcements', { title: 'Sommerfest', body: 'Text', publish: true })).json();
    expect((await v1('POST', `/announcements/${a.id}/remind`)).status).toBe(403);
    expect((await v1('DELETE', `/announcements/${a.id}`)).status).toBe(403);
    expect((await board.get(`/announcements/${a.id}`)).status).toBe(200);
  });

  it('does not change the profile of its person', async () => {
    const { v1 } = await kita();
    expect((await v1('PATCH', '/me/profile', { phone: '030 000000' })).status).toBe(403);
  });
});

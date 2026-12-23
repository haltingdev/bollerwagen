/** Changing one field must not touch who may see something. */
import { describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

const staffOnly = [{ kind: 'rolle', roleKey: 'mitarbeiter' }];

async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  const create = async (path: string, body: unknown) => (await (await vorstand.post(path, body)).json()) as { id: number };
  const key = async () => (await (await vorstand.post('/integrations/tokens', { name: 'Test', scopes: null })).json()).token as string;
  const v1 = async (path: string, body: unknown) =>
    t.app.request(`/api/v1${path}`, { method: 'PATCH', headers: { authorization: `Bearer ${await key()}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { ...t, vorstand, eb: await t.as('eb@test.local'), create, v1 };
}

describe('Audience stays when other fields change', () => {
  it('task moved on the board, project renamed', async () => {
    const t = await kita();
    const task = await t.create('/tasks', { title: 'Vertraulich', audience: staffOnly });
    await t.vorstand.patch(`/tasks/${task.id}`, { status: 'in_arbeit', sortOrder: 2 });
    expect((await t.eb.get(`/tasks/${task.id}`)).status).toBe(404);
    const project = await t.create('/projects', { title: 'Team', audience: staffOnly });
    await t.vorstand.patch(`/projects/${project.id}`, { title: 'Team neu' });
    expect((await (await t.eb.get('/projects')).json()).map((p: any) => p.id)).not.toContain(project.id);
  });

  it('public API: event, announcement, task, project', async () => {
    const t = await kita();
    const event = await t.create('/events', { title: 'Teamtag', startDate: '2027-05-03', audience: staffOnly });
    expect((await t.v1(`/events/${event.id}`, { title: 'Teamtag neu' })).status).toBe(200);
    expect((await t.eb.get(`/events/${event.id}`)).status).toBe(404);
    const news = await t.create('/announcements', { title: 'Intern', body: 'x', audience: staffOnly, publish: false });
    expect((await t.v1(`/announcements/${news.id}`, { title: 'Intern neu' })).status).toBe(200);
    expect(await (await t.vorstand.get(`/announcements/${news.id}`)).json()).toMatchObject({ audience: staffOnly });
    const task = await t.create('/tasks', { title: 'Intern', audience: staffOnly });
    expect((await t.v1(`/tasks/${task.id}`, { priority: 'hoch' })).status).toBe(200);
    expect((await t.eb.get(`/tasks/${task.id}`)).status).toBe(404);
    const project = await t.create('/projects', { title: 'Intern', audience: staffOnly });
    expect((await t.v1(`/projects/${project.id}`, { title: 'Intern neu' })).status).toBe(200);
    expect((await (await t.eb.get('/projects')).json()).map((p: any) => p.id)).not.toContain(project.id);
  });

  it('duty type: switches keep their value', async () => {
    const t = await kita();
    const type = await t.create('/duties/types', { name: 'Kochen', defaultMinutes: 60, capacity: 1, showsInRoster: true, countsHours: false });
    await t.vorstand.patch(`/duties/types/${type.id}`, { name: 'Kochdienst' });
    const list = (await (await t.vorstand.get('/duties/types')).json()) as any[];
    expect(list.find((x) => x.id === type.id)).toMatchObject({ name: 'Kochdienst', showsInRoster: true, countsHours: false });
  });
});

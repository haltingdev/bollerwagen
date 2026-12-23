/** Bugs once found in duties and tasks, and requests that compete for the same thing. */
import { addDays, isoWeekday, today } from '@bollerwagen/shared/dates';
import { describe, expect, it } from 'vitest';
import { webhooks } from './schema/index.js';
import { PW, setup } from './helpers.js';

const boardOnly = [{ kind: 'rolle', roleKey: 'vorstand' }];
const staffOnly = [{ kind: 'rolle', roleKey: 'mitarbeiter' }];
const NOW = today();

type Client = Awaited<ReturnType<Awaited<ReturnType<typeof setup>>['as']>>;
const json = async (r: Response | Promise<Response>) => (await (await r).json()) as any;

/** Families of eb, sam and kim, one child each */
async function kita(opts: Parameters<typeof setup>[0] = {}) {
  const t = await setup(opts);
  const vorstand = await t.as('vorstand@test.local');
  const people: Record<string, { id: number; client: Client; family: number }> = {};
  for (const name of ['eb', 'sam', 'kim']) {
    const id = name === 'eb' ? t.users.eb.id : (await t.createUser({ email: `${name}@test.local`, name, password: PW, roles: ['erziehungsberechtigt'] })).id;
    const child = await json(vorstand.post('/families/children', { firstName: name, lastName: `Kind-${name}` }));
    await vorstand.put(`/families/children/${child.id}/guardians/${id}`, {});
    const client = await t.as(`${name}@test.local`);
    people[name] = { id, client, family: (await json(client.get('/families/households/mine')))[0].id };
  }
  const type = await json(vorstand.post('/duties/types', { name: 'Putzdienst', defaultMinutes: 60, capacity: 1 }));
  const slotDates = async () => (await json(vorstand.get(`/duties/slots?from=${addDays(NOW, -100)}&to=${addDays(NOW, 200)}`))).map((s: any) => s.date) as string[];
  return { ...t, vorstand, eb: people.eb!, sam: people.sam!, kim: people.kim!, anna: await t.as('anna@test.local'), type, slotDates };
}

/** Days between neighbours; every two weeks: all 14 */
const gaps = (dates: string[]) => dates.slice(1).map((d, i) => (Date.parse(d) - Date.parse(dates[i]!)) / 86_400_000);

describe('Series of duties', () => {
  const series = (typeId: number, over: Record<string, unknown> = {}) => ({ typeId, weekday: isoWeekday(NOW), intervalWeeks: 2, validFrom: addDays(NOW, -21), skipClosed: false, ...over });

  it('every two weeks stays on the same weeks when the series changes', async () => {
    const t = await kita();
    const s = await json(t.vorstand.post('/duties/series', series(t.type.id)));
    const before = await t.slotDates();
    expect(gaps(before).every((g) => g === 14)).toBe(true);
    const put = await json(t.vorstand.put(`/duties/series/${s.id}`, series(t.type.id, { minutes: 90 })));
    expect(put.created).toBe(put.removed);
    expect(await t.slotDates()).toEqual(before);
    expect(await t.runJob('duties.extend_series')).toBe(0);
    expect(await t.slotDates()).toEqual(before);
  });

  it('single slots that were deleted or moved do not come back', async () => {
    const t = await kita();
    await t.vorstand.post('/duties/series', series(t.type.id));
    const slots = (await json(t.vorstand.get(`/duties/slots?from=${NOW}&to=${addDays(NOW, 200)}`))) as any[];
    expect((await t.vorstand.del(`/duties/slots/${slots[1].id}`)).status).toBe(204);
    const moved = addDays(slots[2].date, 1);
    expect((await t.vorstand.patch(`/duties/slots/${slots[2].id}`, { date: moved })).status).toBe(200);
    const want = await t.slotDates();
    expect(want).toContain(moved);
    expect(await t.runJob('duties.extend_series')).toBe(0);
    expect(await t.slotDates()).toEqual(want);
  });

  it('a series is extended up to the horizon, without slots in the past', async () => {
    const t = await kita();
    await t.vorstand.post('/duties/series', series(t.type.id, { intervalWeeks: 1 }));
    const all = await t.slotDates();
    // as if the job had not run for a long time
    await t.vorstand.del(`/duties/slots/${(await json(t.vorstand.get(`/duties/slots?from=${addDays(NOW, -30)}&to=${addDays(NOW, -1)}`)))[0].id}`);
    for (const s of await json(t.vorstand.get(`/duties/slots?from=${addDays(NOW, 100)}&to=${addDays(NOW, 200)}`))) await t.vorstand.del(`/duties/slots/${s.id}`);
    expect(await t.runJob('duties.extend_series')).toBeGreaterThan(5);
    expect(await t.slotDates()).toEqual(all.slice(1));
  });

  it('moving a slot onto another one of the series is a conflict', async () => {
    const t = await kita();
    await t.vorstand.post('/duties/series', series(t.type.id));
    const slots = (await json(t.vorstand.get(`/duties/slots?from=${NOW}&to=${addDays(NOW, 100)}`))) as any[];
    const res = await t.vorstand.patch(`/duties/slots/${slots[0].id}`, { date: slots[1].date });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'An diesem Tag gibt es in der Serie schon einen Termin' });
  });
});

describe('Duties: input', () => {
  it('a change without content changes nothing', async () => {
    const t = await kita();
    const slot = await json(t.vorstand.post('/duties/slots', { typeId: t.type.id, date: addDays(NOW, 5) }));
    const { assignments } = await json(t.eb.client.post(`/duties/slots/${slot.id}/signup`, {}));
    expect(await json(t.vorstand.patch(`/duties/assignments/${assignments[0].id}`, {}))).toMatchObject({ assignments: [{ status: 'geplant', minutes: null }] });
    expect(await json(t.vorstand.patch(`/duties/types/${t.type.id}`, {}))).toMatchObject({ name: 'Putzdienst' });
    const task = await json(t.vorstand.post('/tasks', { title: 'Regal', purchase: { estimatedCost: 30 } }));
    expect(await json(t.vorstand.put(`/tasks/${task.id}/purchase`, {}))).toMatchObject({ purchase: { estimatedCost: 30 } });
  });

  it('impossible kita years are refused', async () => {
    const t = await kita();
    for (const path of ['/duties/accounts?year=300000', `/duties/accounts/${t.eb.family}?year=300000`]) expect((await t.vorstand.get(path)).status).toBe(400);
    expect((await t.vorstand.put(`/duties/accounts/${t.eb.family}/target`, { year: 300000, hours: 5 })).status).toBe(400);
  });
});

describe('Weekly overview of free places', () => {
  it('goes out once a week, without names of families', async () => {
    const sent: { url: string; body: string }[] = [];
    const t = await kita({ webhookFetch: async (url, init) => (sent.push({ url, body: String(init.body) }), new Response('ok')) });
    const hook = { secret: 'x', events: JSON.stringify(['duty.open_week']), createdAt: new Date().toISOString() };
    await t.db.insert(webhooks).values([{ ...hook, name: 'n8n', url: 'https://example.org/hook' }, { ...hook, name: 'Slack', url: 'https://hooks.slack.com/services/T0/B0/x', format: 'slack' }]).run();
    const slot = (date: string, capacity: number) => json(t.vorstand.post('/duties/slots', { typeId: t.type.id, date, capacity, startTime: '16:00' }));
    // a Monday far enough ahead to sign up
    const week = addDays(NOW, 8 - isoWeekday(NOW) + 700);
    const day = (n: number) => addDays(week, n);
    await t.eb.client.post(`/duties/slots/${(await slot(day(1), 2)).id}/signup`, {});
    await slot(day(2), 2);
    await slot(day(7), 1); // next week

    expect(await t.runJob('duties.open_report', { date: week, time: '06:59' })).toBeNull();
    expect(await t.runJob('duties.open_report', { date: week, time: '07:00' })).toEqual({ slots: 2, seats: 3 });
    expect(await t.runJob('duties.open_report', { date: day(1) })).toBeNull();
    await t.app.webhooks.flush();
    expect(sent.map((x) => x.url).sort()).toEqual(['https://example.org/hook', 'https://hooks.slack.com/services/T0/B0/x']);
    const event = JSON.parse(sent.find((x) => x.url === 'https://example.org/hook')!.body);
    expect(event).toMatchObject({ type: 'duty.open_week', data: { weekStart: week, from: week, to: day(6), openSlots: 2, openSeats: 3 } });
    const mine = (await json(t.vorstand.get('/notifications'))).items.find((n: any) => n.kind === 'duty.open_week');
    const short = (d: string) => `${d.slice(8)}.${d.slice(5, 7)}.`;
    expect(mine).toMatchObject({ title: 'Diese Woche noch offen: 2 Dienste mit 3 freien Plätzen', link: '/dienste' });
    expect(mine.body).toBe(`Di ${short(day(1))} · Putzdienst 16:00 (1 frei)\nMi ${short(day(2))} · Putzdienst 16:00 (2 frei)`);
    expect(JSON.stringify(sent) + mine.body).not.toMatch(/Kind-|eb@/);
    expect((await json(t.eb.client.get('/notifications'))).items.some((n: any) => n.kind === 'duty.open_week')).toBe(false);

    // nothing free in a later week: nothing goes out, but the week is done
    expect(await t.runJob('duties.open_report', { date: day(16) })).toEqual({ slots: 0, seats: 0 });
    expect(await t.runJob('duties.open_report', { date: day(17) })).toBeNull();
  });
});

describe('Tasks and projects', () => {
  it('tasks of a deleted project keep its audience', async () => {
    const t = await kita();
    const project = await json(t.vorstand.post('/projects', { title: 'Vertraulich', audience: boardOnly }));
    const inherits = await json(t.vorstand.post('/tasks', { title: 'Erbt', projectId: project.id }));
    const own = await json(t.vorstand.post('/tasks', { title: 'Eigene', projectId: project.id, audience: staffOnly }));
    expect((await t.vorstand.del(`/projects/${project.id}`)).status).toBe(204);
    expect(await json(t.vorstand.get(`/tasks/${inherits.id}`))).toMatchObject({ project: null, audience: boardOnly, audienceFromProject: false });
    expect((await t.eb.client.get(`/tasks/${inherits.id}`)).status).toBe(404);
    expect((await t.anna.get(`/tasks/${inherits.id}`)).status).toBe(404);
    expect((await t.anna.get(`/tasks/${own.id}`)).status).toBe(200);
  });

  it('a task with an unknown assignee is not saved', async () => {
    const t = await kita();
    expect((await t.vorstand.post('/tasks', { title: 'Halb', assigneeIds: [t.eb.id, 99_999] })).status).toBe(400);
    expect(await json(t.vorstand.get('/tasks'))).toEqual([]);
  });

  it('a change that hides the task or project from oneself is answered and logged', async () => {
    const t = await kita();
    await t.createUser({ email: 'lea@test.local', name: 'lea', password: PW, roles: ['mitarbeiter', 'leitung'] });
    const lea = await t.as('lea@test.local');
    const task = await json(t.vorstand.post('/tasks', { title: 'Offen für alle' }));
    const hidden = await lea.patch(`/tasks/${task.id}`, { title: 'Nur Vorstand', audience: boardOnly });
    expect(hidden.status).toBe(200);
    expect(await hidden.json()).toMatchObject({ title: 'Nur Vorstand', audience: boardOnly });
    expect((await lea.get(`/tasks/${task.id}`)).status).toBe(404);
    expect((await json(t.vorstand.get('/audit?entityType=task')))[0]).toMatchObject({ action: 'task.updated', actorName: 'lea' });

    const project = await json(t.vorstand.post('/projects', { title: 'Offen' }));
    expect(await json(lea.patch(`/projects/${project.id}`, { audience: boardOnly }))).toMatchObject({ audience: boardOnly });
    expect(await json(lea.get('/projects'))).toEqual([]);

    // whoever only sees a task as its assignee may leave it
    const mine = await json(t.vorstand.post('/tasks', { title: 'Intern', audience: boardOnly, assigneeIds: [t.eb.id] }));
    const left = await t.eb.client.put(`/tasks/${mine.id}/assignees`, { userIds: [] });
    expect(left.status).toBe(200);
    expect(await left.json()).toMatchObject({ assignees: [] });
    expect((await t.eb.client.get(`/tasks/${mine.id}`)).status).toBe(404);
  });
});

describe('Several people at the same moment', () => {
  const statuses = async (all: Promise<Response>[]) => (await Promise.all(all)).map((r) => r.status).sort();

  it('the last place goes to one family', async () => {
    const t = await kita();
    for (let i = 1; i <= 5; i++) {
      const slot = await json(t.vorstand.post('/duties/slots', { typeId: t.type.id, date: addDays(NOW, i) }));
      expect(await statuses([t.eb, t.sam, t.kim].map((p) => p.client.post(`/duties/slots/${slot.id}/signup`, {})))).toEqual([201, 409, 409]);
      expect((await json(t.vorstand.get(`/duties/slots/${slot.id}`))).assignments).toHaveLength(1);
    }
  });

  it('an offered duty is taken over once', async () => {
    const t = await kita();
    for (let i = 1; i <= 5; i++) {
      const slot = await json(t.vorstand.post('/duties/slots', { typeId: t.type.id, date: addDays(NOW, i) }));
      const id = (await json(t.eb.client.post(`/duties/slots/${slot.id}/signup`, {}))).assignments[0].id;
      await t.eb.client.post(`/duties/assignments/${id}/offer`, { offered: true });
      expect(await statuses([t.sam, t.kim].map((p) => p.client.post(`/duties/assignments/${id}/take`, {})))).toEqual([200, 409]);
    }
    expect((await json(t.vorstand.get('/audit?entityType=duty_slot'))).filter((e: any) => e.action === 'duty.swapped')).toHaveLength(5);
  });

  it('distributing twice fills every place once', async () => {
    const t = await kita();
    for (let i = 1; i <= 4; i++) await t.vorstand.post('/duties/slots', { typeId: t.type.id, date: addDays(NOW, i) });
    const run = () => t.vorstand.post('/duties/distribute', { from: NOW, to: addDays(NOW, 10), dryRun: false });
    const counts = (await Promise.all([json(run()), json(run())])).map((r) => r.proposals.length).sort();
    expect(counts).toEqual([0, 4]);
  });

  it('help is credited once per family', async () => {
    const t = await kita();
    const task = await json(t.vorstand.post('/tasks', { title: 'Umzug', helpWanted: true }));
    expect(await statuses([1, 2, 3].map(() => t.eb.client.post(`/tasks/${task.id}/take`)))).toEqual([200, 409, 409]);
    expect(await statuses([1, 2, 3].map(() => t.vorstand.post(`/tasks/${task.id}/credit`, { userId: t.eb.id, minutes: 60 })))).toEqual([200, 409, 409]);
    expect(await json(t.vorstand.get(`/tasks/${task.id}/credits`))).toHaveLength(1);
  });
});

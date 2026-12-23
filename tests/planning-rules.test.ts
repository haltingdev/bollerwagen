/** Rules of roster and planning that need concurrent requests, or that `planning.test.ts` does not cover. */
import { describe, expect, it } from 'vitest';
import { today } from '@bollerwagen/shared/dates';
import { notifications, rosterShifts } from './schema/index.js';
import { setup } from './helpers.js';

const WEEK = '2027-03-01';

async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  await vorstand.patch('/settings', { federalState: 'BE' });
  const sun = await (await vorstand.post('/groups', { name: 'Sonnen', capacity: 12 })).json();
  await vorstand.put(`/vacation/staff/${t.users.anna.id}/groups/${sun.id}`, { kind: 'stamm' });
  await vorstand.put(`/vacation/schedules/${t.users.anna.id}/2026-01-01`, { weekdays: [1, 2, 3, 4, 5], weeklyHours: 38.5 });
  const child = (firstName: string, extra: Record<string, unknown>) =>
    vorstand.post('/families/children', { firstName, lastName: 'M', startDate: '2026-01-01', careHours: 45, groupId: sun.id, ...extra }).then((r) => r.json());
  const mia = await child('Mia', { birthDate: '2025-06-15' });
  const paul = await child('Paul', { birthDate: '2023-03-01' });
  return { ...t, vorstand, sun, mia, paul };
}

describe('Roster', () => {
  it('several people create and publish a week at once: created once, announced once', async () => {
    const t = await kita();
    await t.vorstand.put(`/roster/template/${t.users.anna.id}/1`, { shifts: [{ start: '08:00', end: '16:00' }] });
    const four = <T>(f: () => Promise<T>) => Promise.all([f(), f(), f(), f()]);
    const created = await four(() => t.vorstand.post(`/roster/week/${WEEK}/create`));
    expect(created.map((r) => r.status).filter((s) => s < 300)).toHaveLength(1);
    expect(created.map((r) => r.status).filter((s) => s === 409)).toHaveLength(3);
    expect(await t.db.query.rosterShifts.findMany()).toHaveLength(1);
    const published = await four(() => t.vorstand.post(`/roster/week/${WEEK}/publish`, { published: true }));
    expect(published.every((r) => r.status === 200)).toBe(true);
    const told = (await t.db.select().from(notifications).all()).filter((n) => n.userId === t.users.anna.id && n.category === 'dienstplan');
    expect(told).toHaveLength(1);
  });

  it('group 0 is an unknown group', async () => {
    const t = await kita();
    const shifts = [{ start: '08:00', end: '16:00', groupId: 0 }];
    expect((await t.vorstand.put(`/roster/template/${t.users.anna.id}/1`, { shifts })).status).toBe(400);
  });
});

describe('Planning', () => {
  it('scenarios change children, staff and places without touching the real data', async () => {
    const t = await kita();
    const from = '2027-02-01';
    const changes = [
      { kind: 'end_child', id: 'a', childId: t.mia.id, from },
      { kind: 'change_child', id: 'b', childId: t.paul.id, from: '2027-03-01', groupId: null, flags: ['integration'] },
      { kind: 'add_child', id: 'c', label: 'Neues Kind', birthDate: '2024-01-01', from, to: '2027-02-28', scope: 'ganztag', groupId: t.sun.id },
      { kind: 'change_staff', id: 'd', userId: t.users.anna.id, from, weeklyHours: 19.25 },
      { kind: 'add_staff', id: 'e', label: 'Neue Kraft', weeklyHours: 38.5, category: 'paedagogisch', sharePct: 50, from: '2027-03-01' },
      { kind: 'capacity', id: 'f', groupId: t.sun.id, from, capacity: 5 },
    ];
    const { id } = await (await t.vorstand.post('/planning/scenarios', { name: 'Probe', changes })).json();
    const months = async (query = '') => (await (await t.vorstand.get(`/planning/forecast?from=2027-01-01&months=3${query}`)).json()).months;
    const real = await months();
    const [jan, feb, mar] = await months(`&scenario=${id}`);
    expect(jan).toEqual(real[0]);
    expect(real[2]).toMatchObject({ children: { total: 2, planned: 0 }, groups: [{ children: 2, capacity: 12 }], staff: { fte: 1 } });
    expect(feb).toMatchObject({ children: { total: 2, planned: 1 }, groups: [{ children: 2, planned: 1, capacity: 5, free: 3 }], staff: { fte: 0.5 } });
    expect(mar).toMatchObject({ children: { total: 1 }, withoutGroup: { children: 1 }, groups: [{ children: 0, free: 5 }], staff: { fte: 1, people: 3 }, poolFte: 0.5 });
    expect((await t.vorstand.get('/planning/forecast?scenario=999')).status).toBe(404);
  });

  it('reports a day short of staff once, also when two servers look at the same time', async () => {
    const t = await kita();
    const date = '2027-01-12';
    await t.db.insert(rosterShifts).values({ userId: t.users.anna.id, date, start: '08:00', end: '09:00', groupId: t.sun.id }).run();
    const all = await Promise.all([1, 2, 3].map(() => t.runJob('planning.ratio_report', { date, time: '07:00' })));
    expect(all.filter((r) => r !== null)).toEqual([{ groups: 1 }]);
    const sent = (await t.db.select().from(notifications).all()).filter((n) => n.kind === 'planning.ratio_short' && n.userId === t.users.vorstand.id);
    expect(sent).toHaveLength(1);
  });

  it('shows today’s shortage on the overview, only with planning.view', async () => {
    const t = await kita();
    const date = today();
    await t.db.insert(rosterShifts).values({ userId: t.users.anna.id, date, start: '08:00', end: '09:00', groupId: t.sun.id }).run();
    const { closed } = await (await t.vorstand.get('/planning/day')).json();
    const hints = async (c: typeof t.vorstand) => (await (await c.get('/attention')).json()).filter((i: { source: string }) => i.source === 'planning');
    // nothing to report on a holiday
    const expected = closed ? [] : [expect.objectContaining({ id: `planning.short:${date}:Sonnen`, title: 'Heute zu wenig Personal in Sonnen', tone: 'warning', due: date, link: `/planung/tag?date=${date}` })];
    expect(await hints(t.vorstand)).toEqual(expected);
    expect(await hints(await t.as('anna@test.local'))).toEqual([]);
  });
});

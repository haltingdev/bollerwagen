import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { notifications } from './schema/index.js';
import { addDays, addMonths, mondayOf, today } from '@bollerwagen/shared/dates';
import { closures, holidays, leaveRequests, overtimeEntries, timeEntries, workSchedules } from './schema/vacation.js';
import { auditLog } from './schema/index.js';
import { PW, setup } from './helpers.js';

const now = today();
const nextMon = addDays(mondayOf(now), 7);

async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  const anna = await t.as('anna@test.local');
  const ben = await t.as('ben@test.local');
  const eb = await t.as('eb@test.local');
  const lea = await t.createUser({ email: 'lea@test.local', name: 'lea', password: PW, roles: ['leitung'] });
  const leitung = await t.as('lea@test.local');
  return { ...t, vorstand, leitung, anna, ben, eb, leaId: lea.id, annaId: t.users.anna.id, benId: t.users.ben.id };
}

const notes = async (t: Awaited<ReturnType<typeof kita>>, userId: number, kind: string) =>
  await t.db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.kind, kind))).all();

describe('Sick notes', () => {
  it('staff report themselves sick and extend it; head and board are told, colleagues are not', async () => {
    const t = await kita();
    const res = await t.anna.post('/vacation/sick', {});
    expect(res.status).toBe(201);
    const sick = await res.json();
    expect(sick).toMatchObject({ kind: 'sick', startDate: now, endDate: now, sickNote: false, needsSickNote: false });
    for (const id of [t.users.vorstand.id, t.leaId]) expect(await notes(t, id, 'sick.reported')).toHaveLength(1);
    expect(await notes(t, t.benId, 'sick.reported')).toHaveLength(0);

    // not twice: the first one is extended
    expect((await t.anna.post('/vacation/sick', { startDate: now, endDate: addDays(now, 1) })).status).toBe(409);
    const ext = await t.anna.patch(`/vacation/sick/${sick.id}`, { endDate: addDays(now, 4) });
    expect(ext.status).toBe(200);
    expect(await ext.json()).toMatchObject({ endDate: addDays(now, 4), needsSickNote: true });
    for (const id of [t.users.vorstand.id, t.leaId]) expect(await notes(t, id, 'sick.updated')).toHaveLength(1);

    // neither they themselves nor colleagues tick off the doctor's certificate
    expect((await t.anna.patch(`/vacation/sick/${sick.id}`, { sickNote: true })).status).toBe(403);
    expect((await t.ben.patch(`/vacation/sick/${sick.id}`, { sickNote: true })).status).toBe(403);
    for (const c of [t.vorstand, t.leitung])
      for (const sickNote of [true, false]) expect(await (await c.patch(`/vacation/sick/${sick.id}`, { sickNote })).json()).toMatchObject({ sickNote });

    const mine = await (await t.anna.get('/vacation/sick')).json();
    expect(mine.current).toMatchObject({ id: sick.id });
    expect((await t.ben.get(`/vacation/sick?userId=${t.annaId}`)).status).toBe(403);
    expect((await t.eb.post('/vacation/sick', {})).status).toBe(403);
  });

  it('a sick child needs a certificate from the first day; head and board get an overview, colleagues do not', async () => {
    const t = await kita();
    await t.ben.post('/vacation/sick', { kind: 'child_sick' });
    for (const c of [t.vorstand, t.leitung]) {
      const ov = await (await c.get('/vacation/sick/overview')).json();
      expect(ov.today.map((e: { userId: number; kind: string }) => [e.userId, e.kind])).toEqual([[t.benId, 'child_sick']]);
      expect(ov.missingSickNote).toHaveLength(1);
    }
    expect((await t.anna.get('/vacation/sick/overview')).status).toBe(403);
  });

  it('only head and board report others sick; staff withdraw a sick note only before it begins', async () => {
    const t = await kita();
    expect((await t.ben.post('/vacation/sick', { userId: t.annaId })).status).toBe(403);
    const r = await t.vorstand.post('/vacation/sick', { userId: t.annaId, startDate: nextMon, endDate: addDays(nextMon, 1) });
    expect(r.status).toBe(201);
    expect(await notes(t, t.annaId, 'sick.onBehalf')).toHaveLength(1);
    const { id } = await r.json();
    // begins in the future: can be withdrawn
    expect((await t.anna.post(`/vacation/requests/${id}/cancel`)).status).toBe(200);
    expect((await (await t.anna.get('/vacation/sick')).json()).current).toBeNull();
    // has begun: only head and board can
    for (const c of [t.vorstand, t.leitung]) {
      const past = await (await t.anna.post('/vacation/sick', { startDate: addDays(now, -2), endDate: now })).json();
      expect((await t.anna.post(`/vacation/requests/${past.id}/cancel`)).status).toBe(409);
      expect((await c.post(`/vacation/requests/${past.id}/cancel`)).status).toBe(200);
    }
    expect((await t.leitung.post('/vacation/sick', { userId: t.annaId, startDate: nextMon })).status).toBe(201);
    // too long ago
    expect((await t.anna.post('/vacation/sick', { startDate: addDays(now, -40) })).status).toBe(400);
  });

  it('colleagues see that somebody is absent, head and board see that they are sick', async () => {
    const t = await kita();
    await t.anna.post('/vacation/sick', { startDate: nextMon, endDate: nextMon });
    const range = `from=${nextMon}&to=${nextMon}`;
    const forBen = await (await t.ben.get(`/vacation/calendar?${range}`)).json();
    expect(forBen.find((r: { userId: number }) => r.userId === t.annaId)).toMatchObject({ kind: 'absent' });
    for (const c of [t.vorstand, t.leitung, t.anna]) {
      const seen = await (await c.get(`/vacation/calendar?${range}`)).json();
      expect(seen.find((r: { userId: number }) => r.userId === t.annaId)).toMatchObject({ kind: 'sick' });
    }

    const items = async (c: typeof t.ben) => (await (await c.get(`/calendar?${range}`)).json()) as { title: string }[];
    expect((await items(t.ben)).some((i) => i.title === 'Abwesend: anna')).toBe(true);
    expect((await items(t.ben)).some((i) => i.title.includes('Krank'))).toBe(false);
    for (const c of [t.vorstand, t.leitung]) expect((await items(c)).some((i) => i.title === 'Krank: anna')).toBe(true);
  });

  it('days sick during leave do not count as leave, once there is a certificate', async () => {
    const t = await kita();
    // the next week whose five working days are in one year, without a holiday or closure:
    // otherwise the test would fail around New Year
    let mon = nextMon;
    const free = (await t.db.select().from(holidays).all()).map((h) => h.date);
    const closed = await t.db.select().from(closures).all();
    const isClosed = (d: string) => free.includes(d) || closed.some((c) => c.startDate <= d && d <= c.endDate);
    while (mon.slice(0, 4) !== addDays(mon, 4).slice(0, 4) || [0, 1, 2, 3, 4].some((d) => isClosed(addDays(mon, d)))) mon = addDays(mon, 7);
    const y = mon.slice(0, 4);
    await t.vorstand.put(`/vacation/entitlements/${t.annaId}/${y}`, { days: 30 });
    // five days of approved leave, sick on the first three
    expect((await t.vorstand.post('/vacation/requests', { userId: t.annaId, startDate: mon, endDate: addDays(mon, 4), approve: true })).status).toBe(201);
    const sick = await (await t.vorstand.post('/vacation/sick', { userId: t.annaId, startDate: mon, endDate: addDays(mon, 2) })).json();
    expect(await (await t.anna.get(`/vacation/balance?year=${y}`)).json()).toMatchObject({ taken: 5, sickCredit: 0 });
    await t.vorstand.patch(`/vacation/sick/${sick.id}`, { sickNote: true });
    expect(await (await t.anna.get(`/vacation/balance?year=${y}`)).json()).toMatchObject({ taken: 2, sickCredit: 3 });
  });

  it('sick days have no target time and are not missing where a time log is required', async () => {
    const t = await kita();
    await t.vorstand.patch('/settings', { timeTrackingMode: 'work_times', timeTrackingRequired: true });
    await t.vorstand.put(`/vacation/schedules/${t.annaId}/2000-01-01`, { weekdays: [1, 2, 3, 4, 5], weeklyHours: 40 });
    const mon = addDays(mondayOf(now), -7);
    await t.anna.post('/vacation/sick', { startDate: mon, endDate: addDays(mon, 4) });
    const days = (await (await t.anna.get(`/vacation/time?from=${mon}&to=${addDays(mon, 4)}`)).json()).days;
    expect(days.every((d: { missing: boolean; target: number }) => !d.missing && d.target === 0)).toBe(true);
    expect(days[0].absence).toMatchObject({ kind: 'krank', label: 'Krank' });
  });

  it('sick notes are deleted after 12 months, leave stays', async () => {
    const t = await kita();
    const old = addMonths(now, -13);
    // directly in the database: the API only takes the last 31 days
    await t.db.insert(leaveRequests).values({ userId: t.annaId, startDate: old, endDate: addDays(old, 2), kind: 'sick', status: 'genehmigt' }).run();
    await t.db.insert(leaveRequests).values({ userId: t.annaId, startDate: old, endDate: addDays(old, 4), kind: 'vacation', status: 'genehmigt' }).run();
    await t.anna.post('/vacation/sick', { startDate: now, endDate: now });

    const n = await t.runJob('vacation.sick_retention', { date: now });
    expect(n).toBe(1);
    const rows = await t.db.select({ id: leaveRequests.id, kind: leaveRequests.kind }).from(leaveRequests).all();
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.kind).sort()).toEqual(['sick', 'vacation']);
    expect(await t.runJob('vacation.sick_retention', { date: now })).toBe(0);
  });

  it('deleting old sick notes keeps the overtime balance and takes name and dates out of the audit log', async () => {
    const t = await kita();
    await t.vorstand.patch('/settings', { timeTrackingMode: 'work_times' });
    const day = addDays(mondayOf(addMonths(now, -14)), 1); // a Tuesday
    await t.db.insert(workSchedules).values({ userId: t.annaId, validFrom: addMonths(now, -24), weekdays: '1,2,3,4,5', weeklyMinutes: 40 * 60 }).run();
    // sick for half a day after three hours of work: half the target time
    await t.db.insert(timeEntries).values({ userId: t.annaId, date: day, start: '08:00', end: '11:00' }).run();
    const sick = await t.db.insert(leaveRequests).values({ userId: t.annaId, startDate: day, endDate: day, startHalf: true, kind: 'sick', status: 'genehmigt' }).returning().get();
    await t.db.insert(auditLog).values({ at: new Date().toISOString(), action: 'sick.reported', entityType: 'leave_request', entityId: String(sick.id), summary: `Krankmeldung für anna eingetragen (${day})` }).run();
    const before = (await (await t.vorstand.get(`/vacation/overtime?userId=${t.annaId}`)).json()).balance;

    expect(await t.runJob('vacation.sick_retention', { date: now })).toBe(1);
    expect((await (await t.vorstand.get(`/vacation/overtime?userId=${t.annaId}`)).json()).balance).toBe(before);
    const booked = await t.db.select().from(overtimeEntries).where(eq(overtimeEntries.userId, t.annaId)).all();
    expect(booked).toHaveLength(1);
    expect(booked[0]!.note).not.toMatch(/krank/i);
    const log = (await t.db.select().from(auditLog).where(eq(auditLog.entityId, String(sick.id))).get())!;
    expect(log.summary).toBe('Krankmeldung (nach Löschfrist entfernt)');
    expect(JSON.stringify(await t.db.select().from(auditLog).all())).not.toContain(day);
    // less than 12 months is not possible, because of sick pay
    expect((await t.vorstand.patch('/settings', { sickRetentionMonths: 6 })).status).toBe(400);
  });
});

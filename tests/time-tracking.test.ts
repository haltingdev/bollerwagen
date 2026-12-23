import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { notifications } from './schema/index.js';
import { addDays, mondayOf, today } from '@bollerwagen/shared/dates';
import { overtimeOffMinutes, targetMinutes } from '@bollerwagen/shared/leave-days';
import { setup } from './helpers.js';

// the week before last: all days are in the past
const mon = mondayOf(addDays(today(), -14));
const tue = addDays(mon, 1);
const wed = addDays(mon, 2);
const fri = addDays(mon, 4);
const nextMonday = addDays(mondayOf(today()), 7);

async function kita(mode: 'off' | 'overtime_only' | 'work_times', required = false) {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  const anna = await t.as('anna@test.local');
  const ben = await t.as('ben@test.local');
  expect((await vorstand.patch('/settings', { timeTrackingMode: mode, timeTrackingRequired: required })).status).toBe(200);
  // 8 hours of target time per day
  expect((await vorstand.put(`/vacation/schedules/${t.users.anna.id}/2000-01-01`, { weekdays: [1, 2, 3, 4, 5], weeklyHours: 40 })).status).toBe(200);
  return { ...t, vorstand, anna, ben, annaId: t.users.anna.id };
}

describe('Target time and time off for overtime (calculation)', () => {
  const sched = [{ validFrom: '2027-01-01', weekdays: [1, 2, 3], weeklyMinutes: 1200 }]; // 20 h on 3 days
  it('target time is weekly hours by working days, 0 on days off and holidays, null without hours', () => {
    expect(targetMinutes(sched, '2027-05-03', new Set())).toBe(400); // Monday
    expect(targetMinutes(sched, '2027-05-06', new Set())).toBe(0); // Thursday, a day off
    expect(targetMinutes(sched, '2027-05-03', new Set(['2027-05-03']))).toBe(0);
    expect(targetMinutes(sched, '2026-12-28', new Set())).toBeNull(); // before the first schedule
  });
  it('time off costs the target time, half of it for half days', () => {
    expect(overtimeOffMinutes({ startDate: '2027-05-03', endDate: '2027-05-07' }, new Set(), sched)).toBe(1200);
    expect(overtimeOffMinutes({ startDate: '2027-05-03', endDate: '2027-05-03', startHalf: true }, new Set(), sched)).toBe(200);
    expect(overtimeOffMinutes({ startDate: '2026-12-28', endDate: '2026-12-28' }, new Set(), sched)).toBeNull();
  });
});

describe('Working time and overtime balance', () => {
  it('switched off: no time log and no time off for overtime', async () => {
    const t = await kita('off');
    expect((await t.anna.post('/vacation/time', { date: mon, start: '08:00', end: '16:00' })).status).toBe(409);
    expect((await t.anna.post('/vacation/overtime', { date: mon, minutes: 60 })).status).toBe(409);
    expect((await t.anna.post('/vacation/requests', { startDate: nextMonday, endDate: nextMonday, kind: 'overtime_off' })).status).toBe(400);
    expect(await (await t.anna.get('/vacation/overtime')).json()).toMatchObject({ mode: 'off', balance: 0 });
  });

  it('time log: several entries a day, overtime is the time worked minus the target', async () => {
    const t = await kita('work_times');
    // Monday: 9 h, +1 h
    expect((await t.anna.post('/vacation/time', { date: mon, start: '07:00', end: '12:00' })).status).toBe(201);
    const second = await t.anna.post('/vacation/time', { date: mon, start: '12:30', end: '16:30', note: 'Elternabend vorbereitet' });
    expect(second.status).toBe(201);
    expect((await t.anna.post('/vacation/time', { date: mon, start: '11:00', end: '13:00' })).status).toBe(409); // overlaps
    expect((await t.anna.post('/vacation/time', { date: mon, start: '12:00', end: '12:30' })).status).toBe(201); // right between the two: 9.5 h
    expect((await t.anna.post('/vacation/time', { date: tue, start: '14:00', end: '09:00' })).status).toBe(400);
    expect((await t.anna.post('/vacation/time', { date: addDays(today(), 1), start: '08:00', end: '09:00' })).status).toBe(400);
    // Tuesday: 7 h, −1 h
    expect((await t.anna.post('/vacation/time', { date: tue, start: '08:00', end: '15:00' })).status).toBe(201);

    let acc = await (await t.anna.get('/vacation/overtime')).json();
    expect(acc).toMatchObject({ mode: 'work_times', loggedMinutes: 30, balance: 30, weeklyHoursSet: true });

    // Tuesday changed to 8 h
    const tueEntry = (await (await t.anna.get(`/vacation/time?from=${tue}&to=${tue}`)).json()).entries[0];
    expect((await t.anna.patch(`/vacation/time/${tueEntry.id}`, { start: '08:00', end: '16:00' })).status).toBe(200);

    const week = await (await t.anna.get(`/vacation/time?from=${mon}&to=${fri}`)).json();
    expect(week.days.find((d: { date: string }) => d.date === mon)).toMatchObject({ target: 480, worked: 570, diff: 90 });
    expect(week.days.find((d: { date: string }) => d.date === wed)).toMatchObject({ worked: 0, diff: null, missing: false });

    // colleagues may not, whoever manages leave may
    expect((await t.ben.post('/vacation/time', { userId: t.annaId, date: wed, start: '08:00', end: '16:00' })).status).toBe(403);
    expect((await t.ben.get(`/vacation/time?userId=${t.annaId}&from=${mon}&to=${fri}`)).status).toBe(403);
    expect((await t.ben.del(`/vacation/time/${tueEntry.id}`)).status).toBe(403);
    expect((await t.vorstand.post('/vacation/time', { userId: t.annaId, date: wed, start: '08:00', end: '16:00' })).status).toBe(201);

    // with a time log, staff do not book overtime themselves
    expect((await t.anna.post('/vacation/overtime', { date: wed, minutes: 120 })).status).toBe(409);
    expect((await t.vorstand.post('/vacation/overtime', { userId: t.annaId, date: wed, minutes: 120, note: 'Übertrag' })).status).toBe(201);
    acc = await (await t.anna.get('/vacation/overtime')).json();
    expect(acc).toMatchObject({ bookedMinutes: 120, loggedMinutes: 90, balance: 210 });
    expect(acc.entries[0]).toMatchObject({ minutes: 120, note: 'Übertrag', createdByName: 'vorstand' });

    // a day off costs 8 h and does not count as leave
    const off = await t.anna.post('/vacation/requests', { startDate: nextMonday, endDate: nextMonday, kind: 'overtime_off' });
    expect(off.status).toBe(201);
    expect(await off.json()).toMatchObject({ kind: 'overtime_off', days: 1, minutes: 480 });
    acc = await (await t.anna.get('/vacation/overtime')).json();
    expect(acc).toMatchObject({ balance: 210, pendingOffMinutes: 480, available: -270 });
    expect(await (await t.anna.get(`/vacation/balance?year=${nextMonday.slice(0, 4)}`)).json()).toMatchObject({ pending: 0, taken: 0 });
    expect(t.mailer.sent.some((m) => m.subject === 'Neuer Antrag auf Überstundenabbau: anna')).toBe(true);

    const staff = await (await t.vorstand.get('/vacation/overtime/staff')).json();
    expect(staff.find((s: { userId: number }) => s.userId === t.annaId)).toMatchObject({ balance: 210 });
    expect((await t.anna.get('/vacation/overtime/staff')).status).toBe(403);
  });

  it('no target time on days of leave, half of it on half days', async () => {
    const t = await kita('work_times');
    // approved leave: all of Monday, Tuesday from noon
    expect((await t.vorstand.post('/vacation/requests', { userId: t.annaId, startDate: mon, endDate: tue, endHalf: true, approve: true })).status).toBe(201);
    await t.anna.post('/vacation/time', { date: tue, start: '08:00', end: '12:00' }); // 4 h, as due
    await t.anna.post('/vacation/time', { date: mon, start: '09:00', end: '10:00' }); // worked during leave: +1 h
    const days = (await (await t.anna.get(`/vacation/time?from=${mon}&to=${tue}`)).json()).days;
    expect(days.map((d: { target: number; diff: number }) => [d.target, d.diff])).toEqual([
      [0, 60],
      [240, 0],
    ]);
    expect(await (await t.anna.get('/vacation/overtime')).json()).toMatchObject({ loggedMinutes: 60 });
  });

  it('time off for overtime needs weekly hours', async () => {
    const t = await kita('overtime_only');
    expect((await t.ben.post('/vacation/requests', { startDate: nextMonday, endDate: nextMonday, kind: 'overtime_off' })).status).toBe(400);
  });

  it('overtime only: staff enter their own, corrections are for those who manage leave', async () => {
    const t = await kita('overtime_only');
    expect((await t.anna.post('/vacation/time', { date: mon, start: '08:00', end: '16:00' })).status).toBe(409);
    const own = await t.anna.post('/vacation/overtime', { date: mon, minutes: 90, note: 'Sommerfest' });
    expect(own.status).toBe(201);
    expect((await t.anna.post('/vacation/overtime', { date: mon, minutes: -30 })).status).toBe(400);
    const corr = await (await t.vorstand.post('/vacation/overtime', { userId: t.annaId, date: tue, minutes: -30, note: 'Korrektur' })).json();
    expect((await t.anna.del(`/vacation/overtime/${corr.id}`)).status).toBe(403);
    expect(await (await t.anna.get('/vacation/overtime')).json()).toMatchObject({ balance: 60 });
    expect((await t.anna.del(`/vacation/overtime/${(await own.json()).id}`)).status).toBe(204);
    expect(await (await t.anna.get('/vacation/overtime')).json()).toMatchObject({ balance: -30 });
  });

  it('required time log: missing working days are shown, with one reminder', async () => {
    const t = await kita('work_times', true);
    await t.vorstand.put(`/vacation/holidays/${wed}`, { name: 'Testfeiertag' });
    await t.anna.post('/vacation/time', { date: mon, start: '08:00', end: '16:00' });
    const days = (await (await t.anna.get(`/vacation/time?from=${mon}&to=${addDays(mon, 6)}`)).json()).days as { date: string; missing: boolean }[];
    expect(days.filter((d) => d.missing).map((d) => d.date)).toEqual([tue, addDays(mon, 3), fri]); // Wednesday is a holiday

    await t.runJob('vacation.time_log_reminders');
    await t.runJob('vacation.time_log_reminders'); // only one reminder
    const yesterday = addDays(today(), -1);
    const [day] = (await (await t.anna.get(`/vacation/time?from=${yesterday}&to=${yesterday}`)).json()).days as { missing: boolean }[];
    const expected = day!.missing ? 1 : 0;
    const sent = await t.db.select().from(notifications).where(and(eq(notifications.userId, t.annaId), eq(notifications.kind, 'time.missing'))).all();
    expect(sent).toHaveLength(expected);

    // not required: nothing is missing
    await t.vorstand.patch('/settings', { timeTrackingRequired: false });
    expect((await (await t.anna.get(`/vacation/time?from=${mon}&to=${fri}`)).json()).days.some((d: { missing: boolean }) => d.missing)).toBe(false);
  });
});

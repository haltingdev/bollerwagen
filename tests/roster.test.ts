import { describe, expect, it } from 'vitest';
import { isoWeekNumber, mondayOf } from '@bollerwagen/shared/dates';
import { hasOverlap } from '@bollerwagen/shared/time';
import { PW, setup } from './helpers.js';

const WEEK = '2027-03-01'; // Monday
const early = { start: '07:30', end: '14:00' };
const late = { start: '10:00', end: '16:30' };

async function rosterSetup() {
  const t = await setup();
  const lea = await t.createUser({ email: 'lea@test.local', name: 'lea', password: PW, roles: ['mitarbeiter', 'leitung'] });
  return { ...t, lea };
}

describe('Helpers for time', () => {
  it('week, week number, overlap', () => {
    expect(mondayOf('2027-03-04')).toBe('2027-03-01');
    expect(isoWeekNumber('2027-03-01')).toBe(9);
    expect(hasOverlap([early, late])).toBe(true);
    expect(hasOverlap([{ start: '07:00', end: '10:00' }, { start: '10:00', end: '12:00' }])).toBe(false);
  });
});

describe('Roster', () => {
  it("head and board edit, staff look, guardians can't", async () => {
    const t = await rosterSetup();
    const anna = await t.as('anna@test.local');
    const lea = await t.as('lea@test.local');
    const vorstand = await t.as('vorstand@test.local');
    const eb = await t.as('eb@test.local');

    expect((await anna.put(`/roster/template/${t.users.anna.id}/1`, { shifts: [early] })).status).toBe(403);
    expect((await lea.put(`/roster/template/${t.users.anna.id}/1`, { shifts: [early] })).status).toBe(200);
    expect((await vorstand.put(`/roster/template/${t.users.ben.id}/1`, { shifts: [late] })).status).toBe(200);
    expect((await anna.get(`/roster/week/${WEEK}`)).status).toBe(200);
    expect((await eb.get(`/roster/week/${WEEK}`)).status).toBe(403);

    const me = await (await lea.get('/auth/me')).json();
    expect(me.permissions).toContain('roster.edit');
    expect(me.permissions).not.toContain('vacation.decide');
  });

  it('template → preview → create the week → publish', async () => {
    const t = await rosterSetup();
    const lea = await t.as('lea@test.local');
    const anna = await t.as('anna@test.local');
    for (const wd of [1, 2, 3, 4, 5]) {
      await lea.put(`/roster/template/${t.users.anna.id}/${wd}`, { shifts: [early] });
      await lea.put(`/roster/template/${t.users.ben.id}/${wd}`, { shifts: [late] });
    }
    // split shift; overlaps and wrong times are refused
    expect((await lea.put(`/roster/template/${t.lea.id}/1`, { shifts: [{ start: '07:00', end: '09:00' }, { start: '14:00', end: '17:00' }] })).status).toBe(200);
    expect((await lea.put(`/roster/template/${t.lea.id}/2`, { shifts: [early, late] })).status).toBe(400);
    expect((await lea.put(`/roster/template/${t.lea.id}/2`, { shifts: [{ start: '14:00', end: '09:00' }] })).status).toBe(400);
    expect((await lea.put(`/roster/template/${t.users.eb.id}/1`, { shifts: [early] })).status).toBe(404);

    // Anna has approved leave on Wednesday, Ben only requested his for Thursday
    const vorstand = await t.as('vorstand@test.local');
    await vorstand.post('/vacation/requests', { userId: t.users.anna.id, startDate: '2027-03-03', endDate: '2027-03-03', approve: true });
    await (await t.as('ben@test.local')).post('/vacation/requests', { startDate: '2027-03-04', endDate: '2027-03-04' });
    // Friday is a public holiday
    await vorstand.put('/vacation/holidays/2027-03-05', { name: 'Testfeiertag' });

    const preview = await (await lea.get(`/roster/week/${WEEK}`)).json();
    expect(preview.status).toBe('vorlage');
    expect(preview.canEdit).toBe(true);
    const annaDays = preview.shifts.filter((s: any) => s.userId === t.users.anna.id).map((s: any) => s.date);
    expect(annaDays).toEqual(['2027-03-01', '2027-03-02', '2027-03-04']); // without leave (Wed) and holiday (Fri)
    const benDays = preview.shifts.filter((s: any) => s.userId === t.users.ben.id).map((s: any) => s.date);
    expect(benDays).toContain('2027-03-04'); // requested: the shift stays, with a hint
    expect(preview.absences).toContainEqual({ userId: t.users.ben.id, date: '2027-03-04', kind: 'beantragt' });
    expect(preview.absences).toContainEqual({ userId: t.users.anna.id, date: '2027-03-03', kind: 'urlaub' });

    // staff see no shifts before the week is created
    expect((await (await anna.get(`/roster/week/${WEEK}`)).json()).shifts).toEqual([]);

    expect((await lea.post(`/roster/week/${WEEK}/create`)).status).toBe(201);
    expect((await lea.post(`/roster/week/${WEEK}/create`)).status).toBe(409);
    const draft = await (await lea.get(`/roster/week/${WEEK}`)).json();
    expect(draft.status).toBe('entwurf');
    expect(draft.shifts.every((s: any) => typeof s.id === 'number')).toBe(true);
    expect((await (await anna.get(`/roster/week/${WEEK}`)).json()).shifts).toEqual([]); // the draft is invisible

    await lea.post(`/roster/week/${WEEK}/publish`, { published: true });
    const pub = await (await anna.get(`/roster/week/${WEEK}`)).json();
    expect(pub.status).toBe('veroeffentlicht');
    expect(pub.canEdit).toBe(false);
    expect(pub.shifts.length).toBe(draft.shifts.length);
    // one mail per person; Lea, who publishes, gets none
    const published = t.mailer.sent.filter((m) => m.subject === 'Dienstplan KW 9 veröffentlicht').flatMap((m) => m.to);
    expect(published.sort()).toEqual(['anna@test.local', 'ben@test.local']);
  });

  it('change days, notify after publishing, reset', async () => {
    const t = await rosterSetup();
    const lea = await t.as('lea@test.local');
    await lea.put(`/roster/template/${t.users.anna.id}/1`, { shifts: [early] });

    // can't be changed before the week is created
    expect((await lea.put(`/roster/week/${WEEK}/shifts/${t.users.anna.id}/2027-03-01`, { shifts: [late] })).status).toBe(409);
    await lea.post(`/roster/week/${WEEK}/create`);
    expect((await lea.put(`/roster/week/${WEEK}/shifts/${t.users.anna.id}/2027-03-08`, { shifts: [late] })).status).toBe(400);
    expect((await lea.put('/roster/week/2027-03-02/shifts/1/2027-03-02', { shifts: [] })).status).toBe(400); // not a Monday

    const res = await lea.put(`/roster/week/${WEEK}/shifts/${t.users.anna.id}/2027-03-01`, { shifts: [{ ...late, note: 'Vertretung' }] });
    expect(await res.json()).toMatchObject([{ start: '10:00', end: '16:30', note: 'Vertretung' }]);
    expect(t.mailer.sent).toHaveLength(0); // draft: no mail

    await lea.post(`/roster/week/${WEEK}/publish`, { published: true });
    await lea.put(`/roster/week/${WEEK}/shifts/${t.users.anna.id}/2027-03-01`, { shifts: [] });
    expect(t.mailer.sent.at(-1)).toMatchObject({ to: ['anna@test.local'], subject: 'Dienständerung am 01.03.2027' });
    expect(t.mailer.sent.at(-1)!.text).toContain('kein Dienst');

    expect((await lea.del(`/roster/week/${WEEK}`)).status).toBe(204);
    const after = await (await lea.get(`/roster/week/${WEEK}`)).json();
    expect(after.status).toBe('vorlage');
    expect(after.shifts).toHaveLength(1); // the preview from the template again
  });
});

describe('Settings as switches', () => {
  it('guardians see published rosters only if switched on, without reasons for absence', async () => {
    const t = await rosterSetup();
    const vorstand = await t.as('vorstand@test.local');
    const eb = await t.as('eb@test.local');
    const lea = await t.as('lea@test.local');
    await lea.put(`/roster/template/${t.users.anna.id}/1`, { shifts: [early] });
    await vorstand.post('/vacation/requests', { userId: t.users.ben.id, startDate: '2027-03-01', endDate: '2027-03-01', approve: true });
    await lea.post(`/roster/week/${WEEK}/create`);
    await lea.post(`/roster/week/${WEEK}/publish`, { published: true });

    expect((await (await t.as('anna@test.local')).patch('/settings', { rosterVisibleToGuardians: true })).status).toBe(403);
    expect((await lea.patch('/settings', { rosterVisibleToGuardians: true })).status).toBe(403);
    expect(await (await vorstand.patch('/settings', { rosterVisibleToGuardians: true })).json()).toMatchObject({ rosterVisibleToGuardians: true });

    const week = await (await eb.get(`/roster/week/${WEEK}`)).json();
    expect(week.shifts).toHaveLength(1);
    expect(week.absences).toContainEqual({ userId: t.users.ben.id, date: '2027-03-01', kind: 'abwesend' });
    expect(week.absences.some((a: any) => a.kind === 'urlaub')).toBe(false);

    await vorstand.patch('/settings', { rosterVisibleToGuardians: false });
    expect((await eb.get(`/roster/week/${WEEK}`)).status).toBe(403);
  });

  it('the head decides on leave only if switched on, and never on their own', async () => {
    const t = await rosterSetup();
    const vorstand = await t.as('vorstand@test.local');
    const lea = await t.as('lea@test.local');
    const anna = await t.as('anna@test.local');
    const req = await (await anna.post('/vacation/requests', { startDate: '2027-03-01', endDate: '2027-03-05' })).json();
    const own = await (await lea.post('/vacation/requests', { startDate: '2027-04-05', endDate: '2027-04-05' })).json();

    expect((await lea.post(`/vacation/requests/${req.id}/decide`, { decision: 'genehmigt' })).status).toBe(403);
    expect(await (await lea.get('/vacation/requests?status=beantragt')).json()).toHaveLength(1); // only your own

    await vorstand.patch('/settings', { leitungDecidesVacation: true });
    expect(await (await lea.get('/vacation/requests?status=beantragt')).json()).toHaveLength(2);
    expect((await lea.post(`/vacation/requests/${own.id}/decide`, { decision: 'genehmigt' })).status).toBe(403);
    expect((await lea.post(`/vacation/requests/${req.id}/decide`, { decision: 'genehmigt' })).status).toBe(200);
    expect((await lea.post('/vacation/requests', { userId: t.users.ben.id, startDate: '2027-05-03', endDate: '2027-05-03', approve: true })).status).toBe(201);
    // personal data stays with board and admin
    expect((await lea.put(`/vacation/entitlements/${t.users.ben.id}/2027`, { days: 30 })).status).toBe(403);
  });

  it('hours of the week: target without leave and holidays against plan, only for those who edit', async () => {
    const t = await rosterSetup();
    const lea = await t.as('lea@test.local');
    const anna = await t.as('anna@test.local');
    const vorstand = await t.as('vorstand@test.local');
    // Anna 30 h from Monday to Friday (6 a day), Ben without weekly hours
    expect((await vorstand.put(`/vacation/schedules/${t.users.anna.id}/2000-01-01`, { weekdays: [1, 2, 3, 4, 5], weeklyHours: 30 })).status).toBe(200);
    for (const wd of [1, 2, 3, 4, 5]) await lea.put(`/roster/template/${t.users.anna.id}/${wd}`, { shifts: [early] }); // 6:30 h
    await vorstand.post('/vacation/requests', { userId: t.users.anna.id, startDate: '2027-03-03', endDate: '2027-03-03', approve: true });
    await vorstand.put('/vacation/holidays/2027-03-05', { name: 'Testfeiertag' });

    const week = await (await lea.get(`/roster/week/${WEEK}`)).json();
    const a = week.hours.find((h: any) => h.userId === t.users.anna.id);
    expect(a).toMatchObject({ weeklyMinutes: 1800, targetMinutes: 3 * 360, workedMinutes: null });
    expect(week.hours.find((h: any) => h.userId === t.users.ben.id).targetMinutes).toBeNull();
    // staff see no data from contracts
    expect((await (await anna.get(`/roster/week/${WEEK}`)).json()).hours).toEqual([]);
  });

  it('events from the calendar show up in the roster', async () => {
    const t = await rosterSetup();
    const lea = await t.as('lea@test.local');
    const vorstand = await t.as('vorstand@test.local');
    await vorstand.post('/events', { title: 'Elternabend', startDate: '2027-03-02', allDay: false, startTime: '19:00', endTime: '21:00' });
    await vorstand.post('/events', { title: 'Später', startDate: '2027-03-09' });
    const week = await (await lea.get(`/roster/week/${WEEK}`)).json();
    expect(week.events).toHaveLength(1);
    expect(week.events[0]).toMatchObject({ kind: 'termin', title: 'Elternabend', startDate: '2027-03-02', startTime: '19:00' });
  });
});

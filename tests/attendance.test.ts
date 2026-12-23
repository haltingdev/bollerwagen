import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { loginTokens } from './schema/index.js';
import { addDays, addMonths, today } from '@bollerwagen/shared/dates';
import { absenceReports } from './schema/attendance.js';
import { setup } from './helpers.js';

const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('Sign-in by e-mail link', () => {
  it('a link works once, and unknown addresses are not revealed', async () => {
    const t = await setup();
    // unknown address: same answer, no mail
    expect(await (await t.app.request('/api/auth/link', json({ email: 'niemand@test.local' }))).json()).toEqual({ ok: true });
    expect(t.mailer.sent).toHaveLength(0);

    await t.app.request('/api/auth/link', json({ email: 'EB@test.local' }));
    const mail = t.mailer.sent.at(-1)!;
    expect(mail.to).toEqual(['eb@test.local']);
    const token = mail.text.match(/token=([\w-]+)/)![1]!;

    const res = await t.app.request('/api/auth/link/verify', json({ token }));
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    expect((await t.app.request('/api/auth/me', { headers: { cookie } })).status).toBe(200);
    // valid only once
    expect((await t.app.request('/api/auth/link/verify', json({ token }))).status).toBe(400);
  });

  it('expired links and deactivated accounts do not work', async () => {
    const t = await setup();
    await t.app.request('/api/auth/link', json({ email: 'eb@test.local' }));
    const token = t.mailer.sent.at(-1)!.text.match(/token=([\w-]+)/)![1]!;
    await t.db.update(loginTokens).set({ expiresAt: new Date(Date.now() - 1000) }).run();
    expect((await t.app.request('/api/auth/link/verify', json({ token }))).status).toBe(400);

    // limit: blocked after 5 requests
    for (let i = 0; i < 4; i++) await t.app.request('/api/auth/link', json({ email: 'ben@test.local' }));
    expect((await t.app.request('/api/auth/link', json({ email: 'ben@test.local' }))).status).toBe(200);
    expect((await t.app.request('/api/auth/link', json({ email: 'ben@test.local' }))).status).toBe(429);
    expect(await t.db.select().from(loginTokens).where(eq(loginTokens.userId, t.users.ben.id)).all()).toHaveLength(5);
  });
});

describe('Sign-in with a code from the e-mail', () => {
  const codeOf = (text: string) => text.match(/Anmeldecode lautet: (\d{6})/)![1]!;

  it('the code is in subject and text, signs in once and uses up the link', async () => {
    const t = await setup();
    await t.app.request('/api/auth/link', json({ email: 'eb@test.local' }));
    const mail = t.mailer.sent.at(-1)!;
    const code = codeOf(mail.text);
    expect(mail.subject).toBe(`Dein Anmeldecode: ${code}`);
    const token = mail.text.match(/token=([\w-]+)/)![1]!;

    const res = await t.app.request('/api/auth/link/code', json({ email: 'EB@test.local', code }));
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    expect((await t.app.request('/api/auth/me', { headers: { cookie } })).status).toBe(200);
    // code and link belong together: only one of them works, once
    expect((await t.app.request('/api/auth/link/code', json({ email: 'eb@test.local', code }))).status).toBe(400);
    expect((await t.app.request('/api/auth/link/verify', json({ token }))).status).toBe(400);
  });

  it('a wrong, foreign or expired code does not sign in', async () => {
    const t = await setup();
    await t.app.request('/api/auth/link', json({ email: 'eb@test.local' }));
    const code = codeOf(t.mailer.sent.at(-1)!.text);
    const wrong = code === '000000' ? '000001' : '000000';
    expect((await t.app.request('/api/auth/link/code', json({ email: 'eb@test.local', code: wrong }))).status).toBe(400);
    // the code of another address does not work
    expect((await t.app.request('/api/auth/link/code', json({ email: 'ben@test.local', code }))).status).toBe(400);
    expect((await t.app.request('/api/auth/link/code', json({ email: 'eb@test.local', code: '12a456' }))).status).toBe(400);
    await t.db.update(loginTokens).set({ expiresAt: new Date(Date.now() - 1000) }).run();
    expect((await t.app.request('/api/auth/link/code', json({ email: 'eb@test.local', code }))).status).toBe(400);
  });

  it('after too many wrong attempts the code is dead, the link still works', async () => {
    const t = await setup();
    await t.app.request('/api/auth/link', json({ email: 'eb@test.local' }));
    const mail = t.mailer.sent.at(-1)!;
    const code = codeOf(mail.text);
    await t.db.update(loginTokens).set({ codeAttempts: 5 }).run();
    expect((await t.app.request('/api/auth/link/code', json({ email: 'eb@test.local', code }))).status).toBe(400);
    const token = mail.text.match(/token=([\w-]+)/)![1]!;
    expect((await t.app.request('/api/auth/link/verify', json({ token }))).status).toBe(200);
  });

  it('wrong codes count towards the block of the address', async () => {
    const t = await setup();
    await t.app.request('/api/auth/link', json({ email: 'eb@test.local' }));
    const code = codeOf(t.mailer.sent.at(-1)!.text);
    const wrong = code === '000000' ? '000001' : '000000';
    // blocked after 5, even for the right code; requesting the link is counted separately
    for (let i = 0; i < 5; i++) await t.app.request('/api/auth/link/code', json({ email: 'eb@test.local', code: wrong }));
    expect((await t.app.request('/api/auth/link/code', json({ email: 'eb@test.local', code }))).status).toBe(429);
  });
});

/** Kita with group Sonnen, child Mia (guardian: eb) and child Paul without a guardian */
async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  const sonnen = await (await vorstand.post('/groups', { name: 'Sonnen' })).json();
  const wolken = await (await vorstand.post('/groups', { name: 'Wolken' })).json();
  const mia = await (await vorstand.post('/families/children', { firstName: 'Mia', lastName: 'M', groupId: sonnen.id, startDate: '2024-01-01' })).json();
  const paul = await (await vorstand.post('/families/children', { firstName: 'Paul', lastName: 'P', groupId: wolken.id, startDate: '2024-01-01' })).json();
  await vorstand.put(`/families/children/${mia.id}/guardians/${t.users.eb.id}`, { relation: 'Mutter' });
  return { ...t, vorstand, sonnen, wolken, mia, paul, eb: await t.as('eb@test.local'), anna: await t.as('anna@test.local') };
}

describe('People allowed to pick up', () => {
  it('guardians manage them for their own children, the team sees them', async () => {
    const t = await kita();
    const oma = await (await t.eb.post(`/families/children/${t.mia.id}/pickup`, { name: 'Oma Erna', relation: 'Großmutter', phone: '0221 1' })).json();
    expect(oma).toMatchObject({ name: 'Oma Erna', childId: t.mia.id });
    expect((await t.eb.post(`/families/children/${t.paul.id}/pickup`, { name: 'X' })).status).toBe(403);
    expect(await (await t.anna.get(`/families/children/${t.mia.id}/pickup`)).json()).toHaveLength(1);
    expect((await t.anna.post(`/families/children/${t.mia.id}/pickup`, { name: 'X' })).status).toBe(403); // the team can only look
    expect((await t.eb.del(`/families/children/${t.mia.id}/pickup/${oma.id}`)).status).toBe(204);
  });
});

describe('Reports and daily list', () => {
  it('guardians report for their own children; reports show up in the daily list', async () => {
    const t = await kita();
    const tomorrow = addDays(today(), 1);
    const oma = await (await t.eb.post(`/families/children/${t.mia.id}/pickup`, { name: 'Oma Erna' })).json();

    const sick = await t.eb.post('/attendance/reports', { childId: t.mia.id, kind: 'krank', startDate: tomorrow, endDate: addDays(tomorrow, 1), note: 'Fieber' });
    expect(sick.status).toBe(201);
    expect(await sick.json()).toMatchObject({ kind: 'krank', childName: 'Mia M', reporterName: 'eb', acknowledgedAt: null });

    // validation
    expect((await t.eb.post('/attendance/reports', { childId: t.paul.id, kind: 'krank', startDate: tomorrow })).status).toBe(403);
    expect((await t.eb.post('/attendance/reports', { childId: t.mia.id, kind: 'spaeter', startDate: tomorrow })).status).toBe(400); // time is missing
    expect((await t.eb.post('/attendance/reports', { childId: t.mia.id, kind: 'krank', startDate: addDays(today(), -1) })).status).toBe(400);
    const pickup = await (
      await t.eb.post('/attendance/reports', { childId: t.mia.id, kind: 'abholung', startDate: today(), time: '14:00', pickupPersonId: oma.id })
    ).json();
    expect(pickup).toMatchObject({ time: '14:00', pickupBy: 'Oma Erna' });

    // daily list of the team
    const day = await (await t.anna.get(`/attendance/day?date=${tomorrow}&groupId=${t.sonnen.id}`)).json();
    expect(day.children.map((k: any) => k.firstName)).toEqual(['Mia']);
    expect(day.children[0].reports.map((r: any) => r.kind)).toEqual(['krank']);
    expect(day.summary).toMatchObject({ total: 1, expected: 0, sick: 1, open: 0, unacknowledged: 1 });
    expect((await (await t.anna.get(`/attendance/day?date=${tomorrow}`)).json()).children).toHaveLength(2);

    // guardians don't see the daily list, but their children with reports
    expect((await t.eb.get('/attendance/day')).status).toBe(403);
    const mine = await (await t.eb.get('/attendance/my-children')).json();
    expect(mine.map((k: any) => [k.firstName, k.reports.length, k.pickupPersons.length])).toEqual([['Mia', 2, 1]]);

    // the team acknowledges, the guardian cancels
    const reports = await (await t.anna.get(`/attendance/reports?from=${today()}`)).json();
    const sickId = reports.find((r: any) => r.kind === 'krank').id;
    expect((await t.eb.post(`/attendance/reports/${sickId}/ack`)).status).toBe(403);
    await t.anna.post(`/attendance/reports/${sickId}/ack`);
    expect((await (await t.anna.get(`/attendance/day?date=${tomorrow}`)).json()).summary.unacknowledged).toBe(0);
    await t.eb.post(`/attendance/reports/${sickId}/cancel`);
    expect((await (await t.anna.get(`/attendance/day?date=${tomorrow}`)).json()).summary.sick).toBe(0);
  });

  it('the team ticks off: times are filled in, resetting is possible; no list on closing days', async () => {
    const t = await kita();
    const d = today();
    const res = await (await t.anna.put(`/attendance/day/${d}/children/${t.mia.id}`, { status: 'da' })).json();
    expect(res.status).toMatchObject({ status: 'da', recordedBy: 'anna' });
    expect(res.status.arrivedAt).toMatch(/^\d\d:\d\d$/);
    const gone = await (await t.anna.put(`/attendance/day/${d}/children/${t.mia.id}`, { status: 'abgeholt' })).json();
    expect(gone.status.arrivedAt).toBe(res.status.arrivedAt);
    expect(gone.status.leftAt).toMatch(/^\d\d:\d\d$/);
    expect((await t.eb.put(`/attendance/day/${d}/children/${t.mia.id}`, { status: 'da' })).status).toBe(403);
    await t.anna.put(`/attendance/day/${d}/children/${t.mia.id}`, { status: null });
    expect((await (await t.anna.get(`/attendance/day?date=${d}`)).json()).summary.present).toBe(0);

    // the team enters a report after a call, also for past days: counts as seen
    const r = await (await t.anna.post('/attendance/reports', { childId: t.paul.id, kind: 'krank', startDate: addDays(d, -2), endDate: d })).json();
    expect(r.acknowledgedAt).toBeTruthy();

    await t.vorstand.put(`/vacation/holidays/${addDays(d, 3)}`, { name: 'Testfeiertag' });
    const closed = await (await t.anna.get(`/attendance/day?date=${addDays(d, 3)}`)).json();
    expect(closed).toMatchObject({ closed: { kind: 'feiertag', name: 'Testfeiertag' }, children: [] });
  });

  it('guardians edit only their own current and future reports, which then need acknowledging again', async () => {
    const t = await kita();
    const d = today();
    const tomorrow = addDays(d, 1);
    const late = await (await t.eb.post('/attendance/reports', { childId: t.mia.id, kind: 'spaeter', startDate: tomorrow, time: '09:30' })).json();
    await t.anna.post(`/attendance/reports/${late.id}/ack`);

    // change kind, period and note
    const changed = await t.eb.put(`/attendance/reports/${late.id}`, { kind: 'krank', startDate: tomorrow, endDate: addDays(tomorrow, 2), note: 'Magen-Darm' });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({ id: late.id, kind: 'krank', time: null, endDate: addDays(tomorrow, 2), acknowledgedAt: null, updatedAt: expect.any(String) });
    const day = await (await t.anna.get(`/attendance/day?date=${addDays(tomorrow, 2)}`)).json();
    expect(day.summary).toMatchObject({ sick: 1, unacknowledged: 1 });

    // same validation as for a new report
    expect((await t.eb.put(`/attendance/reports/${late.id}`, { kind: 'abholung', startDate: tomorrow })).status).toBe(400); // time is missing
    expect((await t.eb.put(`/attendance/reports/${late.id}`, { kind: 'krank', startDate: addDays(d, -1) })).status).toBe(400);
    // not the reports of others
    const paul = await (await t.anna.post('/attendance/reports', { childId: t.paul.id, kind: 'krank', startDate: tomorrow })).json();
    expect((await t.eb.put(`/attendance/reports/${paul.id}`, { kind: 'krank', startDate: tomorrow })).status).toBe(403);

    // current report: the start is fixed, the end may change; past reports are closed
    const running = await (await t.anna.post('/attendance/reports', { childId: t.mia.id, kind: 'krank', startDate: addDays(d, -2), endDate: d })).json();
    expect((await t.eb.put(`/attendance/reports/${running.id}`, { kind: 'krank', startDate: d, endDate: tomorrow })).status).toBe(400);
    expect((await t.eb.put(`/attendance/reports/${running.id}`, { kind: 'spaeter', startDate: addDays(d, -2), time: '09:00' })).status).toBe(400); // would have ended already
    expect((await t.eb.put(`/attendance/reports/${running.id}`, { kind: 'krank', startDate: addDays(d, -2), endDate: tomorrow })).status).toBe(200);
    const past = await (await t.anna.post('/attendance/reports', { childId: t.mia.id, kind: 'krank', startDate: addDays(d, -5), endDate: addDays(d, -4) })).json();
    expect((await t.eb.put(`/attendance/reports/${past.id}`, { kind: 'krank', startDate: addDays(d, -5) })).status).toBe(400);
    // the team may correct past reports, too; they then count as seen
    const fixed = await (await t.anna.put(`/attendance/reports/${past.id}`, { kind: 'krank', startDate: addDays(d, -6), endDate: addDays(d, -4) })).json();
    expect(fixed).toMatchObject({ startDate: addDays(d, -6), acknowledgedAt: expect.any(String) });

    // cancelled reports can't be edited
    await t.eb.post(`/attendance/reports/${late.id}/cancel`);
    expect((await t.eb.put(`/attendance/reports/${late.id}`, { kind: 'krank', startDate: tomorrow })).status).toBe(404);
  });

  it('a report for today after the attendance list was started is marked as late', async () => {
    const t = await kita();
    const d = today();
    const early = await (await t.eb.post('/attendance/reports', { childId: t.mia.id, kind: 'spaeter', startDate: d, time: '10:00' })).json();
    expect(early.listStartedAt).toBeNull();
    // reported one minute before the list starts
    await t.db.update(absenceReports).set({ createdAt: new Date(Date.now() - 60_000).toISOString().slice(0, 19).replace('T', ' ') }).where(eq(absenceReports.id, early.id)).run();
    expect((await (await t.eb.get('/attendance/my-children')).json())[0].listStartedAt).toBeNull();

    // the list of the other group starts: doesn't concern Mia
    await t.anna.put(`/attendance/day/${d}/children/${t.paul.id}`, { status: 'da' });
    expect((await (await t.eb.get('/attendance/my-children')).json())[0].listStartedAt).toBeNull();

    // the list of Sonnen starts: a hint for guardians, and marked as late for the team
    await t.anna.put(`/attendance/day/${d}/children/${t.mia.id}`, { status: 'fehlt' });
    expect((await (await t.eb.get('/attendance/my-children')).json())[0].listStartedAt).toMatch(/^\d\d:\d\d$/);
    const sick = await (await t.eb.post('/attendance/reports', { childId: t.mia.id, kind: 'krank', startDate: d })).json();
    expect(sick.listStartedAt).toMatch(/^\d\d:\d\d$/);
    // nothing is late for tomorrow
    expect((await (await t.eb.post('/attendance/reports', { childId: t.mia.id, kind: 'krank', startDate: addDays(d, 1) })).json()).listStartedAt).toBeNull();

    const day = await (await t.anna.get(`/attendance/day?date=${d}&groupId=${t.sonnen.id}`)).json();
    const byKind = Object.fromEntries(day.children[0].reports.map((r: any) => [r.kind, r.lateAt]));
    expect(byKind.spaeter).toBeNull();
    expect(byKind.krank).toMatch(/^\d\d:\d\d$/);
    // a report changed afterwards counts as late, too
    await t.eb.put(`/attendance/reports/${early.id}`, { kind: 'spaeter', startDate: d, time: '11:00' });
    const after = await (await t.anna.get(`/attendance/day?date=${d}&groupId=${t.sonnen.id}`)).json();
    expect(after.children[0].reports.every((r: any) => r.lateAt)).toBe(true);
  });

  it('retention: details go after 3 months, everything after 12', async () => {
    const t = await kita();
    const d = today();
    await t.anna.post('/attendance/reports', { childId: t.mia.id, kind: 'krank', startDate: d, note: 'Magen-Darm' });
    await t.anna.put(`/attendance/day/${d}/children/${t.paul.id}`, { status: 'da' });

    let r = await t.runJob('attendance.retention', { date: addMonths(d, 4) });
    expect(r).toEqual({ attendanceDeleted: 0, reportsDeleted: 0, reportsAnonymised: 1 });
    const left = await (await t.anna.get(`/attendance/reports?from=${d}&to=${d}`)).json();
    expect(left[0].note).toBeNull();

    r = await t.runJob('attendance.retention', { date: addMonths(d, 13) });
    expect(r).toMatchObject({ attendanceDeleted: 1, reportsDeleted: 1 });
  });
});

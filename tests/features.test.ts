import { eq } from 'drizzle-orm';
import { users } from './schema/index.js';
import { describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

describe('Half days', () => {
  it('are stored and count 0.5', async () => {
    const t = await setup();
    const anna = await t.as('anna@test.local');
    const res = await anna.post('/vacation/requests', { startDate: '2027-05-03', endDate: '2027-05-07', startHalf: true, endHalf: true });
    expect(await res.json()).toMatchObject({ days: 4, startHalf: true, endHalf: true });
    const single = await (await anna.post('/vacation/requests', { startDate: '2027-05-10', endDate: '2027-05-10', startHalf: true, endHalf: true })).json();
    // a single day: endHalf is ignored
    expect(single).toMatchObject({ days: 0.5, startHalf: true, endHalf: false });
    expect(await (await anna.get('/vacation/balance?year=2027')).json()).toMatchObject({ pending: 4.5 });
  });
});

describe('Part time', () => {
  it('working days apply to requests and closing days', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const anna = await t.as('anna@test.local');
    const annaId = t.users.anna.id;

    expect((await anna.put(`/vacation/schedules/${annaId}/2027-01-01`, { weekdays: [1, 2, 3] })).status).toBe(403);
    const sched = await vorstand.put(`/vacation/schedules/${annaId}/2027-01-01`, { weekdays: [3, 1, 2, 2] });
    expect(await sched.json()).toEqual([{ validFrom: '2027-01-01', weekdays: [1, 2, 3], weeklyMinutes: null }]);
    expect(await (await anna.get(`/vacation/schedules/${annaId}`)).json()).toHaveLength(1);
    expect((await anna.get(`/vacation/schedules/${t.users.ben.id}`)).status).toBe(403);

    // Mon 2 Aug to Fri 13 Aug 2027 closed: 10 days for full time, 6 for Anna (Mon to Wed)
    await vorstand.post('/vacation/closures', { startDate: '2027-08-02', endDate: '2027-08-13', name: 'Sommer' });
    expect(await (await anna.get('/vacation/balance?year=2027')).json()).toMatchObject({ closureDays: 6 });
    const ben = await t.as('ben@test.local');
    expect(await (await ben.get('/vacation/balance?year=2027')).json()).toMatchObject({ closureDays: 10 });

    // a request for Thu and Fri only: no working days for Anna
    expect((await anna.post('/vacation/requests', { startDate: '2027-05-06', endDate: '2027-05-07' })).status).toBe(400);
    const req = await (await anna.post('/vacation/requests', { startDate: '2027-05-03', endDate: '2027-05-09' })).json();
    expect(req.days).toBe(3);

    const staff = await (await vorstand.get('/vacation/staff')).json();
    expect(staff.find((s: any) => s.id === annaId).schedules).toHaveLength(1);
  });
});

describe('The board enters leave for staff', () => {
  it('as a request or approved right away, with createdBy', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const annaId = t.users.anna.id;

    const pending = await (await vorstand.post('/vacation/requests', { userId: annaId, startDate: '2027-03-01', endDate: '2027-03-05' })).json();
    expect(pending).toMatchObject({ userId: annaId, status: 'beantragt', createdBy: t.users.vorstand.id, days: 5 });

    const approved = await (
      await vorstand.post('/vacation/requests', { userId: annaId, startDate: '2027-04-05', endDate: '2027-04-06', approve: true })
    ).json();
    expect(approved).toMatchObject({ status: 'genehmigt', decidedBy: t.users.vorstand.id });

    expect(await (await (await t.as('anna@test.local')).get('/vacation/balance?year=2027')).json()).toMatchObject({ taken: 2, pending: 5 });
  });

  it('Permissions and validation', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const anna = await t.as('anna@test.local');
    const range = { startDate: '2027-03-01', endDate: '2027-03-05' };
    // staff can't enter leave for others
    expect((await anna.post('/vacation/requests', { ...range, userId: t.users.ben.id })).status).toBe(403);
    // staff can't approve their own request by entering it
    expect((await anna.post('/vacation/requests', { ...range, approve: true })).status).toBe(403);
    // only for staff
    expect((await vorstand.post('/vacation/requests', { ...range, userId: t.users.eb.id })).status).toBe(400);
    // a board member who isn't staff can't request leave
    expect((await vorstand.post('/vacation/requests', range)).status).toBe(403);
    // an admin who isn't on the board can't enter leave
    expect((await (await t.as('admin@test.local')).post('/vacation/requests', { ...range, userId: t.users.anna.id })).status).toBe(403);
  });
});

describe('E-mail notifications', () => {
  it('on request, decision, entry by the board and cancellation', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const anna = await t.as('anna@test.local');

    const req = await (await anna.post('/vacation/requests', { startDate: '2027-03-01', endDate: '2027-03-05', comment: 'Ski' })).json();
    expect(t.mailer.sent.at(-1)).toMatchObject({ to: ['vorstand@test.local'], subject: 'Neuer Urlaubsantrag: anna' });
    expect(t.mailer.sent.at(-1)!.text).toContain('01.03.2027 – 05.03.2027');
    expect(t.mailer.sent.at(-1)!.text).toContain('Kommentar: Ski');

    await vorstand.post(`/vacation/requests/${req.id}/decide`, { decision: 'genehmigt', note: 'Viel Spaß' });
    expect(t.mailer.sent.at(-1)).toMatchObject({ to: ['anna@test.local'], subject: 'Dein Urlaubsantrag wurde genehmigt' });
    expect(t.mailer.sent.at(-1)!.text).toContain('Notiz: Viel Spaß');

    await vorstand.post('/vacation/requests', { userId: t.users.ben.id, startDate: '2027-04-05', endDate: '2027-04-05', startHalf: true, approve: true });
    expect(t.mailer.sent.at(-1)).toMatchObject({ to: ['ben@test.local'], subject: 'Urlaub für dich eingetragen' });
    expect(t.mailer.sent.at(-1)!.text).toContain('05.04.2027 (halber Tag)');

    await anna.post(`/vacation/requests/${req.id}/cancel`);
    expect(t.mailer.sent.at(-1)).toMatchObject({ to: ['vorstand@test.local'], subject: 'Urlaub storniert: anna' });
    expect(t.mailer.sent).toHaveLength(4);
  });

  it('deactivated board members get no mails', async () => {
    const t = await setup();
    // straight in the database: the API refuses to deactivate the last active board member
    await t.db.update(users).set({ active: false }).where(eq(users.id, t.users.vorstand.id)).run();
    await (await t.as('anna@test.local')).post('/vacation/requests', { startDate: '2027-03-01', endDate: '2027-03-05' });
    expect(t.mailer.sent).toHaveLength(0);
  });
});

describe('Limits and size of requests', () => {
  it('requesting sign-in links does not block signing in with a password', async () => {
    const t = await setup();
    const link = () => t.app.request('/api/auth/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'anna@test.local' }) });
    for (let i = 0; i < 5; i++) expect((await link()).status).toBe(200);
    expect((await link()).status).toBe(429);
    expect((await t.login('anna@test.local')).res.status).toBe(200);
  });

  it('too large requests are refused; answers carry security headers', async () => {
    const t = await setup();
    const big = JSON.stringify({ email: 'x@test.local', password: 'x'.repeat(3 * 1024 * 1024) });
    const res = await t.app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': String(big.length) }, body: big });
    expect(res.status).toBe(413);
    const health = await t.app.request('/api/health');
    expect(health.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(health.headers.get('content-security-policy')).toContain('frame-ancestors');
  });

  it('blocks after 5 wrong attempts per e-mail address, a success resets the count', async () => {
    const t = await setup();
    for (let i = 0; i < 4; i++) expect((await t.login('anna@test.local', 'falsch-falsch')).res.status).toBe(401);
    expect((await t.login('anna@test.local')).res.status).toBe(200); // resets the count
    for (let i = 0; i < 5; i++) expect((await t.login('anna@test.local', 'falsch-falsch')).res.status).toBe(401);
    const blocked = await t.login('anna@test.local');
    expect(blocked.res.status).toBe(429);
    expect(blocked.res.headers.get('retry-after')).toBeTruthy();
    expect((await blocked.res.json()).error).toMatch(/Zu viele Fehlversuche/);
    // other accounts are not affected
    expect((await t.login('ben@test.local')).res.status).toBe(200);
  });
});

import { describe, expect, it } from 'vitest';
import { isValidIsoDate } from '@bollerwagen/shared/dates';
import { leaveDays, leaveDaysByYear } from '@bollerwagen/shared/leave-days';
import { setup } from './helpers.js';

describe('Working days', () => {
  it('counts Monday to Friday without holidays, split by year', () => {
    // Monday to Friday of the next week; New Year is a Saturday
    const hs = new Set(['2027-12-31']);
    const span = { startDate: '2027-12-27', endDate: '2028-01-07' };
    expect(leaveDays(span, hs)).toBe(9);
    expect([...leaveDaysByYear(span, hs)]).toEqual([
      [2027, 4],
      [2028, 5],
    ]);
    expect(leaveDays({ startDate: '2027-06-05', endDate: '2027-06-06' }, hs)).toBe(0); // weekend
  });

  it('counts half days', () => {
    const none = new Set<string>();
    // 2027-05-03 is a Monday
    expect(leaveDays({ startDate: '2027-05-03', endDate: '2027-05-07', startHalf: true }, none)).toBe(4.5);
    expect(leaveDays({ startDate: '2027-05-03', endDate: '2027-05-07', startHalf: true, endHalf: true }, none)).toBe(4);
    expect(leaveDays({ startDate: '2027-05-03', endDate: '2027-05-03', startHalf: true, endHalf: true }, none)).toBe(0.5);
  });

  it('part-time work with changing working days', () => {
    const none = new Set<string>();
    const schedules = [
      { validFrom: '2027-01-01', weekdays: [1, 2, 3] }, // Monday to Wednesday
      { validFrom: '2027-05-05', weekdays: [4, 5] }, // then Thursday and Friday
    ];
    // Monday and Tuesday of the old schedule, Thursday and Friday of the new one
    expect(leaveDays({ startDate: '2027-05-03', endDate: '2027-05-07' }, none, schedules)).toBe(4);
    // Monday to Friday before the first schedule
    expect(leaveDays({ startDate: '2026-12-28', endDate: '2026-12-31' }, none, schedules)).toBe(4);
  });

  it('recognises valid ISO dates', () => {
    expect(isValidIsoDate('2027-02-28')).toBe(true);
    expect(isValidIsoDate('2027-02-30')).toBe(false);
    expect(isValidIsoDate('27-2-1')).toBe(false);
  });
});

describe('Leave', () => {
  it('a request is pending until the board decides, and then counts as taken', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const anna = await t.as('anna@test.local');
    const annaId = t.users.anna.id;

    expect((await vorstand.put(`/vacation/entitlements/${annaId}/2027`, { days: 30, carriedOver: 2 })).status).toBe(200);
    expect((await vorstand.put('/vacation/holidays/2027-05-06', { name: 'Christi Himmelfahrt' })).status).toBe(200);

    // Monday to Friday with a holiday
    const res = await anna.post('/vacation/requests', { startDate: '2027-05-03', endDate: '2027-05-07', comment: 'Ostsee' });
    expect(res.status).toBe(201);
    const req = await res.json();
    expect(req).toMatchObject({ status: 'beantragt', days: 4 });

    expect(await (await anna.get('/vacation/balance?year=2027')).json()).toMatchObject({
      total: 32,
      taken: 0,
      pending: 4,
      remaining: 32,
      available: 28,
    });

    // staff do not decide
    expect((await anna.post(`/vacation/requests/${req.id}/decide`, { decision: 'genehmigt' })).status).toBe(403);
    const dec = await vorstand.post(`/vacation/requests/${req.id}/decide`, { decision: 'genehmigt', note: 'ok' });
    expect(await dec.json()).toMatchObject({ status: 'genehmigt', decisionNote: 'ok', decidedBy: t.users.vorstand.id });
    expect((await vorstand.post(`/vacation/requests/${req.id}/decide`, { decision: 'abgelehnt' })).status).toBe(409);

    expect(await (await anna.get('/vacation/balance?year=2027')).json()).toMatchObject({ taken: 4, pending: 0, remaining: 28 });

    const ents = await (await vorstand.get('/vacation/entitlements?year=2027')).json();
    expect(ents.map((e: any) => [e.userName, e.taken])).toEqual([
      ['anna', 4],
      ['ben', 0],
    ]);
  });

  it('requests that overlap or contain no working day are refused', async () => {
    const t = await setup();
    const anna = await t.as('anna@test.local');
    expect((await anna.post('/vacation/requests', { startDate: '2027-08-02', endDate: '2027-08-13' })).status).toBe(201);
    expect((await anna.post('/vacation/requests', { startDate: '2027-08-13', endDate: '2027-08-16' })).status).toBe(409);
    expect((await anna.post('/vacation/requests', { startDate: '2027-08-21', endDate: '2027-08-22' })).status).toBe(400);
    expect((await anna.post('/vacation/requests', { startDate: '2027-08-20', endDate: '2027-08-19' })).status).toBe(400);
  });

  it('requests at the same time: one per period, and one decision each', async () => {
    const t = await setup();
    const anna = await t.as('anna@test.local');
    const vorstand = await t.as('vorstand@test.local');
    const span = { startDate: '2027-08-02', endDate: '2027-08-06' };

    const created = await Promise.all(Array.from({ length: 8 }, () => anna.post('/vacation/requests', span)));
    expect(created.map((r) => r.status).sort()).toEqual([201, ...Array(7).fill(409)]);
    const mine = await (await anna.get('/vacation/requests')).json();
    expect(mine).toHaveLength(1);

    const decided = await Promise.all(
      Array.from({ length: 8 }, (_, i) => vorstand.post(`/vacation/requests/${mine[0].id}/decide`, { decision: i % 2 ? 'genehmigt' : 'abgelehnt' })),
    );
    expect(decided.map((r) => r.status).sort()).toEqual([200, ...Array(7).fill(409)]);
  });

  it('staff see their own requests and the team calendar without comments, guardians see nothing', async () => {
    const t = await setup();
    const anna = await t.as('anna@test.local');
    const ben = await t.as('ben@test.local');
    const eb = await t.as('eb@test.local');
    await anna.post('/vacation/requests', { startDate: '2027-07-05', endDate: '2027-07-09', comment: 'privat' });
    await ben.post('/vacation/requests', { startDate: '2027-07-07', endDate: '2027-07-16' });

    expect(await (await ben.get('/vacation/requests')).json()).toHaveLength(1);
    expect((await ben.get(`/vacation/balance?userId=${t.users.anna.id}`)).status).toBe(403);
    expect(await (await (await t.as('vorstand@test.local')).get('/vacation/requests?status=beantragt')).json()).toHaveLength(2);

    const cal = await (await ben.get('/vacation/calendar?from=2027-07-01&to=2027-07-31')).json();
    expect(cal).toHaveLength(2);
    expect(cal[0]).not.toHaveProperty('comment');

    expect((await eb.post('/vacation/requests', { startDate: '2027-07-05', endDate: '2027-07-09' })).status).toBe(403);
    expect((await eb.get('/vacation/calendar?from=2027-07-01&to=2027-07-31')).status).toBe(403);
  });

  it('a request can be cancelled once, not by colleagues, and its period is free again', async () => {
    const t = await setup();
    const anna = await t.as('anna@test.local');
    const ben = await t.as('ben@test.local');
    const req = await (await anna.post('/vacation/requests', { startDate: '2027-09-06', endDate: '2027-09-10' })).json();
    expect((await ben.post(`/vacation/requests/${req.id}/cancel`)).status).toBe(403);
    expect(await (await anna.post(`/vacation/requests/${req.id}/cancel`)).json()).toMatchObject({ status: 'storniert' });
    expect((await anna.post(`/vacation/requests/${req.id}/cancel`)).status).toBe(409);
    expect((await anna.post('/vacation/requests', { startDate: '2027-09-06', endDate: '2027-09-10' })).status).toBe(201);
  });

  it('whoever decides sees overlaps with others, approved and pending ones apart', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const anna = await t.as('anna@test.local');
    const ben = await t.as('ben@test.local');
    const req = await (await ben.post('/vacation/requests', { startDate: '2027-07-05', endDate: '2027-07-16' })).json();
    const overlaps = async () => (await vorstand.get(`/vacation/requests/${req.id}/overlaps`)).json();
    expect(await overlaps()).toEqual({ pending: [], approved: [] });

    // Anna: one approved, one pending, one cancelled, one that does not overlap
    await vorstand.post('/vacation/requests', { userId: t.users.anna.id, startDate: '2027-07-01', endDate: '2027-07-07', approve: true });
    await anna.post('/vacation/requests', { startDate: '2027-07-14', endDate: '2027-07-20', kind: 'vacation' });
    const cancelled = await (await anna.post('/vacation/requests', { startDate: '2027-07-12', endDate: '2027-07-12' })).json();
    await anna.post(`/vacation/requests/${cancelled.id}/cancel`);
    await anna.post('/vacation/requests', { startDate: '2027-07-26', endDate: '2027-07-30' });

    const o = await overlaps();
    expect(o.approved.map((r: any) => [r.userName, r.startDate, r.endDate])).toEqual([['anna', '2027-07-01', '2027-07-07']]);
    expect(o.pending.map((r: any) => [r.userName, r.startDate, r.endDate])).toEqual([['anna', '2027-07-14', '2027-07-20']]);

    expect((await ben.get(`/vacation/requests/${req.id}/overlaps`)).status).toBe(403);
  });

  it('nobody approves their own request, not even the board', async () => {
    const t = await setup();
    const admin = await t.as('admin@test.local');
    await admin.put(`/users/${t.users.vorstand.id}/roles`, { roles: ['vorstand', 'mitarbeiter'] });
    const vorstand = await t.as('vorstand@test.local');
    const req = await (await vorstand.post('/vacation/requests', { startDate: '2027-10-04', endDate: '2027-10-04' })).json();
    expect((await vorstand.post(`/vacation/requests/${req.id}/decide`, { decision: 'genehmigt' })).status).toBe(403);
  });
});

describe('Closures', () => {
  it('count as leave for all staff, and no day counts twice', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const anna = await t.as('anna@test.local');
    const ben = await t.as('ben@test.local');
    for (const u of [t.users.anna, t.users.ben]) await vorstand.put(`/vacation/entitlements/${u.id}/2027`, { days: 30 });
    await vorstand.put('/vacation/holidays/2027-12-24', { name: 'Heiligabend' });

    // Monday to Friday, three weeks without Christmas Eve; New Year is a Saturday
    const res = await vorstand.post('/vacation/closures', { startDate: '2027-12-20', endDate: '2028-01-07', name: 'Weihnachten' });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ days: 14 });
    expect((await anna.post('/vacation/closures', { startDate: '2027-08-02', endDate: '2027-08-06', name: 'X' })).status).toBe(403);
    expect((await vorstand.post('/vacation/closures', { startDate: '2028-01-07', endDate: '2028-01-10', name: 'X' })).status).toBe(409);

    // 9 days in 2027, 5 in 2028
    expect(await (await ben.get('/vacation/balance?year=2027')).json()).toMatchObject({ closureDays: 9, remaining: 21 });
    expect(await (await ben.get('/vacation/balance?year=2028')).json()).toMatchObject({ closureDays: 5 });

    // only the first week counts, the rest is in the closure
    const req = await (await anna.post('/vacation/requests', { startDate: '2027-12-13', endDate: '2027-12-22' })).json();
    expect(req.days).toBe(5);
    expect(await (await anna.get('/vacation/balance?year=2027')).json()).toMatchObject({
      closureDays: 9,
      pending: 5,
      remaining: 21,
      available: 16,
    });

    // entirely within the closure
    expect((await ben.post('/vacation/requests', { startDate: '2027-12-27', endDate: '2027-12-31' })).status).toBe(400);
  });
});

describe('Public holidays of the federal state', () => {
  const y = Number(new Date().toISOString().slice(0, 4));
  type H = { date: string; name: string; source: string };
  const list = async (c: { get: (p: string) => Promise<Response> }, year: number) => (await (await c.get(`/vacation/holidays?year=${year}`)).json()) as H[];

  it('choosing a state enters its holidays, changing it replaces them, own ones stay', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    expect((await vorstand.put(`/vacation/holidays/${y + 1}-03-01`, { name: 'Kita-Geburtstag' })).status).toBe(200);
    expect((await vorstand.put(`/vacation/holidays/${y + 1}-01-01`, { name: 'Neujahr (eigener)' })).status).toBe(200);

    expect((await vorstand.patch('/settings', { federalState: 'BY' })).status).toBe(200);
    let next = await list(vorstand, y + 1);
    expect(next.find((h) => h.name === 'Heilige Drei Könige')).toMatchObject({ source: 'state' });
    expect(next.find((h) => h.name === 'Allerheiligen')).toBeTruthy();
    // an own entry on a public holiday counts as one and keeps its name
    expect(next.find((h) => h.date === `${y + 1}-01-01`)).toEqual({ date: `${y + 1}-01-01`, name: 'Neujahr (eigener)', source: 'state' });
    expect(next.find((h) => h.date === `${y + 1}-03-01`)).toMatchObject({ source: 'manual' });
    expect((await list(vorstand, y)).some((h) => h.name === 'Fronleichnam')).toBe(true);

    // from Bavaria to Berlin: other holidays
    expect((await vorstand.patch('/settings', { federalState: 'BE' })).status).toBe(200);
    next = await list(vorstand, y + 1);
    expect(next.some((h) => h.name === 'Heilige Drei Könige' || h.name === 'Allerheiligen')).toBe(false);
    expect(next.some((h) => h.date === `${y + 1}-03-08`)).toBe(true);
    expect(next.find((h) => h.date === `${y + 1}-03-01`)).toMatchObject({ name: 'Kita-Geburtstag', source: 'manual' });

    // later years are filled when first asked for
    expect((await list(vorstand, y + 4)).some((h) => h.date === `${y + 4}-12-25`)).toBe(true);

    // no state: only own ones are left
    expect((await vorstand.patch('/settings', { federalState: null })).status).toBe(200);
    expect((await list(vorstand, y + 1)).map((h) => h.date)).toEqual([`${y + 1}-03-01`]);
    expect(await list(vorstand, y + 4)).toEqual([]);
  });

  it('a deleted public holiday stays away until it is restored', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const anna = await t.as('anna@test.local');
    expect((await vorstand.post('/vacation/holidays/restore', { year: y + 1 })).status).toBe(400); // no state chosen
    await vorstand.patch('/settings', { federalState: 'SN' });
    const bb = (await list(vorstand, y + 1)).find((h) => h.name === 'Buß- und Bettag')!;

    expect((await vorstand.del(`/vacation/holidays/${bb.date}`)).status).toBe(204);
    expect((await anna.del(`/vacation/holidays/${y + 1}-12-25`)).status).toBe(403);
    await t.runJob('vacation.state_holidays');
    expect((await list(vorstand, y + 1)).some((h) => h.date === bb.date)).toBe(false);

    const restored = await vorstand.post('/vacation/holidays/restore', { year: y + 1 });
    expect(restored.status).toBe(200);
    expect(((await restored.json()) as H[]).some((h) => h.date === bb.date)).toBe(true);

    // entering it again by hand brings it back, too
    await vorstand.del(`/vacation/holidays/${bb.date}`);
    await vorstand.put(`/vacation/holidays/${bb.date}`, { name: 'Bettag' });
    await t.runJob('vacation.state_holidays');
    expect((await list(vorstand, y + 1)).find((h) => h.date === bb.date)).toEqual({ date: bb.date, name: 'Bettag', source: 'state' });
  });

  it('public holidays do not count as leave', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const anna = await t.as('anna@test.local');
    await vorstand.patch('/settings', { federalState: 'NW' });
    const ny = y + 1;
    await vorstand.put(`/vacation/entitlements/${t.users.anna.id}/${ny}`, { days: 30 });
    // Monday before Easter to Friday after it: ten weekdays, two of them holidays
    const easterMonday = (await list(vorstand, ny)).find((h) => h.name === 'Ostermontag')!.date;
    const shift = (n: number) => new Date(new Date(`${easterMonday}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
    const res = await anna.post('/vacation/requests', { startDate: shift(-7), endDate: shift(4) });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ days: 8 });
    expect(await (await anna.get(`/vacation/balance?year=${ny}`)).json()).toMatchObject({ pending: 8 });
  });
});

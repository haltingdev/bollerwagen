import { describe, expect, it } from 'vitest';
import { today } from '@bollerwagen/shared/dates';
import { BERLIN_RULE, childNeeds, scopeForHours } from '@bollerwagen/shared/staffing';
import { attendance, leaveRequests, notifications, rosterShifts } from './schema/index.js';
import { setup } from './helpers.js';

async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  await vorstand.patch('/settings', { federalState: 'BE' });
  const sonnen = await (await vorstand.post('/groups', { name: 'Sonnen', capacity: 12 })).json();
  await vorstand.put(`/vacation/staff/${t.users.anna.id}/groups/${sonnen.id}`, { kind: 'stamm' });
  await vorstand.put(`/vacation/schedules/${t.users.anna.id}/2026-01-01`, { weekdays: [1, 2, 3, 4, 5], weeklyHours: 38.5 });
  // Mia: under 2, 45 hours a week = 9 a day, all day; Paul: over 3, 30 hours = 6 a day, part time, berlinpass
  const mia = await (await vorstand.post('/families/children', { firstName: 'Mia', lastName: 'M', birthDate: '2025-06-15', startDate: '2026-01-01', careHours: 45, groupId: sonnen.id })).json();
  const paul = await (await vorstand.post('/families/children', { firstName: 'Paul', lastName: 'P', birthDate: '2023-03-01', startDate: '2026-01-01', careHours: 30, groupId: sonnen.id })).json();
  expect((await vorstand.put(`/planning/children/${paul.id}`, { careScope: null, flags: ['berlinpass'] })).status).toBe(200);
  return { ...t, vorstand, sonnen, mia, paul };
}

const near = (a: number, b: number) => expect(a).toBeCloseTo(b, 3);

describe('Rule of Berlin (shared)', () => {
  it('scope of care from weekly hours (KitaFöG § 5)', () => {
    expect(scopeForHours(BERLIN_RULE, 22.5)).toBe('halbtag'); // 4.5 hours
    expect(scopeForHours(BERLIN_RULE, 25)).toBe('halbtag'); // exactly 5
    expect(scopeForHours(BERLIN_RULE, 30)).toBe('teilzeit');
    expect(scopeForHours(BERLIN_RULE, 45)).toBe('ganztag'); // exactly 9
    expect(scopeForHours(BERLIN_RULE, 50)).toBe('erweitert');
    expect(scopeForHours(BERLIN_RULE, null)).toBeNull();
  });

  it('basic ratio, extended day, integration, thresholds for participation', () => {
    const date = '2027-01-01';
    const [u2, ext, i] = childNeeds(BERLIN_RULE, date, [
      { birthDate: '2026-01-01', scope: 'ganztag', flags: [] },
      { birthDate: '2023-01-01', scope: 'erweitert', flags: [] },
      { birthDate: '2023-01-01', scope: 'teilzeit', flags: ['integration', 'integration_high'] },
    ]);
    near(u2!.total, 1 / 2.75);
    near(ext!.total, 1 / 9 + 0.015);
    near(i!.total, 1 / 11 + 0.5); // only the highest supplement per group
    // 1 of 5 children with berlinpass = 20 %: 0.03; the voucher for language support is always 0.03
    const kids = (flags: string[][]) => flags.map((f) => ({ birthDate: '2022-01-01', scope: 'ganztag', flags: f }));
    const at20 = childNeeds(BERLIN_RULE, date, kids([['berlinpass'], [], [], [], []]));
    near(at20[0]!.total - 1 / 9, 0.03);
    const below = childNeeds(BERLIN_RULE, date, kids([['berlinpass'], [], [], [], [], []]));
    near(below[0]!.total, 1 / 9);
    const lang = childNeeds(BERLIN_RULE, date, kids([['language_voucher'], [], [], [], [], []]));
    near(lang[0]!.total - 1 / 9, 0.03);
    const at40 = childNeeds(BERLIN_RULE, date, kids([['berlinpass'], ['language_voucher'], [], [], []]));
    near(at40[0]!.total - 1 / 9, 0.04);
    near(at40[1]!.total - 1 / 9, 0.04);
    expect(childNeeds(BERLIN_RULE, date, [{ birthDate: null, scope: 'ganztag', flags: [] }])[0]!.problem).toBe('no_birth_date');
  });
});

describe('Planning: months ahead', () => {
  it('need by age and scope, team against need, the age band changes on the 2nd birthday', async () => {
    const t = await kita();
    const f = await (await t.vorstand.get('/planning/forecast?from=2027-01-01&months=7')).json();
    expect(f.rule).toMatchObject({ state: 'BE', custom: false, fullTimeHours: 38.5 });
    const jan = f.months[0];
    expect(jan.children).toMatchObject({ total: 2, byAgeBand: { u2: 1, ue3: 1 }, byScope: { ganztag: 1, teilzeit: 1 } });
    // 50 % with berlinpass: 0.04 for each of them
    near(jan.need.totalFte, 1 / 2.75 + 1 / 11 + 0.04);
    expect(jan.need.surcharges).toEqual({ participation_high: 0.04 });
    expect(jan.staff).toMatchObject({ fte: 1, people: 2 });
    expect(jan.problems.staffWithoutHours).toBe(1); // Ben has no weekly hours
    near(jan.leadership.needFte, 2 / 85);
    expect(jan.groups[0]).toMatchObject({ name: 'Sonnen', capacity: 12, children: 2, free: 10, staffFte: 1 });
    // Mia turns two on 15 June 2027: in July she counts as 2 to under 3
    const jul = f.months[6];
    expect(jul.date).toBe('2027-07-01');
    expect(jul.children.byAgeBand).toMatchObject({ u3: 1 });
    near(jul.need.totalFte, 1 / 3.75 + 1 / 11 + 0.04);
  });

  it('details per child and person; how the team counts', async () => {
    const t = await kita();
    await t.vorstand.put(`/planning/staff/${t.users.ben.id}`, { category: 'paedagogisch', sharePct: 50 });
    await t.vorstand.put(`/vacation/schedules/${t.users.ben.id}/2026-01-01`, { weekdays: [1, 2, 3, 4, 5], weeklyHours: 38.5 });
    const d = await (await t.vorstand.get('/planning/detail?from=2027-01-15')).json();
    expect(d.summary.date).toBe('2027-01-01');
    expect(d.children.map((c: { name: string }) => c.name)).toEqual(['Mia M', 'Paul P']);
    expect(d.children[1]).toMatchObject({ ageBand: 'ue3', scope: 'teilzeit', flags: ['berlinpass'], surcharges: [{ key: 'participation_high', fte: 0.04 }] });
    expect(d.staff.find((s: { name: string }) => s.name === 'ben')).toMatchObject({ sharePct: 50, weeklyHours: 38.5, fte: 0.5 });
    expect(d.summary.staff.fte).toBe(1.5);
    const staff = await (await t.vorstand.get('/planning/staff')).json();
    expect(staff.find((s: { name: string }) => s.name === 'ben')).toMatchObject({ configured: true, category: 'paedagogisch', sharePct: 50 });
  });

  it('scenario: a new child, staff leaving, more places; real data stays unchanged', async () => {
    const t = await kita();
    const changes = [
      { kind: 'add_child', id: 'a', label: 'Neues Krippenkind', birthDate: '2026-03-01', from: '2027-02-01', scope: 'ganztag', groupId: t.sonnen.id },
      { kind: 'end_staff', id: 'b', userId: t.users.anna.id, from: '2027-03-01' },
      { kind: 'capacity', id: 'c', groupId: t.sonnen.id, from: '2027-02-01', capacity: 14 },
      { kind: 'change_child', id: 'd', childId: t.paul.id, from: '2027-02-01', scope: 'ganztag' },
    ];
    const res = await t.vorstand.post('/planning/scenarios', { name: 'Krippe aufstocken', changes });
    expect(res.status).toBe(201);
    const s = await res.json();
    const f = await (await t.vorstand.get(`/planning/forecast?from=2027-01-01&months=3&scenario=${s.id}`)).json();
    const [jan, feb, mar] = f.months;
    expect(jan.children.total).toBe(2);
    expect(feb.children).toMatchObject({ total: 3, planned: 1 });
    expect(feb.groups[0]).toMatchObject({ capacity: 14, free: 11 });
    near(feb.need.totalFte, 1 / 2.75 + 1 / 2.75 + 1 / 9 + 0.03); // 1 of 3 with berlinpass: between 20 % and 40 %
    expect(feb.staff.fte).toBe(1);
    expect(mar.staff.fte).toBe(0);
    // unchanged without the scenario
    const real = await (await t.vorstand.get('/planning/forecast?from=2027-03-01&months=1')).json();
    expect(real.months[0]).toMatchObject({ children: { total: 2 }, staff: { fte: 1 } });
    expect((await t.vorstand.patch(`/planning/scenarios/${s.id}`, { name: 'Umbenannt' })).status).toBe(200);
    expect((await (await t.vorstand.get('/planning/scenarios')).json())[0]).toMatchObject({ name: 'Umbenannt', changes: expect.any(Array) });
    expect((await t.vorstand.del(`/planning/scenarios/${s.id}`)).status).toBe(204);
    expect((await t.vorstand.get(`/planning/forecast?scenario=${s.id}`)).status).toBe(404);
  });
});

describe('Planning: rule', () => {
  it('preset for Berlin; own values; back to the preset; a state without a preset names missing values', async () => {
    const t = await kita();
    const r = await (await t.vorstand.get('/planning/rule')).json();
    expect(r).toMatchObject({ custom: false, federalState: 'BE', problems: [] });
    expect(r.rule.childrenPerFte.u2.ganztag).toBe(2.75);
    expect(r.rule.sources.length).toBeGreaterThan(0);
    const changed = { ...r.rule, childrenPerFte: { ...r.rule.childrenPerFte, ue3: { ...r.rule.childrenPerFte.ue3, teilzeit: 10 } } };
    expect((await t.vorstand.put('/planning/rule', changed)).status).toBe(200);
    const f = await (await t.vorstand.get('/planning/forecast?from=2027-01-01&months=1')).json();
    expect(f.rule.custom).toBe(true);
    near(f.months[0].need.totalFte, 1 / 2.75 + 1 / 10 + 0.04);
    expect((await t.vorstand.del('/planning/rule')).status).toBe(200);
    await t.vorstand.patch('/settings', { federalState: 'BY' });
    const by = await (await t.vorstand.get('/planning/rule')).json();
    expect(by.custom).toBe(false);
    expect(by.problems.length).toBeGreaterThan(0);
    const f2 = await (await t.vorstand.get('/planning/forecast?from=2027-01-01&months=1')).json();
    expect(f2.months[0].problems.noRatio).toBe(2);
  });

  it("the team can't see the planning, changing the rule needs the right for settings; can be switched off", async () => {
    const t = await kita();
    const anna = await t.as('anna@test.local');
    expect((await anna.get('/planning/forecast')).status).toBe(403);
    const { rule } = await (await t.vorstand.get('/planning/rule')).json();
    expect((await t.vorstand.put('/planning/rule', { ...rule, fullTimeHours: -1 })).status).toBe(400);
    expect((await t.vorstand.put('/settings/modules', { off: ['planung'] })).status).toBe(200);
    expect((await t.vorstand.get('/planning/forecast')).status).toBe(404);
  });
});

describe('Planning: ratio of the day', () => {
  it('hours required against the roster, children per staff per hour from the daily list', async () => {
    const t = await kita();
    const date = '2027-01-12'; // Tuesday
    await t.db.insert(rosterShifts).values({ userId: t.users.anna.id, date, start: '08:00', end: '16:00', groupId: t.sonnen.id }).run();
    await t.db.insert(attendance).values({ childId: t.mia.id, date, status: 'da', arrivedAt: '08:30', recordedAt: '2027-01-12T08:30:00Z' }).run();
    await t.db.insert(attendance).values({ childId: t.paul.id, date, status: 'abgeholt', arrivedAt: '09:10', leftAt: '14:00', recordedAt: '2027-01-12T09:10:00Z' }).run();
    const d = await (await t.vorstand.get(`/planning/day?date=${date}`)).json();
    expect(d).toMatchObject({ closed: null, dailyHoursPerFte: 7.7 });
    const g = d.groups.find((x: { name: string }) => x.name === 'Sonnen');
    expect(g).toMatchObject({ children: 2, expected: 2, present: 1, rosterHours: 8 });
    expect(g.needHours).toBeCloseTo((1 / 2.75 + 1 / 11 + 0.04) * 7.7, 1);
    const slot = (h: number) => g.slots.find((s: { hour: number }) => s.hour === h);
    expect(slot(8)).toMatchObject({ staff: 1, children: 1, fromAttendance: true });
    expect(slot(9)).toMatchObject({ staff: 1, children: 2, childrenPerStaff: 2 });
    expect(slot(14)).toMatchObject({ children: 1 });
  });
});

describe('Planning: absences', () => {
  it('approved leave and illness reduce the team of the month, requested leave does not', async () => {
    const t = await kita();
    const anna = t.users.anna.id;
    // February 2027: 20 working days, 5 days of leave = 25 %
    await t.db.insert(leaveRequests).values({ userId: anna, startDate: '2027-02-01', endDate: '2027-02-05', status: 'genehmigt', kind: 'vacation' }).run();
    await t.db.insert(leaveRequests).values({ userId: anna, startDate: '2027-03-01', endDate: '2027-03-05', status: 'beantragt', kind: 'vacation' }).run();
    // April 2027: 2 days ill, one day half on leave
    await t.db.insert(leaveRequests).values({ userId: anna, startDate: '2027-04-12', endDate: '2027-04-13', status: 'genehmigt', kind: 'sick' }).run();
    await t.db.insert(leaveRequests).values({ userId: anna, startDate: '2027-04-20', endDate: '2027-04-20', startHalf: true, status: 'genehmigt', kind: 'vacation' }).run();
    const f = await (await t.vorstand.get('/planning/forecast?from=2027-02-01&months=3')).json();
    const [feb, mar, apr] = f.months;
    near(feb.absence.fte, 0.25);
    near(feb.absence.diffFte, feb.diffFte - 0.25);
    near(mar.absence.fte, 0);
    near(apr.absence.fte, 2.5 / 22); // April 2027: 22 working days, no public holiday in Berlin
    const detail = await (await t.vorstand.get('/planning/detail?from=2027-02-01')).json();
    expect(detail.staff.find((s: { id: number }) => s.id === anna)).toMatchObject({ absentShare: 0.25 });
  });

  it("the shift of somebody ill doesn't count; one hint in the morning to everybody with planning.view", async () => {
    const t = await kita();
    const date = '2027-01-12';
    const anna = t.users.anna.id;
    await t.db.insert(rosterShifts).values({ userId: anna, date, start: '08:00', end: '16:00', groupId: t.sonnen.id }).run();
    await t.db.insert(leaveRequests).values({ userId: anna, startDate: date, endDate: date, status: 'genehmigt', kind: 'sick' }).run();
    const d = await (await t.vorstand.get(`/planning/day?date=${date}`)).json();
    const g = d.groups.find((x: { name: string }) => x.name === 'Sonnen');
    expect(g).toMatchObject({ rosterHours: 0, short: true, shifts: [], absent: [{ start: '08:00', end: '16:00', label: 'krank' }] });
    expect(g.uncoveredHours).toBe(0); // not rated without arrival and departure

    expect(await t.runJob('planning.ratio_report', { date, time: '06:00' })).toBeNull();
    expect(await t.runJob('planning.ratio_report', { date, time: '06:45' })).toEqual({ groups: 1 });
    expect(await t.runJob('planning.ratio_report', { date, time: '09:00' })).toBeNull();
    const n = (await t.db.select().from(notifications).all()).filter((x) => x.kind === 'planning.ratio_short');
    const vorstandId = t.users.vorstand.id;
    expect(n.map((x) => x.userId)).toContain(vorstandId);
    expect(n.map((x) => x.userId)).not.toContain(anna);
    expect(n[0]).toMatchObject({ title: 'Heute zu wenig Personal in Sonnen', link: `/planung/tag?date=${date}` });
    expect(n[0]!.body).toMatch(/^Sonnen: .*Std\. unter Schlüssel, 1 Dienst fällt aus$/);
    expect(n[0]!.body).not.toMatch(/krank|anna/i);

    // Mia is there according to the list, but nobody is on shift
    await t.db.insert(attendance).values({ childId: t.mia.id, date, status: 'da', arrivedAt: '08:10', recordedAt: '2027-01-12T08:10:00Z' }).run();
    const later = (await (await t.vorstand.get(`/planning/day?date=${date}`)).json()).groups.find((x: { name: string }) => x.name === 'Sonnen');
    expect(later.uncoveredHours).toBe(8);

    // no roster for the day: no hint
    expect(await t.runJob('planning.ratio_report', { date: '2027-01-13', time: '07:00' })).toEqual({ groups: 0 });
  });

  describe('Hint on the overview', () => {
    it('shows the board groups short of staff today, but not the team', async () => {
      const t = await kita();
      const date = today();
      await t.db.insert(rosterShifts).values({ userId: t.users.anna.id, date, start: '08:00', end: '10:00', groupId: t.sonnen.id }).run();
      const items = (await (await t.vorstand.get('/attention')).json()) as { id: string; title: string; link: string }[];
      const { closed } = await (await t.vorstand.get('/planning/day')).json();
      const hint = items.find((i) => i.id.startsWith('planning.short:'));
      // nothing to report on a holiday
      if (closed) expect(hint).toBeUndefined();
      else expect(hint).toMatchObject({ title: 'Heute zu wenig Personal in Sonnen', link: `/planung/tag?date=${date}` });
      const anna = await t.as('anna@test.local');
      expect(((await (await anna.get('/attention')).json()) as { id: string }[]).some((i) => i.id.startsWith('planning.'))).toBe(false);
    });
  });
});

describe('Planning: public API and MCP', () => {
  it('forecast as rows per month, also as CSV; ratio of the day; needs planning.view', async () => {
    const t = await kita();
    const key = (await (await t.vorstand.post('/integrations/tokens', { name: 'Test', scopes: null })).json()).token as string;
    const v1 = (path: string, k = key) => t.app.request(`/api/v1${path}`, { headers: { authorization: `Bearer ${k}` } });
    const rows = await (await v1('/staffing/forecast?from=2027-01-01&months=2')).json();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ month: '2027-01', children: 2, staffFte: 1, 'Sonnen: children': 2, 'Sonnen: capacity': 12 });
    near(rows[0].needFte, 1 / 2.75 + 1 / 11 + 0.04);
    const csv = await v1('/staffing/forecast?from=2027-01-01&months=2&format=csv');
    expect(csv.headers.get('content-type')).toContain('text/csv');
    expect((await csv.text()).split('\n')[0]).toContain('month');
    const day = await (await v1('/staffing/day?date=2027-01-12')).json();
    expect(day.groups.find((g: { name: string }) => g.name === 'Sonnen')).toMatchObject({ expected: 2 });

    const mcp = await t.app.request('/api/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_staffing_forecast', arguments: { from: '2027-01-01', months: 1, includeOffers: false } } }),
    });
    expect(JSON.stringify((await mcp.json()).result)).toContain('2027-01');

    const anna = await t.as('anna@test.local');
    const annaKey = (await (await anna.post('/integrations/tokens', { name: 'Test', scopes: null })).json()).token as string;
    expect((await v1('/staffing/forecast', annaKey)).status).toBe(403);
  });
});

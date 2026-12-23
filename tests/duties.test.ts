import { describe, expect, it } from 'vitest';
import { childGuardians, children } from './schema/index.js';
import { PW, setup } from './helpers.js';

/** Year in which the kita year of this date began */
const kitaYearOf = (date: string, startMonth: number) => Number(date.slice(0, 4)) - (Number(date.slice(5, 7)) >= startMonth ? 0 : 1);

/** Kita with two families: Müller (eb + maria) and Schmidt (sam) */
async function kita(opts: Parameters<typeof setup>[0] = {}) {
  const t = await setup(opts);
  const vorstand = await t.as('vorstand@test.local');
  const maria = await t.createUser({ email: 'maria@test.local', name: 'maria', password: PW, roles: ['erziehungsberechtigt'] });
  const sam = await t.createUser({ email: 'sam@test.local', name: 'sam', password: PW, roles: ['erziehungsberechtigt'] });
  const kid = async (firstName: string, lastName: string) => (await (await vorstand.post('/families/children', { firstName, lastName, startDate: '2026-01-01' })).json()).id as number;
  const mia = await kid('Mia', 'Müller');
  const tom = await kid('Tom', 'Schmidt');
  await vorstand.put(`/families/children/${mia}/guardians/${t.users.eb.id}`, {});
  await vorstand.put(`/families/children/${mia}/guardians/${maria.id}`, {});
  await vorstand.put(`/families/children/${tom}/guardians/${sam.id}`, {});
  const fams = await (await vorstand.get('/families/households')).json();
  const mueller = fams.find((f: any) => f.name === 'Familie Müller');
  const schmidt = fams.find((f: any) => f.name === 'Familie Schmidt');
  return { ...t, vorstand, eb: await t.as('eb@test.local'), maria: await t.as('maria@test.local'), sam: await t.as('sam@test.local'), anna: await t.as('anna@test.local'), ids: { maria: maria.id, sam: sam.id, mia, tom }, mueller, schmidt };
}

describe('Families', () => {
  it('are created when guardians are assigned and can be edited', async () => {
    const t = await kita();
    expect(t.mueller.members.map((m: any) => m.name).sort()).toEqual(['eb', 'maria']);
    expect(t.mueller.members.find((m: any) => m.name === 'eb').primaryContact).toBe(true);
    expect(t.mueller.children.map((k: any) => k.firstName)).toEqual(['Mia']);
    expect(t.mueller.active).toBe(true);
    // a sibling joins the same family
    const lea = (await (await t.vorstand.post('/families/children', { firstName: 'Lea', lastName: 'Müller' })).json()).id;
    await t.vorstand.put(`/families/children/${lea}/guardians/${t.ids.maria}`, {});
    const mine = await (await t.maria.get('/families/households/mine')).json();
    expect(mine).toHaveLength(1);
    expect(mine[0].children.map((k: any) => k.firstName).sort()).toEqual(['Lea', 'Mia']);
    // editing needs families.manage
    expect((await t.eb.patch(`/families/households/${t.mueller.id}`, { name: 'X' })).status).toBe(403);
    expect((await (await t.vorstand.patch(`/families/households/${t.mueller.id}`, { name: 'Müller-Yilmaz' })).json()).name).toBe('Müller-Yilmaz');
    const moved = await (await t.vorstand.put(`/families/households/${t.mueller.id}/members/${t.ids.maria}`, { primaryContact: true })).json();
    expect(moved.members.filter((m: any) => m.primaryContact).map((m: any) => m.name)).toEqual(['maria']);
  });

  it('backfill from existing guardians runs exactly once', async () => {
    const t = await setup();
    // guardians from before there were families, straight into the database
    const k1 = (await t.db.insert(children).values({ firstName: 'A', lastName: 'Alt' }).returning().get()).id;
    const k2 = (await t.db.insert(children).values({ firstName: 'B', lastName: 'Alt' }).returning().get()).id;
    await t.db.insert(childGuardians).values([{ childId: k1, userId: t.users.eb.id }, { childId: k2, userId: t.users.eb.id }, { childId: k2, userId: t.users.vorstand.id }]).run();
    await t.db.delete((await import('./schema/index.js')).appSettings).run(); // forget that it ran, as in an old database
    await t.runJob('families.backfill');
    const vorstand = await t.as('vorstand@test.local');
    const fams = await (await vorstand.get('/families/households')).json();
    expect(fams).toHaveLength(1);
    expect(fams[0].children.map((k: any) => k.firstName)).toEqual(['A', 'B']);
    expect(fams[0].members.map((m: any) => m.name).sort()).toEqual(['eb', 'vorstand']);
    await vorstand.del(`/families/households/${fams[0].id}`);
    await t.runJob('families.backfill'); // a second run changes nothing
    expect(await (await vorstand.get('/families/households')).json()).toHaveLength(0);
  });

  it('Audience of a family', async () => {
    const t = await kita();
    await t.vorstand.post('/events', { title: 'Aufnahmegespräch', startDate: '2026-12-01', audience: [{ kind: 'familie', familyId: t.mueller.id }] });
    const titles = async (c: any) => (await (await c.get('/calendar?from=2026-12-01&to=2026-12-01')).json()).map((i: any) => i.title);
    expect(await titles(t.maria)).toContain('Aufnahmegespräch');
    expect(await titles(t.sam)).not.toContain('Aufnahmegespräch');
  });
});

describe('Family duties', () => {
  const FUTURE = '2027-03-05'; // Friday

  async function withType(t: Awaited<ReturnType<typeof kita>>, body: Record<string, unknown> = {}) {
    return (await (await t.vorstand.post('/duties/types', { name: 'Putzdienst', defaultMinutes: 120, capacity: 2, ...body })).json()) as { id: number };
  }

  it('families look, the duty coordinator organises', async () => {
    const t = await kita();
    expect((await t.eb.post('/duties/types', { name: 'X', defaultMinutes: 60, capacity: 1 })).status).toBe(403);
    expect((await (await t.as('admin@test.local')).get('/duties/types')).status).toBe(403); // admin is a technical role
    await t.createUser({ email: 'koord@test.local', name: 'koord', password: PW, roles: ['vereinsmitglied', 'dienstkoordination'] });
    const k = await t.as('koord@test.local');
    expect((await k.post('/duties/types', { name: 'Garten', defaultMinutes: 180, capacity: 3 })).status).toBe(201);
  });

  it('sign up, full, cancel, account', async () => {
    const t = await kita();
    const type = await withType(t);
    const slot = await (await t.vorstand.post('/duties/slots', { typeId: type.id, date: FUTURE, startTime: '16:00', endTime: '18:00' })).json();
    expect(slot).toMatchObject({ minutes: 120, capacity: 2, canSignUp: false }); // the board member has no family

    const signed = await (await t.eb.post(`/duties/slots/${slot.id}/signup`, {})).json();
    expect(signed.assignments).toHaveLength(1);
    expect(signed.assignments[0]).toMatchObject({ familyName: 'Familie Müller', userName: 'eb' });
    // Maria is in the same family: already signed up
    expect((await t.maria.post(`/duties/slots/${slot.id}/signup`, {})).status).toBe(409);
    await t.sam.post(`/duties/slots/${slot.id}/signup`, {});
    // full
    const anna2 = await t.createUser({ email: 'p3@test.local', name: 'p3', password: PW, roles: ['erziehungsberechtigt'] });
    const k3 = (await (await t.vorstand.post('/families/children', { firstName: 'Ida', lastName: 'Dritt' })).json()).id;
    await t.vorstand.put(`/families/children/${k3}/guardians/${anna2.id}`, {});
    expect((await (await t.as('p3@test.local')).post(`/duties/slots/${slot.id}/signup`, {})).status).toBe(409);
    // people without a family
    expect((await t.anna.post(`/duties/slots/${slot.id}/signup`, {})).status).toBe(400);

    const ov = await (await t.maria.get('/duties/overview')).json();
    expect(ov.families[0].account).toMatchObject({ target: 20 * 60, planned: 120, done: 0, open: 20 * 60 - 120 });
    expect(ov.upcoming.map((s: any) => s.id)).toEqual([slot.id]);

    // cancel before the date
    const mine = signed.assignments[0].id;
    expect((await t.sam.del(`/duties/assignments/${mine}`)).status).toBe(403);
    expect((await t.maria.del(`/duties/assignments/${mine}`)).status).toBe(200);
  });

  it('done automatically after the date; missed, minutes, corrections, target', async () => {
    const t = await kita();
    const type = await withType(t);
    const past = await (await t.vorstand.post('/duties/slots', { typeId: type.id, date: '2026-09-10', minutes: 90 })).json();
    // only the coordinator can assign past dates
    expect((await t.eb.post(`/duties/slots/${past.id}/signup`, {})).status).toBe(400);
    await t.vorstand.post(`/duties/slots/${past.id}/assign`, { familyId: t.mueller.id });
    await t.vorstand.post(`/duties/slots/${past.id}/assign`, { familyId: t.schmidt.id });
    const year = kitaYearOf('2026-09-10', 8);
    let acc = await (await t.vorstand.get(`/duties/accounts?year=${year}`)).json();
    expect(acc.accounts.find((a: any) => a.familyId === t.mueller.id)).toMatchObject({ done: 90, credited: 90 });

    const slot = await (await t.vorstand.get(`/duties/slots/${past.id}`)).json();
    const schmidtA = slot.assignments.find((a: any) => a.familyId === t.schmidt.id).id;
    const muellerA = slot.assignments.find((a: any) => a.familyId === t.mueller.id).id;
    await t.vorstand.patch(`/duties/assignments/${schmidtA}`, { status: 'ausgefallen' });
    await t.vorstand.patch(`/duties/assignments/${muellerA}`, { minutes: 150 });
    await t.vorstand.post(`/duties/accounts/${t.mueller.id}/corrections`, { date: '2026-10-01', minutes: 60, note: 'Umzugshilfe' });
    await t.vorstand.put(`/duties/accounts/${t.schmidt.id}/target`, { year, hours: 10, note: 'Alleinerziehend' });
    acc = await (await t.vorstand.get(`/duties/accounts?year=${year}`)).json();
    expect(acc.accounts.find((a: any) => a.familyId === t.mueller.id)).toMatchObject({ done: 150, corrections: 60, credited: 210 });
    expect(acc.accounts.find((a: any) => a.familyId === t.schmidt.id)).toMatchObject({ done: 0, target: 600, targetOverridden: true });

    // details: only of your own family
    const detail = await (await t.eb.get(`/duties/accounts/${t.mueller.id}?year=${year}`)).json();
    expect(detail.duties[0]).toMatchObject({ minutes: 150, past: true });
    expect(detail.corrections[0]).toMatchObject({ note: 'Umzugshilfe', minutes: 60 });
    expect((await t.eb.get(`/duties/accounts/${t.schmidt.id}`)).status).toBe(403);
    const log = await (await t.vorstand.get('/audit')).json();
    expect(log.map((e: any) => e.action)).toEqual(expect.arrayContaining(['duty.ausgefallen', 'duty.minutes', 'duty.correction', 'duty.target']));
  });

  it('swap: offer, another family takes over, notifications', async () => {
    const t = await kita();
    const type = await withType(t, { capacity: 1 });
    const slot = await (await t.vorstand.post('/duties/slots', { typeId: type.id, date: FUTURE })).json();
    const a = (await (await t.eb.post(`/duties/slots/${slot.id}/signup`, {})).json()).assignments[0].id;
    expect((await t.sam.post(`/duties/assignments/${a}/take`, {})).status).toBe(409); // not offered
    await t.eb.post(`/duties/assignments/${a}/offer`, { offered: true });
    expect((await (await t.sam.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'duty.offered', category: 'dienste' });
    expect((await (await t.sam.get('/duties/overview')).json()).offered.map((s: any) => s.id)).toEqual([slot.id]);
    const taken = await (await t.sam.post(`/duties/assignments/${a}/take`, {})).json();
    expect(taken.assignments[0]).toMatchObject({ familyName: 'Familie Schmidt', userName: 'sam', offered: false });
    // Maria (family Müller) is told
    expect((await (await t.maria.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'duty.taken', title: 'sam übernimmt euren Dienst' });
  });

  it('series create slots, skip closing days, and keep taken slots when changed', async () => {
    const t = await kita();
    const type = await withType(t, { capacity: 1 });
    await t.vorstand.post('/vacation/closures', { name: 'Winterpause', startDate: '2027-03-12', endDate: '2027-03-12' });
    const s = await (await t.vorstand.post('/duties/series', { typeId: type.id, weekday: 5, validFrom: '2027-03-01', validTo: '2027-03-31', startTime: '16:00', endTime: '17:30' })).json();
    let slots = await (await t.vorstand.get('/duties/slots?from=2027-03-01&to=2027-03-31')).json();
    expect(slots.map((x: any) => x.date)).toEqual(['2027-03-05', '2027-03-19', '2027-03-26']); // closed on the 12th
    expect(s.created).toBe(3);
    await t.eb.post(`/duties/slots/${slots[0].id}/signup`, {});
    // change to every other Thursday
    await t.vorstand.put(`/duties/series/${s.id}`, { typeId: type.id, weekday: 4, intervalWeeks: 2, validFrom: '2027-03-01', validTo: '2027-03-31' });
    slots = await (await t.vorstand.get('/duties/slots?from=2027-03-01&to=2027-03-31')).json();
    expect(slots.map((x: any) => x.date)).toEqual(['2027-03-04', '2027-03-05', '2027-03-18']); // the taken Friday stays
    await t.vorstand.del(`/duties/series/${s.id}`);
    slots = await (await t.vorstand.get('/duties/slots?from=2027-03-01&to=2027-03-31')).json();
    expect(slots.map((x: any) => x.date)).toEqual(['2027-03-05']);
  });

  it('distribute in turn: fewest hours first, not twice a day, never exempt families', async () => {
    const t = await kita();
    const type = await withType(t, { capacity: 1, defaultMinutes: 60 });
    const p3 = await t.createUser({ email: 'p3@test.local', name: 'p3', password: PW, roles: ['erziehungsberechtigt'] });
    const k3 = (await (await t.vorstand.post('/families/children', { firstName: 'Ida', lastName: 'Dritt' })).json()).id;
    await t.vorstand.put(`/families/children/${k3}/guardians/${p3.id}`, {});
    const thirdFamily = (await (await t.vorstand.get('/families/households')).json()).find((f: any) => f.name === 'Familie Dritt');
    const year = kitaYearOf(FUTURE, 8);
    await t.vorstand.put(`/duties/accounts/${thirdFamily.id}/target`, { year, hours: 0 }); // exempt
    // Müller already has a duty planned
    const pre = await (await t.vorstand.post('/duties/slots', { typeId: type.id, date: '2027-03-01' })).json();
    await t.vorstand.post(`/duties/slots/${pre.id}/assign`, { familyId: t.mueller.id });
    for (const d of ['2027-03-02', '2027-03-03', '2027-03-04']) await t.vorstand.post('/duties/slots', { typeId: type.id, date: d });
    await t.vorstand.post('/duties/slots', { typeId: type.id, date: '2027-03-04', capacity: 2, startTime: '18:00' });

    const dry = await (await t.vorstand.post('/duties/distribute', { from: '2027-03-01', to: '2027-03-31' })).json();
    expect(dry.applied).toBe(false);
    expect(dry.proposals.map((p: any) => [p.date, p.familyName])).toEqual([
      ['2027-03-02', 'Familie Schmidt'],
      ['2027-03-03', 'Familie Müller'],
      ['2027-03-04', 'Familie Schmidt'],
      ['2027-03-04', 'Familie Müller'],
    ]);
    expect(dry.proposals.some((p: any) => p.familyId === thirdFamily.id)).toBe(false);
    expect((await (await t.vorstand.get('/duties/slots?from=2027-03-02&to=2027-03-02')).json())[0].assignments).toHaveLength(0);

    const applied = await (await t.vorstand.post('/duties/distribute', { from: '2027-03-01', to: '2027-03-31', dryRun: false })).json();
    expect(applied.proposals).toHaveLength(4);
    expect((await (await t.sam.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'duty.assigned', title: '2 neue Dienste für euch' });
    expect((await (await t.vorstand.post('/duties/distribute', { from: '2027-03-01', to: '2027-03-31' })).json()).proposals).toHaveLength(0);
  });

  it('helpers "needed": ask, confirm, withdraw', async () => {
    const t = await kita();
    const help = await withType(t, { name: 'Aushilfe Betreuung', showsInRoster: true, capacity: 2 });
    const slot = await (await t.vorstand.post('/duties/slots', { typeId: help.id, date: '2027-03-02', startTime: '08:00', endTime: '12:00' })).json();
    await t.vorstand.post(`/duties/slots/${slot.id}/assign`, { familyId: t.mueller.id });
    const helper = async () => (await (await t.vorstand.get('/roster/week/2027-03-01')).json()).helpers[0];
    expect(await helper()).toMatchObject({ needed: false, state: 'eingetragen' });

    // only those who edit the roster, only duties shown in the roster
    expect((await t.eb.post(`/roster/helpers/${slot.id}/needed`, { needed: true })).status).toBe(403);
    const cleaning = await withType(t, { name: 'Putzdienst' });
    const cleaningSlot = await (await t.vorstand.post('/duties/slots', { typeId: cleaning.id, date: '2027-03-02' })).json();
    expect((await t.vorstand.post(`/roster/helpers/${cleaningSlot.id}/needed`, { needed: true })).status).toBe(400);

    // asking: Müller to confirm, Schmidt to help (free place)
    expect((await (await t.vorstand.post(`/roster/helpers/${slot.id}/needed`, { needed: true })).json()).state).toBe('angefragt');
    expect((await (await t.maria.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'duty.needed', link: `/dienste?dienst=${slot.id}` });
    expect((await (await t.sam.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'duty.helpWanted' });

    // Müller confirms; Schmidt signs up and has thereby agreed
    const view = await (await t.eb.get(`/duties/slots/${slot.id}`)).json();
    const aMueller = view.mine[0];
    // a hint with one-click confirmation for Müller; none for Schmidt, who isn't signed up
    expect(await (await t.eb.get('/attention')).json()).toEqual([
      expect.objectContaining({ id: `duty.needed:${aMueller}`, source: 'duties', link: `/dienste?dienst=${slot.id}`, action: { label: 'Ich komme – bestätigen', path: `/duties/assignments/${aMueller}/confirm` }, due: '2027-03-02' }),
    ]);
    expect(await (await t.sam.get('/attention')).json()).toEqual([]);
    expect((await t.sam.post(`/duties/assignments/${aMueller}/confirm`)).status).toBe(403);
    expect((await t.eb.post(`/duties/assignments/${aMueller}/confirm`)).status).toBe(200);
    expect(await (await t.eb.get('/attention')).json()).toEqual([]);
    expect((await (await t.vorstand.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'duty.confirmed' });
    expect((await helper()).state).toBe('angefragt'); // one place still free
    await t.sam.post(`/duties/slots/${slot.id}/signup`, {});
    expect(await helper()).toMatchObject({ state: 'bestaetigt', people: [{ name: 'eb', confirmed: true }, { name: 'sam', confirmed: true }] });

    // withdrawing drops the confirmations and informs the families
    expect((await (await t.vorstand.post(`/roster/helpers/${slot.id}/needed`, { needed: false })).json()).state).toBe('eingetragen');
    expect((await (await t.sam.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'duty.notNeeded' });
    expect((await helper()).people.every((p: any) => !p.confirmed)).toBe(true);
    expect((await t.eb.post(`/duties/assignments/${aMueller}/confirm`)).status).toBe(409);
  });

  it('calendar, helpers in the roster, reminder the day before, comments', async () => {
    const t = await kita();
    const g = await (await t.vorstand.post('/groups', { name: 'Sonnen' })).json();
    const help = await withType(t, { name: 'Aushilfe Betreuung', showsInRoster: true, capacity: 1 });
    const slot = await (await t.vorstand.post('/duties/slots', { typeId: help.id, date: '2027-03-02', startTime: '08:00', endTime: '12:00', groupId: g.id })).json();
    await t.eb.post(`/duties/slots/${slot.id}/signup`, {});
    const cal = async (c: any) => (await (await c.get('/calendar?from=2027-03-01&to=2027-03-07')).json()).filter((i: any) => i.kind === 'elterndienst');
    expect((await cal(t.maria)).map((i: any) => i.title)).toEqual(['Aushilfe Betreuung']);
    expect(await cal(t.sam)).toHaveLength(0);
    expect((await cal(t.vorstand))[0].title).toBe('Aushilfe Betreuung (1/1)');

    const week = await (await t.vorstand.get('/roster/week/2027-03-01')).json();
    expect(week.helpers).toEqual([expect.objectContaining({ date: '2027-03-02', typeName: 'Aushilfe Betreuung', groupId: g.id, needed: false, state: 'eingetragen', people: [{ name: 'eb', confirmed: false }] })]);

    expect(await t.runJob('duties.reminders', { date: '2027-03-01' })).toBe(2); // eb + maria
    expect(await t.runJob('duties.reminders', { date: '2027-03-01' })).toBe(0);
    expect((await (await t.maria.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'duty.reminder', title: 'Erinnerung: Aushilfe Betreuung morgen' });

    await t.vorstand.post(`/subjects/${slot.subjectId}/comments`, { body: 'Bitte Hausschuhe mitbringen' });
    expect((await (await t.eb.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'comment.created', link: `/dienste?dienst=${slot.id}` });
  });
});

describe('Weekly overview of open duties', () => {
  it('Mondays from 07:00, once a week: webhook and inbox of the coordinator, without family names', async () => {
    const sent: { url: string; body: string }[] = [];
    const t = await kita({ webhookFetch: async (url, init) => (sent.push({ url, body: String(init.body) }), new Response('ok')) });
    await t.vorstand.post('/integrations/webhooks', { name: 'n8n', url: 'https://example.org/hook', events: ['duty.open_week'] });
    await t.vorstand.post('/integrations/webhooks', { name: 'Slack', url: 'https://hooks.slack.com/services/T0/B0/x', format: 'slack', events: ['duty.open_week'] });
    const type = (await (await t.vorstand.post('/duties/types', { name: 'Putzdienst', defaultMinutes: 120, capacity: 2 })).json()) as { id: number };
    const slot = async (date: string) => (await (await t.vorstand.post('/duties/slots', { typeId: type.id, date, startTime: '16:00', endTime: '18:00' })).json()) as { id: number };
    const tue = await slot('2027-03-02');
    await slot('2027-03-03');
    await slot('2027-03-08'); // next week, doesn't count
    await t.eb.post(`/duties/slots/${tue.id}/signup`, {});

    expect(await t.runJob('duties.open_report', { date: '2027-03-01', time: '06:30' })).toBeNull();
    expect(await t.runJob('duties.open_report', { date: '2027-03-01', time: '07:15' })).toEqual({ slots: 2, seats: 3 });
    // only once a week
    expect(await t.runJob('duties.open_report', { date: '2027-03-01', time: '08:00' })).toBeNull();
    expect(await t.runJob('duties.open_report', { date: '2027-03-02', time: '08:00' })).toBeNull();

    await t.app.webhooks.flush();
    expect(sent).toHaveLength(2);
    const event = JSON.parse(sent.find((x) => x.url === 'https://example.org/hook')!.body);
    expect(event).toMatchObject({ type: 'duty.open_week', data: { weekStart: '2027-03-01', from: '2027-03-01', to: '2027-03-07', openSlots: 2, openSeats: 3 } });
    const slack = JSON.parse(sent.find((x) => x.url.startsWith('https://hooks.slack.com'))!.body);
    expect(slack.text).toBe('Dienste noch offen · 2 Dienste mit 3 freien Plätzen · 01.03.2027 – 07.03.2027');

    const mine = (await (await t.vorstand.get('/notifications')).json()).items.find((n: any) => n.kind === 'duty.open_week');
    expect(mine).toMatchObject({ title: 'Diese Woche noch offen: 2 Dienste mit 3 freien Plätzen', link: '/dienste' });
    expect(mine.body).toBe('Di 02.03. · Putzdienst 16:00 (1 frei)\nMi 03.03. · Putzdienst 16:00 (2 frei)');
    expect(JSON.stringify(sent) + mine.body).not.toMatch(/Müller|eb@/);
    // families don't get the overview
    expect((await (await t.eb.get('/notifications')).json()).items.some((n: any) => n.kind === 'duty.open_week')).toBe(false);

    // week from 15 March: nothing open, nothing sent
    expect(await t.runJob('duties.open_report', { date: '2027-03-15', time: '09:00' })).toEqual({ slots: 0, seats: 0 });
    await t.app.webhooks.flush();
    expect(sent).toHaveLength(2);
  });

  it('after an outage on Monday the first run later that week reports the remaining days', async () => {
    const t = await kita();
    const type = (await (await t.vorstand.post('/duties/types', { name: 'Garten', defaultMinutes: 60, capacity: 1 })).json()) as { id: number };
    await t.vorstand.post('/duties/slots', { typeId: type.id, date: '2027-03-02' });
    await t.vorstand.post('/duties/slots', { typeId: type.id, date: '2027-03-05' });
    expect(await t.runJob('duties.open_report', { date: '2027-03-03', time: '10:00' })).toEqual({ slots: 1, seats: 1 });
  });
});

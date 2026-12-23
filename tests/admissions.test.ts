import { describe, expect, it } from 'vitest';
import { applications } from './schema/index.js';
import { PW, setup } from './helpers.js';

const FUTURE = '2027-08-01';

async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  await t.createUser({ email: 'akq@test.local', name: 'akq', password: PW, roles: ['vereinsmitglied', 'akquise'] });
  const sonnen = await (await vorstand.post('/groups', { name: 'Sonnen', capacity: 12 })).json();
  await vorstand.put(`/vacation/staff/${t.users.anna.id}/groups/${sonnen.id}`, { kind: 'stamm' });
  const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const pub = (path: string, body?: unknown, method = body ? 'POST' : 'GET') =>
    t.app.request(`/api/admissions/public${path}`, { method, headers: body ? { 'content-type': 'application/json', 'x-forwarded-for': ip } : {}, body: body ? JSON.stringify(body) : undefined });
  return { ...t, vorstand, sonnen, akq: await t.as('akq@test.local'), anna: await t.as('anna@test.local'), eb: await t.as('eb@test.local'), pub };
}

const form = (extra: Record<string, unknown> = {}) => ({
  childFirstName: 'Ida',
  childLastName: 'Neu',
  childBirthDate: '2025-02-01',
  desiredStart: FUTURE,
  careHours: 35,
  contactName: 'Nora Neu',
  contactEmail: 'Nora@Example.org',
  secondName: 'Tim Neu',
  secondEmail: 'tim@example.org',
  siblingInKita: false,
  association: true,
  motivation: 'Wir mögen das Konzept',
  involvement: 'Garten, Kochen',
  consent: true,
  ...extra,
});

/** Token from the last mail sent to an address */
const tokenFrom = (t: Awaited<ReturnType<typeof kita>>, to: string) => t.mailer.sent.filter((m) => m.to.includes(to)).at(-1)!.text.match(/token=([\w-]+)/)![1]!;

describe('Applications for a place (public)', () => {
  it('form, confirmation mail with link, status without sign-in, team informed', async () => {
    const t = await kita();
    const info = await (await t.pub('/form')).json();
    expect(info).toMatchObject({ open: true, groups: [{ name: 'Sonnen' }] });
    expect((await t.pub('/apply', { ...form(), consent: false })).status).toBe(400);
    expect((await t.pub('/apply', form({ website: 'spam' }))).status).toBe(400); // honeypot
    const res = await t.pub('/apply', form({ groupWishId: t.sonnen.id }));
    expect(res.status).toBe(201);
    const { statusUrl } = await res.json();
    await t.app.outbox.flush();
    // confirmation to both guardians
    expect(t.mailer.sent.map((m) => m.to[0]).sort()).toEqual(expect.arrayContaining(['nora@example.org', 'tim@example.org']));
    const token = tokenFrom(t, 'nora@example.org');
    expect(statusUrl).toBe(`/bewerbung/status?token=${token}`);
    const st = await (await t.pub(`/status/${token}`)).json();
    expect(st).toMatchObject({ child: 'Ida Neu', status: 'eingegangen', canWithdraw: true, appointments: [] });
    expect((await t.pub('/status/falsch-falsch-falsch-falsch')).status).toBe(404);
    // the admissions team is notified, others are not
    expect((await (await t.akq.get('/notifications')).json()).items[0]).toMatchObject({ category: 'aufnahme', kind: 'admission.new', title: 'Neue Bewerbung: Ida Neu' });
    expect((await (await t.anna.get('/notifications')).json()).items).toHaveLength(0);
    // closed: no applications
    await t.vorstand.patch('/settings', { admissionsOpen: false });
    expect((await t.pub('/apply', form())).status).toBe(403);
  });

  it('limit per IP', async () => {
    const t = await kita();
    for (let i = 0; i < 5; i++) expect((await t.pub('/apply', form({ childFirstName: `K${i}` }))).status).toBe(201);
    expect((await t.pub('/apply', form())).status).toBe(429);
  });
});

describe('Applications for a place (internal)', () => {
  it('only admissions, head and board have access', async () => {
    const t = await kita();
    await t.pub('/apply', form());
    expect((await t.anna.get('/admissions')).status).toBe(403);
    expect((await t.eb.get('/admissions')).status).toBe(403);
    const list = await (await t.akq.get('/admissions')).json();
    expect(list[0]).toMatchObject({ childFirstName: 'Ida', status: 'eingegangen', association: true });
    expect(list[0].tokenHash).toBeUndefined();
  });

  it("proposed visit → family confirms by link → the group's team sees it in the calendar", async () => {
    const t = await kita();
    await t.pub('/apply', form());
    const [app] = await (await t.akq.get('/admissions')).json();
    const d = await (await t.akq.post(`/admissions/${app.id}/appointments`, { kind: 'hospitation', date: '2027-03-02', startTime: '09:00', endTime: '11:00', groupId: t.sonnen.id, note: 'Bitte Hausschuhe mitbringen' })).json();
    expect(d.status).toBe('hospitation');
    await t.app.outbox.flush();
    const mail = t.mailer.sent.filter((m) => m.to[0] === 'nora@example.org').at(-1)!;
    expect(mail.subject).toContain('Terminvorschlag: Hospitation');
    expect(mail.text).toContain('Hospitation am 02.03.2027, 09:00–11:00 Uhr in der Gruppe Sonnen');
    const token = tokenFrom(t, 'nora@example.org');
    // the old link from the confirmation is no longer valid
    const first = t.mailer.sent.find((m) => m.to[0] === 'nora@example.org')!.text.match(/token=([\w-]+)/)![1]!;
    expect((await t.pub(`/status/${first}`)).status).toBe(404);

    const st = await (await t.pub(`/status/${token}`)).json();
    expect(st.appointments[0]).toMatchObject({ canRespond: true, status: 'vorgeschlagen' });
    await t.pub(`/status/${token}/appointments/${st.appointments[0].id}`, { response: 'bestaetigt' });
    expect((await (await t.akq.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'admission.appointment', title: 'Termin bestätigt: Ida Neu' });

    const cal = async (c: any) => (await (await c.get('/calendar?from=2027-03-01&to=2027-03-07')).json()).filter((i: any) => i.kind === 'hospitation');
    expect((await cal(t.anna)).map((i: any) => i.title)).toEqual(['Hospitation: Ida N. (Sonnen)']); // team of the group
    expect(await cal(t.eb)).toEqual([]);
    expect((await cal(t.akq))[0].ref).toMatchObject({ type: 'application' });

    const detail = await (await t.akq.get(`/admissions/${app.id}`)).json();
    expect(detail.events.map((e: any) => e.kind)).toEqual(['familie', 'mail', 'status', 'termin', 'mail', 'status']);
  });

  it('offered place → family accepts → becomes a child with guardians and family', async () => {
    const t = await kita();
    await t.pub('/apply', form({ groupWishId: t.sonnen.id }));
    const [app] = await (await t.akq.get('/admissions')).json();
    let places = await (await t.akq.get(`/admissions/places?date=${FUTURE}`)).json();
    expect(places.groups[0]).toMatchObject({ name: 'Sonnen', capacity: 12, occupied: 0, promised: 0, free: 12 });

    await t.akq.post(`/admissions/${app.id}/status`, { status: 'angebot', mail: true, note: 'Start mit Eingewöhnung' });
    await t.app.outbox.flush();
    const offer = t.mailer.sent.filter((m) => m.to[0] === 'nora@example.org').at(-1)!;
    expect(offer.subject).toContain('Platzangebot für Ida');
    const token = tokenFrom(t, 'nora@example.org');
    expect((await (await t.pub(`/status/${token}`)).json()).offerPending).toBe(true);
    expect((await (await t.pub(`/status/${token}/offer`, { accept: true })).json()).status).toBe('zugesagt');
    places = await (await t.akq.get(`/admissions/places?date=${FUTURE}`)).json();
    expect(places.groups[0]).toMatchObject({ promised: 1, free: 11 });

    // one of the guardians already exists, e.g. as a member: linked, not created twice
    await t.createUser({ email: 'tim@example.org', name: 'Tim Neu', roles: ['vereinsmitglied'] });
    const conv = await (await t.akq.post(`/admissions/${app.id}/convert`, { groupId: t.sonnen.id })).json();
    expect(conv.guardians.map((g: any) => [g.name, g.existed])).toEqual([['Nora Neu', false], ['Tim Neu', true]]);
    const child = await (await t.vorstand.get(`/families/children/${conv.childId}`)).json();
    expect(child).toMatchObject({ firstName: 'Ida', startDate: FUTURE, careHours: 35, group: null });
    expect(child.groupHistory[0]).toMatchObject({ name: 'Sonnen', validFrom: FUTURE });
    expect(child.guardians.map((g: any) => g.name).sort()).toEqual(['Nora Neu', 'Tim Neu']);
    const fams = await (await t.vorstand.get('/families/households')).json();
    expect(fams.find((f: any) => f.name === 'Familie Neu').members).toHaveLength(2);
    expect((await t.akq.post(`/admissions/${app.id}/convert`, { groupId: null })).status).toBe(409);
    // no longer counted twice in the planning
    places = await (await t.akq.get(`/admissions/places?date=${FUTURE}`)).json();
    expect(places.groups[0]).toMatchObject({ occupied: 1, promised: 0, free: 11 });

    // the application goes after the retention period, the child stays; an open one is never deleted
    await t.pub('/apply', form({ childFirstName: 'Offen', contactEmail: 'offen@example.org' }));
    expect(await t.runJob('admissions.retention', {})).toBe(0);
    expect(await t.runJob('admissions.retention', { date: '2099-01-01' })).toBe(1);
    expect((await t.akq.get(`/admissions/${app.id}`)).status).toBe(404);
    expect((await t.vorstand.get(`/families/children/${conv.childId}`)).status).toBe(200);
    expect((await (await t.akq.get('/admissions')).json()).map((a: any) => a.childFirstName)).toContain('Offen');
  });

  it('withdrawal, internal notes only for admissions, cleaning up after the retention period', async () => {
    const t = await kita();
    await t.pub('/apply', form());
    const [app] = await (await t.akq.get('/admissions')).json();
    const detail = await (await t.akq.get(`/admissions/${app.id}`)).json();
    expect((await t.akq.post(`/subjects/${detail.subjectId}/comments`, { body: 'Sehr nettes Gespräch' })).status).toBe(201);
    expect((await t.anna.get(`/subjects/${detail.subjectId}/comments`)).status).toBe(404);

    await t.app.outbox.flush();
    const token = tokenFrom(t, 'nora@example.org');
    expect((await (await t.pub(`/status/${token}/withdraw`, {})).json()).status).toBe('zurueckgezogen');
    expect((await t.pub(`/status/${token}/withdraw`, {})).status).toBe(409);

    // once closed, the link is valid for 30 more days
    const row = (await t.db.select().from(applications).get())!;
    expect(new Date(row.tokenExpiresAt!).getTime() - Date.now()).toBeLessThanOrEqual(30 * 24 * 60 * 60 * 1000 + 5000);
    await t.db.update(applications).set({ tokenExpiresAt: '2000-01-01T00:00:00.000Z' }).run();
    expect((await t.pub(`/status/${token}`)).status).toBe(404);

    expect(await t.runJob('admissions.retention', { date: '2027-01-01' })).toBe(0);
    await t.db.update(applications).set({ updatedAt: '2026-01-01T00:00:00.000Z' }).run();
    expect(await t.runJob('admissions.retention', { date: '2027-01-01' })).toBe(1);
    expect(await (await t.akq.get('/admissions')).json()).toEqual([]);
  });

  it('entered by hand (mail, phone): date received, source, mail only on request', async () => {
    const t = await kita();
    const { consent: _, ...fields } = form();
    // entering by hand works even with the form closed
    await t.vorstand.patch('/settings', { admissionsOpen: false });
    expect((await t.anna.post('/admissions', { ...fields, source: 'mail', informed: true })).status).toBe(403);
    expect((await t.akq.post('/admissions', { ...fields, source: 'mail' })).status).toBe(400); // "informed" is missing
    expect((await t.akq.post('/admissions', { ...fields, source: 'formular', informed: true })).status).toBe(400);
    expect((await t.akq.post('/admissions', { ...fields, source: 'mail', informed: true, receivedOn: '2099-01-01' })).status).toBe(400);

    const res = await t.akq.post('/admissions', { ...fields, source: 'telefon', informed: true, receivedOn: '2026-09-15' });
    expect(res.status).toBe(201);
    const a = await res.json();
    expect(a).toMatchObject({ source: 'telefon', sourceLabel: 'per Telefon', status: 'eingegangen', createdAt: '2026-09-15 12:00:00' });
    expect(a.events[0].note).toBe('Von akq eingetragen (per Telefon, eingegangen am 15.09.2026)');
    expect(t.mailer.sent.filter((m) => m.to[0] === 'nora@example.org')).toHaveLength(0);
    // the team is informed, but not the person who entered it
    expect((await (await t.vorstand.get('/notifications')).json()).items[0].title).toBe('Neue Bewerbung: Ida Neu');
    expect((await (await t.akq.get('/notifications')).json()).items).toHaveLength(0);

    // with a confirmation the family gets its link
    await t.akq.post('/admissions', { ...fields, childFirstName: 'Ole', source: 'persoenlich', informed: true, sendMail: true });
    const mail = t.mailer.sent.find((m) => m.to[0] === 'nora@example.org');
    expect(mail?.text).toContain('/bewerbung/status?token=');
    // the older application (September) comes last
    expect((await (await t.akq.get('/admissions')).json()).map((x: any) => x.childFirstName)).toEqual(['Ole', 'Ida']);
  });
});

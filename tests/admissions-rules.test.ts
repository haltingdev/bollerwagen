/** Rules of place allocation that `admissions.test.ts` does not cover: limits of the public form, races, personal links. */
import { connect } from 'node:net';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { applicationAppointments, applications } from './schema/index.js';
import { PW, setup, testServer } from './helpers.js';

const START = '2099-08-01';
const NORA = 'nora@example.org';

async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  await t.createUser({ email: 'akq@test.local', name: 'akq', password: PW, roles: ['akquise'] });
  const akq = await t.as('akq@test.local');
  const sun = await (await vorstand.post('/groups', { name: 'Sonnen', capacity: 12 })).json();
  const send = (path: string, body: string) => t.app.request(`/api/admissions/public${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  const pub = (path: string, json?: unknown) => (json === undefined ? t.app.request(`/api/admissions/public${path}`) : send(path, JSON.stringify(json)));
  const fields = { childFirstName: 'Ida', childLastName: 'Neu', desiredStart: START, contactName: 'Nora Neu', contactEmail: NORA };
  const apply = (extra: Record<string, unknown> = {}) => pub('/apply', { ...fields, consent: true, ...extra });
  const list = async () => (await (await akq.get('/admissions')).json()) as { id: number; childId: number | null; status: string; subjectId: number }[];
  /** applies and returns the id */
  const application = async (extra: Record<string, unknown> = {}) => {
    expect((await apply(extra)).status).toBe(201);
    return Math.max(...(await list()).map((a) => a.id));
  };
  const mails = async () => {
    await t.app.outbox.flush();
    return t.mailer.sent.filter((m) => m.to.includes(NORA));
  };
  const token = async () => (await mails()).filter((m) => m.text.includes('token=')).at(-1)!.text.match(/token=([\w-]+)/)![1]!;
  const status = (id: number, status: string, extra: Record<string, unknown> = {}) => akq.post(`/admissions/${id}/status`, { status, ...extra });
  return { ...t, vorstand, akq, sun, fields, send, pub, apply, list, application, mails, token, status };
}

const statuses = (all: Response[]) => all.map((r) => r.status).sort();

describe('Public application form', () => {
  it('counts per IP before it looks at the body; applications that are not accepted do not count', async () => {
    const t = await kita();
    for (let i = 0; i < 6; i++) expect((await t.apply({ consent: false })).status).toBe(400);
    expect((await t.apply({ desiredStart: '2020-01-01' })).status).toBe(400);
    // not JSON at all: only an answer that comes before reading the body can tell the difference
    expect((await t.send('/apply', '{')).status).toBe(400);
    const all = await Promise.all(Array.from({ length: 8 }, () => t.apply()));
    expect(statuses(all)).toEqual([201, 201, 201, 201, 201, 429, 429, 429]);
    expect((await t.send('/apply', '{')).status).toBe(429);
    expect(await t.list()).toHaveLength(5);
  });

  it('refuses more than 2 MB', async () => {
    const t = await kita();
    const answer = await Promise.resolve(t.apply({ motivation: 'x'.repeat(2 * 1024 * 1024) })).then((r) => r.status, () => 'closed');
    // the server closes the connection while the client is still sending; the answer is then sometimes lost
    expect([413, 'closed']).toContain(answer);
    // the first request afterwards may still use the closed connection
    expect(await t.list().catch(t.list)).toEqual([]);
  });

  it('answers without waiting for the body when there were too many applications', async () => {
    const t = await kita();
    for (let i = 0; i < 5; i++) expect((await t.apply()).status).toBe(201);
    const url = new URL(testServer());
    const answer = await new Promise<string>((resolve, reject) => {
      const s = connect(Number(url.port), url.hostname, () =>
        s.write(`POST /api/admissions/public/apply HTTP/1.1\r\nHost: ${url.host}\r\nContent-Type: application/json\r\nContent-Length: 1000000\r\n\r\n`),
      );
      s.setTimeout(5_000, () => s.destroy(new Error('no answer without the body')));
      s.once('data', (d) => (resolve(d.toString().split('\r\n')[0]!), s.destroy()));
      s.once('error', reject);
    });
    expect(answer).toContain('429');
  });

  it('a refused application that is still being sent gets the answer, not a broken connection', async () => {
    const t = await kita();
    for (let i = 0; i < 5; i++) expect((await t.apply()).status).toBe(201);
    for (let i = 0; i < 20; i++) expect((await t.apply({ involvement: 'x'.repeat(1_500_000) })).status).toBe(429);
  });

  it('group 0 is an unknown group, not "no wish"', async () => {
    const t = await kita();
    expect((await t.apply({ groupWishId: 0 })).status).toBe(400);
    const id = await t.application();
    expect((await t.akq.patch(`/admissions/${id}`, { groupWishId: 0 })).status).toBe(400);
    expect((await t.akq.post(`/admissions/${id}/appointments`, { kind: 'hospitation', date: START, startTime: '09:00', groupId: 0 })).status).toBe(400);
  });
});

describe('Taking a child over', () => {
  it('several people at once: one child, one family, one person per guardian', async () => {
    const t = await kita();
    const id = await t.application({ secondName: 'Tim Neu', secondEmail: 'tim@example.org', street: 'Weg 1', postalCode: '10115', city: 'Berlin', contactPhone: '030 1' });
    await t.status(id, 'zugesagt');
    const res = await Promise.all([t.akq, t.vorstand, t.akq, t.vorstand].map((c) => c.post(`/admissions/${id}/convert`, { groupId: t.sun.id })));
    expect(statuses(res)).toEqual([200, 409, 409, 409]);
    const { childId, guardians } = await res.find((r) => r.status === 200)!.json();
    expect(guardians).toEqual([expect.objectContaining({ name: 'Nora Neu', existed: false }), expect.objectContaining({ name: 'Tim Neu', existed: false })]);
    expect((await (await t.vorstand.get('/families/children')).json()).map((k: { id: number }) => k.id)).toEqual([childId]);
    const child = await (await t.vorstand.get(`/families/children/${childId}`)).json();
    expect(child).toMatchObject({ firstName: 'Ida', startDate: START, groupHistory: [{ name: 'Sonnen', validFrom: START }] });
    expect(child.guardians.map((g: { name: string }) => g.name).sort()).toEqual(['Nora Neu', 'Tim Neu']);
    const [family, ...others] = await (await t.vorstand.get('/families/households')).json();
    expect([family.members.length, others]).toEqual([2, []]);
    expect(await (await t.vorstand.get(`/people/${guardians[0].id}`)).json()).toMatchObject({ phone: '030 1', street: 'Weg 1', postalCode: '10115', city: 'Berlin' });
    // counted once: no longer promised, but in care
    const places = await (await t.akq.get(`/admissions/places?date=${START}`)).json();
    expect(places.groups[0]).toMatchObject({ occupied: 1, promised: 0, free: 11 });
  });

  it('leaves nothing behind when it fails', async () => {
    const t = await kita();
    const id = await t.application();
    await t.status(id, 'zugesagt');
    for (const groupId of [0, 999]) expect((await t.akq.post(`/admissions/${id}/convert`, { groupId })).status).toBe(400);
    expect(await (await t.vorstand.get('/families/children')).json()).toEqual([]);
    expect(await t.list()).toEqual([expect.objectContaining({ id, childId: null })]);
  });

  it('links people who are there already; two contacts with one address are one person', async () => {
    const t = await kita();
    const nora = await t.createUser({ email: NORA, name: 'Nora', roles: ['vereinsmitglied'] });
    const id = await t.application({ secondName: 'Tim Neu', secondEmail: NORA });
    await t.status(id, 'zugesagt');
    const { guardians } = await (await t.akq.post(`/admissions/${id}/convert`, { groupId: null })).json();
    expect(guardians).toEqual([{ id: nora.id, name: 'Nora Neu', existed: true }]);
  });
});

describe('Personal link', () => {
  it('of an acceptance and a refusal at the same time only one counts', async () => {
    const t = await kita();
    const id = await t.application({ groupWishId: t.sun.id });
    await t.status(id, 'angebot', { mail: true, note: 'Mit Eingewöhnung' });
    expect((await t.mails()).at(-1)!.text).toContain('anbieten zu können.\n\nMit Eingewöhnung\n\nBitte sagt uns');
    const token = await t.token();
    const res = await Promise.all([true, false, true, false].map((accept) => t.pub(`/status/${token}/offer`, { accept })));
    expect(statuses(res)).toEqual([200, 409, 409, 409]);
    const { status } = await res.find((r) => r.status === 200)!.json();
    const [a] = await t.list();
    expect(a!.status).toBe(status);
    const d = await (await t.akq.get(`/admissions/${id}`)).json();
    expect(d.events.filter((e: { kind: string }) => e.kind === 'familie')).toHaveLength(1);
    expect((await t.pub(`/status/${token}/withdraw`, {})).status).toBe(409);
  });

  it('keeps working after a status whose mail has no link; a mail with a link replaces it', async () => {
    const t = await kita();
    const id = await t.application();
    const first = await t.token();
    for (const s of ['gesichtet', 'zugesagt']) {
      await t.status(id, s, { mail: true });
      expect((await t.pub(`/status/${first}`)).status).toBe(200);
    }
    await t.status(id, 'warteliste', { mail: true });
    expect((await t.pub(`/status/${first}`)).status).toBe(404);
    expect((await t.pub(`/status/${await t.token()}`)).status).toBe(200);
  });

  it('appointments: answer only once, not after the day and not after the end; cancelling twice sends one mail', async () => {
    const t = await kita();
    const id = await t.application();
    const propose = async (kind = 'hospitation') => {
      const d = await (await t.akq.post(`/admissions/${id}/appointments`, { kind, date: '2099-03-02', startTime: '09:00', endTime: '11:00', groupId: t.sun.id })).json();
      return Math.max(...d.appointments.map((x: { id: number }) => x.id));
    };
    const [a, b] = [await propose(), await propose('gespraech')];
    expect((await t.list())[0]!.status).toBe('gespraech');
    const token = await t.token();
    const answer = (ap: number, response = 'bestaetigt') => t.pub(`/status/${token}/appointments/${ap}`, { response, note: 'Gern' });
    expect(statuses(await Promise.all([answer(a), answer(a, 'abgelehnt')]))).toEqual([200, 409]);
    expect((await (await t.akq.get('/notifications')).json()).items[0].body).toBe('Hospitation am 02.03.2099, 09:00–11:00 Uhr · „Gern“');
    const can = async () => (await (await t.pub(`/status/${token}`)).json()).appointments.map((x: { canRespond: boolean }) => x.canRespond);
    expect(await can()).toEqual([false, true]);
    await t.db.update(applicationAppointments).set({ date: '2020-03-02' }).where(eq(applicationAppointments.id, b)).run();
    expect([await can(), (await answer(b)).status]).toEqual([[false, false], 409]);
    await t.db.update(applicationAppointments).set({ date: '2099-03-02' }).where(eq(applicationAppointments.id, b)).run();
    await t.pub(`/status/${token}/withdraw`, {});
    expect([await can(), (await answer(b)).status]).toEqual([[false, false], 409]);
    for (let i = 0; i < 2; i++) expect((await t.akq.patch(`/admissions/appointments/${b}`, { status: 'abgesagt' })).status).toBe(200);
    expect((await t.mails()).filter((m) => m.subject.startsWith('Termin abgesagt'))).toHaveLength(1);
  });

  it('ends 30 days after the decision; the clean-up deletes the application with its notes', async () => {
    const t = await kita();
    const id = await t.application();
    const { subjectId } = (await t.list())[0]!;
    expect((await t.akq.post(`/subjects/${subjectId}/comments`, { body: 'Vertraulich' })).status).toBe(201);
    const anna = await t.as('anna@test.local');
    expect((await anna.get(`/subjects/${subjectId}/comments`)).status).toBe(404);
    const token = await t.token();
    await t.pub(`/status/${token}/withdraw`, {});
    const { tokenExpiresAt } = await (await t.akq.get(`/admissions/${id}`)).json();
    expect(new Date(tokenExpiresAt).getTime() - Date.now()).toBeLessThanOrEqual(30 * 24 * 60 * 60_000 + 5_000);
    await t.db.update(applications).set({ tokenExpiresAt: '2000-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }).run();
    expect((await t.pub(`/status/${token}`)).status).toBe(404);
    expect(await t.runJob('admissions.retention', { date: '2026-02-01' })).toBe(0);
    expect(await t.runJob('admissions.retention', { date: '2099-01-01' })).toBe(1);
    expect([await t.list(), await t.db.query.comments.findMany()]).toEqual([[], []]);
  });
});

describe('Calendar', () => {
  it('the team of the group sees its appointments without a way into the application, families see none', async () => {
    const t = await kita();
    const anna = await t.as('anna@test.local');
    const ben = await t.as('ben@test.local');
    const eb = await t.as('eb@test.local');
    await t.vorstand.put(`/vacation/staff/${t.users.anna.id}/groups/${t.sun.id}`, { kind: 'stamm' });
    const id = await t.application();
    await t.akq.post(`/admissions/${id}/appointments`, { kind: 'hospitation', date: '2099-03-02', startTime: '09:00', groupId: t.sun.id });
    const seen = async (c: typeof anna) =>
      (await (await c.get('/calendar?from=2099-03-01&to=2099-03-07')).json())
        .filter((i: { kind: string }) => i.kind === 'hospitation')
        .map((i: { title: string; status: string; ref?: unknown }) => [i.title, i.status, i.ref ?? null]);
    const title = 'Hospitation: Ida N. (Sonnen)';
    expect(await seen(anna)).toEqual([[title, 'noch nicht bestätigt', null]]);
    expect(await seen(t.akq)).toEqual([[title, 'noch nicht bestätigt', { type: 'application', id }]]);
    expect([await seen(ben), await seen(eb)]).toEqual([[], []]);
  });
});

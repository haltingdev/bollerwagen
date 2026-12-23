/** Rules of the hiring module that `hiring.test.ts` does not cover: limits of the public form, races, what stays confidential. */
import { connect } from 'node:net';
import { describe, expect, it } from 'vitest';
import { PW, setup, testServer } from './helpers.js';

const PDF = new TextEncoder().encode('%PDF-1.7 Lebenslauf');

async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  const pub = (path: string, json?: unknown) =>
    t.app.request(`/api/hiring/public${path}`, json === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) });
  const apply = async (fields: Record<string, string> = {}, files: File[] = []) => {
    const form = new FormData();
    for (const [k, v] of Object.entries({ name: 'Lea Lang', email: 'lea@example.org', consent: 'true', ...fields })) form.append(k, v);
    for (const f of files) form.append('files', f);
    const res = await t.app.request('/api/hiring/public/apply', { method: 'POST', body: form });
    await t.app.outbox.flush();
    return res;
  };
  const list = async (c = vorstand) => (await (await c.get('/hiring/applications')).json()).applications as { id: number; name: string; [k: string]: unknown }[];
  const mailsTo = (to: string) => t.mailer.sent.filter((m) => m.to.includes(to));
  const token = () => mailsTo('lea@example.org').filter((m) => m.text.includes('token=')).at(-1)!.text.match(/token=([\w-]+)/)![1]!;
  return { ...t, vorstand, anna: await t.as('anna@test.local'), pub, apply, list, mailsTo, token };
}

describe('Public application form', () => {
  it('counts per IP before it looks at the body; incomplete forms do not count', async () => {
    const t = await kita();
    for (let i = 0; i < 6; i++) expect((await t.apply({ consent: 'false' })).status).toBe(400);
    // not a form at all: only an answer that comes before reading the body can tell the difference
    const broken = () => t.app.request('/api/hiring/public/apply', { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=x' }, body: 'not a form' });
    expect((await broken()).status).toBe(400);
    // eight at the same time: exactly five places
    const all = await Promise.all(Array.from({ length: 8 }, () => t.apply()));
    expect(all.map((r) => r.status).sort()).toEqual([201, 201, 201, 201, 201, 429, 429, 429]);
    expect((await broken()).status).toBe(429);
    expect(await t.list()).toHaveLength(5);
  });

  it('answers without waiting for the body when there were too many applications', async () => {
    const t = await kita();
    const url = new URL(testServer());
    /** sends only the headers and announces `length` bytes */
    const announce = (length: number) =>
      new Promise<string>((resolve, reject) => {
        const s = connect(Number(url.port), url.hostname, () =>
          s.write(`POST /api/hiring/public/apply HTTP/1.1\r\nHost: ${url.host}\r\nContent-Type: multipart/form-data; boundary=x\r\nContent-Length: ${length}\r\n\r\n`),
        );
        s.setTimeout(5_000, () => s.destroy(new Error('no answer without the body')));
        s.once('data', (d) => (resolve(d.toString().split('\r\n')[0]!), s.destroy()));
        s.once('error', reject);
      });
    for (let i = 0; i < 5; i++) expect((await t.apply()).status).toBe(201);
    expect(await announce(20 * 1024 * 1024)).toContain('429');
  });

  it('refuses more than 21 MB, more than 20 MB of files and more than five files; keeps nothing', async () => {
    const t = await kita();
    const pdf = (mb: number) => new File([PDF, new Uint8Array(mb * 1024 * 1024)], `${mb}.pdf`, { type: 'application/pdf' });
    expect((await t.apply({}, [pdf(12), pdf(12)])).status).toBe(413);
    const res = await t.apply({}, [pdf(10), pdf(10)]);
    expect([res.status, (await res.json()).error]).toEqual([413, 'Die Anlagen sind zusammen zu groß (höchstens 20 MB)']);
    expect((await t.apply({}, Array.from({ length: 6 }, () => pdf(0)))).status).toBe(400);
    expect(await t.list()).toEqual([]);
    expect((await t.apply({}, Array.from({ length: 5 }, (_, i) => pdf(i === 0 ? 15 : 0)))).status).toBe(201);
    expect((await t.list())[0]).toMatchObject({ files: 5 });
  });

  it('an unknown posting is not an unsolicited application', async () => {
    const t = await kita();
    for (const postingId of ['0', '99']) expect((await t.apply({ postingId })).status).toBe(404);
    const manual = { name: 'X', email: 'x@example.org', source: 'mail', informed: true };
    expect((await t.vorstand.post('/hiring/applications', { ...manual, postingId: 0 })).status).toBe(404);
  });
});

describe('Applications', () => {
  it('two people take over the same applicant at once: one person, one checklist, one welcome', async () => {
    const t = await kita();
    await t.createUser({ email: 'lea@test.local', name: 'Leitung', password: PW, roles: ['leitung'] });
    const lead = await t.as('lea@test.local');
    await t.apply();
    const [a] = await t.list();
    const body = { startDate: '2027-09-01', weeklyHours: 30, weekdays: [1, 2, 3], mail: true };
    const res = await Promise.all([t.vorstand, lead, t.vorstand, lead].map((c) => c.post(`/hiring/applications/${a!.id}/hire`, body)));
    expect(res.map((r) => r.status).sort()).toEqual([200, 409, 409, 409]);
    const { userId } = await res.find((r) => r.status === 200)!.json();
    expect(await (await t.vorstand.get('/hiring/onboarding')).json()).toEqual([expect.objectContaining({ userId, total: 13 })]);
    expect(t.mailsTo('lea@example.org').map((m) => m.subject.split(' ')[0]).sort()).toEqual(['Dein', 'Deine', 'Willkommen']);
  });

  it('withdrawing several times at once counts once', async () => {
    const t = await kita();
    await t.apply();
    const token = t.token();
    const res = await Promise.all([1, 2, 3].map(() => t.pub(`/status/${token}/withdraw`, {})));
    expect(res.map((r) => r.status).sort()).toEqual([200, 409, 409]);
  });

  it('hiring and withdrawing at the same time: exactly one wins, and nothing is left of the other', async () => {
    const t = await kita();
    for (let i = 0; i < 5; i++) {
      const email = `lea${i}@example.org`;
      await t.apply({ email });
      const id = (await t.list()).find((a) => a.email === email)!.id;
      const token = t.mailsTo(email)[0]!.text.match(/token=([\w-]+)/)![1]!;
      const hire = () => t.vorstand.post(`/hiring/applications/${id}/hire`, { startDate: '2027-09-01', weeklyHours: 30, weekdays: [1, 2, 3] });
      // hiring takes longer to get going, so every other time withdrawing starts a moment later: both get to win
      const withdraw = async () => {
        if (i % 2) await new Promise((r) => setTimeout(r, 1));
        return t.pub(`/status/${token}/withdraw`, {});
      };
      const [hired, withdrawn] = await Promise.all([hire(), withdraw()]);
      const won = hired.status === 200;
      expect([hired.status, withdrawn.status]).toEqual(won ? [200, 409] : [409, 200]);

      const after = await (await t.vorstand.get(`/hiring/applications/${id}`)).json();
      const person = await t.db.query.users.findFirst({ where: (u, { eq }) => eq(u.email, email) });
      expect(after.status).toBe(won ? 'eingestellt' : 'zurueckgezogen');
      expect(after.staffUserId).toBe(person?.id ?? null);
      expect(person !== undefined).toBe(won);
      const checklists = (await (await t.vorstand.get('/hiring/onboarding')).json()) as { userId: number }[];
      expect(checklists.filter((c) => c.userId === person?.id)).toHaveLength(won ? 1 : 0);
    }
  });

  it('notes of the team go with the application', async () => {
    const t = await kita();
    await t.apply();
    await t.apply({ email: 'zwei@example.org' });
    const [a, b] = await t.list();
    for (const x of [a!, b!]) expect((await t.vorstand.post(`/subjects/${x.subjectId}/comments`, { body: 'Vertraulich' })).status).toBe(201);
    const left = async () => (await t.db.query.comments.findMany()).length;
    expect(await left()).toBe(2);
    await t.vorstand.del(`/hiring/applications/${a!.id}`);
    expect(await left()).toBe(1);
    await t.vorstand.post(`/hiring/applications/${b!.id}/status`, { status: 'absage' });
    expect(await t.runJob('hiring.retention', { date: '2099-01-01' })).toBe(1);
    expect(await left()).toBe(0);
  });

  it('a status without a mail keeps the link of the applicant working', async () => {
    const t = await kita();
    await t.apply();
    const [a] = await t.list();
    const token = t.token();
    await t.vorstand.post(`/hiring/applications/${a!.id}/status`, { status: 'gespraech', mail: true });
    expect((await t.pub(`/status/${token}`)).status).toBe(200);
    await t.vorstand.post(`/hiring/applications/${a!.id}/status`, { status: 'angebot', mail: true });
    expect((await t.pub(`/status/${token}`)).status).toBe(404);
    expect((await t.pub(`/status/${t.token()}`)).status).toBe(200);
  });

  it('after withdrawing, appointments cannot be answered; cancelling twice sends one mail', async () => {
    const t = await kita();
    await t.apply();
    const [a] = await t.list();
    const appt = { kind: 'gespraech', date: '2099-03-02', startTime: '15:00' };
    const d = await (await t.vorstand.post(`/hiring/applications/${a!.id}/appointments`, appt)).json();
    const id = d.appointments[0].id;
    const view = await (await t.pub(`/status/${t.token()}/withdraw`, {})).json();
    expect(view.appointments).toEqual([expect.objectContaining({ id, canRespond: false })]);
    expect((await t.pub(`/status/${t.token()}/appointments/${id}`, { response: 'bestaetigt' })).status).toBe(409);
    for (let i = 0; i < 2; i++) expect((await t.vorstand.patch(`/hiring/appointments/${id}`, { status: 'abgesagt' })).status).toBe(200);
    expect(t.mailsTo('lea@example.org').filter((m) => m.subject.startsWith('Termin abgesagt'))).toHaveLength(1);
  });

  it('files: only own uploads, each once', async () => {
    const t = await kita();
    const mine = await (await t.vorstand.upload('Zeugnis.pdf', PDF, 'application/pdf')).json();
    const other = await (await t.anna.upload('Fremd.pdf', PDF, 'application/pdf')).json();
    const manual = { name: 'Max', email: 'max@example.org', source: 'mail', informed: true };
    expect((await t.vorstand.post('/hiring/applications', { ...manual, fileIds: [other.id] })).status).toBe(400);
    const d = await (await t.vorstand.post('/hiring/applications', { ...manual, fileIds: [mine.id, mine.id] })).json();
    expect(d.files).toEqual([expect.objectContaining({ id: mine.id, encrypted: true })]);
    expect((await t.vorstand.post(`/hiring/applications/${d.id}/files`, { fileId: mine.id })).status).toBe(400);
    // stored encrypted later on, still the same content
    expect(new Uint8Array(await (await t.vorstand.get(`/files/${mine.id}`)).arrayBuffer())).toEqual(PDF);
  });
});

it('changing a posting keeps its description and the order of the hours', async () => {
  const t = await kita();
  const p = await (await t.vorstand.post('/hiring/postings', { title: 'Koch*in', kind: 'kueche', hoursMin: 10, hoursMax: 20, description: 'Mit Herz' })).json();
  const changed = await (await t.vorstand.patch(`/hiring/postings/${p.id}`, { title: 'Küche', kind: 'kueche' })).json();
  expect(changed).toMatchObject({ title: 'Küche', description: 'Mit Herz', hoursMax: 20 });
  expect((await t.vorstand.patch(`/hiring/postings/${p.id}`, { title: 'Küche', kind: 'kueche', hoursMin: 25 })).status).toBe(400);
});

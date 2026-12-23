// From the security review before the code became public: public forms, hiring and staff.
import { describe, expect, it } from 'vitest';
import { PW, setup } from './helpers.js';
import { startServer } from './server.js';

const FUTURE = '2027-08-01';
const json = (body: unknown, extra: Record<string, string> = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...extra }, body: JSON.stringify(body) });
const randomIp = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;

async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  await t.createUser({ email: 'akq@test.local', name: 'akq', password: PW, roles: ['vereinsmitglied', 'akquise'] });
  const ip = randomIp();
  const pub = (path: string, body?: unknown) =>
    t.app.request(`/api/admissions/public${path}`, body ? json(body, { 'x-forwarded-for': ip }) : undefined);
  const jobs = async (path: string, init: { json?: unknown; form?: FormData } = {}) => {
    const res = await t.app.request(`/api/hiring/public${path}`, {
      method: init.json || init.form ? 'POST' : 'GET',
      headers: { 'x-forwarded-for': ip, ...(init.json ? { 'content-type': 'application/json' } : {}) },
      body: init.form ?? (init.json ? JSON.stringify(init.json) : undefined),
    });
    await t.app.outbox.flush();
    return res;
  };
  return { ...t, vorstand, akq: await t.as('akq@test.local'), anna: await t.as('anna@test.local'), ben: await t.as('ben@test.local'), pub, jobs };
}

const form = (extra: Record<string, unknown> = {}) => ({
  childFirstName: 'Ida',
  childLastName: 'Neu',
  childBirthDate: '2025-02-01',
  desiredStart: FUTURE,
  careHours: 35,
  contactName: 'Nora Neu',
  contactEmail: 'nora@example.org',
  siblingInKita: false,
  association: true,
  consent: true,
  ...extra,
});

type T = Awaited<ReturnType<typeof kita>>;
const lastMail = (t: T, to: string) => t.mailer.sent.filter((m) => m.to.includes(to)).at(-1)!;

describe('review forms: admissions', () => {
  it('A: a stranger named as second contact does not end up in the household of an existing guardian', async () => {
    const t = await kita();
    // an existing family: eb with the child Mia
    const mia = await (await t.vorstand.post('/families/children', { firstName: 'Mia', lastName: 'Muster' })).json();
    await t.vorstand.put(`/families/children/${mia.id}/guardians/${t.users.eb.id}`, {});

    // the stranger applies in the name of that guardian and names themselves as second contact
    const res = await t.pub('/apply', form({ contactName: 'Erika Beispiel', contactEmail: 'eb@test.local', secondName: 'Mallory Fremd', secondEmail: 'mallory@example.org' }));
    expect(res.status).toBe(201);
    const [app] = await (await t.akq.get('/admissions')).json();
    await t.akq.post(`/admissions/${app.id}/status`, { status: 'angebot', mail: true });
    await t.app.outbox.flush();
    const token = lastMail(t, 'mallory@example.org').text.match(/token=([\w-]+)/)![1]!;
    expect((await t.pub(`/status/${token}/offer`, { accept: true })).status).toBe(200);
    const conv = await t.akq.post(`/admissions/${app.id}/convert`, { groupId: null });
    expect(conv.status).toBe(200);

    // nobody invited Mallory, but a sign-in link is sent to every account
    await t.app.request('/api/auth/link', json({ email: 'mallory@example.org' }));
    await t.app.outbox.flush();
    const link = lastMail(t, 'mallory@example.org').text.match(/login\/link\?token=([\w-]+)/)?.[1];
    let seen = '';
    if (link) {
      const signIn = await t.app.request('/api/auth/link/verify', json({ token: link }));
      const cookie = signIn.headers.get('set-cookie')?.split(';')[0] ?? '';
      const mine = await t.app.request('/api/families/households/mine', { headers: { cookie } });
      seen = `${mine.status} ${await mine.text()}`;
    }
    // safe: Mallory sees nothing of the family of eb (neither the other child nor the other guardian)
    expect(seen).not.toContain('Mia');
    expect(seen).not.toContain(t.users.eb.name);
  });

  it('B: a name from the public form cannot put a paragraph with a link into the mail of the kita', async () => {
    const t = await kita();
    const name = 'Petra,\n\nhttps://evil.example/konto\n\nBitte\u00a0bestätigt\u00a0dort\u00a0euer\u00a0Konto.\n\nP.S.';
    const res = await t.pub('/apply', form({ contactName: name, contactEmail: 'victim@example.org' }));
    await t.app.outbox.flush();
    if (res.status === 201) {
      const mail = lastMail(t, 'victim@example.org');
      expect(mail.text).not.toContain('evil.example');
      expect(mail.html ?? '').not.toContain('evil.example');
    } else {
      expect(res.status).toBe(400);
    }
  });

  it('B2: the same for the name on the public job application', async () => {
    const t = await kita();
    const f = new FormData();
    for (const [k, v] of Object.entries({ name: 'Petra,\n\nhttps://evil.example/konto\n\nBitte\u00a0dort\u00a0anmelden.', email: 'victim@example.org', consent: 'true' })) f.append(k, v);
    const res = await t.jobs('/apply', { form: f });
    if (res.status === 201) {
      const mail = lastMail(t, 'victim@example.org');
      expect(mail.text).not.toContain('evil.example');
    } else {
      expect(res.status).toBe(400);
    }
  });

  it('C: addresses of one IPv6 /64 share the limit of the public form', async () => {
    const { url } = await startServer({ TRUST_PROXY: '1' });
    const t = await setup({}, url);
    const status: number[] = [];
    for (let i = 0; i < 8; i++) {
      const res = await t.app.request('/api/admissions/public/apply', json(form({ childFirstName: `K${i}` }), { 'x-forwarded-for': `2001:db8:1:2::${i + 1}` }));
      status.push(res.status);
    }
    expect(status.filter((s) => s === 201).length).toBeLessThanOrEqual(5);
  });
});

describe('review forms: hiring', () => {
  it('D: accepting an offer again and again does not notify the team each time', async () => {
    const t = await kita();
    const f = new FormData();
    for (const [k, v] of Object.entries({ name: 'Lea Lang', email: 'lea@example.org', consent: 'true' })) f.append(k, v);
    expect((await t.jobs('/apply', { form: f })).status).toBe(201);
    const { applications: [a] } = await (await t.vorstand.get('/hiring/applications')).json();
    await t.vorstand.post(`/hiring/applications/${a.id}/status`, { status: 'angebot', note: 'Start im September.', mail: true });
    const token = lastMail(t, 'lea@example.org').text.match(/token=([\w-]+)/)![1]!;
    const before = (await (await t.vorstand.get('/notifications')).json()).items.length;
    for (let i = 0; i < 6; i++) await t.jobs(`/status/${token}/offer`, { json: { accept: true } });
    const after = (await (await t.vorstand.get('/notifications')).json()).items.length;
    expect(after - before).toBeLessThanOrEqual(1);
    const d = await (await t.vorstand.get(`/hiring/applications/${a.id}`)).json();
    expect(JSON.stringify(d).split('Angebot angenommen').length - 1).toBeLessThanOrEqual(1);
  });
});

describe('review forms: staff', () => {
  it('F: a leave request cannot span thousands of years', async () => {
    const t = await kita();
    const started = Date.now();
    const res = await t.anna.post('/vacation/requests', { startDate: '2027-05-03', endDate: '9999-12-31' });
    const list = await t.anna.get('/vacation/requests');
    await list.text();
    console.log(`F: POST ${res.status}, POST + GET took ${Date.now() - started} ms`);
    expect(res.status).toBe(400);
  });

  it('F2: a closure cannot span thousands of years', async () => {
    const t = await kita();
    const started = Date.now();
    const res = await t.vorstand.post('/vacation/closures', { name: 'Ferien', startDate: '2027-05-03', endDate: '9999-12-31' });
    const after = Date.now();
    await (await t.anna.get('/vacation/requests')).text();
    await (await t.anna.get(`/vacation/calendar?from=2027-05-01&to=2027-05-31`)).text();
    console.log(`F2: POST ${res.status} took ${after - started} ms, two reads afterwards ${Date.now() - after} ms`);
    expect(res.status).toBe(400);
  });

  it('G: who is reviewed does not read the answers of colleagues by name, even with reviews.manage', async () => {
    const t = await kita();
    const created = await t.vorstand.post('/reviews', { employeeId: t.users.vorstand.id, title: 'Jahresgespräch', respondentIds: [t.users.ben.id] });
    if (created.status >= 400) return; // refusing a review of oneself is safe as well
    const r = await created.json();
    const list = await (await t.ben.get('/reviews/questionnaires')).json();
    if (list.length) {
      const q = await (await t.ben.get(`/reviews/questionnaires/${list[0].id}`)).json();
      const text = q.questions.find((x: any) => x.kind === 'text') ?? q.questions[0];
      const answers = Object.fromEntries(q.questions.map((x: any) => [x.id, x.kind === 'text' ? 'GEHEIM-ehrliche-Antwort' : '3']));
      void text;
      await t.ben.put(`/reviews/questionnaires/${list[0].id}`, { answers, submit: true });
    }
    const d = await t.vorstand.get(`/reviews/${r.id}`);
    expect(await d.text()).not.toContain('GEHEIM-ehrliche-Antwort');
  });
});

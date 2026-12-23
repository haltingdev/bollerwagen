import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { jobApplications, users, workSchedules } from './schema/index.js';
import { setup } from './helpers.js';

const PDF = new TextEncoder().encode('%PDF-1.7 Lebenslauf');
const FUTURE = '2027-09-01';

async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const pub = async (path: string, init: { json?: unknown; form?: FormData } = {}) => {
    const res = await t.app.request(`/api/hiring/public${path}`, {
      method: init.json || init.form ? 'POST' : 'GET',
      headers: { 'x-forwarded-for': ip, ...(init.json ? { 'content-type': 'application/json' } : {}) },
      body: init.form ?? (init.json ? JSON.stringify(init.json) : undefined),
    });
    await t.app.outbox.flush();
    return res;
  };
  const apply = (fields: Record<string, string>, files: File[] = []) => {
    const form = new FormData();
    for (const [k, v] of Object.entries({ name: 'Lea Lang', email: 'lea@example.org', consent: 'true', ...fields })) form.append(k, v);
    for (const f of files) form.append('files', f);
    return pub('/apply', { form });
  };
  const posting = await (
    await vorstand.post('/hiring/postings', { title: 'Erzieher*in', kind: 'fachkraft', hoursMin: 30, hoursMax: 39, startDate: FUTURE, description: 'Wir suchen dich.' })
  ).json();
  return { ...t, vorstand, anna: await t.as('anna@test.local'), eb: await t.as('eb@test.local'), pub, apply, posting };
}

const tokenFrom = (t: Awaited<ReturnType<typeof kita>>, to: string) => t.mailer.sent.filter((m) => m.to.includes(to)).at(-1)!.text.match(/token=([\w-]+)/)![1]!;

describe('Hiring', () => {
  it('postings: only board and head, public only once published', async () => {
    const t = await kita();
    expect((await t.anna.get('/hiring/postings')).status).toBe(403);
    expect((await t.eb.post('/hiring/postings', { title: 'x', kind: 'aushilfe' })).status).toBe(403);
    expect((await t.vorstand.post('/hiring/postings', { title: 'x', kind: 'aushilfe', hoursMin: 20, hoursMax: 10 })).status).toBe(400);

    expect((await (await t.pub('/postings')).json()).postings).toEqual([]);
    expect((await t.pub(`/postings/${t.posting.id}`)).status).toBe(404);
    await t.vorstand.post(`/hiring/postings/${t.posting.id}/status`, { status: 'offen' });
    const list = await (await t.pub('/postings')).json();
    expect(list.postings).toEqual([expect.objectContaining({ title: 'Erzieher*in', hoursText: '30–39 Std./Woche', kindLabel: 'Pädagogische Fachkraft' })]);
    expect(list.unsolicited).toBe(true);
    const mine = await (await t.vorstand.get('/hiring/postings')).json();
    expect(mine[0]).toMatchObject({ status: 'offen', applications: { total: 0, open: 0 } });

    await t.vorstand.post(`/hiring/postings/${t.posting.id}/status`, { status: 'geschlossen' });
    expect((await (await t.pub('/postings')).json()).postings).toEqual([]);
    expect((await t.apply({ postingId: String(t.posting.id) })).status).toBe(404);
  });

  it('application with a file: confirmation with link, team informed, file only internal', async () => {
    const t = await kita();
    await t.vorstand.post(`/hiring/postings/${t.posting.id}/status`, { status: 'offen' });
    // honeypot and missing consent
    expect((await t.apply({ postingId: String(t.posting.id), website: 'spam' })).status).toBe(400);
    expect((await t.apply({ postingId: String(t.posting.id), consent: 'false' })).status).toBe(400);
    const html = new File(['<script>'], 'x.html', { type: 'text/html' });
    expect((await t.apply({ postingId: String(t.posting.id) }, [html])).status).toBe(415);

    const res = await t.apply({ postingId: String(t.posting.id), phone: '0170 1', hoursWish: '32', qualification: 'staatlich anerkannte Erzieherin', earliestStart: FUTURE }, [
      new File([PDF], 'Lebenslauf.pdf', { type: 'application/pdf' }),
    ]);
    expect(res.status).toBe(201);
    const { statusUrl } = await res.json();
    const token = tokenFrom(t, 'lea@example.org');
    expect(statusUrl).toBe(`/stellen/status?token=${token}`);
    expect(t.mailer.sent.find((m) => m.to[0] === 'lea@example.org')!.subject).toContain('Deine Bewerbung');

    const notes = await (await t.vorstand.get('/notifications')).json();
    expect(JSON.stringify(notes)).toContain('Neue Bewerbung: Lea Lang');

    const { applications: apps } = await (await t.vorstand.get('/hiring/applications')).json();
    expect(apps).toEqual([expect.objectContaining({ name: 'Lea Lang', postingTitle: 'Erzieher*in', files: 1, status: 'eingegangen', hoursWish: 32 })]);
    expect(apps[0].tokenHash).toBeUndefined();
    const d = await (await t.vorstand.get(`/hiring/applications/${apps[0].id}`)).json();
    expect(d.files).toEqual([expect.objectContaining({ name: 'Lebenslauf.pdf', encrypted: true })]);
    const fileUrl = `/files/${d.files[0].id}`;
    expect((await t.vorstand.get(fileUrl)).status).toBe(200);
    expect((await t.anna.get(fileUrl)).status).toBe(404);
    expect((await t.app.request(`/api${fileUrl}`)).status).toBe(404);
    expect((await t.anna.get(`/hiring/applications/${apps[0].id}`)).status).toBe(404);
    expect((await (await t.anna.get('/hiring/applications')).json()).applications).toEqual([]);

    // status by link, nothing internal
    const view = await (await t.pub(`/status/${token}`)).json();
    expect(view).toMatchObject({ name: 'Lea Lang', posting: 'Erzieher*in', statusLabel: 'eingegangen', canWithdraw: true });
    expect(JSON.stringify(view)).not.toContain('Lebenslauf');
  });

  it('unsolicited applications can be switched off', async () => {
    const t = await kita();
    expect((await t.apply({})).status).toBe(201);
    await t.vorstand.patch('/settings', { hiringUnsolicited: false });
    expect((await t.apply({ email: 'zwei@example.org' })).status).toBe(403);
    const { applications: apps } = await (await t.vorstand.get('/hiring/applications')).json();
    expect(apps[0].postingTitle).toBe('Initiativbewerbung');
  });

  it('interview with somebody from the team → confirmed by link → calendar, notes, file', async () => {
    const t = await kita();
    await t.vorstand.post(`/hiring/postings/${t.posting.id}/status`, { status: 'offen' });
    await t.apply({ postingId: String(t.posting.id) }, [new File([PDF], 'Zeugnis.pdf', { type: 'application/pdf' })]);
    const { applications: [a] } = await (await t.vorstand.get('/hiring/applications')).json();

    expect((await t.vorstand.post(`/hiring/applications/${a.id}/appointments`, { kind: 'gespraech', date: '2027-03-02', startTime: '15:00', participantIds: [t.users.eb.id] })).status).toBe(400);
    const res = await t.vorstand.post(`/hiring/applications/${a.id}/appointments`, { kind: 'gespraech', date: '2027-03-02', startTime: '15:00', endTime: '16:00', location: 'Büro', participantIds: [t.users.anna.id] });
    expect(res.status).toBe(201);
    expect((await res.json()).status).toBe('gespraech');
    const mail = t.mailer.sent.filter((m) => m.to[0] === 'lea@example.org').at(-1)!;
    expect(mail.text).toContain('Vorstellungsgespräch am 02.03.2027, 15:00–16:00 Uhr (Büro)');
    expect(JSON.stringify(await (await t.anna.get('/notifications')).json())).toContain('Eingeladen: Vorstellungsgespräch mit Lea Lang');

    // Anna sees application, file and appointment, but can't change anything
    const d = await (await t.anna.get(`/hiring/applications/${a.id}`)).json();
    expect(d).toMatchObject({ name: 'Lea Lang', canManage: false });
    expect((await t.anna.get(`/files/${d.files[0].id}`)).status).toBe(200);
    expect((await t.anna.post(`/hiring/applications/${a.id}/status`, { status: 'absage' })).status).toBe(403);
    expect((await (await t.anna.get('/hiring/applications')).json()).applications).toHaveLength(1);
    const cal = async (c: typeof t.anna) => (await (await c.get('/calendar?from=2027-03-01&to=2027-03-07')).json()).filter((i: { ref?: { type: string } }) => i.ref?.type === 'job_application');
    expect(await cal(t.anna)).toEqual([expect.objectContaining({ title: 'Vorstellungsgespräch: Lea Lang', status: 'noch nicht bestätigt', private: true })]);
    expect(await cal(await t.as('ben@test.local'))).toEqual([]);
    // note of the invited colleague
    expect((await t.anna.post(`/subjects/${d.subjectId}/comments`, { body: 'Wirkte sehr ruhig und klar.' })).status).toBe(201);

    // the applicant confirms
    const token = tokenFrom(t, 'lea@example.org');
    const view = await (await t.pub(`/status/${token}`)).json();
    const ok = await t.pub(`/status/${token}/appointments/${view.appointments[0].id}`, { json: { response: 'bestaetigt' } });
    expect((await ok.json()).appointments[0].status).toBe('bestaetigt');
    expect(JSON.stringify(await (await t.anna.get('/notifications')).json())).toContain('Termin bestätigt: Lea Lang');

    // appointment cancelled: Anna loses access
    await t.vorstand.patch(`/hiring/appointments/${view.appointments[0].id}`, { status: 'abgesagt' });
    expect((await t.anna.get(`/hiring/applications/${a.id}`)).status).toBe(404);
    expect((await t.anna.get(`/files/${d.files[0].id}`)).status).toBe(404);
  });

  it('offer → accepted → joins the team with working days and hours', async () => {
    const t = await kita();
    await t.vorstand.post(`/hiring/postings/${t.posting.id}/status`, { status: 'offen' });
    await t.apply({ postingId: String(t.posting.id), phone: '0170 1' });
    const { applications: [a] } = await (await t.vorstand.get('/hiring/applications')).json();
    await t.vorstand.post(`/hiring/applications/${a.id}/status`, { status: 'angebot', note: 'Start im September.', mail: true });
    const mail = t.mailer.sent.filter((m) => m.to[0] === 'lea@example.org').at(-1)!;
    expect(mail.subject).toContain('Wir möchten dich einstellen');
    expect(mail.text).toContain('Start im September.');
    const token = tokenFrom(t, 'lea@example.org');
    expect((await (await t.pub(`/status/${token}/offer`, { json: { accept: true } })).json()).accepted).toBe(true);

    const res = await t.vorstand.post(`/hiring/applications/${a.id}/hire`, { startDate: FUTURE, weeklyHours: 32, weekdays: [1, 2, 3, 4], invite: true, mail: true });
    expect(res.status).toBe(200);
    const { userId, application } = await res.json();
    expect(application).toMatchObject({ status: 'eingestellt', staffUserId: userId });
    expect(await t.db.select().from(users).where(eq(users.id, userId)).get()).toMatchObject({ name: 'Lea Lang', email: 'lea@example.org' });
    expect(await t.db.select().from(workSchedules).where(eq(workSchedules.userId, userId)).all()).toEqual([{ userId, validFrom: FUTURE, weekdays: '1,2,3,4', weeklyMinutes: 1920 }]);
    expect(t.mailer.sent.some((m) => m.to[0] === 'lea@example.org' && m.subject.startsWith('Willkommen'))).toBe(true);
    expect((await t.vorstand.post(`/hiring/applications/${a.id}/hire`, { startDate: FUTURE, weeklyHours: null, weekdays: [1] })).status).toBe(409);
    expect((await t.vorstand.post(`/hiring/applications/${a.id}/status`, { status: 'absage' })).status).toBe(409);
  });

  it('onboarding: checklist from the template, tick off, add items, adapt the template', async () => {
    const t = await kita();
    await t.vorstand.post(`/hiring/postings/${t.posting.id}/status`, { status: 'offen' });
    await t.apply({ postingId: String(t.posting.id) });
    const [a] = await t.db.select().from(jobApplications).all();
    const { userId } = await (await t.vorstand.post(`/hiring/applications/${a!.id}/hire`, { startDate: FUTURE, weeklyHours: 30, weekdays: [1, 2, 3], invite: false })).json();

    const list = await (await t.vorstand.get(`/hiring/onboarding/${userId}`)).json();
    expect(list.name).toBe('Lea Lang');
    expect(list.items.length).toBeGreaterThan(5);
    const contract = list.items.find((i: { title: string }) => i.title.startsWith('Arbeitsvertrag'));
    expect(contract).toMatchObject({ dueDate: '2027-08-18', responsible: 'vorstand', doneAt: null }); // 14 days before the start
    expect(list.items[0].dueDate <= list.items.at(-1).dueDate).toBe(true);

    const done = await (await t.vorstand.patch(`/hiring/onboarding/items/${contract.id}`, { done: true, note: 'per Post' })).json();
    expect(done).toMatchObject({ note: 'per Post', doneByName: expect.any(String) });
    expect(done.doneAt).toBeTruthy();
    const added = await (await t.vorstand.post(`/hiring/onboarding/${userId}/items`, { title: 'Spind zuweisen', responsible: 'team', dueDate: FUTURE })).json();
    expect(added.items.some((i: { title: string }) => i.title === 'Spind zuweisen')).toBe(true);

    const overview = await (await t.vorstand.get('/hiring/onboarding')).json();
    expect(overview).toEqual([expect.objectContaining({ userId, name: 'Lea Lang', total: list.items.length + 1, done: 1 })]);
    expect((await t.vorstand.post(`/hiring/onboarding/${userId}`, { startDate: FUTURE })).status).toBe(409); // exists already

    // needs hiring.manage
    expect((await t.anna.get('/hiring/onboarding')).status).toBe(403);
    expect((await t.anna.patch(`/hiring/onboarding/items/${contract.id}`, { done: false })).status).toBe(403);

    // adapt the template, then start it by hand for an existing person
    expect((await (await t.vorstand.get('/hiring/onboarding/template')).json()).length).toBeGreaterThan(5);
    await t.vorstand.put('/hiring/onboarding/template', { items: [{ title: 'Schlüssel', hint: '', responsible: 'leitung', offsetDays: 0 }, { title: 'Feedback', responsible: 'leitung', offsetDays: 30 }] });
    const anna = (await t.db.select().from(users).where(eq(users.email, 'anna@test.local')).get())!;
    const started = await (await t.vorstand.post(`/hiring/onboarding/${anna.id}`, { startDate: '2027-01-04' })).json();
    expect(started.items.map((i: { title: string; dueDate: string }) => [i.title, i.dueDate])).toEqual([['Schlüssel', '2027-01-04'], ['Feedback', '2027-02-03']]);
    // Anna sees and ticks off only her own items, without notes
    await t.vorstand.post(`/hiring/onboarding/${anna.id}/items`, { title: 'Hygieneplan lesen', responsible: 'person', dueDate: '2027-01-04' });
    const mine = await (await t.anna.get('/hiring/onboarding/mine')).json();
    expect(mine.items.map((i: { title: string }) => i.title)).toEqual(['Hygieneplan lesen']);
    expect(mine.items[0]).not.toHaveProperty('note');
    expect((await t.anna.patch(`/hiring/onboarding/mine/${mine.items[0].id}`, { done: true })).status).toBe(204);
    const headItem = started.items[0];
    expect((await t.anna.patch(`/hiring/onboarding/mine/${headItem.id}`, { done: true })).status).toBe(404);
    expect((await t.vorstand.patch(`/hiring/onboarding/mine/${mine.items[0].id}`, { done: false })).status).toBe(404); // not hers
    const after = await (await t.vorstand.get(`/hiring/onboarding/${anna.id}`)).json();
    expect(after.items.find((i: { title: string }) => i.title === 'Hygieneplan lesen')).toMatchObject({ doneByName: anna.name });
    expect((await (await t.vorstand.get('/hiring/onboarding/mine')).json()).items).toEqual([]);
    expect((await t.anna.get(`/hiring/onboarding/${anna.id}`)).status).toBe(403); // the whole list needs hiring.manage
    expect((await t.vorstand.del(`/hiring/onboarding/${anna.id}`)).status).toBe(204);
    expect((await (await t.vorstand.get(`/hiring/onboarding/${anna.id}`)).json()).items).toEqual([]);
  });

  it('withdrawal, rejection without link, retention with and without the talent pool', async () => {
    const t = await kita();
    await t.apply({});
    await t.apply({ email: 'pool@example.org', name: 'Pia Pool', poolConsent: 'true' });
    await t.apply({ email: 'zurueck@example.org', name: 'Zoe Z' });
    const { applications: apps } = await (await t.vorstand.get('/hiring/applications')).json();
    const by = (n: string) => apps.find((a: { name: string }) => a.name === n);

    const token = tokenFrom(t, 'zurueck@example.org');
    expect((await (await t.pub(`/status/${token}/withdraw`, { json: {} })).json()).status).toBe('zurueckgezogen');
    expect((await t.pub(`/status/${token}/withdraw`, { json: {} })).status).toBe(409);

    await t.vorstand.post(`/hiring/applications/${by('Lea Lang').id}/status`, { status: 'absage', mail: true });
    await t.vorstand.post(`/hiring/applications/${by('Pia Pool').id}/status`, { status: 'absage' });
    const rejection = t.mailer.sent.filter((m) => m.to[0] === 'lea@example.org').at(-1)!;
    expect(rejection.text).not.toContain('token=');

    const old = '2026-01-01 10:00:00';
    await t.db.update(jobApplications).set({ updatedAt: old }).run();
    expect(await t.runJob('hiring.retention', { date: '2026-06-15' })).toBe(0);
    expect(await t.runJob('hiring.retention', { date: '2026-07-15' })).toBe(2);
    expect(await t.db.select({ name: jobApplications.name }).from(jobApplications).all()).toEqual([{ name: 'Pia Pool' }]);
    expect(await t.runJob('hiring.retention', { date: '2028-01-15' })).toBe(1);
  });

  it('area switched off: public pages are gone', async () => {
    const t = await kita();
    const before = await t.pub('/postings');
    expect(before.status).toBe(200);
    await t.vorstand.put('/settings/modules', { off: ['personal'] });
    expect((await t.pub('/postings')).status).toBe(404);
  });
});

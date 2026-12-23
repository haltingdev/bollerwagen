/** Weaknesses that were known before the repository was opened, each with the rule that now holds. */
import { describe, expect, it } from 'vitest';
import { auditLog, notifications } from './schema/index.js';
import { PW, setup } from './helpers.js';

const json = async (r: Response | Promise<Response>) => (await (await r).json()) as any;
const post = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function kita() {
  const t = await setup();
  return { ...t, vorstand: await t.as('vorstand@test.local'), anna: await t.as('anna@test.local'), ben: await t.as('ben@test.local'), eb: await t.as('eb@test.local') };
}

describe('Comments', () => {
  it('a comment cannot be rewritten once comments are closed, only deleted', async () => {
    const t = await kita();
    const text = { title: 'Sommerfest', body: 'Ideen?', audience: [] };
    const a = await json(t.vorstand.post('/announcements', { ...text, allowComments: true, publish: true }));
    const [c] = await json(t.eb.post(`/subjects/${a.subjectId}/comments`, { body: 'Hüpfburg' }));
    expect((await t.eb.patch(`/subjects/comments/${c.id}`, { body: 'Hüpfburg und Eis' })).status).toBe(200);

    expect((await t.vorstand.put(`/announcements/${a.id}`, { ...text, allowComments: false })).status).toBe(200);
    expect((await json(t.eb.get(`/subjects/${a.subjectId}/comments`))).canComment).toBe(false);
    expect((await t.eb.patch(`/subjects/comments/${c.id}`, { body: 'Etwas ganz anderes' })).status).toBe(403);
    expect((await json(t.eb.get(`/subjects/${a.subjectId}/comments`))).comments[0].body).toBe('Hüpfburg und Eis');
    expect((await t.eb.del(`/subjects/comments/${c.id}`)).status).toBe(200);
  });
});

describe('Purchases', () => {
  const kinds = async (c: Awaited<ReturnType<typeof kita>>['anna']) => (await json(c.get('/notifications'))).items.map((n: any) => n.kind);

  it('an approval holds for its estimate: a higher one has to be approved again', async () => {
    const t = await kita();
    const task = await json(t.anna.post('/tasks', { title: 'Neuer Toaster', category: 'anschaffung', purchase: { estimatedCost: 35 } }));
    await t.vorstand.post(`/tasks/${task.id}/purchase/decide`, { approval: 'freigegeben' });

    // what was paid, a link and a lower estimate change nothing
    const bought = await json(t.anna.put(`/tasks/${task.id}/purchase`, { actualCost: 32.9, estimatedCost: 30, link: 'https://example.org/toaster' }));
    expect(bought.purchase).toMatchObject({ approval: 'freigegeben', estimatedCost: 30, approvedBy: t.users.vorstand.id });

    const raised = await json(t.anna.put(`/tasks/${task.id}/purchase`, { estimatedCost: 3500 }));
    expect(raised.purchase).toMatchObject({ approval: 'offen', estimatedCost: 3500, approvedBy: null, approvedAt: null });
    expect((await kinds(t.vorstand)).filter((k: string) => k === 'purchase.requested')).toHaveLength(2);
    const log = await t.db.select().from(auditLog).all();
    expect(log.map((l) => l.action)).toContain('purchase.reopened');

    // also when the estimate is taken away, or added to an approval that had none
    await t.vorstand.post(`/tasks/${task.id}/purchase/decide`, { approval: 'freigegeben' });
    expect((await json(t.anna.put(`/tasks/${task.id}/purchase`, { estimatedCost: null }))).purchase.approval).toBe('offen');
    await t.vorstand.post(`/tasks/${task.id}/purchase/decide`, { approval: 'freigegeben' });
    expect((await json(t.anna.put(`/tasks/${task.id}/purchase`, { estimatedCost: 10 }))).purchase.approval).toBe('offen');
  });

  it('only approvers who can open the task hear of it', async () => {
    const t = await kita();
    const team = [{ kind: 'rolle', roleKey: 'mitarbeiter' }];
    const task = await json(t.anna.post('/tasks', { title: 'Geschenk für den Vorstand', category: 'anschaffung', audience: team, purchase: { estimatedCost: 20 } }));
    expect((await t.vorstand.get(`/tasks/${task.id}`)).status).toBe(404);
    expect(await kinds(t.vorstand)).not.toContain('purchase.requested');

    await t.anna.post('/tasks', { title: 'Neue Stühle', category: 'anschaffung', audience: [], purchase: { estimatedCost: 200 } });
    expect(await kinds(t.vorstand)).toContain('purchase.requested');
  });
});

describe('Folders', () => {
  it('count only the documents the reader sees', async () => {
    const t = await kita();
    const folder = await json(t.vorstand.post('/documents/folders', { name: 'Allgemein', audience: [] }));
    const add = async (title: string, audience: unknown[]) => {
      const f = await json(t.vorstand.upload(`${title}.pdf`, new TextEncoder().encode(`%PDF-1.7 ${title}`), 'application/pdf'));
      expect((await t.vorstand.post('/documents', { title, folderId: folder.id, audience, fileId: f.id })).status).toBe(201);
    };
    await add('Hausordnung', []);
    await add('Haushaltsplan', [{ kind: 'rolle', roleKey: 'vorstand' }]);

    const count = async (c: typeof t.eb) => (await json(c.get('/documents/folders'))).find((f: any) => f.id === folder.id).documentCount;
    expect(await count(t.vorstand)).toBe(2);
    expect(await count(t.eb)).toBe(1);
    const hit = (await json(t.eb.get('/search?q=allgemein'))).flatMap((g: any) => g.hits).find((h: any) => h.title === 'Allgemein');
    expect(hit.subtitle).toBe('1 Dokumente');
  });
});

describe('Deleted for good', () => {
  const application = { childFirstName: 'Ida', childLastName: 'Neumann', desiredStart: '2027-08-01', contactName: 'Nora Neumann', contactEmail: 'nora@example.org', consent: true };
  const traces = async (t: Awaited<ReturnType<typeof kita>>, ...words: string[]) => {
    const log = (await t.db.select().from(auditLog).all()).map((l) => `${l.summary} ${l.changes ?? ''}`);
    const told = (await t.db.select().from(notifications).all()).map((n) => `${n.title} ${n.body ?? ''}`);
    return [...log, ...told].filter((text) => words.some((w) => text.includes(w)));
  };
  const found = async (t: Awaited<ReturnType<typeof kita>>, q: string) =>
    (await json(t.vorstand.get(`/search?q=${encodeURIComponent(q)}`))).flatMap((g: any) => g.hits.map((h: any) => h.title));

  it('an application for a place leaves no name in the log, its search or the notifications', async () => {
    const t = await kita();
    expect((await t.app.request('/api/admissions/public/apply', post(application))).status).toBe(201);
    const [a] = await json(t.vorstand.get('/admissions'));
    await t.vorstand.post(`/admissions/${a.id}/status`, { status: 'abgesagt' });
    expect((await t.eb.post(`/subjects/${a.subjectId}/comments`, { body: 'x' })).status).toBe(404);
    expect(await traces(t, 'Neumann')).not.toEqual([]);
    expect(await found(t, 'Neumann')).not.toEqual([]);

    expect((await t.vorstand.del(`/admissions/${a.id}`)).status).toBe(204);
    expect(await traces(t, 'Neumann', 'Ida', 'nora@')).toEqual([]);
    expect(await found(t, 'Neumann')).toEqual([]);
    const log = await t.db.select().from(auditLog).all();
    expect(log.filter((l) => l.entityType === 'application').map((l) => l.summary)).toEqual(['Bewerbung [gelöscht]: eingegangen → abgesagt', 'Bewerbung gelöscht']);
  });

  it('the same when the period for keeping applications ends', async () => {
    const t = await kita();
    await t.app.request('/api/admissions/public/apply', post(application));
    const [a] = await json(t.vorstand.get('/admissions'));
    await t.vorstand.post(`/admissions/${a.id}/status`, { status: 'abgesagt' });
    expect(await t.runJob('admissions.retention', { date: '2099-01-01' })).toBe(1);
    expect(await traces(t, 'Neumann', 'Ida')).toEqual([]);
  });

  it('applicants for a job, by hand and after the period', async () => {
    const t = await kita();
    const manual = { name: 'Lea Langhans', email: 'lea@example.org', source: 'mail', informed: true };
    for (const email of ['lea@example.org', 'lea2@example.org']) expect((await t.vorstand.post('/hiring/applications', { ...manual, email })).status).toBe(201);
    const { applications } = await json(t.vorstand.get('/hiring/applications'));
    for (const a of applications) await t.vorstand.post(`/hiring/applications/${a.id}/status`, { status: 'absage' });
    expect(await traces(t, 'Langhans')).not.toEqual([]);
    expect((await t.vorstand.del(`/hiring/applications/${applications[0].id}`)).status).toBe(204);
    expect(await t.runJob('hiring.retention', { date: '2099-01-01' })).toBe(1);
    expect(await traces(t, 'Langhans', 'Lea')).toEqual([]);
  });

  it('a child and a family', async () => {
    const t = await kita();
    const kid = await json(t.vorstand.post('/families/children', { firstName: 'Mio', lastName: 'Morgenroth' }));
    await t.vorstand.patch(`/families/children/${kid.id}`, { firstName: 'Mio', lastName: 'Morgenroth', careHours: 30 });
    const family = await json(t.vorstand.post('/families/households', { name: 'Familie Morgenroth' }));
    expect((await t.vorstand.del(`/families/children/${kid.id}`)).status).toBe(204);
    expect((await t.vorstand.del(`/families/households/${family.id}`)).status).toBe(204);
    expect(await traces(t, 'Morgenroth', 'Mio')).toEqual([]);
    const log = await t.db.select().from(auditLog).all();
    expect(log.map((l) => l.summary)).toEqual(expect.arrayContaining(['Kind gelöscht', 'Familie gelöscht']));
  });
});

describe('Undoing an import', () => {
  it('is refused once something was entered for one of its children', async () => {
    const t = await kita();
    const headers = ['child.firstName', 'child.lastName'];
    expect((await t.vorstand.post('/import', { kind: 'children', headers, mapping: headers, rows: [['Mia', 'Import'], ['Tom', 'Import']] })).status).toBe(201);
    const batch = async () => (await json(t.vorstand.get('/import/batches')))[0];
    expect(await batch()).toMatchObject({ canUndo: true, undoBlocker: null });

    const mia = (await json(t.vorstand.get('/families/children'))).find((k: any) => k.firstName === 'Mia');
    expect((await t.vorstand.post(`/families/children/${mia.id}/pickup`, { name: 'Oma Import' })).status).toBe(201);
    const blocked = await batch();
    expect(blocked).toMatchObject({ canUndo: false, undoBlocker: 'Zu Kindern aus dem Import wurde seither etwas eingetragen' });
    expect((await t.vorstand.del(`/import/batches/${blocked.id}`)).status).toBe(409);
    expect(await json(t.vorstand.get('/families/children'))).toHaveLength(2);
  });
});

describe('A password without the old one', () => {
  const signInByLink = async (t: Awaited<ReturnType<typeof kita>>, email: string) => {
    await t.app.request('/api/auth/link', post({ email }));
    const token = t.mailer.sent.at(-1)!.text.match(/token=([\w-]+)/)![1]!;
    const res = await t.app.request('/api/auth/link/verify', post({ token }));
    return res.headers.get('set-cookie')!.split(';')[0]!;
  };
  const setPassword = (t: Awaited<ReturnType<typeof kita>>, cookie: string, body: unknown) =>
    t.app.request('/api/auth/password', { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('only right after signing in with a link, once, and the person is told', async () => {
    const t = await kita();
    await t.createUser({ email: 'neu@test.local', name: 'neu', roles: ['erziehungsberechtigt'] });
    const cookie = await signInByLink(t, 'neu@test.local');
    expect(await json(t.app.request('/api/auth/me', { headers: { cookie } }))).toMatchObject({ passwordWithoutCurrent: true });

    expect((await setPassword(t, cookie, { newPassword: 'kurz' })).status).toBe(400);
    expect((await setPassword(t, cookie, { newPassword: 'ein-neues-passwort' })).status).toBe(200);
    await t.app.outbox.flush();
    expect(t.mailer.sent.at(-1)).toMatchObject({ to: ['neu@test.local'], subject: 'Dein Passwort wurde festgelegt' });
    expect((await t.login('neu@test.local', 'ein-neues-passwort')).res.status).toBe(200);

    // the same session cannot do it a second time
    expect((await json(t.app.request('/api/auth/me', { headers: { cookie } }))).passwordWithoutCurrent).toBeUndefined();
    expect((await setPassword(t, cookie, { newPassword: 'noch-ein-passwort' })).status).toBe(400);
    expect((await setPassword(t, cookie, { currentPassword: 'ein-neues-passwort', newPassword: 'noch-ein-passwort' })).status).toBe(200);
  });

  it('not in a session that began with a password, and not in another session of the person', async () => {
    const t = await kita();
    const { cookie } = await t.login('eb@test.local');
    expect((await json(t.app.request('/api/auth/me', { headers: { cookie: cookie! } }))).passwordWithoutCurrent).toBeUndefined();
    expect((await setPassword(t, cookie!, { newPassword: 'ein-neues-passwort' })).status).toBe(400);
    expect((await setPassword(t, cookie!, { currentPassword: '', newPassword: 'ein-neues-passwort' })).status).toBe(400);

    // a link sign-in elsewhere does not open the door for the session that is already there
    await signInByLink(t, 'eb@test.local');
    expect((await setPassword(t, cookie!, { newPassword: 'ein-neues-passwort' })).status).toBe(400);
    expect((await t.login('eb@test.local', PW)).res.status).toBe(200);
  });
});

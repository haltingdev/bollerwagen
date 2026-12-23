/** What the security review left for later and was done before the repository was opened. */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { auditLog, files, loginTokens, sessions } from './schema/index.js';
import { PW, setup } from './helpers.js';

const json = async (r: Response | Promise<Response>) => (await (await r).json()) as any;
const PDF = new TextEncoder().encode('%PDF-1.4 test');

async function kita() {
  const t = await setup();
  return { ...t, vorstand: await t.as('vorstand@test.local'), anna: await t.as('anna@test.local'), eb: await t.as('eb@test.local') };
}

describe('Changing the password', () => {
  it('ends access keys, connections and the calendar link only when asked to', async () => {
    const t = await kita();
    const { token } = await json(t.eb.post('/integrations/tokens', { name: 'Skript', scopes: null }));
    const { url } = await json(t.eb.post('/calendar/feed'));
    const withKey = () => t.app.request('/api/v1/me', { headers: { authorization: `Bearer ${token}` } });
    const feed = () => t.app.request(new URL(url).pathname + new URL(url).search);
    expect([(await withKey()).status, (await feed()).status]).toEqual([200, 200]);

    const kept = await json(t.eb.put('/auth/password', { currentPassword: PW, newPassword: 'ein-neues-passwort' }));
    expect(kept).toEqual({ ok: true, endedOtherAccess: 0 });
    expect([(await withKey()).status, (await feed()).status]).toEqual([200, 200]);

    const ended = await json(t.eb.put('/auth/password', { currentPassword: 'ein-neues-passwort', newPassword: 'noch-ein-passwort', endOtherAccess: true }));
    expect(ended).toEqual({ ok: true, endedOtherAccess: 2 });
    expect([(await withKey()).status, (await feed()).status]).toEqual([401, 404]);
    // nobody else's
    expect(await json(t.eb.get('/integrations/tokens'))).toEqual([]);
  });
});

describe('Sessions and sign-in links', () => {
  it('are deleted once they ran out; a link a day later', async () => {
    const t = await kita();
    const hour = 3600 * 1000;
    const at = (ms: number) => new Date(Date.now() + ms);
    await t.db.insert(sessions).values([{ id: 'old', userId: t.users.anna.id, expiresAt: at(-hour) }, { id: 'open', userId: t.users.anna.id, expiresAt: at(hour) }]).run();
    await t.db.insert(loginTokens).values([{ id: 'long-ago', userId: t.users.anna.id, expiresAt: at(-25 * hour) }, { id: 'just-now', userId: t.users.anna.id, expiresAt: at(-hour) }]).run();
    expect(await t.runJob('auth.prune')).toBe(2);
    const left = (await t.db.select({ id: sessions.id }).from(sessions).all()).map((s) => s.id);
    expect(left).toContain('open');
    expect(left).not.toContain('old');
    expect((await t.db.select({ id: loginTokens.id }).from(loginTokens).all()).map((l) => l.id)).toEqual(['just-now']);
  });
});

describe('Files', () => {
  it('are asked for again each time, so a copy in the browser is of no use after signing out', async () => {
    const t = await kita();
    const f = await json(t.anna.upload('Plan.pdf', PDF, 'application/pdf'));
    const first = await t.anna.get(`/files/${f.id}`);
    expect(first.headers.get('cache-control')).toBe('private, no-cache');
    const etag = first.headers.get('etag')!;
    expect(etag).toBeTruthy();
    const { cookie } = await t.login('anna@test.local');
    const again = (headers: Record<string, string>) => t.app.request(`/api/files/${f.id}`, { headers: { 'if-none-match': etag, ...headers } });
    expect((await again({ cookie: cookie! })).status).toBe(304);
    // the permission is checked before the copy is confirmed
    expect((await again({})).status).toBe(404);
  });

  it('attached to a confidential document are stored encrypted like the document', async () => {
    const t = await kita();
    const main = await json(t.vorstand.upload('Protokoll.pdf', PDF, 'application/pdf'));
    const doc = await json(t.vorstand.post('/documents', { folderId: null, sensitive: true, title: 'Protokoll Vorstand', fileId: main.id, audience: [] }));
    const extra = await json(t.vorstand.upload('Anlage.pdf', PDF, 'application/pdf'));
    const stored = async (id: number) => (await t.db.select().from(files).where(eq(files.id, id)).get())!;
    expect((await stored(extra.id)).encrypted).toBe(false);
    expect((await t.vorstand.post(`/subjects/${doc.subjectId}/attachments`, { fileIds: [extra.id] })).status).toBe(201);
    expect((await stored(extra.id)).encrypted).toBe(true);
    const got = await t.vorstand.get(`/files/${extra.id}`);
    expect(got.headers.get('cache-control')).toBe('private, no-store');
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(PDF);

    // an open document leaves its attachments as they are
    const openFile = await json(t.vorstand.upload('Offen.pdf', PDF, 'application/pdf'));
    const open = await json(t.vorstand.post('/documents', { folderId: null, title: 'Speiseplan', fileId: openFile.id, audience: [] }));
    const plain = await json(t.vorstand.upload('Anlage2.pdf', PDF, 'application/pdf'));
    await t.vorstand.post(`/subjects/${open.subjectId}/attachments`, { fileIds: [plain.id] });
    expect((await stored(plain.id)).encrypted).toBe(false);
  });
});

describe('Settings', () => {
  it('for the settings pages go only to those who manage settings', async () => {
    const t = await kita();
    const admin = await json(t.vorstand.get('/settings'));
    const only = ['rolePermissions', 'setupChecklist', 'importMappings', 'onboardingTemplate', 'staffingRule'];
    for (const key of only) expect(admin).toHaveProperty(key);
    for (const who of [t.eb, t.anna]) {
      const s = await json(who.get('/settings'));
      for (const key of only) expect(s).not.toHaveProperty(key);
      expect(s).toMatchObject({ timeTrackingMode: admin.timeTrackingMode, modulesOff: admin.modulesOff, consentKinds: admin.consentKinds });
    }
  });
});

describe('Leave entitlement', () => {
  it('every change is in the log, and it says when somebody set their own', async () => {
    const t = await kita();
    const set = (id: number, body: unknown) => t.vorstand.put(`/vacation/entitlements/${id}/2027`, body);
    expect((await set(t.users.anna.id, { days: 30, carriedOver: 2 })).status).toBe(200);
    expect((await set(t.users.anna.id, { days: 30, carriedOver: 2 })).status).toBe(200); // nothing changed
    expect((await set(t.users.vorstand.id, { days: 35 })).status).toBe(200);
    expect((await set(t.users.vorstand.id, { days: 40 })).status).toBe(200);
    const log = await t.db.select().from(auditLog).where(eq(auditLog.action, 'vacation.entitlement_set')).all();
    expect(log.map((l) => l.summary)).toEqual([
      'Urlaubsanspruch 2027 von anna: 30 Tage, 2 Übertrag (vorher: nichts eingetragen)',
      'Urlaubsanspruch 2027 von vorstand (eigener Anspruch): 35 Tage, 0 Übertrag (vorher: nichts eingetragen)',
      'Urlaubsanspruch 2027 von vorstand (eigener Anspruch): 40 Tage, 0 Übertrag (vorher: 35 Tage, 0 Übertrag)',
    ]);
    expect(log.map((l) => [l.entityType, l.entityId])).toEqual([['user', String(t.users.anna.id)], ['user', String(t.users.vorstand.id)], ['user', String(t.users.vorstand.id)]]);
  });
});

/** What all subjects share: comments, watching, attachments and audiences, tried on a subject without an area of its own */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { auditLog, groups, notifications } from './schema/index.js';
import { staffGroups } from './schema/vacation.js';
import { PW, setup } from './helpers.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const PDF = new TextEncoder().encode('%PDF-1.7 Satzung');

async function kita() {
  const t = await setup();
  const lea = await t.createUser({ email: 'lea@test.local', name: 'lea', password: PW, roles: ['mitarbeiter', 'leitung'] });
  return { ...t, lea, vorstand: await t.as('vorstand@test.local'), anna: await t.as('anna@test.local'), ben: await t.as('ben@test.local'), eb: await t.as('eb@test.local'), leaC: await t.as('lea@test.local') };
}

const team = [{ kind: 'rolle' as const, roleKey: 'mitarbeiter' }];

describe('Comments and watching', () => {
  it('watchers hear of comments; replies have one level; people edit only their own; deleted ones leave a gap', async () => {
    const t = await kita();
    const { subjectId } = await t.subject({ title: 'Gartentag', audience: team, authorId: t.users.anna.id });

    const first = await t.anna.get(`/subjects/${subjectId}/comments`);
    expect(await first.json()).toEqual({ canComment: true, watching: true, muted: false, comments: [] });
    expect((await t.eb.get(`/subjects/${subjectId}/comments`)).status).toBe(404);
    expect((await t.ben.post(`/subjects/${subjectId}/comments`, { body: '   ' })).status).toBe(400);

    const res = await t.ben.post(`/subjects/${subjectId}/comments`, { body: 'Ich bringe Schaufeln mit' });
    expect(res.status).toBe(201);
    const [c1] = await res.json();
    expect(c1).toMatchObject({ parentId: null, authorName: 'ben', body: 'Ich bringe Schaufeln mit', mine: true, editedAt: null, deletedAt: null });
    // Anna watches as the author of the subject; Ben wrote the comment himself
    const toAnna = await t.db.select().from(notifications).where(eq(notifications.userId, t.users.anna.id)).all();
    expect(toAnna).toHaveLength(1);
    expect(toAnna[0]).toMatchObject({ category: 'kommentare', kind: 'comment.created', title: 'ben hat „Gartentag“ kommentiert', link: `/test/${subjectId}`, subjectId });
    expect(await t.db.select().from(notifications).where(eq(notifications.userId, t.users.ben.id)).all()).toHaveLength(0);

    // a reply to a reply belongs to the comment above
    const reply = (await (await t.anna.post(`/subjects/${subjectId}/comments`, { body: 'Danke!', parentId: c1.id })).json()).at(-1);
    expect(reply.parentId).toBe(c1.id);
    const nested = (await (await t.ben.post(`/subjects/${subjectId}/comments`, { body: 'Gern', parentId: reply.id })).json()).at(-1);
    expect(nested.parentId).toBe(c1.id);
    expect((await t.ben.post(`/subjects/${subjectId}/comments`, { body: 'x', parentId: 9999 })).status).toBe(400);

    expect((await t.anna.patch(`/subjects/comments/${c1.id}`, { body: 'fremd' })).status).toBe(403);
    const edited = await (await t.ben.patch(`/subjects/comments/${c1.id}`, { body: 'Ich bringe zwei Schaufeln mit' })).json();
    expect(edited[0].body).toBe('Ich bringe zwei Schaufeln mit');
    expect(edited[0].editedAt).not.toBeNull();

    // moderators may delete it, which is logged; the replies stay
    expect((await t.anna.del(`/subjects/comments/${c1.id}`)).status).toBe(403);
    const afterDelete = await (await t.leaC.del(`/subjects/comments/${c1.id}`)).json();
    expect(afterDelete).toHaveLength(3);
    expect(afterDelete[0]).toMatchObject({ body: '', mine: false });
    expect(afterDelete[0].deletedAt).not.toBeNull();
    expect((await t.leaC.del(`/subjects/comments/${c1.id}`)).status).toBe(404);
    const logged = await t.db.select().from(auditLog).where(eq(auditLog.action, 'comment.deleted')).all();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ entityType: 'comment', entityId: String(c1.id), subjectId, actorName: 'lea' });
    // deleting one's own is not logged
    await t.anna.del(`/subjects/comments/${reply.id}`);
    expect(await t.db.select().from(auditLog).where(eq(auditLog.action, 'comment.deleted')).all()).toHaveLength(1);
  });

  it('whoever stops watching hears nothing more; no comments where they are closed', async () => {
    const t = await kita();
    const { subjectId } = await t.subject({ title: 'Elternabend', audience: team });
    await t.ben.post(`/subjects/${subjectId}/comments`, { body: 'erst' });
    expect(await (await t.ben.put(`/subjects/${subjectId}/watch`, { watching: false })).json()).toEqual({ watching: false, muted: true });
    expect((await t.ben.put(`/subjects/${subjectId}/watch`, {})).status).toBe(400);
    await t.anna.post(`/subjects/${subjectId}/comments`, { body: 'zweit' });
    expect(await t.db.select().from(notifications).where(eq(notifications.userId, t.users.ben.id)).all()).toHaveLength(0);
    // watching without a comment
    expect(await (await t.leaC.put(`/subjects/${subjectId}/watch`, { watching: true })).json()).toEqual({ watching: true, muted: false });
    await t.ben.put(`/subjects/${subjectId}/watch`, { watching: true });
    await t.anna.post(`/subjects/${subjectId}/comments`, { body: 'dritt' });
    expect(await t.db.select().from(notifications).where(eq(notifications.userId, t.users.ben.id)).all()).toHaveLength(1);
    expect(await t.db.select().from(notifications).where(eq(notifications.userId, t.lea.id)).all()).toHaveLength(1);

    const closed = await t.subject({ title: 'Archiv', canComment: false });
    expect((await (await t.eb.get(`/subjects/${closed.subjectId}/comments`)).json()).canComment).toBe(false);
    expect((await t.eb.post(`/subjects/${closed.subjectId}/comments`, { body: 'hallo' })).status).toBe(403);
    expect((await (await t.eb.get(`/subjects/${closed.subjectId}/attachments`)).json()).canAdd).toBe(false);
  });

  it('an audience can be a person, the team of a group or everybody signed in', async () => {
    const t = await kita();
    const group = await (await t.vorstand.post('/groups', { name: 'Igel' })).json();
    await t.db.insert(staffGroups).values({ userId: t.users.ben.id, groupId: group.id }).run();
    const forEb = await t.subject({ title: 'Nur eb', audience: [{ kind: 'person', userId: t.users.eb.id }] });
    const forGroupTeam = await t.subject({ title: 'Igel-Team', audience: [{ kind: 'gruppe_team', groupId: group.id }] });
    const forAll = await t.subject({ title: 'Alle' });
    const status = async (c: typeof t.anna, id: number) => (await c.get(`/subjects/${id}/comments`)).status;
    expect([await status(t.eb, forEb.subjectId), await status(t.anna, forEb.subjectId)]).toEqual([200, 404]);
    expect([await status(t.ben, forGroupTeam.subjectId), await status(t.anna, forGroupTeam.subjectId)]).toEqual([200, 404]);
    expect([await status(t.eb, forAll.subjectId), await status(t.anna, forAll.subjectId)]).toEqual([200, 200]);
    expect(await t.db.select().from(groups).all()).toHaveLength(1);
  });
});

describe('Files and attachments', () => {
  it('an upload needs an allowed type and fitting content; until it is used, only its uploader gets it', async () => {
    const t = await kita();
    const res = await t.anna.upload('Foto.png', PNG, 'image/png');
    expect(res.status).toBe(201);
    const f = await res.json();
    expect(f).toMatchObject({ name: 'Foto.png', contentType: 'image/png', size: PNG.length, encrypted: false, url: `/api/files/${f.id}` });
    expect((await t.anna.upload('boese.html', '<script>', 'text/html')).status).toBe(415);
    expect((await t.anna.upload('fake.png', '<html>', 'image/png')).status).toBe(415);
    expect((await t.anna.upload('leer.pdf', '', 'application/pdf')).status).toBe(400);
    // the ending decides when the type sent says nothing
    expect((await (await t.anna.upload('Plan.pdf', PDF)).json()).contentType).toBe('application/pdf');

    const own = await t.anna.get(`/files/${f.id}?inline=1`);
    expect(own.status).toBe(200);
    expect(own.headers.get('content-type')).toBe('image/png');
    expect(own.headers.get('content-disposition')).toBe(`inline; filename="Foto.png"; filename*=UTF-8''Foto.png`);
    expect(own.headers.get('cache-control')).toBe('private, no-cache');
    expect(own.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await own.arrayBuffer())).toEqual(PNG);
    expect((await t.anna.get(`/files/${f.id}`)).headers.get('content-disposition')).toContain('attachment;');
    expect((await t.ben.get(`/files/${f.id}`)).status).toBe(404);
    expect((await t.app.request(`/api/files/${f.id}`)).status).toBe(404);
    expect((await t.anna.get('/files/9999')).status).toBe(404);
  });

  it('confidential files are stored encrypted, delivered readable and not cached', async () => {
    const t = await kita();
    const f = await (await t.vorstand.upload('Vertrag.pdf', PDF, 'application/pdf')).json();
    expect(f.encrypted).toBe(false);
    const res = await t.vorstand.upload('Gesund.pdf', PDF, 'application/pdf', '?sensitive=1');
    expect(res.status).toBe(201);
    const secret = await res.json();
    expect(secret.encrypted).toBe(true);
    const got = await t.vorstand.get(`/files/${secret.id}`);
    expect(got.headers.get('cache-control')).toBe('private, no-store');
    expect(new TextDecoder().decode(await got.arrayBuffer())).toBe('%PDF-1.7 Satzung');
  });

  it('attachments are as visible as their subject, take only own unused files, and are removed by uploader or moderators', async () => {
    const t = await kita();
    const { subjectId } = await t.subject({ title: 'Teamtag', audience: team });
    const f = await (await t.anna.upload('Plan.pdf', PDF, 'application/pdf')).json();
    const other = await (await t.ben.upload('x.pdf', PDF, 'application/pdf')).json();
    expect((await t.anna.post(`/subjects/${subjectId}/attachments`, { fileIds: [other.id] })).status).toBe(400);
    expect((await t.anna.post(`/subjects/${subjectId}/attachments`, { fileIds: [] })).status).toBe(400);
    const added = await t.anna.post(`/subjects/${subjectId}/attachments`, { fileIds: [f.id, f.id] });
    expect(added.status).toBe(201);
    const list = await added.json();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ mine: true, addedByName: 'anna', file: { id: f.id, name: 'Plan.pdf', url: `/api/files/${f.id}` } });
    // already in use
    expect((await t.anna.post(`/subjects/${subjectId}/attachments`, { fileIds: [f.id] })).status).toBe(400);

    const seen = await (await t.ben.get(`/subjects/${subjectId}/attachments`)).json();
    expect(seen).toMatchObject({ canAdd: true, attachments: [{ mine: false }] });
    expect((await t.ben.get(`/files/${f.id}`)).status).toBe(200);
    expect((await t.eb.get(`/files/${f.id}`)).status).toBe(404);
    expect((await t.eb.get(`/subjects/${subjectId}/attachments`)).status).toBe(404);
    expect((await t.eb.del(`/subjects/attachments/${list[0].id}`)).status).toBe(404);
    expect((await t.ben.del(`/subjects/attachments/${list[0].id}`)).status).toBe(403);
    expect(await (await t.leaC.del(`/subjects/attachments/${list[0].id}`)).json()).toEqual([]);
    const logged = await t.db.select().from(auditLog).where(eq(auditLog.action, 'attachment.deleted')).all();
    expect(logged[0]).toMatchObject({ entityType: 'attachment', entityId: String(list[0].id), subjectId });
  });
});

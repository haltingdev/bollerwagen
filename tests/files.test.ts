import { describe, expect, it } from 'vitest';
import { files } from './schema/index.js';
import { PW, setup, type DB } from './helpers.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const PDF = new TextEncoder().encode('%PDF-1.7 Satzung');

/** All files were uploaded more than a day ago */
const aDayLater = (db: DB) => db.update(files).set({ createdAt: '2020-01-01 00:00:00' }).run();

async function kita() {
  const t = await setup();
  await t.createUser({ email: 'lea@test.local', name: 'lea', password: PW, roles: ['mitarbeiter', 'leitung'] });
  return { ...t, vorstand: await t.as('vorstand@test.local'), anna: await t.as('anna@test.local'), ben: await t.as('ben@test.local'), eb: await t.as('eb@test.local'), lea: await t.as('lea@test.local') };
}

describe('Files', () => {
  it('an upload is refused if its type is not allowed, its content does not fit or it is empty; a new file is only for its uploader', async () => {
    const t = await kita();
    const res = await t.anna.upload('Foto.png', PNG, 'image/png');
    expect(res.status).toBe(201);
    const f = await res.json();
    expect(f).toMatchObject({ name: 'Foto.png', contentType: 'image/png', size: PNG.length, url: `/api/files/${f.id}` });
    expect(await t.db.$count(files)).toBe(1);

    expect((await t.anna.upload('boese.html', '<script>', 'text/html')).status).toBe(415);
    expect((await t.anna.upload('fake.png', '<html>', 'image/png')).status).toBe(415); // the content does not fit the type
    expect((await t.anna.upload('leer.pdf', '', 'application/pdf')).status).toBe(400);

    expect(await t.db.$count(files)).toBe(1);

    const own = await t.anna.get(`/files/${f.id}?inline=1`);
    expect(own.status).toBe(200);
    expect(own.headers.get('content-type')).toBe('image/png');
    expect(own.headers.get('content-disposition')).toContain('inline; filename="Foto.png"');
    expect((await t.ben.get(`/files/${f.id}`)).status).toBe(404);
    expect((await t.app.request(`/api/files/${f.id}`)).status).toBe(404); // not signed in
  });

  it('takes up to 25 MB and stores nothing of a larger file', async () => {
    const t = await kita();
    const upload = async (bytes: number) => {
      const content = new Uint8Array(bytes);
      content.set(PDF);
      const res = await t.anna.upload('gross.pdf', content, 'application/pdf');
      return [res.status, (await res.json()).error];
    };
    const max = 25 * 1024 * 1024;
    expect(await upload(max + 1)).toEqual([413, 'Datei zu groß (höchstens 25 MB)']);
    expect(await upload(max * 2)).toEqual([413, 'Anfrage zu groß']); // refused by the length of the request
    expect(await t.db.$count(files)).toBe(0);
    expect(await upload(max)).toEqual([201, undefined]);
    expect((await t.db.select().from(files).get())!.size).toBe(max);
  });

  it('attachments are visible to whoever sees the subject; only the uploader and moderators remove them', async () => {
    const t = await kita();
    const ev = await (await t.vorstand.post('/events', { title: 'Teamtag', startDate: '2027-03-01', audience: [{ kind: 'rolle', roleKey: 'mitarbeiter' }] })).json();
    const f = await (await t.anna.upload('Plan.pdf', PDF, 'application/pdf')).json();
    // files of others cannot be attached
    const other = await (await t.ben.upload('x.pdf', PDF, 'application/pdf')).json();
    expect((await t.anna.post(`/subjects/${ev.subjectId}/attachments`, { fileIds: [other.id] })).status).toBe(400);
    const list = await (await t.anna.post(`/subjects/${ev.subjectId}/attachments`, { fileIds: [f.id] })).json();
    expect(list[0]).toMatchObject({ mine: true, file: { name: 'Plan.pdf' } });
    // the team sees and downloads it, guardians do not
    expect((await (await t.ben.get(`/subjects/${ev.subjectId}/attachments`)).json()).attachments).toHaveLength(1);
    expect((await t.ben.get(`/files/${f.id}`)).status).toBe(200);
    expect((await t.eb.get(`/files/${f.id}`)).status).toBe(404);
    expect((await t.eb.get(`/subjects/${ev.subjectId}/attachments`)).status).toBe(404);
    expect((await t.ben.del(`/subjects/attachments/${list[0].id}`)).status).toBe(403);
    expect((await (await t.lea.del(`/subjects/attachments/${list[0].id}`)).json())).toEqual([]);
  });

  it('files nobody uses are deleted after a day, used ones stay', async () => {
    const t = await kita();
    const used = await (await t.anna.upload('a.png', PNG, 'image/png')).json();
    await (await t.anna.upload('b.png', PNG, 'image/png')).json();
    const task = await (await t.anna.post('/tasks', { title: 'Lampe' })).json();
    await t.anna.post(`/subjects/${task.subjectId}/attachments`, { fileIds: [used.id] });
    expect(await t.runJob('files.cleanup_orphans')).toBe(0); // too new
    await aDayLater(t.db);
    expect(await t.runJob('files.cleanup_orphans')).toBe(1);
    expect((await t.db.select().from(files).all()).map((f) => f.name)).toEqual(['a.png']);
    expect((await t.anna.get(`/files/${used.id}`)).status).toBe(200);
  });

  it('the logo of the kita is an image, set by the board and public', async () => {
    const t = await kita();
    const f = await (await t.vorstand.upload('logo.png', PNG, 'image/png')).json();
    expect((await t.anna.put('/kita/logo', { fileId: f.id })).status).toBe(403);
    const pdf = await (await t.vorstand.upload('x.pdf', PDF, 'application/pdf')).json();
    expect((await t.vorstand.put('/kita/logo', { fileId: pdf.id })).status).toBe(415);
    await t.vorstand.put('/kita/logo', { fileId: f.id });
    const pub = await (await t.app.request('/api/kita/public')).json();
    expect(pub.logoUrl).toBe(`/api/files/${f.id}?inline=1`);
    expect((await t.app.request(pub.logoUrl)).status).toBe(200); // not signed in
  });
});

describe('Documents', () => {
  it('folders pass on who may see them; staff upload only to folders they see', async () => {
    const t = await kita();
    const boardFolder = await (await t.vorstand.post('/documents/folders', { name: 'Vorstand intern', audience: [{ kind: 'rolle', roleKey: 'vorstand' }] })).json();
    const minutes = await (await t.vorstand.post('/documents/folders', { name: 'Protokolle', parentId: boardFolder.id, audience: [] })).json();
    const forms = await (await t.lea.post('/documents/folders', { name: 'Formulare', audience: [] })).json();
    expect((await t.anna.post('/documents/folders', { name: 'X', audience: [] })).status).toBe(403);

    const names = async (c: any) => (await (await c.get('/documents/folders')).json()).map((f: any) => f.name).sort();
    expect(await names(t.vorstand)).toEqual(['Formulare', 'Protokolle', 'Vorstand intern']);
    expect(await names(t.lea)).toEqual(['Formulare']); // the folder inside is for the board only, too
    expect(await names(t.eb)).toEqual(['Formulare']);

    const f1 = await (await t.vorstand.upload('Protokoll.pdf', PDF, 'application/pdf')).json();
    const doc = await (await t.vorstand.post('/documents', { folderId: minutes.id, title: 'Vorstandssitzung März', fileId: f1.id })).json();
    expect(doc.current).toMatchObject({ version: 1, file: { name: 'Protokoll.pdf' } });
    expect((await t.lea.get(`/documents/${doc.id}`)).status).toBe(404);
    expect((await t.lea.get(`/files/${f1.id}`)).status).toBe(404);

    const f2 = await (await t.anna.upload('Anmeldung.pdf', PDF, 'application/pdf')).json();
    expect((await t.anna.post('/documents', { folderId: minutes.id, title: 'X', fileId: f2.id })).status).toBe(403);
    expect((await t.anna.post('/documents', { folderId: forms.id, title: 'Anmeldeformular', fileId: f2.id })).status).toBe(201);
    expect((await t.eb.get(`/files/${f2.id}`)).status).toBe(200);
    // guardians do not add documents
    const f3 = await (await t.eb.upload('x.pdf', PDF, 'application/pdf')).json();
    expect((await t.eb.post('/documents', { folderId: forms.id, title: 'X', fileId: f3.id })).status).toBe(403);
    // the search covers title and file name, and only what one may see
    expect((await (await t.eb.get('/documents?q=anmeld')).json()).map((d: any) => d.title)).toEqual(['Anmeldeformular']);
    expect((await (await t.eb.get('/documents?q=protokoll')).json())).toEqual([]);
  });

  it('old versions stay available; others cannot edit; a folder with documents cannot be deleted', async () => {
    const t = await kita();
    const folder = await (await t.vorstand.post('/documents/folders', { name: 'Satzung', audience: [] })).json();
    const v1 = await (await t.anna.upload('Satzung-2025.pdf', PDF, 'application/pdf')).json();
    const doc = await (await t.anna.post('/documents', { folderId: folder.id, title: 'Satzung', fileId: v1.id })).json();
    const v2 = await (await t.anna.upload('Satzung-2026.pdf', PDF, 'application/pdf')).json();
    const updated = await (await t.anna.post(`/documents/${doc.id}/versions`, { fileId: v2.id, note: 'Beschluss MV 2026' })).json();
    expect(updated.current).toMatchObject({ version: 2, note: 'Beschluss MV 2026', file: { name: 'Satzung-2026.pdf' } });
    expect(updated.versions.map((v: any) => v.version)).toEqual([2, 1]);
    expect((await t.eb.get(`/files/${v1.id}`)).status).toBe(200);
    expect((await t.ben.patch(`/documents/${doc.id}`, { title: 'X' })).status).toBe(403);
    expect((await t.vorstand.del(`/documents/folders/${folder.id}`)).status).toBe(409);
    expect((await t.anna.del(`/documents/${doc.id}`)).status).toBe(204);
    expect((await t.vorstand.del(`/documents/folders/${folder.id}`)).status).toBe(204);
    // nobody uses the files of the deleted document any more
    await aDayLater(t.db);
    expect(await t.runJob('files.cleanup_orphans')).toBe(2);
    expect((await (await t.vorstand.get('/audit?entityType=document')).json()).map((e: any) => e.action)).toEqual(['document.deleted', 'document.version', 'document.created']);
  });
});

import { eq } from 'drizzle-orm';
import { createServer, type AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { auditLog, documents, files, users } from './schema/index.js';
import { addMonths, today } from '@bollerwagen/shared/dates';
import { PW, setup } from './helpers.js';
import { startServer } from './server.js';

/** Smallest valid PDF with one line of text */
function pdf(text: string) {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offs: number[] = [];
  objs.forEach((o, i) => {
    offs.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

/** Kita with child Mia (guardian: eb) and a second guardian who has nothing to do with her */
async function kita(server?: string) {
  const t = await setup({}, server);
  const vorstand = await t.as('vorstand@test.local');
  const mia = (await (await vorstand.post('/families/children', { firstName: 'Mia', lastName: 'Müller', startDate: '2024-01-01' })).json()).id as number;
  await vorstand.put(`/families/children/${mia}/guardians/${t.users.eb.id}`, { relation: 'Mutter' });
  await t.createUser({ email: 'fremd@test.local', name: 'fremd', password: PW, roles: ['erziehungsberechtigt'] });
  return { ...t, vorstand, mia, eb: await t.as('eb@test.local'), anna: await t.as('anna@test.local'), ben: await t.as('ben@test.local'), stranger: await t.as('fremd@test.local') };
}

type Client = Awaited<ReturnType<typeof kita>>['eb'];

/** Uploads a file as confidential and creates a document from it */
async function addDoc(c: Client, body: Record<string, unknown>, content: Uint8Array | string = pdf('Vertrag'), name = 'Vertrag.pdf') {
  const f = await (await c.upload(name, content, 'application/pdf')).json();
  return c.post('/documents', { title: 'Dokument', audience: [], fileId: f.id, ...body });
}

describe('Documents of a child', () => {
  it('the office creates, the team reads, guardians get only what is shared and their own', async () => {
    const t = await kita();
    const contract = await (await addDoc(t.vorstand, { childId: t.mia, title: 'Betreuungsvertrag 2024', typeKey: 'betreuungsvertrag' })).json();
    expect(contract).toMatchObject({ childId: t.mia, childName: 'Mia Müller', typeLabel: 'Betreuungsvertrag', sensitive: true, guardianVisible: false, folderId: null, deleteOn: null });
    expect(contract.current.file.encrypted).toBe(true);

    // the team (families.view) reads, but doesn't upload
    expect((await (await t.anna.get(`/documents?childId=${t.mia}`)).json()).map((d: any) => d.title)).toEqual(['Betreuungsvertrag 2024']);
    expect((await addDoc(t.anna, { childId: t.mia })).status).toBe(403);
    // not in the folder view
    expect((await (await t.anna.get('/documents')).json()).map((d: any) => d.id)).not.toContain(contract.id);

    // guardians see it only once it is shared, others never
    expect(await (await t.eb.get(`/documents?childId=${t.mia}`)).json()).toEqual([]);
    expect((await t.eb.patch(`/documents/${contract.id}`, { guardianVisible: true })).status).toBe(404); // not visible
    await t.vorstand.patch(`/documents/${contract.id}`, { guardianVisible: true });
    expect((await (await t.eb.get(`/documents?childId=${t.mia}`)).json()).map((d: any) => d.title)).toEqual(['Betreuungsvertrag 2024']);
    expect(await (await t.stranger.get(`/documents?childId=${t.mia}`)).json()).toEqual([]);
    expect((await t.stranger.get(`/files/${contract.current.file.id}`)).status).toBe(404);

    // guardians upload themselves (always visible to them) and change only their own
    const vaccination = await (await addDoc(t.eb, { childId: t.mia, title: 'Masernschutz', typeKey: 'gesundheitsnachweis', guardianVisible: false })).json();
    expect(vaccination).toMatchObject({ guardianVisible: true, canEdit: true });
    expect((await t.eb.patch(`/documents/${contract.id}`, { title: 'X' })).status).toBe(403);
    expect((await t.eb.del(`/documents/${vaccination.id}`)).status).toBe(204);
    expect((await addDoc(t.stranger, { childId: t.mia })).status).toBe(403);
    // the type has to fit the area; no folder, no comments
    expect((await addDoc(t.vorstand, { childId: t.mia, typeKey: 'arbeitsvertrag' })).status).toBe(400);
    expect((await t.vorstand.patch(`/documents/${contract.id}`, { folderId: null })).status).toBe(400);
    expect((await t.vorstand.post(`/subjects/${contract.subjectId}/comments`, { body: 'x' })).status).not.toBe(201);
  });

  it('confidential: encrypted in storage, decrypted on download, also when marked later', async () => {
    const t = await kita();
    const content = pdf('Geheim');
    // uploaded without ?sensitive, then attached to the child: encrypted, the plain file deleted
    const plain = await (await t.vorstand.upload('Vertrag.pdf', content, 'application/pdf')).json();
    const oldKey = (await t.db.select().from(files).where(eq(files.id, plain.id)).get())!.storageKey;
    const d = await (await t.vorstand.post('/documents', { childId: t.mia, title: 'Vertrag', audience: [], fileId: plain.id })).json();
    const row = (await t.db.select().from(files).where(eq(files.id, d.current.file.id)).get())!;
    expect(row).toMatchObject({ encrypted: true, extractedText: '' });
    expect(row.storageKey).not.toBe(oldKey);
    const res = await t.vorstand.get(`/files/${row.id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(Buffer.from(await res.arrayBuffer()).equals(Buffer.from(content))).toBe(true);

    // uploaded as confidential; new versions stay confidential
    expect((await t.app.request('/api/files?sensitive=1', { method: 'POST' })).status).toBe(401); // only when signed in
    const v2 = await (await t.vorstand.upload('V2.pdf', pdf('Neu'), 'application/pdf')).json();
    const updated = await (await t.vorstand.post(`/documents/${d.id}/versions`, { fileId: v2.id })).json();
    expect(updated.current.file.encrypted).toBe(true);

    // a document in a folder can be confidential, too
    const folderDoc = await (await addDoc(t.vorstand, { folderId: null, sensitive: true, title: 'Protokoll Vorstand' })).json();
    expect(folderDoc).toMatchObject({ sensitive: true });
    expect(folderDoc.current.file.encrypted).toBe(true);

    // without a file key only confidential documents are refused
    const { url } = await startServer({ FILE_ENCRYPTION_KEYS: 'none' });
    const without = await kita(url);
    expect((await addDoc(without.vorstand, { childId: without.mia })).status).toBe(503);
    expect((await addDoc(without.vorstand, { folderId: null })).status).toBe(201);
  });
});

describe('Only the given fields change', () => {
  it('a new title keeps folder and audience, for folders as well', async () => {
    const t = await kita();
    const folder = await (await t.vorstand.post('/documents/folders', { name: 'Vorstand', audience: [{ kind: 'rolle', roleKey: 'vorstand' }] })).json();
    const sub = await (await t.vorstand.post('/documents/folders', { name: 'Protokolle', parentId: folder.id, audience: [] })).json();
    const d = await (await addDoc(t.vorstand, { folderId: sub.id, title: 'Protokoll', audience: [{ kind: 'rolle', roleKey: 'vorstand' }] })).json();
    const renamed = await (await t.vorstand.patch(`/documents/${d.id}`, { title: 'Protokoll März' })).json();
    expect(renamed).toMatchObject({ title: 'Protokoll März', folderId: sub.id, audience: [{ kind: 'rolle', roleKey: 'vorstand' }] });
    const f = await (await t.vorstand.patch(`/documents/folders/${folder.id}`, { name: 'Vorstand intern' })).json();
    expect(f).toMatchObject({ name: 'Vorstand intern', audience: [{ kind: 'rolle', roleKey: 'vorstand' }] });
    const s2 = await (await t.vorstand.patch(`/documents/folders/${sub.id}`, { name: 'Protokolle 2026' })).json();
    expect(s2.parentId).toBe(folder.id);
  });
});

describe('Documents of a person', () => {
  it('people read their own, the board manages all, colleagues see nothing', async () => {
    const t = await kita();
    const contract = await (await addDoc(t.vorstand, { personId: t.users.anna.id, title: 'Arbeitsvertrag', typeKey: 'arbeitsvertrag' })).json();
    expect(contract).toMatchObject({ personName: 'anna', typeLabel: 'Arbeitsvertrag', sensitive: true });
    expect((await (await t.anna.get(`/documents?personId=${t.users.anna.id}`)).json()).map((d: any) => [d.title, d.canEdit])).toEqual([['Arbeitsvertrag', false]]);
    expect(await (await t.ben.get(`/documents?personId=${t.users.anna.id}`)).json()).toEqual([]);
    expect((await t.ben.get(`/files/${contract.current.file.id}`)).status).toBe(404);
    // upload your own certificates, not for others
    expect((await addDoc(t.anna, { personId: t.users.anna.id, title: 'Erste Hilfe', typeKey: 'qualifikation' })).status).toBe(201);
    expect((await addDoc(t.ben, { personId: t.users.anna.id })).status).toBe(403);
    expect((await addDoc(t.vorstand, { personId: t.users.anna.id, typeKey: 'betreuungsvertrag' })).status).toBe(400);
    expect((await addDoc(t.vorstand, { personId: t.users.anna.id, childId: t.mia })).status).toBe(400);
    // staff documents need a right of their own, which the head doesn't have by default
    const me = await (await t.vorstand.get('/auth/me')).json();
    expect(me.permissions).toContain('documents.personnel');
  });
});

describe('Document types and retention', () => {
  it('types can be edited; those in use can only be archived', async () => {
    const t = await kita();
    const types = await (await t.vorstand.get('/documents/types')).json();
    expect(types.map((x: any) => x.key)).toContain('betreuungsvertrag');
    await addDoc(t.vorstand, { childId: t.mia, typeKey: 'betreuungsvertrag' });
    const rest = types.filter((x: any) => x.key !== 'betreuungsvertrag');
    expect((await t.vorstand.put('/documents/types', { types: rest })).status).toBe(409);
    const next = [
      ...types.map((x: any) => (x.key === 'betreuungsvertrag' ? { ...x, retentionMonths: 24 } : x)),
      { label: 'Ausflugserlaubnis', scope: 'kind', retentionMonths: 6, from: 'hochladen' },
    ];
    const saved = await (await t.vorstand.put('/documents/types', { types: next })).json();
    expect(saved.find((x: any) => x.label === 'Ausflugserlaubnis')).toMatchObject({ key: 'ausflugserlaubnis', documents: 0 });
    expect(saved.find((x: any) => x.key === 'betreuungsvertrag')).toMatchObject({ retentionMonths: 24, documents: 1 });
    expect((await t.anna.put('/documents/types', { types: next })).status).toBe(403);
  });

  it('deletes after the period: from the leaving date of child or person, or from the upload', async () => {
    const t = await kita();
    const contract = await (await addDoc(t.vorstand, { childId: t.mia, title: 'Vertrag', typeKey: 'betreuungsvertrag' })).json();
    const report = await (await addDoc(t.vorstand, { childId: t.mia, title: 'Bericht', typeKey: 'entwicklungsbericht' })).json();
    const withoutType = await (await addDoc(t.vorstand, { childId: t.mia, title: 'Ohne Art' })).json();
    const employment = await (await addDoc(t.vorstand, { personId: t.users.ben.id, title: 'Arbeitsvertrag Ben', typeKey: 'arbeitsvertrag' })).json();

    // no period while the child attends and the person is active
    expect(await t.runJob('documents.retention')).toBe(0);
    // left 6 months ago: the report (3 months) is due, the contract (36 months) not yet
    await t.vorstand.patch(`/families/children/${t.mia}`, { endDate: addMonths(today(), -6) });
    const listed = await (await t.vorstand.get(`/documents?childId=${t.mia}`)).json();
    expect(listed.find((d: any) => d.id === contract.id).deleteOn).toBe(addMonths(addMonths(today(), -6), 36));
    expect(await t.runJob('documents.retention')).toBe(1);
    const left = (await (await t.vorstand.get(`/documents?childId=${t.mia}`)).json()).map((d: any) => d.id);
    expect(left).toEqual(expect.arrayContaining([contract.id, withoutType.id]));
    expect(left).not.toContain(report.id);
    expect((await t.db.select().from(auditLog).all()).some((a) => a.action === 'document.expired' && a.summary.includes('Bericht'))).toBe(true);

    // deactivating a person sets the leaving date, reactivating clears it
    await t.vorstand.patch(`/users/${t.users.ben.id}`, { active: false });
    expect((await t.db.select().from(users).where(eq(users.id, t.users.ben.id)).get())!.deactivatedAt).toBeTruthy();
    expect(await t.runJob('documents.retention', { date: addMonths(today(), 37) })).toBeGreaterThanOrEqual(2); // Mia's contract and Ben's employment contract
    expect(await t.db.select().from(documents).where(eq(documents.id, employment.id)).get()).toBeUndefined();
    await t.vorstand.patch(`/users/${t.users.ben.id}`, { active: true });
    expect((await t.db.select().from(users).where(eq(users.id, t.users.ben.id)).get())!.deactivatedAt).toBeNull();
  });
});

describe('Virus scan', () => {
  /** Small stand-in for clamd: reports EICAR, otherwise OK */
  async function fakeClamd() {
    const server = createServer((socket) => {
      let data = Buffer.alloc(0);
      socket.on('data', (d: Buffer) => {
        data = Buffer.concat([data, d]);
        if (data.subarray(-4).readUInt32BE(0) === 0 && data.length > 14) {
          socket.end(data.includes(Buffer.from('EICAR')) ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0');
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return { server, port: (server.address() as AddressInfo).port };
  }

  it('rejects malware and stores nothing if the scanner does not answer', async () => {
    const { server, port } = await fakeClamd();
    const { url } = await startServer({ CLAMAV_HOST: '127.0.0.1', CLAMAV_PORT: String(port) });
    const t = await kita(url);
    const before = (await t.db.select().from(files).all()).length;
    const bad = await t.anna.upload('virus.txt', 'X5O!P%@AP EICAR-STANDARD-ANTIVIRUS-TEST-FILE', 'text/plain');
    expect(bad.status).toBe(422);
    expect((await bad.json()).error).toMatch(/Schadsoftware/);
    expect((await t.db.select().from(files).all()).length).toBe(before);
    expect((await t.db.select().from(auditLog).all()).some((a) => a.action === 'file.infected')).toBe(true);
    expect((await t.anna.upload('ok.txt', 'Hallo', 'text/plain')).status).toBe(201);
    await new Promise<void>((r) => server.close(() => r()));
    // scanner gone: refused
    expect((await t.anna.upload('ok.txt', 'Hallo', 'text/plain')).status).toBe(503);
  });
});

describe('Full text', () => {
  it('text of PDFs is searchable, confidential content is not', async () => {
    const t = await kita();
    await addDoc(t.vorstand, { folderId: null, title: 'Hausordnung' }, pdf('Mittagsruhe ab 12 Uhr im Schlafraum'), 'Hausordnung.pdf');
    await addDoc(t.vorstand, { childId: t.mia, title: 'Arztbrief' }, pdf('Diagnose Mittelohrentzuendung'), 'Brief.pdf');
    // the server also reads new documents right after the upload: whoever is first, the text arrives
    await t.runJob('files.extract_texts');
    const find = async (c: Client, q: string) =>
      Object.fromEntries(((await (await c.get(`/search?q=${encodeURIComponent(q)}`)).json()) as { kind: string; hits: any[] }[]).map((g) => [g.kind, g.hits]));
    await expect.poll(async () => (await find(t.anna, 'mittagsruhe')).dokument?.map((h: any) => h.title), { timeout: 5_000 }).toEqual(['Hausordnung']);
    expect((await find(t.anna, 'schlafraum')).dokument).toHaveLength(1);
    // the content of the confidential letter can't be found, its title can (with a link to the child)
    expect((await find(t.vorstand, 'mittelohr')).dokument).toBeUndefined();
    const letter = (await find(t.anna, 'arztbrief')).dokument;
    expect(letter).toEqual([expect.objectContaining({ title: 'Arztbrief', subtitle: 'Dokument · Mia Müller', link: expect.stringMatching(new RegExp(`^/kinder/${t.mia}\\?dokument=`)) })]);
    expect((await find(t.stranger, 'arztbrief')).dokument).toBeUndefined();
    expect((await find(t.eb, 'arztbrief')).dokument).toBeUndefined(); // not shared
  });
});

describe('Documents of a child between guardians', () => {
  it('uploads of the other guardian are visible only if both share; the team always sees them', async () => {
    const t = await kita();
    const second = await t.createUser({ email: 'zweite@test.local', name: 'zweite', password: PW, roles: ['erziehungsberechtigt'] });
    await t.vorstand.put(`/families/children/${t.mia}/guardians/${second.id}`, {});
    const z = await t.as('zweite@test.local');
    await addDoc(z, { childId: t.mia, title: 'Attest', typeKey: 'gesundheitsnachweis' });
    expect(await (await t.eb.get(`/documents?childId=${t.mia}`)).json()).toEqual([]);
    expect((await (await t.anna.get(`/documents?childId=${t.mia}`)).json()).map((d: any) => d.title)).toEqual(['Attest']);
    await t.eb.put('/my/sharing', { shares: true });
    await z.put('/my/sharing', { shares: true });
    expect((await (await t.eb.get(`/documents?childId=${t.mia}`)).json()).map((d: any) => d.title)).toEqual(['Attest']);
  });
});


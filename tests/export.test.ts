import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { appSettings, auditLog, files } from './schema/index.js';
import { setup } from './helpers.js';

/** The tables of the export, as the server knows them */
const CATALOG = JSON.parse(readFileSync(resolve(import.meta.dirname, '../server/src/export_catalog.json'), 'utf8')) as { areas: { folder: string; tables: { name: string }[] }[] };

/** Rows of a CSV file with semicolons, without line breaks in its values */
const parseCsv = (csv: string) =>
  csv.trimEnd().split('\r\n').map((line) => [...line.matchAll(/(?:^|;)(?:"((?:[^"]|"")*)"|([^;]*))/g)].map((m) => m[1]?.replaceAll('""', '"') ?? m[2] ?? ''));

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const PDF = new TextEncoder().encode('%PDF-1.7 Betreuungsvertrag Mia');

/** Reads a ZIP including ZIP64 (end of directory and references), checks CRC and sizes */
function unzipAll(buf: Buffer) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--)
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  expect(eocd).toBeGreaterThanOrEqual(0);
  let count = buf.readUInt16LE(eocd + 10);
  let cd = buf.readUInt32LE(eocd + 16);
  const zip64 = count === 0xffff || cd === 0xffffffff;
  if (zip64) {
    const loc = eocd - 20;
    expect(buf.readUInt32LE(loc)).toBe(0x07064b50);
    const rec = Number(buf.readBigUInt64LE(loc + 8));
    expect(buf.readUInt32LE(rec)).toBe(0x06064b50);
    count = Number(buf.readBigUInt64LE(rec + 32));
    cd = Number(buf.readBigUInt64LE(rec + 48));
  }
  const out = new Map<string, Buffer>();
  let p = cd;
  for (let n = 0; n < count; n++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    expect(buf.readUInt16LE(p + 8) & 0x0800).toBe(0x0800); // UTF-8
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    let local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    if (local === 0xffffffff) {
      const extra = buf.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
      expect(extra.readUInt16LE(0)).toBe(1);
      local = Number(extra.readBigUInt64LE(4));
    }
    p += 46 + nameLen + extraLen + buf.readUInt16LE(p + 32);
    expect(buf.readUInt32LE(local)).toBe(0x04034b50);
    expect(buf.readUInt32LE(local + 14)).toBe(crc);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    expect(data.length).toBe(size);
    out.set(name, data);
  }
  return out;
}

const text = (z: Map<string, Buffer>, name: string) => {
  const b = z.get(name);
  if (!b) throw new Error(`missing in the ZIP: ${name} (present: ${[...z.keys()].join(', ')})`);
  return b.toString('utf8');
};

/** Kita with every kind of file: document in a folder, confidential contract of a child, attachment, wiki image, logo */
async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  const sonnen = await (await vorstand.post('/groups', { name: 'Sonnen' })).json();
  const mia = await (await vorstand.post('/families/children', { firstName: 'Mia', lastName: 'Müller', groupId: sonnen.id, startDate: '2024-01-01' })).json();
  await vorstand.put(`/families/children/${mia.id}/guardians/${t.users.eb.id}`, { relation: 'Mutter' });
  // health data: first the consent of the guardian, then the allergies
  const eb = await t.as('eb@test.local');
  await eb.post(`/my/children/${mia.id}/health-consent`, { granted: true });
  await eb.patch(`/my/children/${mia.id}/care-info`, { allergies: 'Erdnüsse', careNotes: 'Mittagsschlaf' });

  const up = async (name: string, data: Uint8Array, type: string, sensitive = false) => {
    const form = new FormData();
    form.append('file', new File([data as Uint8Array<ArrayBuffer>], name, { type }));
    const { cookie } = await t.login('vorstand@test.local');
    return (await (await t.app.request(`/api/files${sensitive ? '?sensitive=1' : ''}`, { method: 'POST', headers: { cookie: cookie! }, body: form })).json()) as { id: number };
  };
  const parentFolder = await (await vorstand.post('/documents/folders', { name: 'Satzung & Protokolle', audience: [] })).json();
  const subfolder = await (await vorstand.post('/documents/folders', { name: '2026', parentId: parentFolder.id, audience: [] })).json();
  const v1 = await up('satzung-alt.pdf', new TextEncoder().encode('%PDF-1.7 alt'), 'application/pdf');
  const doc = await (await vorstand.post('/documents', { folderId: subfolder.id, title: 'Satzung', fileId: v1.id })).json();
  const v2 = await up('satzung-neu.pdf', new TextEncoder().encode('%PDF-1.7 neu'), 'application/pdf');
  expect((await vorstand.post(`/documents/${doc.id}/versions`, { fileId: v2.id })).status).toBe(201);
  const contract = await up('Vertrag.pdf', PDF, 'application/pdf', true);
  expect((await vorstand.post('/documents', { childId: mia.id, title: 'Betreuungsvertrag', typeKey: 'betreuungsvertrag', fileId: contract.id, audience: [] })).status).toBe(201);
  const task = await (await vorstand.post('/tasks', { title: 'Lampe tauschen' })).json();
  const photo = await up('Lampe.png', PNG, 'image/png');
  await vorstand.post(`/subjects/${task.subjectId}/attachments`, { fileIds: [photo.id] });
  const page = await (await vorstand.post('/wiki', { title: 'Garten', body: 'Start' })).json();
  const sub = await (await vorstand.post('/wiki', { title: 'Beete', parentId: page.id, body: 'x' })).json();
  const image = await up('beet.png', PNG, 'image/png');
  expect((await vorstand.post(`/wiki/${sub.id}/images`, { fileId: image.id })).status).toBe(201);
  expect((await vorstand.put(`/wiki/${sub.id}`, { title: 'Beete', body: `![beet](/api/files/${image.id}?inline=1)`, baseVersion: 1 })).status).toBe(200);
  const logo = await up('logo.png', PNG, 'image/png');
  await vorstand.put('/kita/logo', { fileId: logo.id });
  return { ...t, vorstand, mia };
}

const download = async (c: { get: (p: string) => Promise<Response> }, q = '') => {
  const res = await c.get(`/export/download${q}`);
  expect(res.status).toBe(200);
  return { res, zip: unzipAll(Buffer.from(await res.arrayBuffer())) };
};

describe('Data export', () => {
  it('contains all areas as CSV and JSON, files decrypted under readable names, no secrets', async () => {
    const t = await kita();
    // an area switched off: its data is exported all the same
    await t.db.insert(appSettings).values({ key: 'modulesOff', value: JSON.stringify(['wiki']) }).run();
    const { res, zip } = await download(t.vorstand);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toMatch(/bollerwagen-export-kita-\d{4}-\d\d-\d\d\.zip/);
    expect(res.headers.get('cache-control')).toContain('no-store');

    // every exported table as CSV and JSON, without secrets
    expect(CATALOG.areas.length).toBeGreaterThan(5);
    for (const { folder, tables } of CATALOG.areas)
      for (const { name } of tables) {
        expect(zip.has(`daten/${folder}/${name}.csv`), name).toBe(true);
        expect(zip.has(`daten/${folder}/${name}.json`), name).toBe(true);
      }
    expect([...zip.keys()].some((n) => /sessions|login_tokens|push_keys|mail_outbox/.test(n))).toBe(false);
    const usersCsv = text(zip, 'daten/kern/users.csv');
    expect(usersCsv.startsWith('﻿')).toBe(true);
    expect(usersCsv).not.toMatch(/password|\$scrypt|\$argon/i);
    expect(text(zip, 'daten/kern/files.json')).not.toMatch(/storageKey|sseKeyId/);

    // children with health data, readable in Excel (semicolon, BOM)
    const kids = parseCsv(text(zip, 'daten/kinder-und-familien/children.csv').slice(1));
    expect(kids[0]).toContain('allergies');
    expect(kids[1]).toContain('Erdnüsse');
    const ov = parseCsv(text(zip, 'uebersichten/kinder.csv').slice(1));
    expect(ov[1]).toEqual(expect.arrayContaining(['Müller', 'Mia', 'Sonnen', 'Erdnüsse', 'eb (eb@test.local, Mutter)']));
    expect(JSON.parse(text(zip, 'daten/kinder-und-familien/children.json'))[0]).toMatchObject({ firstName: 'Mia', allergies: 'Erdnüsse', integrationStatus: false });

    // files: folder path, versions, confidential ones decrypted, attachments per entry, wiki with relative image, logo
    expect(text(zip, 'dokumente/Satzung & Protokolle/2026/Satzung.pdf')).toBe('%PDF-1.7 neu');
    expect(text(zip, 'dokumente/Satzung & Protokolle/2026/Satzung (Fassung 1).pdf')).toBe('%PDF-1.7 alt');
    expect(text(zip, 'dokumente-zu-kindern/Müller, Mia/Betreuungsvertrag.pdf')).toBe('%PDF-1.7 Betreuungsvertrag Mia');
    expect((await t.db.select().from(files).all()).find((f) => f.name === 'Vertrag.pdf')!.encrypted).toBe(true);
    expect([...zip.keys()].find((n) => n.startsWith('anhaenge/aufgaben/Lampe tauschen (#'))).toMatch(/\/Lampe\.png$/);
    expect(zip.get('logo.png')).toEqual(Buffer.from(PNG));
    expect(text(zip, 'wiki/Garten.md')).toContain('# Garten');
    const bedsPage = text(zip, 'wiki/Garten/Beete.md');
    const img = /\]\(([^)]+)\)/.exec(bedsPage)![1]!;
    expect(img).toMatch(/^\.\.\/_bilder\/\d+%20beet\.png$/);
    expect(zip.has(`wiki/${decodeURI(img).replace('../', '')}`)).toBe(true);

    // manifest and readme
    const idx = parseCsv(text(zip, 'dateien.csv').slice(1));
    expect(idx.length - 1).toBe(6);
    expect(idx.slice(1).every((r) => r[7] === 'ok')).toBe(true);
    const readme = text(zip, 'LIESMICH.txt');
    expect(readme).toContain('kein Backup');
    expect(readme).toContain('Gesundheitsdaten');
    expect(readme).toMatch(/Wiki \(Bereich ausgeschaltet – Daten trotzdem enthalten\)/);
    expect(readme).toContain('sessions:');
    expect(text(zip, 'index.html')).toContain('<a href="daten/kinder-und-familien/children.csv">');
    const manifest = JSON.parse(text(zip, 'export.json'));
    expect(manifest).toMatchObject({ kind: 'bollerwagen-data-export', withFiles: true, files: { count: 6, errors: 0 } });
    expect(manifest.tables.find((x: { name: string }) => x.name === 'users').omittedColumns).toEqual(['password_hash']);
    expect(zip.has('FEHLER.txt')).toBe(false);

    // audit log
    const log = (await t.db.select().from(auditLog).all()).filter((e) => e.action === 'data.exported');
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ actorName: 'vorstand', summary: expect.stringContaining('alle Daten und Dateien') });
  });

  it('data only: no files; an unreadable file is listed in FEHLER.txt and does not stop the export', async () => {
    const t = await kita();
    const { zip } = await download(t.vorstand, '?files=0');
    expect([...zip.keys()].some((n) => n.startsWith('dokumente') || n.startsWith('anhaenge') || n === 'logo.png' || n === 'dateien.csv')).toBe(false);
    expect(zip.has('daten/kern/files.csv')).toBe(true);
    expect(zip.has('wiki/Garten/Beete.md')).toBe(true);

    // an object is missing in storage
    await t.db.update(files).set({ storageKey: 'gibt/es/nicht' }).where(eq(files.name, 'logo.png')).run();
    const full = await download(t.vorstand);
    expect(text(full.zip, 'FEHLER.txt')).toContain('logo.png: nicht lesbar');
    expect(full.zip.has('dokumente/Satzung & Protokolle/2026/Satzung.pdf')).toBe(true);
  });

  it('overview for the page: areas with counts, files with size, last exports', async () => {
    const t = await kita();
    await download(t.vorstand, '?files=0');
    const s = await (await t.vorstand.get('/export')).json();
    expect(s.areas.find((a: { key: string }) => a.key === 'kinder-und-familien')).toMatchObject({ off: false, rows: expect.any(Number) });
    expect(s.files).toMatchObject({ count: 6, distinct: 6 });
    expect(s.files.bytes).toBeGreaterThan(0);
    expect(s.recent[0]).toMatchObject({ by: 'vorstand', summary: expect.stringContaining('nur Daten') });
  });

  it('only with data.export (board, fixed), not with an access key', async () => {
    const t = await kita();
    for (const who of ['anna@test.local', 'eb@test.local']) {
      const c = await t.as(who);
      expect((await c.get('/export')).status).toBe(403);
      expect((await c.get('/export/download')).status).toBe(403);
    }
    expect((await t.app.request('/api/export/download')).status).toBe(401);
    // the board keeps the right even if the matrix takes it away
    const m = (await (await t.vorstand.get('/settings/permissions')).json()).matrix as Record<string, string[]>;
    await t.vorstand.put('/settings/permissions', { matrix: { ...m, vorstand: m.vorstand!.filter((p) => p !== 'data.export') } });
    expect((await t.vorstand.get('/export')).status).toBe(200);
    // access keys can't export
    const token = (await (await t.vorstand.post('/integrations/tokens', { name: 'x', scopes: null })).json()).token as string;
    expect((await t.app.request('/api/export/download', { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
    expect((await t.vorstand.post('/integrations/kita-keys', { name: 'k', scopes: ['data.export'] })).status).toBe(400);
  });
});


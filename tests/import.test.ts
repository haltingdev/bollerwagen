import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

/** Minimal .xlsx: ZIP with workbook, shared strings and one sheet */
function xlsx(rows: (string | number)[][]): Uint8Array {
  const shared: string[] = [];
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const cells = rows
    .map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
      const ref = `${String.fromCharCode(65 + ci)}${ri + 1}`;
      if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
      shared.push(v);
      return `<c r="${ref}" t="s"><v>${shared.length - 1}</v></c>`;
    }).join('')}</row>`)
    .join('');
  const files: Record<string, string> = {
    'xl/workbook.xml': '<workbook xmlns:r="r"><sheets><sheet name="Kinder" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': `<sst>${shared.map((s) => `<si><t>${esc(s)}</t></si>`).join('')}</sst>`,
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${cells}</sheetData></worksheet>`,
  };
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(content));
    const n = Buffer.from(name);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(8, 8);
    h.writeUInt32LE(data.length, 18);
    h.writeUInt16LE(n.length, 26);
    local.push(h, n, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...local, cd, end]));
}

/** Windows-1252, as German Excel writes it */
const cp1252 = (s: string) => new Uint8Array([...s].map((ch) => ({ ä: 0xe4, ö: 0xf6, ü: 0xfc, ß: 0xdf, Ä: 0xc4, Ö: 0xd6, Ü: 0xdc })[ch] ?? ch.charCodeAt(0)));

const CHILD_LIST = [
  'Name;Vorname;Geburtsdatum;Gruppe;Allergien;Mutter Name;Mutter E-Mail;Vater Name;Vater E-Mail',
  'Müller;Jonas;03.05.2021;Käfer;Nüsse;Anna Müller;anna@mueller.example;Peter Müller;peter@mueller.example',
  'Müller;Lea;17.11.2023;Raupen;;Anna Müller;anna@mueller.example;;',
  'Schmidt;Ben;31.02.2022;Käfer;;;;;',
  'Yilmaz;Elif;1.2.22;Käfer;;Ayse Yilmaz;eb@test.local;;',
  'Müller;Jonas;03.05.2021;Käfer;;;;;',
  ';;;;;;;;',
].join('\r\n');

describe('Import', () => {
  const upload = async (t: Awaited<ReturnType<typeof setup>>, cookie: string, bytes: Uint8Array, name: string, kind = 'children') => {
    const form = new FormData();
    form.append('kind', kind);
    form.append('file', new File([bytes as Uint8Array<ArrayBuffer>], name));
    return t.app.request('/api/import/parse', { method: 'POST', headers: { cookie }, body: form });
  };

  it('list of children: suggestion, preview checked per row, import, families, undo', async () => {
    const t = await setup();
    const { cookie } = await t.login('vorstand@test.local');
    const board = await t.as('vorstand@test.local');
    expect((await (await t.as('anna@test.local')).get('/import/fields')).status).toBe(403);
    // the head may import
    expect((await (await t.as('eb@test.local')).get('/import/fields')).status).toBe(403);

    const parsed = (await (await upload(t, cookie!, cp1252(CHILD_LIST), 'kinder.csv')).json()) as { headers: string[]; rows: string[][]; mapping: (string | null)[] };
    expect(parsed.rows).toHaveLength(5);
    // "Name" next to "Vorname" is the last name; allergies have no target
    expect(parsed.mapping).toEqual(['child.lastName', 'child.firstName', 'child.birthDate', 'child.group', null, 'g1.name', 'g1.email', 'g2.name', 'g2.email']);

    const input = { kind: 'children', headers: parsed.headers, rows: parsed.rows, mapping: parsed.mapping, createGroups: true, fileName: 'kinder.csv' };
    const preview = (await (await board.post('/import/preview', input)).json()) as {
      rows: Array<{ line: number; status: string; notes: string[] }>;
      counts: Record<string, number>;
      newGroups: string[];
      ignored: string[];
    };
    expect(preview.rows.map((r) => r.status)).toEqual(['new', 'new', 'error', 'new', 'existing']);
    expect(preview.rows[2]!.notes[0]).toContain('31.02.2022');
    expect(preview.rows[3]!.notes).toContain('Ayse Yilmaz: bestehende Person verknüpft');
    expect(preview.counts).toMatchObject({ children: 3, guardiansNew: 2, guardiansLinked: 1, groups: 2, families: 2, errors: 1, skipped: 1 });
    expect(preview.newGroups).toEqual(['Käfer', 'Raupen']);
    expect(preview.ignored).toEqual(['Allergien']);
    // a dry run changes nothing
    expect(await (await board.get('/groups')).json()).toEqual([]);

    const done = await board.post('/import', input);
    expect(done.status).toBe(201);
    const children = (await (await board.get('/families/children')).json()) as Array<{ firstName: string; lastName: string }>;
    expect(children.map((c) => c.firstName).sort()).toEqual(['Elif', 'Jonas', 'Lea']);
    const families = (await (await board.get('/families/households')).json()) as Array<{ name: string; children: unknown[]; members: unknown[] }>;
    const mueller = families.find((f) => f.name === 'Familie Müller')!;
    expect(mueller.children).toHaveLength(2);
    expect(mueller.members).toHaveLength(2);
    // no invitations sent
    expect(t.mailer.sent.filter((m) => m.to.includes('anna@mueller.example'))).toHaveLength(0);
    // the mapping is remembered
    expect(((await (await upload(t, cookie!, cp1252(CHILD_LIST), 'kinder2.csv')).json()) as { mapping: unknown[] }).mapping).toEqual(parsed.mapping);

    // undo the batch
    const batches = (await (await board.get('/import/batches')).json()) as Array<{ id: number; canUndo: boolean; counts: { children: number } }>;
    expect(batches[0]).toMatchObject({ canUndo: true, counts: { children: 3 } });
    expect((await board.del(`/import/batches/${batches[0]!.id}`)).status).toBe(204);
    expect(await (await board.get('/families/children')).json()).toEqual([]);
    expect(await (await board.get('/groups')).json()).toEqual([]);
    const users = (await (await board.get('/users')).json()) as Array<{ email: string; roles: string[] }>;
    expect(users.find((u) => u.email === 'anna@mueller.example')).toBeUndefined();
    // the person who existed before stays, with their roles
    expect(users.find((u) => u.email === 'eb@test.local')!.roles).toEqual(['erziehungsberechtigt']);
    expect((await board.del(`/import/batches/${batches[0]!.id}`)).status).toBe(409);
  });

  it("an import can't be undone after an invitation", async () => {
    const t = await setup();
    const board = await t.as('vorstand@test.local');
    const r = await board.post('/import', {
      kind: 'team',
      headers: ['Vorname', 'Nachname', 'E-Mail', 'Rolle', 'Stammgruppe'],
      rows: [
        ['Jana', 'Muster', 'jana@team.example', 'Erzieherin', 'Raupen'],
        ['Kai', 'Leit', 'kai@team.example', 'Kita-Leitung', ''],
        ['Ole', 'Ohne', '', 'Mitarbeiter', ''],
        ['Anna', 'Da', 'anna@test.local', 'Mitarbeiter', ''],
      ],
      mapping: ['person.firstName', 'person.lastName', 'person.email', 'person.role', 'person.group'],
      createGroups: true,
    });
    const body = (await r.json()) as { rows: Array<{ status: string; notes: string[] }>; counts: { team: number; errors: number } };
    expect(body.rows.map((x) => x.status)).toEqual(['new', 'new', 'error', 'existing']);
    expect(body.counts).toMatchObject({ team: 3, errors: 1 });
    const users = (await (await board.get('/users')).json()) as Array<{ id: number; email: string; roles: string[]; hasLogin: boolean }>;
    expect(users.find((u) => u.email === 'kai@team.example')).toMatchObject({ roles: ['leitung'], hasLogin: false });
    const jana = users.find((u) => u.email === 'jana@team.example')!;
    await board.post(`/users/${jana.id}/invite`);
    const [batch] = (await (await board.get('/import/batches')).json()) as Array<{ id: number; canUndo: boolean; undoBlocker: string }>;
    expect(batch).toMatchObject({ canUndo: false, undoBlocker: 'Personen aus dem Import wurden schon eingeladen' });
    expect((await board.del(`/import/batches/${batch!.id}`)).status).toBe(409);
  });

  it('association members from Excel; unknown groups are an error unless they are to be created', async () => {
    const t = await setup();
    const { cookie } = await t.login('vorstand@test.local');
    const board = await t.as('vorstand@test.local');
    const p = (await (await upload(t, cookie!, xlsx([['Name', 'E-Mail', 'PLZ', 'Ort', 'Mitglied seit'], ['Alex Beispiel', 'alex@verein.example', '10115', 'Berlin', 44593]]), 'mitglieder.xlsx', 'members')).json()) as { headers: string[]; rows: string[][]; mapping: (string | null)[] };
    expect(p.mapping).toEqual(['person.name', 'person.email', 'person.postalCode', 'person.city', 'member.joinedAt']);
    expect((await board.post('/import', { kind: 'members', ...p, createGroups: true })).status).toBe(201);
    const members = (await (await board.get('/members')).json()) as Array<{ email: string; membership: { joinedAt: string } | null }>;
    expect(members.find((m) => m.email === 'alex@verein.example')).toMatchObject({ membership: { joinedAt: '2022-02-01' } });

    const strict = (await (
      await board.post('/import/preview', { kind: 'children', headers: ['Vorname', 'Nachname', 'Gruppe'], rows: [['Mia', 'X', 'Unbekannt']], mapping: ['child.firstName', 'child.lastName', 'child.group'], createGroups: false })
    ).json()) as { rows: Array<{ status: string; notes: string[] }> };
    expect(strict.rows[0]).toEqual({ line: 2, status: 'error', label: 'Mia X', notes: ['Gruppe „Unbekannt“ gibt es nicht'] });
    // no preview without columns for the name
    expect((await board.post('/import/preview', { kind: 'children', headers: ['Gruppe'], rows: [['A']], mapping: ['child.group'], createGroups: true })).status).toBe(400);
  });

  it('templates as CSV', async () => {
    const t = await setup();
    const board = await t.as('vorstand@test.local');
    const res = await board.get('/import/templates/children.csv');
    expect(res.headers.get('content-disposition')).toContain('vorlage-kinderliste.csv');
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(bytes)).toContain('Vorname;Nachname;Geburtsdatum');
  });
});

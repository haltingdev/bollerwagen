/** Bugs once found in import and export, and requests that compete. */
import { today } from '@bollerwagen/shared/dates';
import { describe, expect, it } from 'vitest';
import { setup } from './helpers.js';
import { unzip, xlsx, zip } from './zip.js';

const json = async (r: Response | Promise<Response>) => (await (await r).json()) as any;
const CHILD = ['child.firstName', 'child.lastName', 'child.group', 'g1.name', 'g1.email', 'g2.name', 'g2.email'];

async function kita() {
  const t = await setup();
  const board = await t.as('vorstand@test.local');
  const { cookie } = await t.login('vorstand@test.local');
  const parse = async (data: Uint8Array | string, name = 'liste.xlsx') => {
    const form = new FormData();
    form.append('kind', 'children');
    form.append('file', new File([data as Uint8Array<ArrayBuffer>], name));
    return t.app.request('/api/import/parse', { method: 'POST', headers: { cookie: cookie! }, body: form });
  };
  const children = (...rows: string[][]) => ({ kind: 'children', headers: CHILD, mapping: CHILD, rows });
  const team = (...rows: string[][]) => ({ kind: 'team', headers: ['a', 'b', 'c'], mapping: ['person.name', 'person.email', 'person.group'], rows });
  const undo = async () => (await board.del(`/import/batches/${(await json(board.get('/import/batches')))[0].id}`)).status;
  const rows = async (name: string) => {
    const r = await t.app.request('/api/export/download?files=0', { headers: { cookie: cookie! } });
    return JSON.parse(unzip(Buffer.from(await r.arrayBuffer())).get(name)!.toString('utf8')) as unknown[];
  };
  return { ...t, board, cookie: cookie!, parse, children, team, undo, rows };
}

describe('Reading files', () => {
  it('blank lines do not hide that rows are missing', async () => {
    const t = await kita();
    const lines = Array.from({ length: 2005 }, (_, i) => `Kind${i};X`);
    const r = await json(t.parse(`Vorname;Nachname\n${'\n'.repeat(500)}${lines.join('\n')}`, 'a.csv'));
    expect([r.rows.length, r.truncated, r.rows[1999][0]]).toEqual([2000, true, 'Kind1999']);
    const cell = (v: string) => `<c t="inlineStr"><is><t>${v}</t></is></c>`;
    const sheet = lines.map((l, i) => `<row r="${i + 502}">${cell(l.split(';')[0]!)}${cell('X')}</row>`).join('');
    const x = await json(t.parse(xlsx(`<row r="1">${cell('Vorname')}${cell('Nachname')}</row>${sheet}`)));
    expect([x.rows.length, x.truncated, x.rows[1999][0]]).toEqual([2000, true, 'Kind1999']);
  });

  it('empty shared texts keep their number', async () => {
    const t = await kita();
    const r = await json(t.parse(xlsx('<row r="1"><c r="A1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c></row>', { shared: '<si/><si><t>Vorname</t></si><si><t>Mia</t></si>' })));
    expect(r).toMatchObject({ headers: ['Vorname'], rows: [['Mia']] });
  });

  it('refuses dates counted from 1904, zip bombs and damaged files', async () => {
    const t = await kita();
    const row = '<row r="1"><c r="A1"><v>1</v></c></row><row r="2"><c r="A2"><v>2</v></c></row>';
    const error = async (data: Uint8Array) => {
      const r = await t.parse(data);
      expect(r.status).toBe(400);
      return (await json(r)).error as string;
    };
    expect(await error(xlsx(row, { workbook: '<workbookPr date1904="1"/>' }))).toContain('1904');
    expect((await t.parse(xlsx(row, { workbook: '<workbookPr date1904="0"/>' }))).status).toBe(200);
    // each part stays below the limit, together they do not
    const big = ' '.repeat(33 * 1024 * 1024);
    expect(await error(xlsx(row + big, { shared: big }))).toContain('entpackt zu groß');
    // sheets that are not read do not count
    const many = Object.fromEntries(Array.from({ length: 2 }, (_, i) => [`xl/worksheets/sheet${i + 2}.xml`, big]));
    expect((await t.parse(zip({ 'xl/worksheets/sheet1.xml': `<worksheet>${row}</worksheet>`, ...many }))).status).toBe(200);
    expect(await error(new Uint8Array([...xlsx(row).slice(0, 80)]))).toContain('Die Datei lässt sich nicht lesen');
  }, 20_000);
});

describe('Import', () => {
  it('archived groups and long names of groups', async () => {
    const t = await kita();
    const g = await json(t.board.post('/groups', { name: 'Käfer' }));
    await t.board.post(`/groups/${g.id}/archive`, { archived: true });
    const input = t.children(['Mia', 'A', 'käfer', '', '', '', '']);
    for (const path of ['/import/preview', '/import']) {
      const r = await json(t.board.post(path, input));
      expect(r.rows[0]).toMatchObject({ status: 'error', notes: ['Gruppe „käfer“ ist archiviert'] });
    }
    const long = 'Die sehr lange Bezeichnung einer Gruppe, die keiner lesen will';
    for (const name of ['Tom', 'Ida']) expect((await t.board.post('/import', t.children([name, 'A', long, '', '', '', '']))).status).toBe(201);
    expect((await json(t.board.get('/groups'))).map((x: any) => x.name)).toEqual([long.slice(0, 50).trim()]);
  });

  it('service accounts do not become guardians', async () => {
    const t = await kita();
    const robot = await t.createUser({ email: 'robot@test.local', name: 'Robot', roles: [] });
    await t.db.run(`UPDATE users SET is_service = 1 WHERE id = ${robot.id}`);
    const r = await json(t.board.post('/import', t.children(['Mia', 'A', '', 'Robot', 'robot@test.local', '', ''])));
    expect(r.rows[0]).toMatchObject({ status: 'partial', notes: ['Robot: Die E-Mail gehört zu einem Dienstkonto – nicht übernommen'] });
    expect(r.counts).toMatchObject({ children: 1, guardiansLinked: 0 });
  });

  it('addresses nobody could sign in with are refused', async () => {
    const t = await kita();
    const r = await json(t.board.post('/import', t.team(['A', '<a@b.example>', ''], ['B', 'b@b.example;c@b', ''], ['C', `${'c'.repeat(250)}@b.example`, ''], ['D', 'd@b.example', ''])));
    expect(r.rows.map((x: { status: string }) => x.status)).toEqual(['error', 'error', 'error', 'new']);
    expect(r.rows[0].notes).toEqual(['E-Mail „<a@b.example>“ ungültig']);
  });

  it('two imports of the same list at once create everybody once', async () => {
    const t = await kita();
    const input = t.children(['Mia', 'A', 'Käfer', 'Ada A', 'ada@x.example', '', ''], ['Tom', 'A', 'Käfer', 'Ada A', 'ada@x.example', '', '']);
    const done = await Promise.all([1, 2, 3].map(() => t.board.post('/import', input)));
    expect(done.map((r) => r.status)).toEqual([201, 201, 201]);
    expect((await Promise.all(done.map(json))).map((r) => r.counts.children).sort()).toEqual([0, 0, 2]);
    expect(await json(t.board.get('/families/children'))).toHaveLength(2);
  });
});

describe('Undo', () => {
  it('takes existing people out of group and family again', async () => {
    const t = await kita();
    const sun = await json(t.board.post('/groups', { name: 'Sonnen' }));
    const kid = await json(t.board.post('/families/children', { firstName: 'Kim', lastName: 'E' }));
    await t.board.put(`/families/children/${kid.id}/guardians/${t.users.eb.id}`, {});
    // ben joins the family of eb with the new child
    expect((await t.board.post('/import', t.children(['Mia', 'E', '', 'eb', 'eb@test.local', 'ben', 'ben@test.local']))).status).toBe(201);
    expect((await json(t.board.get('/families/households')))[0].members).toHaveLength(2);
    expect(await t.undo()).toBe(204);
    expect((await json(t.board.get('/families/households')))[0].members.map((m: any) => m.name)).toEqual(['eb']);
    expect((await t.board.post('/import', t.team(['anna', 'anna@test.local', 'Sonnen']))).status).toBe(201);
    expect(await t.rows('daten/urlaub-und-arbeitszeit/staff_groups.json')).toMatchObject([{ userId: t.users.anna.id, groupId: sun.id }]);
    expect(await t.undo()).toBe(204);
    expect(await t.rows('daten/urlaub-und-arbeitszeit/staff_groups.json')).toEqual([]);
  });

  it('keeps groups and families that others use by now', async () => {
    const t = await kita();
    expect((await t.board.post('/import', t.children(['Mia', 'A', 'Käfer', 'eb', 'eb@test.local', '', ''], ['Tom', 'B', 'Raupen', '', '', '', '']))).status).toBe(201);
    const groups = await json(t.board.get('/groups'));
    const beetles = groups.find((g: any) => g.name === 'Käfer');
    // the board uses the group for staff and enters a brother by hand
    expect((await t.board.put(`/vacation/staff/${t.users.anna.id}/groups/${beetles.id}`, { kind: 'stamm' })).status).toBe(200);
    const [family] = await json(t.board.get('/families/households'));
    const brother = await json(t.board.post('/families/children', { firstName: 'Ben', lastName: 'A' }));
    await t.board.put(`/families/households/${family.id}/children/${brother.id}`, {});
    expect(await t.undo()).toBe(204);
    expect((await json(t.board.get('/groups'))).map((g: any) => g.name)).toEqual(['Käfer']);
    expect(await t.rows('daten/urlaub-und-arbeitszeit/staff_groups.json')).toHaveLength(1);
    const [kept] = await json(t.board.get('/families/households'));
    expect(kept.children.map((c: any) => c.firstName)).toEqual(['Ben']);
  });

  it('not after somebody signed in with a link by email', async () => {
    const t = await kita();
    await t.board.post('/import', t.team(['Jana', 'jana@x.example', '']));
    await t.app.request('/api/auth/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'jana@x.example' }) });
    await t.app.outbox.flush();
    // a link that nobody used does not count
    expect((await json(t.board.get('/import/batches')))[0]).toMatchObject({ canUndo: true });
    const token = /token=([\w-]+)/.exec(t.mailer.sent.find((m) => m.to.includes('jana@x.example'))!.text)![1];
    expect((await t.app.request('/api/auth/link/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) })).status).toBe(200);
    expect((await json(t.board.get('/import/batches')))[0]).toMatchObject({ canUndo: false });
    expect(await t.undo()).toBe(409);
  });

  it('works once, also with two requests at the same time', async () => {
    const t = await kita();
    await t.board.post('/import', t.team(['Jana', 'jana@x.example', '']));
    const [b] = await json(t.board.get('/import/batches'));
    const done = await Promise.all([1, 2, 3].map(() => t.board.del(`/import/batches/${b.id}`)));
    expect(done.map((r) => r.status).sort()).toEqual([204, 409, 409]);
  });
});

describe('Export', () => {
  it('contains the documents of job applications and has today in its name', async () => {
    const t = await kita();
    const form = new FormData();
    form.append('file', new File(['%PDF-1.7 Zeugnis'], 'Zeugnis.pdf', { type: 'application/pdf' }));
    const file = await json(t.app.request('/api/files?sensitive=1', { method: 'POST', headers: { cookie: t.cookie }, body: form }));
    await t.db.run(`INSERT INTO job_applications (id, token_hash, name, email, consent_at) VALUES (7, 'tok-7f3a', 'Ada / B', 'ada@x.example', '2026-01-01')`);
    await t.db.run(`INSERT INTO job_application_files (application_id, file_id) VALUES (7, ${file.id})`);
    const res = await t.app.request('/api/export/download', { headers: { cookie: t.cookie } });
    expect(res.headers.get('content-disposition')).toContain(`-${today()}.zip`);
    const z = unzip(Buffer.from(await res.arrayBuffer()));
    expect(z.get('stellenbewerbungen/Ada _ B (#7)/Zeugnis.pdf')?.toString()).toBe('%PDF-1.7 Zeugnis');
    expect([...z.values()].some((b) => b.includes('tok-7f3a'))).toBe(false);
    expect((await json(t.board.get('/export'))).files).toMatchObject({ count: 1 });
  });

  it('formulas in the data stay text', async () => {
    const t = await kita();
    await t.board.post('/import', t.children(['=1+1', '@SUM(A1)', '', '', '', '', '']));
    const res = await t.app.request('/api/export/download?files=0', { headers: { cookie: t.cookie } });
    const z = unzip(Buffer.from(await res.arrayBuffer()));
    for (const name of ['uebersichten/kinder.csv', 'daten/kinder-und-familien/children.csv']) expect(z.get(name)!.toString()).toMatch(/'@SUM\(A1\)|'=1\+1/);
    expect(z.get('uebersichten/kinder.csv')!.toString()).toContain("'@SUM(A1);'=1+1;");
  });
});

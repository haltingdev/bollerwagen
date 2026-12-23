/**
 * Public API and MCP: the operations beyond everyday use (docs/api.md).
 * Each group checks that an operation uses the internal API with the rights of the person.
 */
import { describe, expect, it } from 'vitest';
import { addDays, mondayOf, today } from '@bollerwagen/shared/dates';
import { APPLICATION_STATUS, APPOINTMENT_KINDS } from './schema/admissions.js';
import { POLL_KINDS, POLL_RESULTS } from './schema/announcements.js';
import { OPERATIONS, pathParams, valuesOf } from './catalogue.js';
import { MEMBERSHIP_TYPES } from './schema/members.js';
import { PROJECT_STATUS, PURCHASE_STATUS } from './schema/tasks.js';
import { STAFF_GROUP_KINDS } from './schema/vacation.js';
import { setup } from './helpers.js';

async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  const sonnen = await (await vorstand.post('/groups', { name: 'Sonnen' })).json();
  // health data can't be set when creating a child: first the consent of the guardian, then care-info
  const mia = await (await vorstand.post('/families/children', { firstName: 'Mia', lastName: 'M', groupId: sonnen.id })).json();
  await vorstand.put(`/families/children/${mia.id}/guardians/${t.users.eb.id}`, { relation: 'Mutter' });
  const eb = await t.as('eb@test.local');
  await eb.post(`/my/children/${mia.id}/health-consent`, { granted: true });
  await eb.patch(`/my/children/${mia.id}/care-info`, { allergies: 'Erdnüsse', careNotes: 'Mittagsschlaf' });
  const anna = await t.as('anna@test.local');

  const token = async (who: typeof eb, body: Record<string, unknown> = {}) => {
    const res = await who.post('/integrations/tokens', { name: 'Test', scopes: null, ...body });
    expect(res.status).toBe(201);
    return (await res.json()).token as string;
  };
  const v1 = async (key: string, method: string, path: string, body?: unknown) =>
    t.app.request(`/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  /** A REST call that has to succeed; returns its content */
  const ok = async (key: string, method: string, path: string, body?: unknown) => {
    const res = await v1(key, method, path, body);
    const json = res.status === 204 ? null : await res.json();
    if (res.status >= 300) throw new Error(`${method} ${path} → ${res.status}: ${JSON.stringify(json)}`);
    return json;
  };
  const tool = async (key: string, name: string, args: Record<string, unknown> = {}) => {
    const res = await t.app.request('/api/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    return (await res.json()).result;
  };
  const tools = async (key: string) => {
    const res = await t.app.request('/api/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    return (await res.json()).result.tools as { name: string; description: string; annotations: Record<string, boolean> }[];
  };
  return { ...t, vorstand, eb, anna, sonnen, mia, token, v1, ok, tool, tools };
}

describe('List of operations', () => {
  it('names and routes are unique, descriptions exist, nothing manages users or permissions', () => {
    const names = OPERATIONS.map((o) => o.name);
    expect(new Set(names).size).toBe(names.length);
    const routes = OPERATIONS.map((o) => `${o.method} ${o.path.replace(/\{\w+\}/g, '{}')}`);
    expect(new Set(routes).size).toBe(routes.length);
    for (const op of OPERATIONS) {
      expect(op.name).toMatch(/^[a-z][a-z_]+$/);
      expect(op.summary.length).toBeGreaterThan(10);
      // writing tools can be told by their name
      if (op.method !== 'GET') expect(op.name).not.toMatch(/^(get|list)_/);
      else expect(op.name).toMatch(/^(get|list|search|download)_|^search$/);
      // path parameters are part of the input
      for (const p of pathParams(op)) expect(Object.keys(op.input)).toContain(p);
    }
    // roles, permissions, settings, keys and sign-in are left to the interface
    const targets = OPERATIONS.flatMap((op) => {
      const internal = op.target?.path ?? (op.handler ? null : op.path);
      return internal ? [internal] : [];
    });
    expect(targets.filter((p) => /^\/(roles|settings|integrations|auth|invite-links|audit|setup)\b/.test(p) || /^\/users\/.+/.test(p))).toEqual([]);
    expect(names).not.toContain('set_user_roles');
    // tools mentioned in descriptions exist
    const values = ['overtime_only', 'work_times'];
    const refs = OPERATIONS.flatMap((o) => `${o.summary} ${o.description ?? ''}`.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []);
    expect(refs.filter((r) => !names.includes(r) && !values.includes(r))).toEqual([]);
  });

  it('enum values match those of the areas', () => {
    expect(valuesOf('set_application_status', 'status')).toEqual([...APPLICATION_STATUS]);
    expect(valuesOf('propose_application_appointment', 'kind')).toEqual([...APPOINTMENT_KINDS]);
    expect(valuesOf('add_member', 'type')).toEqual([...MEMBERSHIP_TYPES]);
    expect(valuesOf('update_announcement', 'poll.kind')).toEqual([...POLL_KINDS]);
    expect(valuesOf('update_announcement', 'poll.showResults')).toEqual([...POLL_RESULTS]);
    expect(valuesOf('update_project', 'status')).toEqual([...PROJECT_STATUS]);
    expect(valuesOf('set_task_purchase', 'purchaseStatus')).toEqual([...PURCHASE_STATUS]);
    expect(valuesOf('assign_staff_group', 'kind')).toEqual([...STAFF_GROUP_KINDS]);
  });

  it('MCP: deleting is marked as destructive; read-only shows no writing tools', async () => {
    const t = await kita();
    const all = await t.tools(await t.token(t.vorstand));
    expect(all.find((x) => x.name === 'delete_event')!.annotations.destructiveHint).toBe(true);
    expect(all.find((x) => x.name === 'publish_announcement')!.annotations.destructiveHint).toBe(true);
    expect(all.find((x) => x.name === 'list_children')!.annotations.readOnlyHint).toBe(true);
    const ro = (await t.tools(await t.token(t.vorstand, { readOnly: true }))).map((x) => x.name);
    expect(ro).toContain('list_children');
    expect(ro.filter((n) => /^(create|update|delete|add|set|publish)_/.test(n))).toEqual([]);
  });
});

describe('Children and families', () => {
  it('children never come with health data, not even with includeHealth; CSV', async () => {
    const t = await kita();
    const key = await t.token(t.vorstand);
    const list = await t.ok(key, 'GET', '/children');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ firstName: 'Mia', group: 'Sonnen', guardians: ['eb (Mutter) <eb@test.local>'] });
    expect(JSON.stringify(list)).not.toContain('Erdnüsse');
    expect(JSON.stringify(await t.ok(key, 'GET', `/children/${t.mia.id}`))).not.toContain('Erdnüsse');
    // there is no parameter includeHealth: it is ignored
    expect(JSON.stringify(await t.ok(key, 'GET', `/children/${t.mia.id}?includeHealth=true`))).not.toContain('Erdnüsse');
    const csv = await (await t.v1(key, 'GET', '/children?format=csv')).text();
    expect(csv.split('\r\n')[0]).toContain('firstName;lastName');
    expect(csv).not.toContain('Erdnüsse');
    // guardians get no health data over the API, not even of their own children
    const ebKey = await t.token(t.eb);
    expect(JSON.stringify(await t.ok(ebKey, 'GET', '/my-children'))).not.toContain('Erdnüsse');
    expect((await t.v1(ebKey, 'GET', '/children')).status).toBe(403);
  });

  it('create a child, change the group, assign a guardian, form a family', async () => {
    const t = await kita();
    const key = await t.token(t.vorstand);
    const sterne = await t.ok(key, 'POST', '/groups', { name: 'Sterne', ageRange: 'krippe', capacity: 12 });
    const leo = await t.ok(key, 'POST', '/children', { firstName: 'Leo', lastName: 'L', groupId: t.sonnen.id, startDate: today() });
    expect((await t.ok(key, 'PATCH', `/children/${leo.id}`, { groupId: sterne.id })).group.id).toBe(sterne.id);
    const g = await t.ok(key, 'POST', '/guardians', { name: 'Paula Papa', email: 'paula@example.org', childId: leo.id, relation: 'Vater' });
    expect(g.children.map((c: { id: number }) => c.id)).toEqual([leo.id]);
    expect((await t.ok(key, 'GET', `/people?q=paula`)).map((p: { id: number }) => p.id)).toEqual([g.id]);
    const fam = await t.ok(key, 'POST', '/families', { name: 'Familie L' });
    await t.ok(key, 'PUT', `/families/${fam.id}/members/${g.id}`, { primaryContact: true });
    const withKid = await t.ok(key, 'PUT', `/families/${fam.id}/children/${leo.id}`);
    expect(withKid).toMatchObject({ active: true, members: [{ id: g.id, primaryContact: true }] });
    expect((await t.ok(key, 'PATCH', `/people/${g.id}`, { phone: '0123' })).phone).toBe('0123');
    // the e-mail address is the sign-in: can't be changed over the API
    await t.ok(key, 'PATCH', `/people/${g.id}`, { email: 'boese@example.org' });
    expect((await t.ok(key, 'GET', `/people/${g.id}`)).email).toBe('paula@example.org');
  });

  it('people allowed to pick up: guardians for their own children; change request until it is done', async () => {
    const t = await kita();
    const ebKey = await t.token(t.eb);
    const p = await t.ok(ebKey, 'POST', `/children/${t.mia.id}/pickup-persons`, { name: 'Oma Erna', phone: '0170', relation: 'Oma' });
    await t.ok(ebKey, 'PATCH', `/children/${t.mia.id}/pickup-persons/${p.id}`, { validUntil: addDays(today(), 30) });
    expect((await t.ok(ebKey, 'GET', `/children/${t.mia.id}/pickup-persons`)).map((x: { name: string }) => x.name)).toEqual(['Oma Erna']);
    // child of others
    const vKey = await t.token(t.vorstand);
    const other = await t.ok(vKey, 'POST', '/children', { firstName: 'Ole', lastName: 'O' });
    expect((await t.v1(ebKey, 'GET', `/children/${other.id}/pickup-persons`)).status).toBe(403);

    await t.ok(ebKey, 'POST', `/my-children/${t.mia.id}/change-requests`, { message: 'Neue Adresse: Weg 1' });
    const open = await t.ok(vKey, 'GET', '/change-requests');
    expect(open).toHaveLength(1);
    await t.ok(vKey, 'POST', `/change-requests/${open[0].id}`, { status: 'erledigt', response: 'Danke, geändert' });
    expect(await t.ok(vKey, 'GET', '/change-requests')).toEqual([]);
    expect((await t.v1(ebKey, 'DELETE', `/children/${t.mia.id}/pickup-persons/${p.id}`)).status).toBe(204);
  });
});

describe('Calendar, announcements, tasks', () => {
  it('event: change some fields (duration stays), ICS per group, delete', async () => {
    const t = await kita();
    const key = await t.token(t.vorstand);
    const d = addDays(today(), 10);
    const e = await t.ok(key, 'POST', '/events', { title: 'Ausflug', startDate: d, endDate: addDays(d, 1), groupIds: [t.sonnen.id], location: 'Wald' });
    const moved = await t.ok(key, 'PATCH', `/events/${e.id}`, { startDate: addDays(d, 7), title: 'Waldausflug' });
    expect(moved).toMatchObject({ title: 'Waldausflug', startDate: addDays(d, 7), endDate: addDays(d, 8), location: 'Wald', groupIds: [t.sonnen.id] });
    const other = await t.ok(key, 'POST', '/groups', { name: 'Monde' });
    await t.ok(key, 'POST', '/events', { title: 'Monde-Fest', startDate: d, groupIds: [other.id] });
    const forSonnen = await t.ok(key, 'GET', `/calendar?from=${today()}&to=${addDays(today(), 30)}&groupId=${t.sonnen.id}`);
    expect(forSonnen.map((i: { title: string }) => i.title)).toContain('Waldausflug');
    expect(forSonnen.map((i: { title: string }) => i.title)).not.toContain('Monde-Fest');
    const ics = await t.v1(key, 'GET', `/calendar?from=${today()}&to=${addDays(today(), 30)}&groupId=${t.sonnen.id}&format=ics`);
    expect(ics.headers.get('content-type')).toContain('text/calendar');
    const text = await ics.text();
    expect(text).toContain('SUMMARY:Waldausflug');
    expect(text).not.toContain('Monde-Fest');
    expect((await t.v1(key, 'GET', '/tasks?format=ics')).status).toBe(406);
    expect((await t.v1(key, 'DELETE', `/events/${e.id}`)).status).toBe(204);
    expect((await t.v1(key, 'GET', `/events/${e.id}`)).status).toBe(404);
    expect(await t.ok(key, 'GET', '/events/tags')).toEqual([]);
  });

  it('announcement: edit the draft, publish explicitly, remind', async () => {
    const t = await kita();
    const key = await t.token(t.vorstand);
    const ebKey = await t.token(t.eb);
    const draft = await t.ok(key, 'POST', '/announcements', { title: 'Sommerfest', body: 'Am Samstag', requiresAck: true });
    await t.ok(key, 'PATCH', `/announcements/${draft.id}`, { body: 'Am Samstag ab 14 Uhr' });
    expect(JSON.stringify(await t.ok(ebKey, 'GET', '/announcements'))).not.toContain('Sommerfest');
    const pub = await t.ok(key, 'POST', `/announcements/${draft.id}/publish`);
    expect(pub.publishedAt).toBeTruthy();
    expect(pub.body).toBe('Am Samstag ab 14 Uhr');
    expect((await t.v1(key, 'POST', `/announcements/${draft.id}/publish`)).status).toBe(409);
    expect((await t.ok(ebKey, 'GET', '/announcements')).map((a: { title: string }) => a.title)).toContain('Sommerfest');
    expect((await t.ok(key, 'POST', `/announcements/${draft.id}/remind`)).reminded).toBeGreaterThan(0);
    // guardians can't publish
    expect((await t.v1(ebKey, 'POST', `/announcements/${draft.id}/publish`)).status).toBe(403);
  });

  it('tasks: details, assignees, volunteering, project, comment through subjectId', async () => {
    const t = await kita();
    const key = await t.token(t.vorstand);
    const annaKey = await t.token(t.anna);
    const people = await t.ok(key, 'GET', '/tasks/people');
    expect(people.map((p: { name: string }) => p.name)).toContain('anna');
    const project = await t.ok(key, 'POST', '/projects', { title: 'Gartenaktion' });
    const task = await t.ok(key, 'POST', '/tasks', { title: 'Beet anlegen', helpWanted: true, projectId: project.id });
    await t.ok(key, 'PATCH', `/tasks/${task.id}`, { category: 'garten', room: 'Garten' });
    expect(await t.ok(key, 'GET', `/tasks/${task.id}`)).toMatchObject({ category: 'garten', room: 'Garten', projectId: project.id });
    await t.ok(annaKey, 'POST', `/tasks/${task.id}/volunteer`);
    expect((await t.ok(key, 'GET', `/tasks/${task.id}`)).assignees.map((a: { name: string }) => a.name)).toEqual(['anna']);
    expect((await t.v1(annaKey, 'PUT', `/tasks/${task.id}/assignees`, { userIds: [t.users.anna.id, t.users.ben.id] })).status).toBe(403);
    await t.ok(key, 'PUT', `/tasks/${task.id}/assignees`, { userIds: [t.users.anna.id, t.users.ben.id] });

    const comments = await t.ok(annaKey, 'POST', `/subjects/${task.subjectId}/comments`, { body: 'Erde ist bestellt' });
    expect(comments.map((c: { body: string }) => c.body)).toEqual(['Erde ist bestellt']);
    await t.ok(annaKey, 'PATCH', `/comments/${comments[0].id}`, { body: 'Erde kommt Montag' });
    expect((await t.ok(key, 'GET', `/subjects/${task.subjectId}/comments`)).comments[0].body).toBe('Erde kommt Montag');
    expect((await t.v1(key, 'PATCH', `/comments/${comments[0].id}`, { body: 'fremd' })).status).toBe(403);

    await t.ok(key, 'PATCH', `/projects/${project.id}`, { status: 'abgeschlossen' });
    expect((await t.ok(key, 'GET', '/projects'))[0].status).toBe('abgeschlossen');
    expect((await t.v1(key, 'DELETE', `/tasks/${task.id}`)).status).toBe(204);
  });
});

describe('Files and documents', () => {
  it('upload, create a document, new version, download; same rights as in the app', async () => {
    const t = await kita();
    const key = await t.token(t.vorstand);
    const folder = await t.ok(key, 'POST', '/documents/folders', { name: 'Protokolle' });
    const f1 = await t.v1(key, 'POST', '/files', { name: 'protokoll.txt', text: 'Mitgliederversammlung 2026' });
    expect(f1.status).toBe(201);
    const file = await f1.json();
    const doc = await t.ok(key, 'POST', '/documents', { fileId: file.id, title: 'Protokoll MV', folderId: folder.id });
    expect((await t.ok(key, 'GET', `/documents/${doc.id}/content`)).text).toBe('Mitgliederversammlung 2026');

    const pdf = Buffer.from('%PDF-1.4\n%Test\n').toString('base64');
    const f2 = await t.ok(key, 'POST', '/files', { name: 'protokoll.pdf', contentBase64: pdf });
    await t.ok(key, 'POST', `/documents/${doc.id}/versions`, { fileId: f2.id, note: 'als PDF' });
    const latest = await t.ok(key, 'GET', `/documents/${doc.id}/content`);
    expect(latest).toMatchObject({ version: 2, contentType: 'application/pdf', contentBase64: pdf });
    expect((await t.ok(key, 'GET', `/documents/${doc.id}/content?version=1`)).text).toContain('Mitglieder');

    // MCP: the file as an embedded resource, not repeated in the text
    const r = await t.tool(key, 'download_document', { id: doc.id });
    expect(r.content[1]).toMatchObject({ type: 'resource', resource: { mimeType: 'application/pdf', blob: pdf } });
    expect(r.content[0].text).not.toContain(pdf);

    // wrong content, file of others, unused uploads of others
    expect((await t.v1(key, 'POST', '/files', { name: 'bild.png', text: '<html>' })).status).toBe(415);
    const annaKey = await t.token(t.anna);
    const annaFile = await t.ok(annaKey, 'POST', '/files', { name: 'notiz.txt', text: 'privat' });
    expect((await t.v1(key, 'GET', `/files/${annaFile.id}`)).status).toBe(404);
    expect((await t.v1(key, 'POST', '/documents', { fileId: annaFile.id, title: 'X' })).status).toBe(400);
    expect((await t.v1(await t.token(t.eb, { scopes: ['attendance.report'] }), 'GET', `/documents/${doc.id}/content`)).status).toBe(403);
  });

  it('documents of child and person: types, confidential, content only in the app', async () => {
    const t = await kita();
    const key = await t.token(t.vorstand);
    const types = await t.ok(key, 'GET', '/documents/types');
    expect(types.map((x: { key: string }) => x.key)).toContain('betreuungsvertrag');
    const f = await t.ok(key, 'POST', '/files', { name: 'vertrag.txt', text: 'Betreuungsvertrag Mia', sensitive: true });
    const doc = await t.ok(key, 'POST', '/documents', { fileId: f.id, title: 'Betreuungsvertrag', childId: t.mia.id, typeKey: 'betreuungsvertrag' });
    expect(doc).toMatchObject({ childId: t.mia.id, sensitive: true, typeLabel: 'Betreuungsvertrag' });
    expect((await t.ok(key, 'GET', `/documents?childId=${t.mia.id}`)).map((d: { id: number }) => d.id)).toEqual([doc.id]);
    // the content stays in the app, whatever is asked for (docs/adr/0024-confidential-documents-stay.md)
    for (const path of [`/documents/${doc.id}/content`, `/files/${f.id}`])
      for (const query of ['', '?includeSensitive=true']) {
        const res = await t.v1(key, 'GET', path + query);
        expect(res.status, path + query).toBe(403);
        expect(await res.text()).toContain('nur in der App');
      }
    for (const [name, id] of [['download_document', doc.id], ['download_file', f.id]] as const)
      for (const extra of [{}, { includeSensitive: true }]) {
        const r = await t.tool(key, name, { id, ...extra });
        expect(r.isError, name).toBe(true);
        expect(JSON.stringify(r)).not.toContain('Betreuungsvertrag Mia');
      }
    // the same for a document in a folder that somebody marked as confidential
    const minutes = await t.ok(key, 'POST', '/files', { name: 'protokoll.txt', text: 'Protokoll' });
    const inFolder = await t.ok(key, 'POST', '/documents', { fileId: minutes.id, title: 'Protokoll', sensitive: true });
    expect((await t.v1(key, 'GET', `/documents/${inFolder.id}/content?includeSensitive=true`)).status).toBe(403);
    // only the given fields change: a new title keeps the type
    expect(await t.ok(key, 'PATCH', `/documents/${doc.id}`, { title: 'Vertrag 2026' })).toMatchObject({ title: 'Vertrag 2026', typeKey: 'betreuungsvertrag' });
    // guardians: only what is shared
    const ebKey = await t.token(t.eb);
    expect(await t.ok(ebKey, 'GET', `/documents?childId=${t.mia.id}`)).toEqual([]);
    await t.ok(key, 'PATCH', `/documents/${doc.id}`, { guardianVisible: true });
    expect((await t.ok(ebKey, 'GET', `/documents?childId=${t.mia.id}`)).length).toBe(1);
  });

  it('attachments of a task', async () => {
    const t = await kita();
    const key = await t.token(t.vorstand);
    const task = await t.ok(key, 'POST', '/tasks', { title: 'Rechnung' });
    const f = await t.ok(key, 'POST', '/files', { name: 'rechnung.csv', text: 'betrag;datum\n12;2026-11-20' });
    await t.ok(key, 'POST', `/subjects/${task.subjectId}/attachments`, { fileIds: [f.id] });
    const list = await t.ok(key, 'GET', `/subjects/${task.subjectId}/attachments`);
    expect(list.attachments[0].file.name).toBe('rechnung.csv');
    expect((await t.ok(key, 'GET', `/files/${f.id}`)).text).toContain('betrag;datum');
  });
});

describe('Wiki', () => {
  it('create, edit with version, conflict, versions', async () => {
    const t = await kita();
    const key = await t.token(t.vorstand);
    const page = await t.ok(key, 'POST', '/wiki/pages', { title: 'Eingewöhnung', body: 'Ablauf' });
    const v2 = await t.ok(key, 'PATCH', `/wiki/pages/${page.id}`, { baseVersion: page.version, body: 'Ablauf in drei Wochen', summary: 'präziser' });
    expect(v2).toMatchObject({ title: 'Eingewöhnung', body: 'Ablauf in drei Wochen', version: 2 });
    expect((await t.v1(key, 'PATCH', `/wiki/pages/${page.id}`, { baseVersion: 1, title: 'Alt' })).status).toBe(409);
    expect((await t.ok(key, 'GET', `/wiki/pages/${page.id}/revisions`)).map((r: { version: number }) => r.version)).toEqual([2, 1]);
    expect((await t.ok(key, 'GET', `/wiki/pages/${page.id}/revisions/1`)).body).toBe('Ablauf');
  });
});

describe('Duties and hour accounts', () => {
  it('type, slot, sign up, swap, take over, accounts as CSV, correction', async () => {
    const t = await kita();
    const key = await t.token(t.vorstand);
    const ebKey = await t.token(t.eb);
    // assigning the guardian creates the family
    const [fam] = await t.ok(ebKey, 'GET', '/families/mine');
    await t.ok(key, 'PATCH', `/families/${fam.id}`, { name: 'Familie M' });
    const fam2 = await t.ok(key, 'POST', '/families', { name: 'Familie V' });
    await t.ok(key, 'PUT', `/families/${fam2.id}/members/${t.users.vorstand.id}`, {});
    const kid2 = await t.ok(key, 'POST', '/children', { firstName: 'Vic', lastName: 'V', startDate: today() });
    await t.ok(key, 'PUT', `/families/${fam2.id}/children/${kid2.id}`);

    const type = await t.ok(key, 'POST', '/duties/types', { name: 'Kochen', defaultMinutes: 120, capacity: 1 });
    expect((await t.ok(ebKey, 'GET', '/duties/types')).map((x: { name: string }) => x.name)).toEqual(['Kochen']);
    const slot = await t.ok(key, 'POST', '/duties/slots', { typeId: type.id, date: addDays(today(), 5) });
    const signed = await t.ok(ebKey, 'POST', `/duties/slots/${slot.id}/signup`, {});
    const assignmentId = signed.mine[0];
    await t.ok(ebKey, 'POST', `/duties/assignments/${assignmentId}/offer`, { offered: true });
    const taken = await t.ok(key, 'POST', `/duties/assignments/${assignmentId}/take`, { familyId: fam2.id });
    expect(taken.assignments[0].familyId).toBe(fam2.id);

    await t.ok(key, 'POST', `/duties/accounts/${fam.id}/corrections`, { date: today(), minutes: 90, note: 'Übertrag' });
    const accounts = await t.ok(key, 'GET', '/duties/accounts');
    expect(accounts.find((a: { familyId: number }) => a.familyId === fam.id)).toBeTruthy();
    expect(accounts[0].kitaYear).toBeGreaterThan(2000);
    const csv = await (await t.v1(key, 'GET', '/duties/accounts?format=csv')).text();
    expect(csv).toContain('Familie M');
    // the account of your own family is readable, others are not; all accounts only for the coordinator
    expect((await t.ok(ebKey, 'GET', `/duties/accounts/${fam.id}`)).corrections[0].note).toBe('Übertrag');
    expect((await t.v1(ebKey, 'GET', `/duties/accounts/${fam2.id}`)).status).toBe(403);
    expect((await t.v1(ebKey, 'GET', '/duties/accounts')).status).toBe(403);
  });
});

describe('Staff and roster', () => {
  it('request own leave, decide, balance; closing days; working time of a month as CSV', async () => {
    const t = await kita();
    await t.vorstand.patch('/settings', { timeTrackingMode: 'work_times' });
    const key = await t.token(t.vorstand);
    const annaKey = await t.token(t.anna);
    const annaId = t.users.anna.id;
    const y = Number(today().slice(0, 4)) + 1;
    await t.ok(key, 'PUT', `/vacation/schedules/${annaId}/2000-01-01`, { weekdays: [1, 2, 3, 4, 5], weeklyHours: 40 });
    await t.ok(key, 'PUT', `/vacation/entitlements/${annaId}/${y}`, { days: 30 });
    const mon = mondayOf(`${y}-03-10`);
    const req = await t.ok(annaKey, 'POST', '/vacation/requests/mine', { startDate: mon, endDate: addDays(mon, 4) });
    expect(req.status).toBe('beantragt');
    expect((await t.v1(annaKey, 'POST', `/vacation/requests/${req.id}/decide`, { decision: 'genehmigt' })).status).toBe(403);
    expect((await t.ok(key, 'POST', `/vacation/requests/${req.id}/decide`, { decision: 'genehmigt' })).status).toBe('genehmigt');
    const bal = await t.ok(annaKey, 'GET', `/vacation/balance?year=${y}`);
    expect(bal, JSON.stringify(bal)).toMatchObject({ userId: annaId, taken: 5, remaining: 25 });
    expect((await t.v1(annaKey, 'GET', `/vacation/balance?year=${y}&userId=${t.users.ben.id}`)).status).toBe(403);

    const cl = await t.ok(key, 'POST', '/vacation/closures', { startDate: `${y}-08-03`, endDate: `${y}-08-14`, name: 'Sommerschließung' });
    expect((await t.ok(annaKey, 'GET', `/vacation/closures?year=${y}`)).map((c: { name: string }) => c.name)).toEqual(['Sommerschließung']);
    expect((await t.v1(key, 'DELETE', `/vacation/closures/${cl.id}`)).status).toBe(204);

    const month = addDays(today(), -40).slice(0, 7);
    await t.ok(annaKey, 'POST', '/vacation/time', { date: `${month}-10`, start: '08:00', end: '16:30' });
    const sheet = await t.ok(annaKey, 'GET', `/vacation/time/month?month=${month}`);
    expect(sheet.find((d: { date: string }) => d.date === `${month}-10`)).toMatchObject({ worked: 510, entries: ['08:00–16:30'] });
    const csv = await (await t.v1(annaKey, 'GET', `/vacation/time/month?month=${month}&format=csv`)).text();
    expect(csv.split('\r\n')[0]).toBe('date;target;worked;diff;absence;missing;entries');
    expect((await t.v1(annaKey, 'GET', `/vacation/time/month?month=${month}&userId=${t.users.ben.id}`)).status).toBe(403);
  });

  it('roster: create a week, set shifts, publish; the team sees it only then', async () => {
    const t = await kita();
    const key = await t.token(t.vorstand);
    const annaKey = await t.token(t.anna);
    const week = addDays(mondayOf(today()), 14);
    expect((await t.ok(key, 'GET', `/roster/weeks/${week}`)).status).toBe('vorlage');
    await t.ok(key, 'POST', `/roster/weeks/${week}`);
    await t.ok(key, 'PUT', `/roster/weeks/${week}/shifts/${t.users.anna.id}/${week}`, { shifts: [{ start: '07:30', end: '15:00', groupId: t.sonnen.id }] });
    expect((await t.ok(annaKey, 'GET', `/roster/weeks/${week}`)).shifts).toEqual([]);
    await t.ok(key, 'POST', `/roster/weeks/${week}/publish`, { published: true });
    expect((await t.ok(annaKey, 'GET', `/roster/weeks/${week}`)).shifts).toMatchObject([{ userId: t.users.anna.id, start: '07:30' }]);
    expect((await t.v1(annaKey, 'PUT', `/roster/weeks/${week}/shifts/${t.users.anna.id}/${week}`, { shifts: [] })).status).toBe(403);
    expect((await t.v1(key, 'GET', `/roster/weeks/${addDays(week, 1)}`)).status).toBe(400);
  });
});

describe('Applications and members', () => {
  it('enter an application, set the status, filter, plan places', async () => {
    const t = await kita();
    const key = await t.token(t.vorstand);
    const base = { source: 'telefon', informed: true, childFirstName: 'Ida', childLastName: 'I', desiredStart: addDays(today(), 200), contactName: 'Iris I', contactEmail: 'iris@example.org' };
    expect((await t.v1(key, 'POST', '/applications', { ...base, informed: false })).status).toBe(400);
    const a = await t.ok(key, 'POST', '/applications', base);
    expect(a.status).toBe('eingegangen');
    await t.ok(key, 'POST', `/applications/${a.id}/status`, { status: 'warteliste', note: 'Platz ab Herbst möglich' });
    expect((await t.ok(key, 'GET', '/applications?status=warteliste')).map((x: { id: number }) => x.id)).toEqual([a.id]);
    expect(await t.ok(key, 'GET', '/applications?status=zugesagt')).toEqual([]);
    expect((await t.ok(key, 'GET', `/applications/${a.id}`)).events.length).toBeGreaterThan(0);
    expect(await t.ok(key, 'GET', '/applications/places')).toBeTruthy();
    expect((await t.v1(await t.token(t.anna), 'GET', '/applications')).status).toBe(403);
  });

  it('add members, enter a leaving date', async () => {
    const t = await kita();
    const key = await t.token(t.vorstand);
    const m = await t.ok(key, 'POST', '/members', { name: 'Max Mitglied', email: 'max@example.org', type: 'foerdernd', memberNumber: '42' });
    expect(m.membership).toMatchObject({ type: 'foerdernd', memberNumber: '42' });
    await t.ok(key, 'PATCH', `/members/${m.id}`, { leftAt: addDays(today(), -1) });
    expect((await t.ok(key, 'GET', '/members?status=ausgetreten')).map((x: { id: number }) => x.id)).toEqual([m.id]);
  });
});

describe('Downloads in the interface', () => {
  it('CSV with the rights of the session, calendar as ICS per group', async () => {
    const t = await kita();
    const res = await t.vorstand.get('/integrations/export/list_children.csv?filename=Kinderliste');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('Kinderliste.csv');
    const csv = await res.text();
    expect(csv).toContain('Mia');
    expect(csv).not.toContain('Erdnüsse');
    // no more than the person may see
    expect((await t.eb.get('/integrations/export/list_children.csv')).status).toBe(403);
    expect((await t.vorstand.get('/integrations/export/create_task.csv')).status).toBe(404);
    expect((await t.vorstand.get('/integrations/export/get_me.csv')).status).toBe(406);
    const month = today().slice(0, 7);
    expect((await t.vorstand.get(`/integrations/export/get_attendance_month.csv?month=${month}`)).status).toBe(200);

    await t.vorstand.post('/events', { title: 'Laternenfest', startDate: addDays(today(), 3), groupIds: [t.sonnen.id] });
    const ics = await t.vorstand.get(`/calendar/export.ics?from=${today()}&to=${addDays(today(), 30)}&groupId=${t.sonnen.id}`);
    expect(ics.headers.get('content-type')).toContain('text/calendar');
    expect(ics.headers.get('content-disposition')).toContain('attachment');
    expect(await ics.text()).toContain('SUMMARY:Laternenfest');
  });

  it('attendance of a month per child and working day', async () => {
    const t = await kita();
    const key = await t.token(t.anna);
    const d = today();
    await t.ok(key, 'PUT', `/attendance/day/${d}/children/${t.mia.id}`, { status: 'da' });
    const rows = await t.ok(key, 'GET', `/attendance/month?month=${d.slice(0, 7)}`);
    const weekday = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (weekday >= 1 && weekday <= 5) expect(rows.find((r: { date: string }) => r.date === d)).toMatchObject({ firstName: 'Mia', status: 'da' });
    expect(rows.every((r: { date: string }) => r.date.startsWith(d.slice(0, 7)))).toBe(true);
    expect((await t.v1(key, 'GET', '/attendance/month?month=2026-13')).status).toBe(400);
  });
});

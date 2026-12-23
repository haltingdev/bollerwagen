/**
 * Documents, announcements and attendance: what must stay hidden, and what happens when several requests arrive at once.
 */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { addDays, today } from '@bollerwagen/shared/dates';
import { childGuardians } from './schema/families.js';
import { absenceReports } from './schema/attendance.js';
import { documents, documentVersions } from './schema/documents.js';
import { pollVotes } from './schema/announcements.js';
import { PW, setup, type Client } from './helpers.js';

const json = async (r: Response | Promise<Response>) => (await r).json() as Promise<any>;
const statuses = async (all: Promise<Response>[]) => (await Promise.all(all)).map((r) => r.status).sort();

/** Mia has two guardians, `eb` and `other`, who do not share with each other */
async function kita() {
  const t = await setup();
  const other = await t.createUser({ email: 'other@test.local', name: 'other', password: PW, roles: ['erziehungsberechtigt'] });
  const vorstand = await t.as('vorstand@test.local');
  const group = await json(vorstand.post('/groups', { name: 'Sonnen' }));
  const mia = (await json(vorstand.post('/families/children', { firstName: 'Mia', lastName: 'M', groupId: group.id, startDate: '2024-01-01' }))).id as number;
  for (const id of [t.users.eb.id, other.id]) await vorstand.put(`/families/children/${mia}/guardians/${id}`, {});
  return { ...t, vorstand, group, mia, otherId: other.id, eb: await t.as('eb@test.local'), other: await t.as('other@test.local'), anna: await t.as('anna@test.local') };
}

const file = async (c: Client, name = 'text.txt') => (await json(c.upload(name, 'Hallo', 'text/plain'))).id as number;

describe('Absence reports between guardians', () => {
  const pickup = (t: { mia: number }, pickupPersonId: number) => ({ childId: t.mia, kind: 'abholung', startDate: today(), time: '14:00', pickupPersonId });

  it('a contact person of the other guardian cannot be found out by guessing IDs', async () => {
    const t = await kita();
    const aunt = await json(t.other.post(`/families/children/${t.mia}/pickup`, { name: 'Tante Greta' }));
    const refused = await t.eb.post('/attendance/reports', pickup(t, aunt.id));
    expect(refused.status).toBe(400);
    // same answer as for someone who does not exist
    expect(await refused.json()).toEqual(await json(t.eb.post('/attendance/reports', pickup(t, 9999))));

    // the team may, but the report does not tell the first guardian who it is
    expect(await json(t.anna.post('/attendance/reports', pickup(t, aunt.id)))).toMatchObject({ pickupBy: 'Tante Greta', pickupPersonId: aunt.id });
    const seen = async (c: Client) => [(await json(c.get('/attendance/reports')))[0], (await json(c.get('/attendance/my-children')))[0].reports[0]];
    for (const r of await seen(t.eb)) expect(r).toMatchObject({ kind: 'abholung', pickupBy: null, pickupPersonId: null });
    for (const r of await seen(t.other)) expect(r).toMatchObject({ pickupBy: 'Tante Greta' });

    // both share: visible and allowed
    await t.eb.put('/my/sharing', { shares: true });
    await t.other.put('/my/sharing', { shares: true });
    for (const r of await seen(t.eb)) expect(r).toMatchObject({ pickupBy: 'Tante Greta' });
    expect((await t.eb.post('/attendance/reports', pickup(t, aunt.id))).status).toBe(201);
    // blocked by the team: hidden again
    await t.vorstand.put(`/families/guardians/${t.otherId}/sharing-block`, { note: 'Beschluss' });
    for (const r of await seen(t.eb)) expect(r).toMatchObject({ pickupBy: null, pickupPersonId: null });
  });

  it('no contact person chosen (0) is stored as none', async () => {
    const t = await kita();
    const r = await t.eb.post('/attendance/reports', { ...pickup(t, 0), pickupName: 'Opa' });
    expect(r.status).toBe(201);
    expect(await r.json()).toMatchObject({ pickupPersonId: null, pickupBy: 'Opa' });
  });

  it('whoever is no longer guardian cannot change or cancel old reports', async () => {
    const t = await kita();
    const body = { kind: 'krank', startDate: addDays(today(), 1) };
    const { id } = await json(t.eb.post('/attendance/reports', { childId: t.mia, ...body }));
    // nor can the other guardian while they do not share
    expect((await t.other.post(`/attendance/reports/${id}/cancel`)).status).toBe(403);
    await t.db.delete(childGuardians).where(eq(childGuardians.userId, t.users.eb.id)).run();
    expect((await t.eb.put(`/attendance/reports/${id}`, body)).status).toBe(403);
    expect((await t.eb.post(`/attendance/reports/${id}/cancel`)).status).toBe(403);
    expect((await t.anna.post(`/attendance/reports/${id}/cancel`)).status).toBe(200);
  });

  it('cancelled once, even when requested several times at once', async () => {
    const t = await kita();
    const { id } = await json(t.eb.post('/attendance/reports', { childId: t.mia, kind: 'krank', startDate: today() }));
    expect(await statuses([1, 2, 3].map(() => t.eb.post(`/attendance/reports/${id}/cancel`)))).toEqual([200, 404, 404]);
    expect((await t.db.select().from(absenceReports).all()).filter((r) => r.cancelledAt)).toHaveLength(1);
  });
});

describe('Saving that takes away one\'s own access still answers with the result', () => {
  const staffOnly = [{ kind: 'rolle', roleKey: 'mitarbeiter' }];

  it('folder, document and announcement', async () => {
    const t = await kita();
    await t.createUser({ email: 'leitung@test.local', name: 'leitung', password: PW, roles: ['leitung'] });
    const leitung = await t.as('leitung@test.local');

    const folder = await json(t.vorstand.post('/documents/folders', { name: 'Verträge' }));
    const f = await leitung.patch(`/documents/folders/${folder.id}`, { audience: staffOnly });
    expect(f.status).toBe(200);
    expect(await f.json()).toMatchObject({ id: folder.id, audience: staffOnly });
    expect((await json(leitung.get('/documents/folders'))).map((x: any) => x.id)).toEqual([]);

    const doc = await json(t.vorstand.post('/documents', { title: 'Plan', fileId: await file(t.vorstand) }));
    const d = await leitung.patch(`/documents/${doc.id}`, { audience: staffOnly });
    expect(d.status).toBe(200);
    expect(await d.json()).toMatchObject({ id: doc.id, audience: staffOnly });
    expect((await leitung.get(`/documents/${doc.id}`)).status).toBe(404);

    const input = { title: 'Info', body: 'Text', publish: true };
    const a = await json(t.vorstand.post('/announcements', input));
    const saved = await leitung.put(`/announcements/${a.id}`, { ...input, audience: staffOnly });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ id: a.id, audience: staffOnly });
    expect((await leitung.get(`/announcements/${a.id}`)).status).toBe(404);
  });
});

describe('Document types', () => {
  it('no key twice, none empty', async () => {
    const t = await kita();
    const types = (await json(t.vorstand.get('/documents/types'))) as any[];
    const strip = ({ documents: _, ...x }: any) => x;
    const first = strip(types[0]);
    const twice = await t.vorstand.put('/documents/types', { types: [first, { ...first, label: 'Noch einer' }] });
    expect(twice.status).toBe(400);
    expect(await twice.json()).toEqual({ error: 'Jede Dokumentart darf nur einmal vorkommen' });
    expect((await t.vorstand.put('/documents/types', { types: [{ ...first, key: '' }] })).status).toBe(400);
    expect(await json(t.vorstand.get('/documents/types'))).toEqual(types);
  });
});

describe('Announcement recipients', () => {
  it('a role without the right to read gets neither mail nor a place in the statistics', async () => {
    const t = await kita();
    const { matrix } = await json(t.vorstand.get('/settings/permissions'));
    const guardians = matrix.erziehungsberechtigt.filter((p: string) => p !== 'announcements.view');
    const res = await t.vorstand.put('/settings/permissions', { matrix: { ...matrix, erziehungsberechtigt: guardians } });
    expect(res.status).toBe(200);
    const a = await json(t.vorstand.post('/announcements', { title: 'Nur für Leser', body: 'Geheim', publish: true }));
    const names = a.stats.people.map((p: any) => p.name);
    expect(names).toContain('anna');
    expect(names).not.toContain('eb');
    await t.app.outbox.flush();
    const to = t.mailer.sent.filter((m) => m.subject === 'Nur für Leser').flatMap((m) => m.to);
    expect(to).toContain('anna@test.local');
    expect(to).not.toContain('eb@test.local');
    expect(await json(t.eb.get('/notifications'))).toEqual({ items: [], unread: 0 });
  });
});

describe('Several requests at once', () => {
  it('one vote per person in a single-choice poll, and none lost to a change of the poll', async () => {
    const t = await kita();
    const input = { title: 'Fest', body: 'Wann?', publish: true };
    const poll = { options: ['Fr', 'Sa', 'So'] };
    const a = await json(t.vorstand.post('/announcements', { ...input, poll }));
    const options = a.poll.options.map((o: any) => o.id) as number[];
    expect(await statuses(options.map((o) => t.eb.post(`/announcements/${a.id}/vote`, { optionIds: [o] })))).toEqual([200, 200, 200]);
    expect(await t.db.select().from(pollVotes).all()).toHaveLength(1);

    // either the vote was first and the poll stays, or the poll was first and the old answer is unknown
    const b = await json(t.vorstand.post('/announcements', { ...input, poll }));
    const [vote, change] = await Promise.all([
      t.eb.post(`/announcements/${b.id}/vote`, { optionIds: [b.poll.options[0].id] }),
      t.vorstand.put(`/announcements/${b.id}`, { ...input, poll: { options: ['Mo', 'Di'] } }),
    ]);
    expect([[200, 409], [400, 200]]).toContainEqual([vote.status, change.status]);
    expect((await json(t.vorstand.get(`/announcements/${b.id}`))).poll.voters).toBe(vote.status === 200 ? 1 : 0);
  });

  it('new versions get different numbers', async () => {
    const t = await kita();
    const doc = await json(t.vorstand.post('/documents', { title: 'Konzept', fileId: await file(t.vorstand) }));
    const files = [await file(t.vorstand), await file(t.vorstand), await file(t.vorstand)];
    expect(await statuses(files.map((fileId) => t.vorstand.post(`/documents/${doc.id}/versions`, { fileId })))).toEqual([201, 201, 201]);
    expect((await json(t.vorstand.get(`/documents/${doc.id}`))).versions.map((v: any) => v.version)).toEqual([4, 3, 2, 1]);
  });

  it('one file belongs to one document, also when it still has to be encrypted', async () => {
    const t = await kita();
    for (const target of [{}, { childId: t.mia }]) {
      const fileId = await file(t.vorstand);
      const res = await statuses([1, 2, 3].map((i) => t.vorstand.post('/documents', { ...target, title: `Dokument ${i}`, fileId })));
      expect(res).toEqual([201, 400, 400]);
      expect(await t.db.select().from(documentVersions).where(eq(documentVersions.fileId, fileId)).all()).toHaveLength(1);
    }
    const about = (await t.db.select().from(documents).all()).find((d) => d.childId === t.mia)!;
    const d = await json(t.vorstand.get(`/documents/${about.id}`));
    expect(d.current.file.encrypted).toBe(true);
    // readable after encryption, by the team only
    expect(await (await t.vorstand.get(`/files/${d.current.file.id}`)).text()).toBe('Hallo');
    expect((await t.eb.get(`/files/${d.current.file.id}`)).status).toBe(404);
  });
});

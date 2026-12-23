import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { PW, setup } from './helpers.js';

async function kita() {
  const t = await setup();
  await t.createUser({ email: 'mia@test.local', name: 'mia', password: PW, roles: ['vereinsmitglied', 'erziehungsberechtigt'] });
  return {
    ...t,
    vorstand: await t.as('vorstand@test.local'),
    anna: await t.as('anna@test.local'),
    eb: await t.as('eb@test.local'),
    mia: await t.as('mia@test.local'),
  };
}

const titles = async (c: any) => (await (await c.get('/wiki')).json()).pages.map((p: any) => p.title).sort();

describe('Wiki', () => {
  it('tree of pages: top level needs wiki.manage, subpages inherit who may read and edit', async () => {
    const t = await kita();
    expect((await t.anna.post('/wiki', { title: 'X' })).status).toBe(403); // top level
    const families = await (await t.vorstand.post('/wiki', { title: 'Für neue Familien', body: '# Willkommen' })).json();
    const team = await (
      await t.vorstand.post('/wiki', { title: 'Team', audience: [{ kind: 'rolle', roleKey: 'mitarbeiter' }], editAudience: [{ kind: 'rolle', roleKey: 'mitarbeiter' }] })
    ).json();
    expect(team.audience).toEqual([{ kind: 'rolle', roleKey: 'mitarbeiter' }]);

    // a subpage inherits: families don't see a team page
    const routine = await (await t.anna.post('/wiki', { parentId: team.id, title: 'Morgenkreis', body: 'Ablauf' })).json();
    expect(routine.effectiveAudience).toEqual([{ kind: 'rolle', roleKey: 'mitarbeiter' }]);
    expect(await titles(t.eb)).toEqual(['Für neue Familien']);
    expect(await titles(t.anna)).toEqual(['Für neue Familien', 'Morgenkreis', 'Team']);
    expect((await t.eb.get(`/wiki/${routine.id}`)).status).toBe(404);

    // editing: a member may edit an unrestricted page for families, not the team's; guardians who aren't members can't
    expect((await (await t.mia.get(`/wiki/${families.id}`)).json()).canEdit).toBe(true);
    expect((await (await t.eb.get(`/wiki/${families.id}`)).json()).canEdit).toBe(false);
    expect((await t.eb.put(`/wiki/${families.id}`, { title: 'x', body: 'y', baseVersion: 1 })).status).toBe(403);
    expect((await t.mia.post('/wiki', { parentId: team.id, title: 'Y' })).status).toBe(404);
  });

  it('saving checks the version, history, restoring', async () => {
    const t = await kita();
    const p = await (await t.vorstand.post('/wiki', { title: 'Schließdienst', body: 'Fenster zu' })).json();
    const v2 = await (await t.anna.put(`/wiki/${p.id}`, { title: 'Schließdienst', body: 'Fenster zu\nLicht aus', baseVersion: 1, summary: 'Licht ergänzt' })).json();
    expect(v2).toMatchObject({ version: 2, updatedByName: 'anna' });
    // edited at the same time, based on version 1: conflict
    const conflict = await t.mia.put(`/wiki/${p.id}`, { title: 'Schließdienst', body: 'Alarm an', baseVersion: 1 });
    expect(conflict.status).toBe(409);
    // saving without changes creates no version
    expect((await (await t.anna.put(`/wiki/${p.id}`, { title: 'Schließdienst', body: 'Fenster zu\nLicht aus', baseVersion: 2 })).json()).version).toBe(2);

    const revs = await (await t.anna.get(`/wiki/${p.id}/revisions`)).json();
    expect(revs.map((r: any) => [r.version, r.authorName, r.summary])).toEqual([
      [2, 'anna', 'Licht ergänzt'],
      [1, 'vorstand', 'Seite angelegt'],
    ]);
    expect((await (await t.anna.get(`/wiki/${p.id}/revisions/1`)).json()).body).toBe('Fenster zu');

    const restored = await (await t.anna.post(`/wiki/${p.id}/restore`, { version: 1, baseVersion: 2 })).json();
    expect(restored).toMatchObject({ version: 3, body: 'Fenster zu' });
    expect((await (await t.anna.get(`/wiki/${p.id}/revisions`)).json())[0].summary).toBe('Version 1 wiederhergestellt');
  });

  it('settings: move without cycles, change permissions, delete only without subpages', async () => {
    const t = await kita();
    const a = await (await t.vorstand.post('/wiki', { title: 'A' })).json();
    const b = await (await t.vorstand.post('/wiki', { parentId: a.id, title: 'B' })).json();
    expect((await t.vorstand.patch(`/wiki/${a.id}/settings`, { parentId: b.id })).status).toBe(400);
    expect((await t.anna.patch(`/wiki/${b.id}/settings`, { parentId: null })).status).toBe(403);
    await t.vorstand.patch(`/wiki/${a.id}/settings`, { audience: [{ kind: 'rolle', roleKey: 'vorstand' }] });
    expect(await titles(t.anna)).toEqual([]);
    expect((await t.vorstand.del(`/wiki/${a.id}`)).status).toBe(409);
    expect((await t.vorstand.del(`/wiki/${b.id}`)).status).toBe(204);
    expect((await t.vorstand.del(`/wiki/${a.id}`)).status).toBe(204);
  });

  it('changing one setting keeps the others: position, readers, editors', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const staff = [{ kind: 'rolle', roleKey: 'mitarbeiter' }];
    const page = await (await vorstand.post('/wiki', { title: 'Team', audience: staff, editAudience: staff })).json();
    expect(await (await vorstand.patch(`/wiki/${page.id}/settings`, { sortOrder: 3 })).json()).toMatchObject({ audience: staff, editAudience: staff });
    expect(await (await vorstand.patch(`/wiki/${page.id}/settings`, { audience: [] })).json()).toMatchObject({ audience: null, editAudience: staff });
  });

  it('images only for readers of the page; search and comments', async () => {
    const t = await kita();
    const team = await (await t.vorstand.post('/wiki', { title: 'Team intern', audience: [{ kind: 'rolle', roleKey: 'mitarbeiter' }] })).json();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const up = await (await t.anna.upload('plan.png', png, 'image/png')).json();
    const pdf = await (await t.anna.upload('x.pdf', '%PDF-1.4 test', 'application/pdf')).json();
    expect((await t.anna.post(`/wiki/${team.id}/images`, { fileId: pdf.id })).status).toBe(400);
    expect((await t.anna.post(`/wiki/${team.id}/images`, { fileId: up.id })).status).toBe(201);
    expect((await t.anna.get(`/files/${up.id}`)).status).not.toBe(404);
    expect((await t.eb.get(`/files/${up.id}`)).status).toBe(404);

    await t.anna.put(`/wiki/${team.id}`, { title: 'Team intern', body: 'Die Notfallnummer der Hausverwaltung steht am Kühlschrank.', baseVersion: 1 });
    const hits = async (c: any) => (await (await c.get('/search?q=hausverwaltung')).json()).find((g: any) => g.kind === 'wiki')?.hits ?? [];
    expect((await hits(t.anna))[0]).toMatchObject({ title: 'Team intern', link: `/wiki/${team.id}` });
    expect((await hits(t.anna))[0].subtitle).toContain('Hausverwaltung');
    expect(await hits(t.eb)).toEqual([]);

    expect((await t.anna.post(`/subjects/${team.subjectId}/comments`, { body: 'Danke!' })).status).toBe(201);
    expect((await t.eb.get(`/subjects/${team.subjectId}/comments`)).status).toBe(404);
  });

  it('reordering and moving by dragging (needs wiki.manage)', async () => {
    const t = await kita();
    const mk = async (title: string, parentId: number | null = null) => (await (await t.vorstand.post('/wiki', { title, parentId })).json()).id as number;
    const a = await mk('A');
    const b = await mk('B');
    const c = await mk('C');
    const order = async (parentId: number | null) =>
      (await (await t.vorstand.get('/wiki')).json()).pages.filter((p: any) => p.parentId === parentId).sort((x: any, y: any) => x.sortOrder - y.sortOrder).map((p: any) => p.title);
    expect(await order(null)).toEqual(['A', 'B', 'C']);
    expect((await t.anna.post(`/wiki/${c}/move`, { parentId: null, beforeId: a })).status).toBe(403);

    await t.vorstand.post(`/wiki/${c}/move`, { parentId: null, beforeId: a }); // C before A
    expect(await order(null)).toEqual(['C', 'A', 'B']);
    await t.vorstand.post(`/wiki/${c}/move`, { parentId: null, beforeId: null }); // to the end
    expect(await order(null)).toEqual(['A', 'B', 'C']);
    await t.vorstand.post(`/wiki/${b}/move`, { parentId: a, beforeId: null }); // B becomes a subpage of A
    expect(await order(null)).toEqual(['A', 'C']);
    expect(await order(a)).toEqual(['B']);
    expect((await t.vorstand.post(`/wiki/${a}/move`, { parentId: b })).status).toBe(400); // no cycle
    expect((await t.vorstand.post(`/wiki/${c}/move`, { parentId: null, beforeId: 99999 })).status).toBe(400);
  });

  it('watchers hear about changes, at most once per half hour', async () => {
    const t = await kita();
    const p = await (await t.vorstand.post('/wiki', { title: 'Putzplan', body: 'Mo: Küche' })).json();
    const wikiNotes = async (c: any) => (await (await c.get('/notifications')).json()).items.filter((n: any) => n.kind === 'wiki.changed');
    await t.anna.put(`/wiki/${p.id}`, { title: 'Putzplan', body: 'Mo: Küche\nDi: Bad', baseVersion: 1, summary: 'Dienstag ergänzt' });
    expect(await wikiNotes(t.vorstand)).toEqual([expect.objectContaining({ category: 'wiki', title: 'anna hat „Putzplan“ geändert', body: 'Dienstag ergänzt', link: `/wiki/${p.id}` })]);
    expect(await wikiNotes(t.anna)).toEqual([]); // not the person who made the change
    await t.anna.put(`/wiki/${p.id}`, { title: 'Putzplan', body: 'Mo: Küche\nDi: Bad\nMi: Flur', baseVersion: 2 });
    expect(await wikiNotes(t.vorstand)).toHaveLength(1); // no second one within the half hour
    // the board edits: Anna, watching since her own change, is told
    await t.vorstand.put(`/wiki/${p.id}`, { title: 'Putzplan', body: 'neu', baseVersion: 3 });
    expect(await wikiNotes(t.anna)).toHaveLength(1);
  });

  it('others see who is editing; backlinks', async () => {
    const t = await kita();
    const a = await (await t.vorstand.post('/wiki', { title: 'Abholung' })).json();
    await t.vorstand.post('/wiki', { title: 'Tagesablauf', body: 'Nach dem Mittag: siehe [[abholung|Abholregeln]].' });
    await t.vorstand.post('/wiki', { title: 'Team intern', body: 'auch [[Abholung]]', audience: [{ kind: 'rolle', roleKey: 'vorstand' }] });

    expect((await t.eb.post(`/wiki/${a.id}/editing`, {})).status).toBe(403); // not allowed to edit
    expect((await (await t.anna.post(`/wiki/${a.id}/editing`, {})).json()).editingBy).toEqual([]);
    const seen = await (await t.vorstand.get(`/wiki/${a.id}`)).json();
    expect(seen.editingBy).toEqual([{ id: t.users.anna.id, name: 'anna' }]);
    expect((await (await t.anna.get(`/wiki/${a.id}`)).json()).editingBy).toEqual([]); // not yourself
    await t.anna.post(`/wiki/${a.id}/editing`, { active: false });
    expect((await (await t.vorstand.get(`/wiki/${a.id}`)).json()).editingBy).toEqual([]);

    // backlinks only from pages you may see
    expect((await (await t.vorstand.get(`/wiki/${a.id}`)).json()).linkedFrom.map((x: any) => x.title)).toEqual(['Tagesablauf', 'Team intern']);
    expect((await (await t.anna.get(`/wiki/${a.id}`)).json()).linkedFrom.map((x: any) => x.title)).toEqual(['Tagesablauf']);
  });

  it('media library: images of visible pages, reuse, remove only once no page uses them', async () => {
    const t = await kita();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const a = await (await t.vorstand.post('/wiki', { title: 'Garten' })).json();
    const b = await (await t.vorstand.post('/wiki', { title: 'Ausflüge' })).json();
    const intern = await (await t.vorstand.post('/wiki', { title: 'Intern', audience: [{ kind: 'rolle', roleKey: 'vorstand' }] })).json();
    const img = await (await t.anna.upload('beet.png', png, 'image/png')).json();
    await t.anna.post(`/wiki/${a.id}/images`, { fileId: img.id });
    await t.anna.put(`/wiki/${a.id}`, { title: 'Garten', body: `![beet](/api/files/${img.id}?inline=1)`, baseVersion: 1 });
    const secret = await (await t.vorstand.upload('plan.png', png, 'image/png')).json();
    await t.vorstand.post(`/wiki/${intern.id}/images`, { fileId: secret.id });

    // the library shows only images of visible pages
    const annaMedia = await (await t.anna.get('/wiki/media')).json();
    expect(annaMedia.map((m: any) => m.name)).toEqual(['beet.png']);
    expect(annaMedia[0]).toMatchObject({ inUse: true, uploadedByName: 'anna', pages: [{ id: a.id, title: 'Garten', inUse: true }] });
    expect((await (await t.vorstand.get('/wiki/media')).json()).map((m: any) => m.name).sort()).toEqual(['beet.png', 'plan.png']);

    // reuse an image of a visible page, not of an invisible one
    expect((await t.anna.post(`/wiki/${b.id}/images`, { fileId: img.id })).status).toBe(201);
    expect((await t.anna.post(`/wiki/${b.id}/images`, { fileId: secret.id })).status).toBe(400);

    // remove: needs wiki.manage, and no page may use it
    expect((await t.anna.del(`/wiki/media/${img.id}`)).status).toBe(403);
    const blocked = await t.vorstand.del(`/wiki/media/${img.id}`);
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).error).toContain('Garten');
    await t.anna.put(`/wiki/${a.id}`, { title: 'Garten', body: 'ohne Bild', baseVersion: 2 });
    expect((await t.vorstand.del(`/wiki/media/${img.id}`)).status).toBe(204);
    expect((await (await t.anna.get('/wiki/media')).json())).toEqual([]);
    // without a page only for the person who uploaded it, until the cleanup removes the file
    expect((await t.vorstand.get(`/files/${img.id}`)).status).toBe(404);
  });

  it('automatic saves: one version per ten minutes and person, watchers hear once it has settled', async () => {
    const t = await kita();
    const p = await (await t.vorstand.post('/wiki', { title: 'Essensplan', body: 'Mo' })).json();
    let version = 1;
    const save = async (c: any, body: string, extra: object = { autosave: true }) => {
      const res = await c.put(`/wiki/${p.id}`, { title: 'Essensplan', body, baseVersion: version, ...extra });
      expect(res.status).toBe(200);
      version = (await res.json()).version;
    };
    const versions = async () => (await (await t.anna.get(`/wiki/${p.id}/revisions`)).json()).map((r: any) => [r.version, r.authorName]);
    const notes = async (c: any) => (await (await c.get('/notifications')).json()).items.filter((n: any) => n.kind === 'wiki.changed');

    await save(t.anna, 'Mo, Di');
    await save(t.anna, 'Mo, Di, Mi');
    // one version, but the number went up: an editor based on 2 is out of date
    expect(await versions()).toEqual([[3, 'anna'], [1, 'vorstand']]);
    expect((await t.vorstand.put(`/wiki/${p.id}`, { title: 'Essensplan', body: 'x', baseVersion: 2, autosave: true })).status).toBe(409);
    expect((await (await t.anna.get(`/wiki/${p.id}/revisions/1`)).json()).body).toBe('Mo');

    // somebody else, a version with a note, and one older than ten minutes stay
    await save(t.mia, 'Mo, Di, Mi, Do');
    await save(t.mia, 'Woche', { summary: 'Ganze Woche' });
    await save(t.mia, 'Woche 1');
    await t.db.run(sql`UPDATE wiki_revisions SET created_at = datetime('now', '-11 minutes')`);
    await save(t.mia, 'Woche 2');
    expect(await versions()).toEqual([[7, 'mia'], [6, 'mia'], [5, 'mia'], [4, 'mia'], [3, 'anna'], [1, 'vorstand']]);

    // the save with a note was told at once; then nobody again within half an hour
    expect(await notes(t.vorstand)).toHaveLength(1);
    await t.runJob('wiki.settled');
    expect(await notes(t.vorstand)).toHaveLength(1);
    const q = await (await t.vorstand.post('/wiki', { title: 'Putzplan' })).json();
    await t.anna.put(`/wiki/${q.id}`, { title: 'Putzplan', body: 'Küche', baseVersion: 1, autosave: true });
    const about = async () => (await notes(t.vorstand)).filter((n: any) => n.link === `/wiki/${q.id}`);
    expect(await about()).toEqual([]);
    await t.runJob('wiki.settled');
    expect(await about()).toEqual([expect.objectContaining({ title: 'anna hat „Putzplan“ geändert' })]);
    await t.runJob('wiki.settled');
    expect(await about()).toHaveLength(1);
  });

  it('trash: gone for everyone, back to its place, for good after 30 days', async () => {
    const t = await kita();
    const staff = [{ kind: 'rolle', roleKey: 'mitarbeiter' }];
    const team = await (await t.vorstand.post('/wiki', { title: 'Team', audience: staff })).json();
    const page = await (await t.vorstand.post('/wiki', { parentId: team.id, title: 'Schlüsselliste', body: 'Tresor' })).json();
    await t.anna.post(`/subjects/${page.subjectId}/comments`, { body: 'stimmt' });
    expect((await t.anna.del(`/wiki/${page.id}`)).status).toBe(403);
    expect((await t.vorstand.del(`/wiki/${page.id}`)).status).toBe(204);

    for (const c of [t.anna, t.vorstand]) {
      expect((await c.get(`/wiki/${page.id}`)).status).toBe(404);
      expect((await c.get(`/wiki/${page.id}/revisions`)).status).toBe(404);
      expect((await c.get(`/subjects/${page.subjectId}/comments`)).status).toBe(404);
      expect((await (await c.get('/search?q=tresor')).json()).some((g: any) => g.kind === 'wiki')).toBe(false);
    }
    expect((await t.anna.get('/wiki/trash')).status).toBe(403);
    const trash = async () => (await t.vorstand.get('/wiki/trash')).json();
    expect(await trash()).toEqual([expect.objectContaining({ id: page.id, title: 'Schlüsselliste', parentTitle: 'Team', deletedByName: 'vorstand' })]);

    // at another place the page would lose who may read it, so the page above has to come first
    await t.vorstand.del(`/wiki/${team.id}`);
    expect((await t.vorstand.post(`/wiki/trash/${page.id}/restore`)).status).toBe(409);
    expect((await t.vorstand.del(`/wiki/trash/${team.id}`)).status).toBe(409);
    expect((await t.vorstand.post(`/wiki/trash/${team.id}/restore`)).status).toBe(200);
    expect(await (await t.vorstand.post(`/wiki/trash/${page.id}/restore`)).json()).toMatchObject({ parentId: team.id, body: 'Tresor', effectiveAudience: staff });
    expect((await t.eb.get(`/wiki/${page.id}`)).status).toBe(404);
    expect((await (await t.anna.get(`/subjects/${page.subjectId}/comments`)).json()).comments).toHaveLength(1);

    // only what is in the trash can be deleted for good
    expect((await t.vorstand.del(`/wiki/trash/${page.id}`)).status).toBe(404);
    await t.vorstand.del(`/wiki/${page.id}`);
    expect((await t.vorstand.del(`/wiki/trash/${page.id}`)).status).toBe(204);

    const old = await (await t.vorstand.post('/wiki', { parentId: team.id, title: 'Alt' })).json();
    await t.vorstand.del(`/wiki/${old.id}`);
    await t.vorstand.del(`/wiki/${team.id}`);
    const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    await t.runJob('wiki.empty_trash', { date: inDays(29) });
    expect(await trash()).toHaveLength(2);
    await t.runJob('wiki.empty_trash', { date: inDays(32) });
    expect(await trash()).toEqual([]);
  });

  it('a hidden page stays hidden in the trash', async () => {
    const t = await kita();
    const mine = await (await t.vorstand.post('/wiki', { title: 'Nur ich', audience: [{ kind: 'person', userId: t.users.vorstand.id }] })).json();
    await t.vorstand.del(`/wiki/${mine.id}`);
    expect(await (await t.vorstand.get('/wiki/trash')).json()).toHaveLength(1);
    await t.createUser({ email: 'zwei@test.local', name: 'zwei', password: PW, roles: ['vorstand'] });
    const other = await t.as('zwei@test.local');
    expect(await (await other.get('/wiki/trash')).json()).toEqual([]);
    expect((await other.post(`/wiki/trash/${mine.id}/restore`)).status).toBe(404);
    expect((await other.del(`/wiki/trash/${mine.id}`)).status).toBe(404);
  });

  it('templates and what the tree offers', async () => {
    const t = await kita();
    const p = await (await t.vorstand.post('/wiki', { title: 'Checkliste Ausflug' })).json();
    expect((await t.anna.patch(`/wiki/${p.id}/settings`, { isTemplate: true })).status).toBe(403);
    expect(await (await t.vorstand.patch(`/wiki/${p.id}/settings`, { isTemplate: true })).json()).toMatchObject({ isTemplate: true });
    expect(await (await t.vorstand.patch(`/wiki/${p.id}/settings`, { sortOrder: 1 })).json()).toMatchObject({ isTemplate: true });
    const row = async (c: any) => (await (await c.get('/wiki')).json()).pages[0];
    expect(await row(t.anna)).toMatchObject({ isTemplate: true, canEdit: true });
    expect(await row(t.eb)).toMatchObject({ isTemplate: true, canEdit: false });
  });

  it('links by number: titles only for those who may see the record, backlinks survive a new title', async () => {
    const t = await kita();
    const event = await (await t.vorstand.post('/events', { title: 'Vorstandssitzung', startDate: '2027-03-10', endDate: '2027-03-10', allDay: true, audience: [{ kind: 'rolle', roleKey: 'vorstand' }] })).json();
    const links = [`termin:${event.id}`, 'termin:99999', 'aufgabe:1', 'person:1', 'Abholung'];
    const labels = async (c: any) => (await c.post('/wiki/link-labels', { links })).json();
    expect(await labels(t.vorstand)).toEqual([expect.objectContaining({ target: `termin:${event.id}`, title: 'Vorstandssitzung' })]);
    expect(await labels(t.eb)).toEqual([]);

    const a = await (await t.vorstand.post('/wiki', { title: 'Abholung' })).json();
    await t.vorstand.post('/wiki', { title: 'Tagesablauf', body: `siehe [[wiki:${a.id}]], [[termin:${event.id}]]` });
    await t.vorstand.put(`/wiki/${a.id}`, { title: 'Abholen', body: '', baseVersion: 1 });
    expect((await (await t.anna.get(`/wiki/${a.id}`)).json()).linkedFrom.map((x: any) => x.title)).toEqual(['Tagesablauf']);
    const hit = (await (await t.anna.get('/search?q=tagesablauf')).json()).find((g: any) => g.kind === 'wiki').hits[0];
    expect(hit.subtitle).toBe('siehe ,');
  });
});

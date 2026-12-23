import { describe, expect, it } from 'vitest';
import { addDays, today } from '@bollerwagen/shared/dates';
import { eq, sql } from 'drizzle-orm';
import { auditLog, events, users } from './schema/index.js';
import { setup } from './helpers.js';

async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  const sonnen = await (await vorstand.post('/groups', { name: 'Sonnen' })).json();
  const mia = (await (await vorstand.post('/families/children', { firstName: 'Mia', lastName: 'Müller', groupId: sonnen.id })).json()).id;
  const mats = (await (await vorstand.post('/families/children', { firstName: 'Mats', lastName: 'Muster' })).json()).id;
  await vorstand.put(`/families/children/${mia}/guardians/${t.users.eb.id}`, {});
  await vorstand.post(`/families/children/${mia}/pickup`, { name: 'Oma Hilde' });
  return { ...t, vorstand, sonnen, mia, mats, eb: await t.as('eb@test.local'), anna: await t.as('anna@test.local'), ben: await t.as('ben@test.local'), admin: await t.as('admin@test.local') };
}

const find = async (c: any, q: string) => {
  const res = await c.get(`/search?q=${encodeURIComponent(q)}`);
  expect(res.status).toBe(200);
  const groups = (await res.json()) as { kind: string; hits: { title: string; subtitle: string | null; link: string }[] }[];
  return Object.fromEntries(groups.map((g) => [g.kind, g.hits]));
};

describe('Global search', () => {
  it('parts of words, typos, ranking', async () => {
    const t = await kita();
    await t.vorstand.post('/events', { title: 'Sommerfest', startDate: '2027-06-05' });
    await t.vorstand.post('/events', { title: 'Elternabend Sonnen', startDate: '2027-03-01', location: 'Turnhalle' });
    await t.vorstand.post('/events', { title: 'Fest der Laternen', startDate: '2027-11-11' });
    // part of a word in the title and in other fields
    expect((await find(t.anna, 'fest')).termin?.map((h) => h.title)).toEqual(['Fest der Laternen', 'Sommerfest']); // start of the title first
    expect((await find(t.anna, 'abend')).termin?.map((h) => h.title)).toEqual(['Elternabend Sonnen']);
    expect((await find(t.anna, 'halle')).termin?.map((h) => h.title)).toEqual(['Elternabend Sonnen']);
    // several words: all have to match, across fields
    expect((await find(t.anna, 'eltern turn')).termin?.map((h) => h.title)).toEqual(['Elternabend Sonnen']);
    expect((await find(t.anna, 'eltern sommer')).termin).toBeUndefined();
    // typos, if there is nothing else
    expect((await find(t.anna, 'sommerfst')).termin?.map((h) => h.title)).toEqual(['Sommerfest']);
    expect((await find(t.anna, 'elternabnd')).termin?.map((h) => h.title)).toEqual(['Elternabend Sonnen']);
    // a fuzzy match in the title comes before one in other fields (place "Kita-Garten")
    await t.vorstand.post('/events', { title: 'Laternenumzug', startDate: '2027-11-12', location: 'Kita-Garten' });
    await t.vorstand.post('/events', { title: 'Gartentag', startDate: '2027-04-10' });
    expect((await find(t.anna, 'gartentg')).termin?.map((h) => h.title)).toEqual(['Gartentag', 'Laternenumzug']);
    // groups with better hits first: the event has "Sonnen" in its title, Mia only through her group
    const groups = (await (await t.anna.get('/search?q=sonnen')).json()) as { kind: string }[];
    expect(groups[0]!.kind).toBe('termin');
  });

  it('the index follows changes, deletions and writes without the API', async () => {
    const t = await kita();
    const ev = await (await t.vorstand.post('/events', { title: 'Laternenumzug', startDate: '2027-11-11' })).json();
    expect((await find(t.anna, 'laterne')).termin).toHaveLength(1);
    await t.vorstand.put(`/events/${ev.id}`, { title: 'Martinsumzug', startDate: '2027-11-11' });
    expect((await find(t.anna, 'laterne')).termin).toBeUndefined();
    expect((await find(t.anna, 'martin')).termin).toHaveLength(1);
    // straight into the database, as background jobs do: triggers notice the change
    await t.db.update(events).set({ title: 'Lichterfest' }).where(eq(events.id, ev.id)).run();
    expect((await find(t.anna, 'licht')).termin).toHaveLength(1);
    await t.vorstand.del(`/events/${ev.id}`);
    expect((await find(t.anna, 'licht')).termin).toBeUndefined();
    // rebuilding gives the same result
    await t.runJob('search.rebuild');
    expect((await find(t.anna, 'mia')).kind).toHaveLength(1);
    // the deleted event is gone from the index, its audit entry isn't
    const left = await t.db.all<[number]>(sql`SELECT count(*) AS n FROM search_fts f JOIN search_docs d ON d.rowid = f.rowid WHERE search_fts MATCH 'licht' AND d.kind = 'termin'`);
    expect(left).toEqual([[0]]);
  });

  it('audit entries are found as well', async () => {
    const t = await kita();
    await find(t.vorstand, 'mia'); // index prepared
    await t.db.insert(auditLog).values({ at: new Date().toISOString(), actorName: 'System', action: 'x', entityType: 'x', summary: 'Nachtlauf abgeschlossen' }).run();
    expect((await find(t.vorstand, 'nachtlauf')).protokoll?.map((h) => h.title)).toEqual(['Nachtlauf abgeschlossen']);
    // ranked lower: the event comes before the audit entry, although both titles match
    await t.vorstand.post('/events', { title: 'Nachtlauf im Park', startDate: '2027-06-05' });
    const groups = (await (await t.vorstand.get('/search?q=nachtlauf')).json()) as { kind: string }[];
    expect(groups.map((g) => g.kind)).toEqual(['termin', 'protokoll']);
  });

  it('children: guardians find only their own, the team all, including people allowed to pick up', async () => {
    const t = await kita();
    expect((await t.eb.get('/search?q=m')).status).toBe(400);
    const eb = await find(t.eb, 'mu');
    expect(eb.kind).toEqual([{ id: t.mia, title: 'Mia Müller', subtitle: 'Sonnen', link: '/meine-kinder' }]);
    expect(eb.person).toBeUndefined();

    const anna = await find(t.anna, 'mu');
    expect(anna.kind!.map((h) => h.title)).toEqual(['Mats Muster', 'Mia Müller']);
    expect(anna.kind![1]!.link).toBe(`/kinder/${t.mia}`);
    const hilde = await find(t.anna, 'hilde');
    expect(hilde.kind).toEqual([expect.objectContaining({ title: 'Mia Müller', subtitle: 'Sonnen · Abholung: Oma Hilde' })]);
  });

  it('people only if their page is allowed', async () => {
    const t = await kita();
    // the team (families.view) finds guardians, but no colleagues
    expect((await find(t.anna, 'eb')).person?.map((h) => h.link)).toEqual([`/personen/${t.users.eb.id}`]);
    expect((await find(t.anna, 'ben')).person).toBeUndefined();
    // admin finds everybody
    expect((await find(t.admin, 'ben')).person?.map((h) => h.title)).toEqual(['ben']);
    // guardians find nobody
    expect((await find(t.eb, 'anna')).person).toBeUndefined();
  });

  it('events, announcements and folders by audience or participation', async () => {
    const t = await kita();
    const ev = await (await t.vorstand.post('/events', { title: 'Gespräch Probezeit', isPrivate: true, startDate: '2027-03-02', allDay: false, startTime: '13:00', participantIds: [t.users.anna.id] })).json();
    expect((await find(t.anna, 'probezeit')).termin).toEqual([expect.objectContaining({ id: ev.id, link: `/kalender?termin=${ev.id}`, subtitle: '02.03.2027' })]);
    expect((await find(t.ben, 'probezeit')).termin).toBeUndefined();

    await t.vorstand.post('/announcements', { title: 'Team-Info Fortbildung', body: 'x', audience: [{ kind: 'rolle', roleKey: 'mitarbeiter' }], publish: true });
    await t.vorstand.post('/announcements', { title: 'Entwurf Fortbildung', body: 'x', audience: [] });
    expect((await find(t.anna, 'fortbildung')).mitteilung?.map((h) => h.title)).toEqual(['Team-Info Fortbildung']);
    expect((await find(t.eb, 'fortbildung')).mitteilung).toBeUndefined();
    const subs = (await find(t.vorstand, 'fortbildung')).mitteilung!.map((h) => h.subtitle);
    expect(subs).toContain('Entwurf');
    expect(subs.find((x) => x !== 'Entwurf')).toMatch(/^\d\d\.\d\d\.\d{4} · vorstand$/);

    await t.vorstand.post('/documents/folders', { name: 'Vorstand intern', audience: [{ kind: 'rolle', roleKey: 'vorstand' }] });
    expect((await find(t.vorstand, 'intern')).ordner?.map((h) => h.title)).toEqual(['Vorstand intern']);
    expect((await find(t.eb, 'intern')).ordner).toBeUndefined();
  });

  it('applications only for the admissions team', async () => {
    const t = await kita();
    await t.app.request('/api/admissions/public/apply', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.99.1.1' },
      body: JSON.stringify({
        childFirstName: 'Ida',
        childLastName: 'Neu',
        childBirthDate: '2025-02-01',
        desiredStart: '2027-08-01',
        careHours: 35,
        contactName: 'Nora Neu',
        contactEmail: 'nora@example.org',
        consent: true,
      }),
    });
    expect((await find(t.vorstand, 'nora')).bewerbung).toEqual([expect.objectContaining({ title: 'Ida Neu', subtitle: 'eingegangen · Nora Neu' })]);
    expect((await find(t.anna, 'nora')).bewerbung).toBeUndefined();
  });
  it('families link straight to the family; hour accounts only for those who plan duties', async () => {
    const t = await kita();
    const fam = (await (await t.vorstand.get('/families/households')).json()).find((f: any) => f.children.some((k: any) => k.id === t.mia));
    expect((await find(t.anna, 'mia')).familie).toEqual([expect.objectContaining({ id: fam.id, link: `/familien?familie=${fam.id}` })]);
    const account = (await find(t.vorstand, 'mia')).stundenkonto!;
    expect(account).toEqual([expect.objectContaining({ id: fam.id, title: fam.name, link: `/dienste/konten?familie=${fam.id}` })]);
    expect(account[0]!.subtitle).toMatch(/^\d{4}\/\d\d: 0 von 20 Std\. · 20 offen$/);
    expect((await find(t.anna, 'mia')).stundenkonto).toBeUndefined();
    expect((await find(t.eb, 'mia')).stundenkonto).toBeUndefined();
  });

  it('family duties: coming slots by type, group and family, the next one first', async () => {
    const t = await kita();
    const fam = (await (await t.vorstand.get('/families/households')).json()).find((f: any) => f.children.some((k: any) => k.id === t.mia));
    const cleaning = (await (await t.vorstand.post('/duties/types', { name: 'Putzdienst', defaultMinutes: 120, capacity: 2 })).json()).id;
    const kitchen = (await (await t.vorstand.post('/duties/types', { name: 'Putzen Küche', defaultMinutes: 120, capacity: 1 })).json()).id;
    const d = today();
    const later = (await (await t.vorstand.post('/duties/slots', { typeId: cleaning, date: addDays(d, 9) })).json()).id;
    const sooner = (await (await t.vorstand.post('/duties/slots', { typeId: kitchen, date: addDays(d, 2), groupId: t.sonnen.id, startTime: '16:00' })).json()).id;
    await t.vorstand.post('/duties/slots', { typeId: cleaning, date: addDays(d, -3) }); // over
    await t.vorstand.post(`/duties/slots/${later}/assign`, { familyId: fam.id });

    const hits = (await find(t.eb, 'putz')).dienst!;
    expect(hits.map((h) => h.link)).toEqual([`/dienste?dienst=${sooner}`, `/dienste?dienst=${later}`]); // by date, not by alphabet
    expect(hits[0]!.subtitle).toMatch(/^\w\w \d\d\.\d\d\.\d{4}, 16:00 · Sonnen · 1 frei$/);
    expect((await find(t.eb, 'sonnen')).dienst?.map((h) => h.title)).toEqual(['Putzen Küche']);
    expect((await find(t.vorstand, fam.name)).dienst?.map((h) => h.title)).toEqual(['Putzdienst']);
    // nothing without rights for duties (admin is a technical role), nor with the area switched off
    expect((await find(t.admin, 'putzdienst')).dienst).toBeUndefined();
    await t.vorstand.put('/settings/modules', { off: ['elterndienste'] });
    expect((await find(t.eb, 'putzdienst')).dienst).toBeUndefined();
  });

  it('the audit log needs its permission, newest first, with a link to the entry', async () => {
    const t = await kita();
    await t.vorstand.post('/events', { title: 'Sommerfest', startDate: '2027-06-01' });
    await t.vorstand.post('/events', { title: 'Laternenfest', startDate: '2027-11-11' });
    const log = (await (await t.vorstand.get('/audit')).json()) as { id: number; summary: string }[];
    expect(log.length).toBeGreaterThan(1);
    const own = (await find(t.vorstand, 'vorstand')).protokoll;
    expect(own?.length).toBe(log.length);
    expect(own![0]!.link).toBe(`/protokoll?eintrag=${log[0]!.id}`);
    expect(own![0]!.subtitle).toMatch(/^\d\d\.\d\d\.\d{4} · vorstand$/);
    expect((await find(t.anna, 'vorstand')).protokoll).toBeUndefined();
  });
});

describe('Search: people and index', () => {
  it('people by permission; parts of words, short words only at the start of a word, typos, ranking', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const [anna, eb, admin] = [await t.as('anna@test.local'), await t.as('eb@test.local'), await t.as('admin@test.local')];
    const mk = (name: string, email: string, roles: string[]) => t.createUser({ name, email, roles });
    const guardian = await mk('Jörg Großmann', 'jg@example.org', ['erziehungsberechtigt']);
    await mk('Ärmel Großmann', 'ae@example.org', ['erziehungsberechtigt']);
    await mk('Zoe Großmann', 'zoe@example.org', ['erziehungsberechtigt']);
    const colleague = await mk('Grossmann Tina', 'tina@example.org', ['mitarbeiter']);

    const names = async (c: typeof anna, q: string) => (await find(c, q)).person?.map((h) => h.title);
    // start of the title first, then in German alphabetical order
    expect(await names(admin, 'GROSSMANN')).toEqual(['Grossmann Tina', 'Ärmel Großmann', 'Jörg Großmann', 'Zoe Großmann']);
    // the team sees guardians, no colleagues; guardians see nobody
    expect(await names(anna, 'grossmann')).toEqual(['Ärmel Großmann', 'Jörg Großmann', 'Zoe Großmann']);
    expect(await names(eb, 'grossmann')).toBeUndefined();
    expect(await names(anna, 'jorg gross')).toEqual(['Jörg Großmann']);
    expect(await names(anna, 'jörg tina')).toBeUndefined();
    expect(await names(anna, 'ossman')).toHaveLength(3); // part of a word
    expect(await names(anna, 'an')).toBeUndefined(); // two characters: only the start of a word
    expect(await names(anna, 'grosmann')).toHaveLength(3); // typo
    expect((await find(anna, 'jg@example')).person).toEqual([{ id: guardian.id, title: 'Jörg Großmann', subtitle: 'jg@example.org', link: `/personen/${guardian.id}` }]);
    // special characters are no query language
    expect((await anna.get(`/search?q=${encodeURIComponent('" OR *')}`)).status).toBe(200);
    expect(await (await anna.get(`/search?q=${encodeURIComponent('%%')}`)).json()).toEqual([]);
    for (const q of ['', '?q=', '?q=a', '?q=%20a%20', `?q=${'x'.repeat(101)}`]) expect((await anna.get(`/search${q}`)).status).toBe(400);
    expect((await t.app.request('/api/search?q=anna')).status).toBe(401);

    // deactivated: only for those who manage accounts, with a hint
    await vorstand.patch(`/users/${guardian.id}`, { active: false });
    expect(await names(anna, 'jörg')).toBeUndefined();
    expect((await find(admin, 'jörg')).person?.[0]?.subtitle).toBe('jg@example.org · deaktiviert');
    expect(await names(admin, 'tina')).toEqual([colleague.name]);
  });

  it('the index follows renaming, deleting, writes without the API, and rebuilding', async () => {
    const t = await setup();
    const admin = await t.as('admin@test.local');
    const p = await t.createUser({ name: 'Petra Laterne', email: 'p@example.org', roles: ['erziehungsberechtigt'] });
    const count = async (q: string) => (await find(admin, q)).person?.length ?? 0;
    expect(await count('laterne')).toBe(1);
    await t.db.update(users).set({ name: 'Petra Martin' }).where(eq(users.id, p.id)).run();
    expect([await count('laterne'), await count('martin')]).toEqual([0, 1]);
    await t.runJob('search.rebuild');
    expect(await count('martin')).toBe(1);
    await t.db.delete(users).where(eq(users.id, p.id)).run();
    expect(await count('martin')).toBe(0);
  });

  it('more than five hits are cut; audit log only with its permission, newest first, after everything else', async () => {
    const t = await setup();
    const [vorstand, anna] = [await t.as('vorstand@test.local'), await t.as('anna@test.local')];
    for (let i = 1; i <= 6; i++) await t.createUser({ name: `Nachtlauf ${i}`, email: `n${i}@example.org`, roles: ['erziehungsberechtigt'] });
    await find(vorstand, 'nachtlauf'); // index prepared
    for (const n of ['eins', 'zwei']) await t.db.insert(auditLog).values({ at: '2027-06-01T10:00:00.000Z', action: 'x', entityType: 'x', summary: `Nachtlauf ${n}` }).run();
    const groups = (await (await vorstand.get('/search?q=nachtlauf')).json()) as { kind: string; label: string; more: boolean; hits: { title: string; subtitle: string }[] }[];
    expect(groups.map((g) => [g.kind, g.label, g.hits.length, g.more])).toEqual([['person', 'Personen', 5, true], ['protokoll', 'Protokoll', 2, false]]);
    expect(groups[1]!.hits.map((h) => [h.title, h.subtitle])).toEqual([['Nachtlauf zwei', '01.06.2027 · System'], ['Nachtlauf eins', '01.06.2027 · System']]);
    expect((await find(anna, 'nachtlauf')).protokoll).toBeUndefined();
    expect(await (await anna.get('/attention')).json()).toEqual([]);
    expect((await t.app.request('/api/attention')).status).toBe(401);
  });
});

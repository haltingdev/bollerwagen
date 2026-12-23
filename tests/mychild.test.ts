import { describe, expect, it } from 'vitest';
import { addMonths, today as localToday } from '@bollerwagen/shared/dates';
import { appSettings, auditLog } from './schema/index.js';
import { children } from './schema/families.js';
import { eq } from 'drizzle-orm';
import { PW, setup } from './helpers.js';
import { childConsents } from './schema/families.js';

/** Mia (Sonnen) with eb and maria in one family; alex, separated, in a family of his own */
async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  const sonnen = await (await vorstand.post('/groups', { name: 'Sonnen' })).json();
  const maria = await t.createUser({ email: 'maria@test.local', name: 'maria', password: PW, roles: ['erziehungsberechtigt'] });
  const alex = await t.createUser({ email: 'alex@test.local', name: 'alex', password: PW, roles: ['erziehungsberechtigt'] });
  const mia = (await (await vorstand.post('/families/children', { firstName: 'Mia', lastName: 'Müller', birthDate: '2022-05-01', startDate: '2024-08-01', groupId: sonnen.id, careHours: 35 })).json()).id;
  await vorstand.put(`/families/children/${mia}/guardians/${t.users.eb.id}`, { relation: 'Mutter' });
  await vorstand.put(`/families/children/${mia}/guardians/${maria.id}`, { relation: 'Mutter' });
  // living apart: a family of its own with the same child
  const fam = await (await vorstand.post('/families/households', { name: 'Familie Alex' })).json();
  await vorstand.put(`/families/households/${fam.id}/members/${alex.id}`, {});
  await vorstand.put(`/families/households/${fam.id}/children/${mia}`);
  await vorstand.put(`/families/children/${mia}/guardians/${alex.id}`, { relation: 'Vater' });
  await vorstand.put(`/vacation/staff/${t.users.anna.id}/groups/${sonnen.id}`, { kind: 'stamm' });
  await (await t.as('maria@test.local')).patch('/my/profile', { phone: '0171 111' });
  await (await t.as('alex@test.local')).patch('/my/profile', { phone: '0172 222' });
  return { ...t, vorstand, sonnen, mia, eb: await t.as('eb@test.local'), alex: await t.as('alex@test.local'), anna: await t.as('anna@test.local') };
}

describe('My children', () => {
  it('overview: group, guardians, contact details of other guardians only if both share', async () => {
    const t = await kita();
    const [k] = await (await t.eb.get('/my/children')).json();
    expect(k).toMatchObject({ firstName: 'Mia', careHours: 35, group: { name: 'Sonnen' }, team: [{ name: 'anna' }] });
    const g = Object.fromEntries(k.guardians.map((x: any) => [x.name, x]));
    expect(g.eb.me).toBe(true);
    // by default nobody shares: only name and relation, even within a family
    expect(g.maria).toMatchObject({ phone: null, email: null });
    expect(g.alex).toMatchObject({ phone: null, email: null, relation: 'Vater' });
    // the fixed consent for health data is always part of it
    expect(k.consents.map((c: any) => c.kind)).toEqual(['fotos_intern', 'fotos_extern', 'gesundheit']);
    expect(k.consents.map((c: any) => c.granted)).toEqual([null, null, null]);
    // next events as the family sees them: no team events, even for board members with a child
    const today = localToday();
    await t.vorstand.post('/events', { title: 'Sommerfest', startDate: today });
    await t.vorstand.post('/events', { title: 'Teamsitzung', startDate: today, audience: [{ kind: 'rolle', roleKey: 'mitarbeiter' }] });
    const kidV = (await (await t.vorstand.post('/families/children', { firstName: 'Ida', lastName: 'V', groupId: t.sonnen.id })).json()).id;
    await t.vorstand.put(`/families/children/${kidV}/guardians/${t.users.vorstand.id}`, {});
    const [ida] = await (await t.vorstand.get('/my/children')).json();
    expect(ida.upcoming.map((i: any) => i.title)).toEqual(['Sommerfest']);
    // team and strangers have no children here
    expect((await t.anna.get('/my/children')).status).toBe(403);
  });

  it('kinds of consent: only photos by default; add, rename, archive instead of delete', async () => {
    const t = await kita();
    const kinds = await (await t.vorstand.get('/settings/consent-kinds')).json();
    expect(kinds.map((k: any) => k.label)).toEqual(['Fotos in der Kita', 'Fotos nach außen']);
    expect((await t.eb.get('/settings/consent-kinds')).status).toBe(403);
    expect((await t.eb.put('/settings/consent-kinds', { kinds: [] })).status).toBe(403);

    // new kind: a unique key made from the label
    const added = await (await t.vorstand.put('/settings/consent-kinds', { kinds: [...kinds, { label: 'Sonnencreme & Zecken', hint: 'Team darf eincremen' }] })).json();
    expect(added.map((k: any) => k.key)).toEqual(['fotos_intern', 'fotos_extern', 'sonnencreme_zecken']);
    expect((await t.vorstand.put('/settings/consent-kinds', { kinds: [...added, { label: 'sonnencreme & zecken' }] })).status).toBe(400);
    expect((await t.vorstand.put('/settings/consent-kinds', { kinds: [{ key: 'gibtsnicht', label: 'X' }] })).status).toBe(400);
    let mine = (await (await t.eb.get('/my/children')).json())[0].consents;
    expect(mine.map((c: any) => c.label)).toEqual(['Fotos in der Kita', 'Fotos nach außen', 'Sonnencreme & Zecken', 'Gesundheitsangaben (Allergien, Hinweise)']);

    // answered: can't be deleted, but renamed and archived
    await t.eb.post(`/my/children/${t.mia}/consents`, { answers: { sonnencreme_zecken: true } });
    const withoutIt = added.filter((k: any) => k.key !== 'sonnencreme_zecken');
    expect((await t.vorstand.put('/settings/consent-kinds', { kinds: withoutIt })).status).toBe(409);
    const archived = await (await t.vorstand.put('/settings/consent-kinds', { kinds: [...withoutIt, { key: 'sonnencreme_zecken', label: 'Sonnencreme', archived: true }] })).json();
    expect(archived.find((k: any) => k.key === 'sonnencreme_zecken')).toMatchObject({ label: 'Sonnencreme', archived: true, answers: 1 });
    // archived: the answer stays visible under the new name, answering again is refused
    mine = (await (await t.eb.get('/my/children')).json())[0].consents;
    expect(mine.find((c: any) => c.kind === 'sonnencreme_zecken')).toMatchObject({ label: 'Sonnencreme', archived: true, granted: true });
    const detail = await (await t.anna.get(`/families/children/${t.mia}`)).json();
    expect(detail.consents.map((c: any) => c.kind)).toContain('sonnencreme_zecken');

    // kinds without answers can be deleted and don't show up as archived
    expect((await t.vorstand.put('/settings/consent-kinds', { kinds: [archived[0], archived[2]] })).status).toBe(200);
    mine = (await (await t.eb.get('/my/children')).json())[0].consents;
    expect(mine.map((c: any) => c.kind)).toEqual(['fotos_intern', 'sonnencreme_zecken', 'gesundheit']);
    expect((await t.eb.post(`/my/children/${t.mia}/consents`, { answers: { fotos_extern: true } })).status).toBe(400);
  });

  it('answers to kinds that are no longer configured stay visible as archived', async () => {
    const t = await kita();
    await t.db.insert(childConsents).values({ childId: t.mia, kind: 'ausfluege', granted: true, changedAt: new Date().toISOString() }).run();
    const kinds = await (await t.vorstand.get('/settings/consent-kinds')).json();
    expect(kinds.at(-1)).toMatchObject({ key: 'ausfluege', label: 'Ausflüge', archived: true, answers: 1 });
    const mine = (await (await t.eb.get('/my/children')).json())[0].consents;
    expect(mine.find((c: any) => c.kind === 'ausfluege')).toMatchObject({ archived: true, granted: true });
    // asking again: take it out of the archive
    const restored = await (await t.vorstand.put('/settings/consent-kinds', { kinds: kinds.map((k: any) => ({ ...k, archived: false })) })).json();
    expect(restored.map((k: any) => k.key)).toEqual(['fotos_intern', 'fotos_extern', 'ausfluege']);
  });

  it('consents: given once, then locked; revoking works at once, granting needs a request', async () => {
    const t = await kita();
    const after = await (await t.eb.post(`/my/children/${t.mia}/consents`, { answers: { fotos_intern: true, fotos_extern: false } })).json();
    expect(after.find((c: any) => c.kind === 'fotos_intern')).toMatchObject({ granted: true, changedBy: 'eb' });
    // locked: can't be answered again, not by the other guardian either
    expect((await t.eb.post(`/my/children/${t.mia}/consents`, { answers: { fotos_intern: false } })).status).toBe(409);
    expect((await (await t.as('maria@test.local')).post(`/my/children/${t.mia}/consents`, { answers: { fotos_extern: true } })).status).toBe(409);
    // open kinds can be answered later, including new ones
    const kinds = await (await t.vorstand.get('/settings/consent-kinds')).json();
    await t.vorstand.put('/settings/consent-kinds', { kinds: [...kinds, { label: 'Ausflüge', hint: 'außerhalb des Geländes' }] });
    expect((await t.eb.post(`/my/children/${t.mia}/consents`, { answers: { ausfluege: true } })).status).toBe(200);
    expect((await t.eb.post(`/my/children/${t.mia}/consents`, { answers: { unbekannt: true } })).status).toBe(400);
    // only your own children
    const other = (await (await t.vorstand.post('/families/children', { firstName: 'Tom', lastName: 'X' })).json()).id;
    expect((await t.eb.post(`/my/children/${other}/consents`, { answers: { fotos_intern: true } })).status).toBe(404);

    // revoking works at once, head and board are informed
    const revoked = await (await t.eb.post(`/my/children/${t.mia}/consents/fotos_intern/revoke`)).json();
    expect(revoked.find((c: any) => c.kind === 'fotos_intern').granted).toBe(false);
    expect((await (await t.vorstand.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'child.consentRevoked' });
    expect((await t.eb.post(`/my/children/${t.mia}/consents/fotos_intern/revoke`)).status).toBe(409);

    // from no to yes only by request; stays "no" until it is confirmed
    const reqs = await (await t.eb.post(`/my/children/${t.mia}/consents/fotos_extern/request`)).json();
    expect(reqs[0]).toMatchObject({ consentKind: 'fotos_extern', status: 'offen' });
    expect((await t.eb.post(`/my/children/${t.mia}/consents/fotos_extern/request`)).status).toBe(409); // requested already
    expect((await t.eb.post(`/my/children/${t.mia}/consents/ausfluege/request`)).status).toBe(409); // granted already
    let detail = await (await t.anna.get(`/families/children/${t.mia}`)).json();
    expect(detail.consents.find((c: any) => c.kind === 'fotos_extern').granted).toBe(false);
    await t.vorstand.post(`/families/change-requests/${reqs[0].id}`, { status: 'erledigt' });
    detail = await (await t.anna.get(`/families/children/${t.mia}`)).json();
    expect(detail.consents.find((c: any) => c.kind === 'fotos_extern')).toMatchObject({ granted: true, changedBy: 'eb' });
    expect((await t.vorstand.post(`/families/change-requests/${reqs[0].id}`, { status: 'erledigt' })).status).toBe(409);
    expect((await (await t.vorstand.get('/audit?entityType=child')).json()).map((e: any) => e.action)).toEqual(['child.consent', 'child.consentRevoked', 'child.consent', 'child.consent']);
  });

  it('contacts: pick-up and emergency', async () => {
    const t = await kita();
    await t.eb.post(`/families/children/${t.mia}/pickup`, { name: 'Oma Gisela', phone: '0221', isEmergency: true });
    await t.eb.post(`/families/children/${t.mia}/pickup`, { name: 'Nachbar', canPickUp: false, isEmergency: true });
    const [k] = await (await t.eb.get('/my/children')).json();
    expect(k.contacts.map((c: any) => [c.name, c.canPickUp, c.isEmergency])).toEqual([
      ['Nachbar', false, true],
      ['Oma Gisela', true, true],
    ]);
  });

  it('change request → head and board notified → done → feedback', async () => {
    const t = await kita();
    const list = await (await t.eb.post(`/my/children/${t.mia}/change-requests`, { message: 'Betreuung ab März 45 Stunden' })).json();
    expect(list[0]).toMatchObject({ status: 'offen', requestedByName: 'eb' });
    const n = (await (await t.vorstand.get('/notifications')).json()).items[0];
    expect(n).toMatchObject({ kind: 'child.changeRequest', title: 'Änderungswunsch zu Mia Müller', link: `/kinder/${t.mia}` });
    expect(await (await t.anna.get('/families/change-requests')).json()).toHaveLength(1);
    expect((await t.anna.post(`/families/change-requests/${list[0].id}`, { status: 'erledigt' })).status).toBe(403);
    await t.vorstand.post(`/families/change-requests/${list[0].id}`, { status: 'erledigt', response: 'Ist eingetragen' });
    expect((await (await t.eb.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'child.changeRequestHandled', body: 'Ist eingetragen' });
    expect(await (await t.anna.get('/families/change-requests')).json()).toHaveLength(0);
  });

  it('change your own contact details', async () => {
    const t = await kita();
    const p = await (await t.eb.patch('/my/profile', { phone: '030 123', city: 'Köln' })).json();
    expect(p).toMatchObject({ phone: '030 123', city: 'Köln' });
    expect((await (await t.eb.get('/my/profile')).json()).phone).toBe('030 123');
  });
});

describe('Calendar subscription (iCal)', () => {
  it('create, fetch without sign-in, same rights as in the calendar, renew and revoke', async () => {
    const t = await kita();
    const today = localToday();
    await t.vorstand.post('/events', { title: 'Sommerfest', startDate: today });
    await t.vorstand.post('/events', { title: 'Teamsitzung', startDate: today, audience: [{ kind: 'rolle', roleKey: 'mitarbeiter' }] });
    expect(await (await t.eb.get('/calendar/feed')).json()).toEqual({ active: false });
    const { url, webcal } = await (await t.eb.post('/calendar/feed')).json();
    expect(webcal.startsWith('webcal://')).toBe(true);
    const path = new URL(url).pathname;

    const res = await t.app.request(path);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/calendar');
    const ics = await res.text();
    expect(ics).toContain('SUMMARY:Sommerfest');
    expect(ics).not.toContain('Teamsitzung'); // not for guardians
    expect((await (await t.eb.get('/calendar/feed')).json()).lastUsedAt).toBeTruthy();

    // renewed: the old link is invalid
    await t.eb.post('/calendar/feed');
    expect((await t.app.request(path)).status).toBe(404);
    await t.eb.del('/calendar/feed');
    expect(await (await t.eb.get('/calendar/feed')).json()).toEqual({ active: false });
    expect((await t.app.request('/api/ical/kurz.ics')).status).toBe(404);
  });

  it('allergies and notes need consent (Art. 9 GDPR); revoking deletes at once; voucher and integration status only by the Kita', async () => {
    const t = await kita();
    // no consent
    expect((await t.eb.patch(`/my/children/${t.mia}/care-info`, { allergies: 'Erdnüsse', careNotes: null })).status).toBe(409);
    // give consent (Art. 9(2)(h) GDPR)
    expect((await t.eb.post(`/my/children/${t.mia}/health-consent`, { granted: true })).status).toBe(200);
    const r = await t.eb.patch(`/my/children/${t.mia}/care-info`, { allergies: 'Erdnüsse', careNotes: 'Mittagsschlaf mit Kuscheltier' });
    expect(r.status).toBe(200);
    const mine = (await (await t.eb.get('/my/children')).json())[0];
    expect(mine).toMatchObject({ allergies: 'Erdnüsse', careNotes: 'Mittagsschlaf mit Kuscheltier' });
    expect(mine.voucher).toBeUndefined();
    expect((await (await t.vorstand.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'child.careInfo', link: `/kinder/${t.mia}` });
    // child of others
    const other = (await (await t.vorstand.post('/families/children', { firstName: 'Tom', lastName: 'T' })).json()).id;
    expect((await t.eb.patch(`/my/children/${other}/care-info`, { allergies: 'x', careNotes: null })).status).toBe(404);

    // the Kita maintains voucher and integration status and sees the allergies
    expect((await t.vorstand.patch(`/families/children/${t.mia}`, { voucher: '8 Std. Elementar', integrationStatus: true })).status).toBe(200);
    const child = await (await t.vorstand.get(`/families/children/${t.mia}`)).json();
    expect(child).toMatchObject({ voucher: '8 Std. Elementar', integrationStatus: true, allergies: 'Erdnüsse' });
    // no consent for this child: the Kita can't enter allergies either
    expect((await t.vorstand.patch(`/families/children/${other}`, { allergies: 'Nüsse' })).status).toBe(409);

    // revoking deletes allergies and notes at once (Art. 7(3) GDPR)
    expect((await t.eb.post(`/my/children/${t.mia}/health-consent`, { granted: false })).status).toBe(200);
    const afterRevoke = (await (await t.eb.get('/my/children')).json())[0];
    expect(afterRevoke.allergies).toBeNull();
    expect(afterRevoke.careNotes).toBeNull();
    // refused again
    expect((await t.eb.patch(`/my/children/${t.mia}/care-info`, { allergies: 'x', careNotes: null })).status).toBe(409);
  });

  it('staff without health.view see no allergies of a child', async () => {
    const t = await kita();
    await t.eb.post(`/my/children/${t.mia}/health-consent`, { granted: true });
    await t.eb.patch(`/my/children/${t.mia}/care-info`, { allergies: 'Erdnüsse', careNotes: null });
    // staff have health.view by default
    const withHealth = await (await t.anna.get(`/families/children/${t.mia}`)).json();
    expect(withHealth.allergies).toBe('Erdnüsse');
    expect(withHealth.consents.map((c: any) => c.kind)).toContain('gesundheit');
    // take health.view away from staff
    const perms = await (await t.vorstand.get('/settings/permissions')).json();
    const mitarbeiter = (perms.matrix.mitarbeiter ?? []).filter((p: string) => p !== 'health.view');
    await t.vorstand.put('/settings/permissions', { matrix: { ...perms.matrix, mitarbeiter } });
    // neither allergies nor the consent for health data
    const withoutHealth = await (await t.anna.get(`/families/children/${t.mia}`)).json();
    expect(withoutHealth.allergies).toBeNull();
    expect(withoutHealth.careNotes).toBeNull();
    expect(withoutHealth.consents.map((c: any) => c.kind)).not.toContain('gesundheit');
    // the list is filtered, too
    const list = await (await t.anna.get('/families/children')).json();
    expect(JSON.stringify(list)).not.toContain('Erdnüsse');
    // the board still has health.view
    const v = await (await t.vorstand.get(`/families/children/${t.mia}`)).json();
    expect(v.allergies).toBe('Erdnüsse');
  });

  it('retention: allergies and notes are deleted healthRetentionMonths after the child left', async () => {
    const t = await kita();
    await t.eb.post(`/my/children/${t.mia}/health-consent`, { granted: true });
    await t.eb.patch(`/my/children/${t.mia}/care-info`, { allergies: 'Erdnüsse', careNotes: 'Notfallset' });
    // left 4 months ago
    const leavingDate = addMonths(localToday(), -4);
    await t.vorstand.patch(`/families/children/${t.mia}`, { endDate: leavingDate });
    // 3 months by default: due
    const n = await t.runJob('families.health_retention', { date: localToday() });
    expect(n).toBe(1);
    const child = await (await t.vorstand.get(`/families/children/${t.mia}`)).json();
    expect(child.allergies).toBeNull();
    expect(child.careNotes).toBeNull();
    // the child itself stays
    expect(child.firstName).toBe('Mia');
    // nothing left to delete
    expect(await t.runJob('families.health_retention', { date: localToday() })).toBe(0);
    // no period without a leaving date
    await t.vorstand.patch(`/families/children/${t.mia}`, { endDate: null });
    await t.eb.post(`/my/children/${t.mia}/health-consent`, { granted: true });
    await t.eb.patch(`/my/children/${t.mia}/care-info`, { allergies: 'Laktose', careNotes: null });
    expect(await t.runJob('families.health_retention', { date: addMonths(localToday(), 24) })).toBe(0);
  });

  it('the audit log contains no health data, neither from changes nor from revoking', async () => {
    const t = await kita();
    await t.eb.post(`/my/children/${t.mia}/health-consent`, { granted: true });
    await t.eb.patch(`/my/children/${t.mia}/care-info`, { allergies: 'Erdnüsse', careNotes: 'Notfallset' });
    await t.vorstand.patch(`/families/children/${t.mia}`, { allergies: 'Erdnüsse, Sesam' });
    await t.eb.post(`/my/children/${t.mia}/health-consent`, { granted: false });
    const log = await (await t.vorstand.get(`/audit?entityType=child&entityId=${t.mia}`)).json();
    const text = JSON.stringify(log);
    expect(text).not.toContain('Erdnüsse');
    expect(text).not.toContain('Notfallset');
    expect(text).toContain('(vertraulich)');
  });

  it('migration: a stored permission matrix gets health.view and health.manage, old audit entries are redacted', async () => {
    const t = await kita();
    // a matrix from before the permissions for health data
    const perms = await (await t.vorstand.get('/settings/permissions')).json();
    const strip = (l: string[]) => l.filter((p) => !p.startsWith('health.'));
    const old = Object.fromEntries(Object.entries(perms.matrix as Record<string, string[]>).map(([r, l]) => [r, strip(l)]));
    await t.vorstand.put('/settings/permissions', { matrix: old });
    await t.db.insert(auditLog).values({ at: new Date().toISOString(), action: 'child.careInfo', entityType: 'child', entityId: String(t.mia), summary: 'alt', changes: JSON.stringify({ allergies: [null, 'Erdnüsse'] }) }).run();
    await t.db.delete(appSettings).where(eq(appSettings.key, 'migration.healthData.v1')).run();
    await t.runJob('families.migrate_health');
    const after = (await (await t.vorstand.get('/settings/permissions')).json()).matrix;
    expect(after.mitarbeiter).toContain('health.view');
    expect(after.mitarbeiter).not.toContain('health.manage');
    expect(after.leitung).toEqual(expect.arrayContaining(['health.view', 'health.manage']));
    expect(after.erziehungsberechtigt ?? []).not.toContain('health.view');
    expect(JSON.stringify(await t.db.select().from(auditLog).all())).not.toContain('Erdnüsse');
    // runs only once: health.view stays removed if removed later
    await t.vorstand.put('/settings/permissions', { matrix: { ...after, mitarbeiter: strip(after.mitarbeiter) } });
    await t.runJob('families.migrate_health');
    expect((await (await t.vorstand.get('/settings/permissions')).json()).matrix.mitarbeiter).not.toContain('health.view');
  });

  it('old data without consent: the Kita can delete, but not enter; nothing without health.manage', async () => {
    const t = await kita();
    await t.db.update(children).set({ allergies: 'Erdnüsse', careNotes: 'alt' }).where(eq(children.id, t.mia)).run();
    expect((await t.vorstand.patch(`/families/children/${t.mia}`, { allergies: 'Sesam' })).status).toBe(409);
    // without health.manage not even deleting
    const perms = await (await t.vorstand.get('/settings/permissions')).json();
    await t.vorstand.put('/settings/permissions', { matrix: { ...perms.matrix, vorstand: perms.matrix.vorstand.filter((p: string) => p !== 'health.manage') } });
    expect((await t.vorstand.patch(`/families/children/${t.mia}`, { allergies: null })).status).toBe(403);
    expect((await t.vorstand.patch(`/families/children/${t.mia}`, { voucher: 'x' })).status).toBe(200); // other fields still work
    await t.vorstand.put('/settings/permissions', { matrix: perms.matrix });
    expect((await t.vorstand.patch(`/families/children/${t.mia}`, { allergies: null, careNotes: null })).status).toBe(200);
    const child = await (await t.vorstand.get(`/families/children/${t.mia}`)).json();
    expect(child).toMatchObject({ allergies: null, careNotes: null });
  });

  it('"gesundheit" is reserved: no custom kind with this key, and not through the general consent routes', async () => {
    const t = await kita();
    const kinds = (await (await t.vorstand.get('/settings/consent-kinds')).json()) as { key: string; label: string }[];
    const saved = await (await t.vorstand.put('/settings/consent-kinds', { kinds: [...kinds, { label: 'Gesundheit' }] })).json();
    expect(saved.map((k: { key: string }) => k.key)).toContain('gesundheit_2');
    expect((await t.eb.post(`/my/children/${t.mia}/consents`, { answers: { gesundheit: true } })).status).toBe(400);
    await t.eb.post(`/my/children/${t.mia}/health-consent`, { granted: true });
    await t.eb.patch(`/my/children/${t.mia}/care-info`, { allergies: 'Erdnüsse', careNotes: null });
    expect((await t.eb.post(`/my/children/${t.mia}/consents/gesundheit/revoke`)).status).toBe(400);
    expect((await (await t.eb.get('/my/children')).json())[0].allergies).toBe('Erdnüsse');
    const consents = (await (await t.eb.get('/my/children')).json())[0].consents.filter((c: { kind: string }) => c.kind === 'gesundheit');
    expect(consents).toHaveLength(1);
    // settings don't list "gesundheit" as a kind, not even archived, and saving without it works
    const after = (await (await t.vorstand.get('/settings/consent-kinds')).json()) as { key: string }[];
    expect(after.map((k) => k.key)).not.toContain('gesundheit');
    expect((await t.vorstand.put('/settings/consent-kinds', { kinds: after })).status).toBe(200);
  });
});

describe('Sharing between guardians', () => {
  const contactsOf = async (who: any) => Object.fromEntries(((await (await who.get('/my/children')).json())[0].guardians as any[]).map((x) => [x.name, x.phone]));

  it('mutual: only if both share; switching off works at once for both', async () => {
    const t = await kita();
    const maria = await t.as('maria@test.local');
    expect(await (await t.eb.get('/my/sharing')).json()).toEqual({ shares: false, blocked: false });
    await t.eb.put('/my/sharing', { shares: true });
    // only one side shares: nobody sees anything
    expect((await contactsOf(t.eb)).maria).toBeNull();
    expect((await contactsOf(maria)).eb).toBeNull();
    await maria.put('/my/sharing', { shares: true });
    expect((await contactsOf(t.eb)).maria).toBe('0171 111');
    expect((await contactsOf(t.eb)).alex).toBeNull(); // alex doesn't share
    // alex shares nothing, so he sees nothing of eb, although eb shares
    expect((await contactsOf(t.alex)).eb).toBeNull();
    await maria.put('/my/sharing', { shares: false });
    expect((await contactsOf(t.eb)).maria).toBeNull();
    const log = (await (await t.vorstand.get('/audit?entityType=user')).json()).map((e: any) => e.action);
    expect(log.filter((a: string) => a === 'guardian.sharing_changed')).toHaveLength(3);
  });

  it('reports, contacts, change requests and documents of the other only if both share; the team sees everything', async () => {
    const t = await kita();
    const today = localToday();
    const r = await (await t.alex.post('/attendance/reports', { childId: t.mia, kind: 'abholung', startDate: today, time: '15:00', pickupName: 'Neue Partnerin' })).json();
    await t.alex.post(`/families/children/${t.mia}/pickup`, { name: 'Partnerin', phone: '0160' });
    await t.vorstand.post(`/families/children/${t.mia}/pickup`, { name: 'Oma', phone: '0221' });
    await t.alex.post(`/my/children/${t.mia}/change-requests`, { message: 'Neue Adresse von alex' });
    // eb sees nothing of alex, but the entry of the Kita
    expect(await (await t.eb.get('/attendance/reports')).json()).toEqual([]);
    expect((await (await t.eb.get(`/families/children/${t.mia}/pickup`)).json()).map((p: any) => p.name)).toEqual(['Oma']);
    const [k] = await (await t.eb.get('/my/children')).json();
    expect(k.contacts.map((p: any) => p.name)).toEqual(['Oma']);
    expect(k.changeRequests).toEqual([]);
    const [mine] = await (await t.eb.get('/attendance/my-children')).json();
    expect(mine.reports).toEqual([]);
    expect(mine.pickupPersons.map((p: any) => p.name)).toEqual(['Oma']);
    // can't change or cancel the other's report, nor delete the other's contact
    expect((await t.eb.post(`/attendance/reports/${r.id}/cancel`)).status).toBe(403);
    const pid = (await (await t.alex.get(`/families/children/${t.mia}/pickup`)).json()).find((p: any) => p.name === 'Partnerin').id;
    expect((await t.eb.del(`/families/children/${t.mia}/pickup/${pid}`)).status).toBe(404);
    // the team sees everything
    expect((await (await t.anna.get(`/families/children/${t.mia}/pickup`)).json()).map((p: any) => p.name)).toEqual(['Oma', 'Partnerin']);
    expect((await (await t.vorstand.get('/attendance/reports')).json()).map((x: any) => x.id)).toEqual([r.id]);
    // both share: visible
    await t.eb.put('/my/sharing', { shares: true });
    await t.alex.put('/my/sharing', { shares: true });
    expect((await (await t.eb.get('/attendance/reports')).json()).map((x: any) => x.pickupBy)).toEqual(['Neue Partnerin']);
    expect((await (await t.eb.get('/my/children')).json())[0].changeRequests).toHaveLength(1);
  });

  it('list of families: e-mail of other members only if both share', async () => {
    const t = await kita();
    const fam = await (await t.eb.get('/families/households/mine')).json();
    const maria = fam[0].members.find((m: any) => m.name === 'maria');
    expect(maria.email).toBeNull();
    expect(fam[0].members.find((m: any) => m.name === 'eb').email).toBe('eb@test.local');
  });

  it('block on sharing: only head and board; switches sharing off and keeps it off, even when lifted', async () => {
    const t = await kita();
    const maria = await t.as('maria@test.local');
    await t.eb.put('/my/sharing', { shares: true });
    await maria.put('/my/sharing', { shares: true });
    expect((await t.anna.put(`/families/guardians/${t.users.eb.id}/sharing-block`, { note: 'x' })).status).toBe(403);
    const s = await (await t.vorstand.put(`/families/guardians/${t.users.eb.id}/sharing-block`, { note: 'Gewaltschutzanordnung' })).json();
    expect(s).toMatchObject({ shares: false, blocked: true, blockNote: 'Gewaltschutzanordnung' });
    expect((await contactsOf(maria)).eb).toBeNull();
    expect((await contactsOf(t.eb)).maria).toBeNull();
    expect(await (await t.eb.get('/my/sharing')).json()).toEqual({ shares: false, blocked: true });
    expect((await t.eb.put('/my/sharing', { shares: true })).status).toBe(409);
    // the team sees state and block at the child
    const detail = await (await t.anna.get(`/families/children/${t.mia}`)).json();
    expect(detail.guardians.find((g: any) => g.userId === t.users.eb.id).sharing).toMatchObject({ blocked: true, blockNote: 'Gewaltschutzanordnung' });
    await t.vorstand.del(`/families/guardians/${t.users.eb.id}/sharing-block`);
    expect(await (await t.eb.get('/my/sharing')).json()).toEqual({ shares: false, blocked: false });
    // the reason is not in the audit log
    const log = await (await t.vorstand.get('/audit?entityType=user')).json();
    expect(log.map((e: any) => e.action)).toEqual(expect.arrayContaining(['guardian.sharing_blocked', 'guardian.sharing_unblocked']));
    expect(JSON.stringify(log)).not.toContain('Gewaltschutz');
  });
});

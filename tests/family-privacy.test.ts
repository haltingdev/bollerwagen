/** What guardians may learn about each other, and changes that must happen completely or not at all. */
import { describe, expect, it } from 'vitest';
import { PW, setup } from './helpers.js';

/** Mia with two guardians, eb and alex, who live apart and do not share their details */
async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  const alexUser = await t.createUser({ email: 'alex@test.local', name: 'alex', password: PW, roles: ['erziehungsberechtigt'] });
  const mia = (await (await vorstand.post('/families/children', { firstName: 'Mia', lastName: 'Müller' })).json()).id as number;
  await vorstand.put(`/families/children/${mia}/guardians/${t.users.eb.id}`, {});
  await vorstand.put(`/families/children/${mia}/guardians/${alexUser.id}`, {});
  return { ...t, vorstand, mia, eb: await t.as('eb@test.local'), alex: await t.as('alex@test.local') };
}

describe('Guardians without mutual sharing', () => {
  it('replies to changes do not show what the other guardian asked for or decided', async () => {
    const t = await kita();
    await t.alex.post(`/my/children/${t.mia}/change-requests`, { message: 'Neue geheime Adresse' });
    await t.alex.post(`/my/children/${t.mia}/consents`, { answers: { fotos_intern: true } });

    const requests = await (await t.eb.post(`/my/children/${t.mia}/change-requests`, { message: 'Mehr Stunden' })).json();
    expect(requests.map((r: any) => r.message)).toEqual(['Mehr Stunden']);
    const consents = await (await t.eb.post(`/my/children/${t.mia}/consents`, { answers: { fotos_extern: false } })).json();
    expect(consents.find((c: any) => c.kind === 'fotos_intern')).toMatchObject({ granted: true, changedBy: null });
    expect(consents.find((c: any) => c.kind === 'fotos_extern').changedBy).toBe('eb');
    const health = await (await t.eb.post(`/my/children/${t.mia}/health-consent`, { granted: true })).json();
    expect(health.find((c: any) => c.kind === 'fotos_intern').changedBy).toBeNull();
    const asked = await (await t.eb.post(`/my/children/${t.mia}/consents/fotos_extern/request`)).json();
    expect(JSON.stringify(asked)).not.toContain('geheime');
    const revoked = await (await t.alex.post(`/my/children/${t.mia}/consents/fotos_intern/revoke`)).json();
    expect(revoked.find((c: any) => c.kind === 'fotos_extern').changedBy).toBeNull();

    // both share: visible to each other
    await t.eb.put('/my/sharing', { shares: true });
    await t.alex.put('/my/sharing', { shares: true });
    const shared = await (await t.eb.post(`/my/children/${t.mia}/change-requests`, { message: 'Noch etwas' })).json();
    expect(shared.map((r: any) => r.message)).toContain('Neue geheime Adresse');
  });

  it('search does not reveal contact persons, the household does not show the note of the team', async () => {
    const t = await kita();
    await t.alex.post(`/families/children/${t.mia}/pickup`, { name: 'Partnerin Quitte' });
    expect(await (await t.eb.get('/search?q=quitte')).json()).toEqual([]);
    expect((await (await t.eb.get('/search?q=mia')).json())[0].hits[0]).toMatchObject({ title: 'Mia Müller', link: '/meine-kinder' });
    expect((await (await t.vorstand.get('/search?q=quitte')).json())[0].hits[0]).toMatchObject({ title: 'Mia Müller', subtitle: 'Abholung: Partnerin Quitte' });

    const [family] = await (await t.vorstand.get('/families/households')).json();
    await t.vorstand.patch(`/families/households/${family.id}`, { note: 'Vorsicht bei Abholung' });
    expect((await (await t.vorstand.get('/families/households')).json())[0].note).toBe('Vorsicht bei Abholung');
    expect((await (await t.eb.get('/families/households/mine')).json())[0].note).toBeNull();
  });
});

describe('Families: all or nothing', () => {
  it('a child with an unknown group is not created, and not half changed', async () => {
    const t = await kita();
    expect((await t.vorstand.post('/families/children', { firstName: 'Tom', lastName: 'T', groupId: 9999 })).status).toBe(400);
    expect((await (await t.vorstand.get('/families/children')).json()).map((c: any) => c.firstName)).toEqual(['Mia']);
    expect((await t.vorstand.patch(`/families/children/${t.mia}`, { firstName: 'Ida', groupId: 9999 })).status).toBe(400);
    expect((await (await t.vorstand.get(`/families/children/${t.mia}`)).json()).firstName).toBe('Mia');
  });

  it('a member number in use adds neither the person nor the role', async () => {
    const t = await kita();
    await t.vorstand.post('/members', { userId: t.users.anna.id, membership: { memberNumber: 'M-1' } });
    expect((await t.vorstand.post('/members', { userId: t.users.ben.id, membership: { memberNumber: 'M-1' } })).status).toBe(409);
    expect((await t.vorstand.post('/members', { person: { name: 'Neu', email: 'neu@test.local' }, membership: { memberNumber: 'M-1' } })).status).toBe(409);
    const members = await (await t.vorstand.get('/members')).json();
    expect(members.map((m: any) => m.name)).toEqual(['anna', 'vorstand']);
    expect(await (await t.vorstand.get('/people?q=neu@test')).json()).toEqual([]);
    expect(t.mailer.sent).toEqual([]);
  });

  it('a change without fields changes nothing', async () => {
    const t = await kita();
    const [family] = await (await t.vorstand.get('/families/households')).json();
    const pickup = await (await t.eb.post(`/families/children/${t.mia}/pickup`, { name: 'Oma' })).json();
    await t.vorstand.post('/members', { userId: t.users.anna.id });
    for (const path of [`/families/households/${family.id}`, `/families/children/${t.mia}/pickup/${pickup.id}`, `/families/children/${t.mia}`, `/members/${t.users.anna.id}`])
      expect([path, (await t.vorstand.patch(path, {})).status]).toEqual([path, 200]);
  });

  it('kinds of consent: each key once, no empty key', async () => {
    const t = await kita();
    const kinds = await (await t.vorstand.get('/settings/consent-kinds')).json();
    expect((await t.vorstand.put('/settings/consent-kinds', { kinds: [...kinds, { key: kinds[0].key, label: 'Doppelt' }] })).status).toBe(400);
    expect((await t.vorstand.put('/settings/consent-kinds', { kinds: [...kinds, { key: '', label: 'Leer' }] })).status).toBe(400);
  });

  it('of several requests at the same time exactly one wins', async () => {
    const t = await kita();
    const count = async (requests: Promise<Response>[]) => (await Promise.all(requests)).map((r) => r.status).sort();
    const answers = [1, 2, 3, 4].map((i) => (i % 2 ? t.eb : t.alex).post(`/my/children/${t.mia}/consents`, { answers: { fotos_extern: false } }));
    expect(await count(answers)).toEqual([200, 409, 409, 409]);
    expect(await count([1, 2, 3].map(() => t.eb.post(`/my/children/${t.mia}/consents/fotos_extern/request`)))).toEqual([201, 409, 409]);
    const [open] = await (await t.vorstand.get('/families/change-requests')).json();
    const resolve = (['erledigt', 'abgelehnt', 'erledigt'] as const).map((status) => t.vorstand.post(`/families/change-requests/${open.id}`, { status }));
    expect(await count(resolve)).toEqual([200, 409, 409]);
    const members = [t.users.anna, t.users.ben].map((u) => t.vorstand.post('/members', { userId: u.id, membership: { memberNumber: 'M-9' } }));
    expect(await count(members)).toEqual([201, 409]);
  });
});

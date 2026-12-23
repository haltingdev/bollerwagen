import { describe, expect, it } from 'vitest';
import { roles } from './schema/index.js';
import { PW, setup } from './helpers.js';

async function kita() {
  const t = await setup();
  return { ...t, vorstand: await t.as('vorstand@test.local'), anna: await t.as('anna@test.local'), admin: await t.as('admin@test.local'), eb: await t.as('eb@test.local') };
}
const perms = async (c: any) => (await (await c.get('/auth/me')).json()).permissions as string[];

describe('Switching areas on and off', () => {
  it('an area that is off disappears from rights, API, search and calendar; its data stay', async () => {
    const t = await kita();
    const page = await (await t.vorstand.post('/wiki', { title: 'Hausordnung', body: 'Schuhe aus' })).json();
    await t.vorstand.post('/events', { title: 'Sommerfest', startDate: '2027-06-05' });
    expect((await t.anna.put('/settings/modules', { off: ['wiki'] })).status).toBe(403);

    expect((await t.vorstand.put('/settings/modules', { off: ['wiki', 'termine'] })).status).toBe(200);
    expect(await perms(t.anna)).not.toContain('wiki.view');
    expect(await perms(t.anna)).not.toContain('events.create');
    expect((await t.anna.get('/wiki')).status).toBe(404);
    expect((await t.anna.get(`/wiki/${page.id}`)).status).toBe(404);
    const search = await (await t.anna.get('/search?q=hausordnung')).json();
    expect(search.find((g: any) => g.kind === 'wiki')).toBeUndefined();
    const cal = await (await t.anna.get('/calendar?from=2027-06-01&to=2027-06-30')).json();
    expect(cal.filter((i: any) => i.kind === 'termin')).toEqual([]);
    expect((await (await t.vorstand.get('/audit')).json())[0].summary).toContain('ausgeschaltet: Wiki, Termine');

    // on again: everything as before
    await t.vorstand.put('/settings/modules', { off: [] });
    expect((await (await t.anna.get(`/wiki/${page.id}`)).json()).body).toBe('Schuhe aus');
  });

  it('the public application form disappears with its area', async () => {
    const t = await kita();
    expect((await t.app.request('/api/admissions/public/form')).status).toBe(200);
    await t.vorstand.put('/settings/modules', { off: ['akquise'] });
    expect((await t.app.request('/api/admissions/public/form')).status).toBe(404);
  });
});

describe('Rights of the roles', () => {
  it('changes apply at once, also to roles of the kita, and can be reset to the defaults', async () => {
    const t = await kita();
    const m = await (await t.vorstand.get('/settings/permissions')).json();
    expect(m.customized).toBe(false);
    expect(m.matrix.mitarbeiter).toContain('tasks.create');
    expect(m.locked.vorstand).toEqual(['users.manage', 'settings.manage', 'data.export']);
    expect((await t.anna.get('/settings/permissions')).status).toBe(403);

    // staff lose tasks, a role of the kita may approve purchases
    await t.db.insert(roles).values({ key: 'kasse', label: 'Kassenwart' }).run();
    await t.createUser({ email: 'kai@test.local', name: 'kai', password: PW, roles: ['kasse'] });
    const matrix = { ...m.matrix, mitarbeiter: m.matrix.mitarbeiter.filter((p: string) => p !== 'tasks.create'), kasse: ['purchases.approve', 'tasks.create'] };
    expect((await t.vorstand.put('/settings/permissions', { matrix })).status).toBe(200);
    expect(await perms(t.anna)).not.toContain('tasks.create');
    expect((await t.anna.post('/tasks', { title: 'X' })).status).toBe(403);
    expect(await perms(await t.as('kai@test.local'))).toEqual(expect.arrayContaining(['purchases.approve', 'tasks.create']));
    expect((await (await t.vorstand.get('/audit')).json())[0].summary).toMatch(/mitarbeiter: −Aufgaben anlegen und mithelfen/);

    await t.vorstand.del('/settings/permissions');
    expect(await perms(t.anna)).toContain('tasks.create');
  });

  it('the board always keeps accounts and settings, and nobody takes the settings away from themselves', async () => {
    const t = await kita();
    const m = (await (await t.vorstand.get('/settings/permissions')).json()).matrix;
    // accepted, but without effect on the protected rights
    expect((await t.vorstand.put('/settings/permissions', { matrix: { ...m, vorstand: [] } })).status).toBe(200);
    expect(await perms(t.vorstand)).toEqual(expect.arrayContaining(['users.manage', 'settings.manage']));
    // the role admin is not protected: others may take its rights away, its holder may not
    expect((await t.admin.put('/settings/permissions', { matrix: { ...m, admin: [] } })).status).toBe(400);
    expect((await t.vorstand.put('/settings/permissions', { matrix: { ...m, admin: [] } })).status).toBe(200);
    expect(await perms(t.admin)).not.toContain('users.manage');
    expect((await t.vorstand.put('/settings/permissions', { matrix: { unbekannt: [] } })).status).toBe(400);
  });
});

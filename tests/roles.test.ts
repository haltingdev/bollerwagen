import { describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

async function kita() {
  const t = await setup();
  return { ...t, admin: await t.as('admin@test.local'), vorstand: await t.as('vorstand@test.local') };
}
const role = async (c: any, key: string) => (await (await c.get('/roles')).json()).find((r: any) => r.key === key);

describe('Roles', () => {
  it('can be created, renamed and deleted, all in the audit log', async () => {
    const t = await kita();
    expect((await (await t.as('anna@test.local')).post('/roles', { key: 'kasse', label: 'Kasse' })).status).toBe(403);
    expect((await t.admin.post('/roles', { key: 'kasse', label: 'Kasse' })).status).toBe(201);
    expect(await role(t.admin, 'kasse')).toEqual({ key: 'kasse', label: 'Kasse', builtin: false, people: 0 });

    expect((await t.admin.patch('/roles/kasse', { label: 'Kassenwart' })).status).toBe(200);
    expect((await role(t.vorstand, 'kasse')).label).toBe('Kassenwart');
    // built-in roles can be renamed, but not deleted
    await t.admin.patch('/roles/vereinsmitglied', { label: 'Mitglied im Verein' });
    expect(await role(t.admin, 'vereinsmitglied')).toMatchObject({ label: 'Mitglied im Verein', builtin: true });
    expect((await t.admin.del('/roles/vereinsmitglied')).status).toBe(409);

    expect((await t.admin.del('/roles/kasse')).status).toBe(204);
    expect(await role(t.admin, 'kasse')).toBeUndefined();
    const log = (await (await t.admin.get('/audit')).json()).map((e: any) => e.summary);
    expect(log).toEqual(expect.arrayContaining(['Rolle gelöscht: Kassenwart (kasse)', 'Rolle umbenannt: Kasse → Kassenwart (kasse)']));
  });

  it('can only be deleted when nobody has them and no audience uses them; their rights go, too', async () => {
    const t = await kita();
    await t.admin.post('/roles', { key: 'kasse', label: 'Kassenwart' });
    // somebody has it
    await t.admin.put(`/users/${t.users.anna.id}/roles`, { roles: ['mitarbeiter', 'kasse'] });
    expect((await role(t.admin, 'kasse')).people).toBe(1);
    const res = await t.admin.del('/roles/kasse');
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain('einer Person');
    await t.admin.put(`/users/${t.users.anna.id}/roles`, { roles: ['mitarbeiter'] });

    // an audience uses it
    const page = await (await t.vorstand.post('/wiki', { title: 'Kasse', audience: [{ kind: 'rolle', roleKey: 'kasse' }] })).json();
    expect((await t.admin.del('/roles/kasse')).status).toBe(409);
    await t.vorstand.patch(`/wiki/${page.id}/settings`, { audience: [] });

    // rights of the role do not keep it from being deleted
    const m = (await (await t.admin.get('/settings/permissions')).json()).matrix;
    await t.admin.put('/settings/permissions', { matrix: { ...m, kasse: ['purchases.approve'] } });
    expect((await t.admin.del('/roles/kasse')).status).toBe(204);
    expect((await (await t.admin.get('/settings/permissions')).json()).matrix.kasse).toBeUndefined();
  });
});

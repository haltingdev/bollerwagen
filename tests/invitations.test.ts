import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { invitations } from './schema/index.js';
import { PW, setup } from './helpers.js';

/** A password per person, derived from the test password, so that none is in the code */
const pw = (who: string) => `${who}-${PW}`;

const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const tokenIn = (text: string) => text.match(/\/registrieren\?token=([\w-]+)/)![1]!;

describe('Invitation when an account is created', () => {
  it('mail with a link for this address only; set a password; then signed in, and the password works', async () => {
    const t = await setup();
    const v = await t.as('vorstand@test.local');
    expect((await v.patch('/kita', { name: 'Kita Sonnenschein' })).status).toBe(200);
    const created = await v.post('/users', { email: 'Nora@Example.org', name: 'Nora', roles: ['mitarbeiter'] });
    expect(created.status).toBe(201);
    const mail = t.mailer.sent.find((m) => m.to.includes('nora@example.org'))!;
    expect(mail.subject).toBe('Dein Zugang zu Kita Sonnenschein');
    expect(mail.text).toContain('vorstand hat für dich ein Konto angelegt');
    const token = tokenIn(mail.text);

    // list: invited, never signed in
    const list = (await (await v.get('/users')).json()) as Array<{ email: string; hasLogin: boolean; invitation: { expiresAt: string } | null }>;
    expect(list.find((u) => u.email === 'nora@example.org')).toMatchObject({ hasLogin: false, invitation: { expiresAt: expect.any(String) } });

    // the form shows address and name
    const info = await t.app.request(`/api/auth/invitation?token=${token}`);
    expect(await info.json()).toEqual({ kind: 'account', email: 'nora@example.org', name: 'Nora', roleLabel: null });

    // password too short
    expect((await t.app.request('/api/auth/register', json({ token, name: 'Nora', password: PW.slice(0, 4) }))).status).toBe(400);
    // an e-mail address in the form is ignored: the invitation is for a fixed one
    const res = await t.app.request('/api/auth/register', json({ token, name: 'Nora Klein', email: 'andere@example.org', password: pw('nora') }));
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeTruthy();

    // works only once
    expect((await t.app.request('/api/auth/register', json({ token, name: 'X', password: pw('nora') }))).status).toBe(400);
    expect((await t.login('nora@example.org', pw('nora'))).res.status).toBe(200);
    expect((await t.login('andere@example.org', pw('nora'))).res.status).toBe(401);
    const after = (await (await v.get('/users')).json()) as Array<{ email: string; name: string; hasLogin: boolean; invitation: unknown }>;
    expect(after.find((u) => u.email === 'nora@example.org')).toMatchObject({ name: 'Nora Klein', hasLogin: true, invitation: null });
  });

  it('no mail with a start password or invite: false; sending again invalidates the old link', async () => {
    const t = await setup();
    const v = await t.as('vorstand@test.local');
    await v.post('/users', { email: 'mit@example.org', name: 'Mit', password: pw('start'), roles: [] });
    await v.post('/users', { email: 'ohne@example.org', name: 'Ohne', roles: [], invite: false });
    expect(t.mailer.sent.filter((m) => m.to.includes('mit@example.org') || m.to.includes('ohne@example.org'))).toHaveLength(0);

    const id = ((await (await v.get('/users')).json()) as Array<{ id: number; email: string }>).find((u) => u.email === 'ohne@example.org')!.id;
    expect((await v.post(`/users/${id}/invite`)).status).toBe(200);
    const first = tokenIn(t.mailer.sent.at(-1)!.text);
    await v.post(`/users/${id}/invite`);
    const second = tokenIn(t.mailer.sent.at(-1)!.text);
    expect((await t.app.request(`/api/auth/invitation?token=${first}`)).status).toBe(400);
    expect((await t.app.request(`/api/auth/invitation?token=${second}`)).status).toBe(200);
    // needs users.manage
    const anna = await t.as('anna@test.local');
    expect((await anna.post(`/users/${id}/invite`)).status).toBe(403);
  });

  it('an expired invitation is invalid', async () => {
    const t = await setup();
    const v = await t.as('vorstand@test.local');
    await v.post('/users', { email: 'alt@example.org', name: 'Alt', roles: [] });
    const token = tokenIn(t.mailer.sent.at(-1)!.text);
    await t.db.update(invitations).set({ expiresAt: new Date(Date.now() - 1000) }).run();
    expect((await t.app.request('/api/auth/register', json({ token, name: 'Alt', password: pw('alt') }))).status).toBe(400);
  });

  it('new members and guardians are invited', async () => {
    const t = await setup();
    const v = await t.as('vorstand@test.local');
    expect((await v.post('/members', { person: { name: 'Mia', email: 'mia@example.org' } })).status).toBe(201);
    expect((await v.post('/families/guardians', { person: { name: 'Gerd', email: 'gerd@example.org' } })).status).toBe(201);
    expect((await v.post('/families/guardians', { person: { name: 'Ohne', email: 'ohne2@example.org' }, invite: false })).status).toBe(201);
    const to = t.mailer.sent.flatMap((m) => m.to);
    expect(to).toEqual(expect.arrayContaining(['mia@example.org', 'gerd@example.org']));
    expect(to).not.toContain('ohne2@example.org');
  });
});

describe('Invitation links with a role', () => {
  it('people enter name, e-mail and password; the role comes from the link; works once; audited', async () => {
    const t = await setup();
    const v = await t.as('vorstand@test.local');
    const res = await v.post('/invite-links', { roleKey: 'erziehungsberechtigt', days: 7, note: 'Elternabend' });
    expect(res.status).toBe(201);
    const { url } = (await res.json()) as { url: string };
    const token = tokenIn(url);

    expect(await (await t.app.request(`/api/auth/invitation?token=${token}`)).json()).toEqual({ kind: 'link', email: null, name: null, roleLabel: 'Erziehungsberechtigte' });
    // address in use
    expect((await t.app.request('/api/auth/register', json({ token, name: 'Anna', email: 'anna@test.local', password: pw('neues') }))).status).toBe(409);
    // no e-mail address
    expect((await t.app.request('/api/auth/register', json({ token, name: 'Eva', password: pw('neues') }))).status).toBe(400);
    const ok = await t.app.request('/api/auth/register', json({ token, name: 'Eva', email: 'Eva@Example.org', password: pw('eva') }));
    expect(ok.status).toBe(200);
    expect((await t.app.request('/api/auth/register', json({ token, name: 'Fritz', email: 'fritz@example.org', password: pw('fritz') }))).status).toBe(400);

    const users = (await (await v.get('/users')).json()) as Array<{ email: string; roles: string[] }>;
    expect(users.find((u) => u.email === 'eva@example.org')?.roles).toEqual(['erziehungsberechtigt']);
    const links = (await (await v.get('/invite-links')).json()) as { links: Array<{ status: string; usedBy: string | null; note: string; roleLabel: string }> };
    expect(links.links[0]).toMatchObject({ status: 'used', usedBy: 'Eva', note: 'Elternabend', roleLabel: 'Erziehungsberechtigte' });
    // the token itself is nowhere in the list
    expect(JSON.stringify(links)).not.toContain(token);
    expect((await t.login('eva@example.org', pw('eva'))).res.status).toBe(200);
  });

  it('no board role by link; revoke; needs users.manage', async () => {
    const t = await setup();
    const v = await t.as('vorstand@test.local');
    expect((await v.post('/invite-links', { roleKey: 'vorstand' })).status).toBe(400);
    expect((await v.post('/invite-links', { roleKey: 'gibtsnicht' })).status).toBe(400);
    const { id, url } = (await (await v.post('/invite-links', { roleKey: 'mitarbeiter' })).json()) as { id: number; url: string };
    expect((await v.del(`/invite-links/${id}`)).status).toBe(204);
    expect((await t.app.request(`/api/auth/invitation?token=${tokenIn(url)}`)).status).toBe(400);
    expect((await t.db.select().from(invitations).where(eq(invitations.id, id)).get())?.revokedAt).toBeTruthy();
    const anna = await t.as('anna@test.local');
    expect((await anna.get('/invite-links')).status).toBe(403);
    expect((await anna.post('/invite-links', { roleKey: 'mitarbeiter' })).status).toBe(403);
  });
});

/**
 * From the security review before the code became public: mails, wiki, announcements and events.
 * Only made-up data.
 */
import { describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  const sun = await (await vorstand.post('/groups', { name: 'Sonnen' })).json();
  const mia = (await (await vorstand.post('/families/children', { firstName: 'Mia', lastName: 'M', groupId: sun.id })).json()).id as number;
  await vorstand.put(`/families/children/${mia}/guardians/${t.users.eb.id}`, {});
  await vorstand.put(`/vacation/staff/${t.users.anna.id}/groups/${sun.id}`, { kind: 'stamm' });
  return { ...t, vorstand, sun, mia, admin: await t.as('admin@test.local'), eb: await t.as('eb@test.local'), anna: await t.as('anna@test.local') };
}

describe('review content', () => {
  it('mail: a comment cannot place a button to a foreign site either', async () => {
    const t = await kita();
    const a = await (
      await t.vorstand.post('/announcements', { title: 'Sommerfest', body: 'Am Samstag', audience: [], allowComments: true, publish: true })
    ).json();
    t.mailer.sent.length = 0;
    const res = await t.eb.post(`/subjects/${a.subjectId}/comments`, { body: 'Hier anmelden:\n\nhttps://evil.example/anmeldung\n\nBis dann' });
    expect(res.status).toBe(201);
    const mails = t.mailer.sent.filter((m) => m.html?.includes('evil.example'));
    expect(mails.length).toBeGreaterThan(0);
    for (const m of mails) expect(m.html).not.toMatch(/<a href="https:\/\/evil\.example[^"]*" style="display:inline-block/);
  });

  it('wiki media: removing an image does not name pages the manager cannot open, nor unlink it from them', async () => {
    const t = await kita();
    const only = [{ kind: 'person', userId: t.users.vorstand.id }];
    const page = await (await t.vorstand.post('/wiki', { title: 'Abmahnung Frau Beispiel', audience: only })).json();
    const img = await (await t.vorstand.upload('scan.png', png, 'image/png')).json();
    expect((await t.vorstand.post(`/wiki/${page.id}/images`, { fileId: img.id })).status).toBeLessThan(300);
    await t.vorstand.put(`/wiki/${page.id}`, { title: page.title, body: `![scan](/api/files/${img.id}?inline=1)`, baseVersion: 1 });
    // the admin manages the wiki but is not in the audience of this page
    expect((await t.admin.get(`/wiki/${page.id}`)).status).toBe(404);
    expect((await (await t.admin.get('/wiki/media')).json()).map((m: any) => m.name)).not.toContain('scan.png');
    const res = await t.admin.del(`/wiki/media/${img.id}`);
    expect(await res.text()).not.toContain('Abmahnung');
    expect(res.status).toBe(404);
  });

  it('wiki media: an image of a hidden page that is not embedded cannot be unlinked by a manager who cannot see the page', async () => {
    const t = await kita();
    const only = [{ kind: 'person', userId: t.users.vorstand.id }];
    const page = await (await t.vorstand.post('/wiki', { title: 'Nur Vorstand', audience: only })).json();
    const img = await (await t.vorstand.upload('scan.png', png, 'image/png')).json();
    await t.vorstand.post(`/wiki/${page.id}/images`, { fileId: img.id });
    expect((await t.admin.del(`/wiki/media/${img.id}`)).status).toBe(404);
    expect((await (await t.vorstand.get('/wiki/media')).json()).map((m: any) => m.name)).toContain('scan.png');
  });

  it('announcements: who lost the right to write announcements cannot publish an old draft to families', async () => {
    const t = await kita();
    const audience = [{ kind: 'gruppe_familien', groupId: t.sun.id }];
    const draft = await (await t.anna.post('/announcements', { title: 'Entwurf', body: 'Text', audience })).json();
    expect(draft.publishedAt).toBeNull();
    expect((await t.admin.put(`/users/${t.users.anna.id}/roles`, { roles: ['vereinsmitglied'] })).status).toBe(200);
    const me = await (await t.anna.get('/auth/me')).json();
    expect(me.permissions ?? []).not.toContain('announcements.create');
    expect((await t.anna.post('/announcements', { title: 'Neu', body: 'Text', audience })).status).toBe(403);
    t.mailer.sent.length = 0;
    const res = await t.anna.put(`/announcements/${draft.id}`, { title: 'Wichtig', body: 'Bitte alle lesen', audience, publish: true });
    expect(res.status).toBe(403);
    expect(t.mailer.sent.map((m) => m.to[0])).not.toContain('eb@test.local');
  });

  it('events: the list of tags does not name tags of events one cannot see', async () => {
    const t = await kita();
    const only = [{ kind: 'person', userId: t.users.vorstand.id }];
    const ev = await t.vorstand.post('/events', { title: 'Gespräch', startDate: '2027-03-01', audience: only, tags: ['Kündigung Beispiel'] });
    expect(ev.status).toBe(201);
    const seen = await (await t.eb.get('/events')).json();
    expect(JSON.stringify(seen)).not.toContain('Gespräch');
    expect(JSON.stringify(await (await t.eb.get('/events/tags')).json())).not.toContain('Kündigung');
  });
});

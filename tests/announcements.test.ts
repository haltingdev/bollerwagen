import { describe, expect, it } from 'vitest';
import { PW, setup } from './helpers.js';

async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  const sun = await (await vorstand.post('/groups', { name: 'Sonnen' })).json();
  const clouds = await (await vorstand.post('/groups', { name: 'Wolken' })).json();
  const mia = (await (await vorstand.post('/families/children', { firstName: 'Mia', lastName: 'M', groupId: sun.id })).json()).id;
  await vorstand.put(`/families/children/${mia}/guardians/${t.users.eb.id}`, {});
  await vorstand.put(`/vacation/staff/${t.users.anna.id}/groups/${sun.id}`, { kind: 'stamm' });
  await t.createUser({ email: 'lea@test.local', name: 'lea', password: PW, roles: ['mitarbeiter', 'leitung'] });
  return { ...t, vorstand, sun, clouds, eb: await t.as('eb@test.local'), anna: await t.as('anna@test.local'), ben: await t.as('ben@test.local'), lea: await t.as('lea@test.local') };
}

const titles = async (c: any) => (await (await c.get('/announcements')).json()).map((a: any) => a.title);

describe('Announcements', () => {
  it('a draft stays hidden; publishing tells the audience, and nobody else sees it', async () => {
    const t = await kita();
    const draft = await (await t.lea.post('/announcements', { title: 'Elternabend', body: 'Am Dienstag 19 Uhr', audience: [{ kind: 'rolle', roleKey: 'erziehungsberechtigt' }] })).json();
    expect(draft.publishedAt).toBeNull();
    expect(await titles(t.eb)).not.toContain('Elternabend');
    expect(t.mailer.sent).toHaveLength(0);
    await t.lea.put(`/announcements/${draft.id}`, { title: 'Elternabend', body: 'Am Dienstag 19 Uhr', audience: [{ kind: 'rolle', roleKey: 'erziehungsberechtigt' }], publish: true });
    expect(await titles(t.eb)).toContain('Elternabend');
    expect(await titles(t.anna)).not.toContain('Elternabend');
    // the board member is a guardian, too
    expect(t.mailer.sent.map((m) => m.to[0]).sort()).toEqual(['eb@test.local', 'vorstand@test.local']);
    expect(t.mailer.sent[0]!.text).toContain('lea schreibt');
    // the mail says where to turn such mails off, also in its HTML version
    expect(t.mailer.sent[0]!.text).toMatch(/stellst du hier ein: http\S+\/benachrichtigungen/);
    expect(t.mailer.sent[0]!.html).toContain('/benachrichtigungen');
    expect((await (await t.eb.get('/notifications')).json()).items[0]).toMatchObject({ category: 'mitteilungen', link: `/mitteilungen/${draft.id}` });
  });

  it('staff write only to the team and their own groups; pinning needs announcements.send', async () => {
    const t = await kita();
    expect((await t.anna.post('/announcements', { title: 'X', body: 'Y', audience: [], publish: true })).status).toBe(403);
    expect((await t.anna.post('/announcements', { title: 'X', body: 'Y', audience: [{ kind: 'gruppe_familien', groupId: t.clouds.id }] })).status).toBe(403);
    const ok = await (await t.anna.post('/announcements', { title: 'Matschhose', body: 'Bitte mitbringen', audience: [{ kind: 'gruppe_familien', groupId: t.sun.id }], pinned: true, publish: true })).json();
    expect(ok.pinned).toBe(false);
    expect(await titles(t.eb)).toContain('Matschhose');
    expect((await t.eb.post('/announcements', { title: 'X', body: 'Y', audience: [] })).status).toBe(403);
    expect((await t.eb.del(`/announcements/${ok.id}`)).status).toBe(403);
  });

  it('people confirm that they have read it, the sender sees statistics and can send a reminder', async () => {
    const t = await kita();
    const a = await (await t.vorstand.post('/announcements', { title: 'Neue Hausordnung', body: '…', audience: [{ kind: 'rolle', roleKey: 'mitarbeiter' }], requiresAck: true, publish: true })).json();
    expect(a.stats).toMatchObject({ recipients: 3, read: 0, acknowledged: 0 }); // anna, ben, lea
    expect((await (await t.anna.get('/announcements/unread')).json())).toEqual({ unread: 1, toAcknowledge: 1 });
    expect(await (await t.ben.get('/attention')).json()).toEqual([
      expect.objectContaining({ id: `announcement.ack:${a.id}`, source: 'announcements', text: 'Neue Hausordnung', action: { label: 'Gelesen und verstanden', path: `/announcements/${a.id}/ack` } }),
    ]);
    expect(await (await t.vorstand.get('/attention')).json()).toEqual([]); // their own announcement
    await t.anna.post(`/announcements/${a.id}/read`);
    const acked = await (await t.ben.post(`/announcements/${a.id}/ack`)).json();
    expect(acked.acknowledgedAt).toBeTruthy();
    expect(acked.stats).toBeNull(); // recipients see no statistics
    expect(await (await t.ben.get('/attention')).json()).toEqual([]);
    const stats = (await (await t.vorstand.get(`/announcements/${a.id}`)).json()).stats;
    expect(stats).toMatchObject({ read: 2, acknowledged: 1 });
    expect(stats.people.find((p: any) => p.name === 'anna')).toMatchObject({ acknowledgedAt: null });
    expect(await (await t.vorstand.post(`/announcements/${a.id}/remind`)).json()).toEqual({ reminded: 2 }); // anna, lea
    expect((await (await t.anna.get('/notifications')).json()).items[0].kind).toBe('announcement.reminder');
  });

  it('comments only where allowed; deleting the announcement takes them along', async () => {
    const t = await kita();
    const a = await (await t.vorstand.post('/announcements', { title: 'Sommerfest-Ideen', body: 'Was wünscht ihr euch?', audience: [], allowComments: true, publish: true })).json();
    expect((await t.eb.post(`/subjects/${a.subjectId}/comments`, { body: 'Hüpfburg!' })).status).toBe(201);
    const b = await (await t.vorstand.post('/announcements', { title: 'Info', body: 'x', audience: [], publish: true })).json();
    expect((await t.eb.post(`/subjects/${b.subjectId}/comments`, { body: 'Hallo' })).status).toBe(403);
    await t.vorstand.del(`/announcements/${a.id}`);
    expect((await t.eb.get(`/subjects/${a.subjectId}/comments`)).status).toBe(404);
  });
});

describe('Polls', () => {
  it('votes can be changed until the poll is closed; results show after voting', async () => {
    const t = await kita();
    const a = await (
      await t.vorstand.post('/announcements', {
        title: 'Termin Gartentag',
        body: 'Wann könnt ihr?',
        audience: [{ kind: 'rolle', roleKey: 'erziehungsberechtigt' }],
        poll: { kind: 'multiple', options: ['Sa 13.3.', 'Sa 20.3.', 'So 21.3.'], anonymous: false },
        publish: true,
      })
    ).json();
    const [o1, o2, o3] = a.poll.options.map((o: any) => o.id);
    const before = (await (await t.eb.get(`/announcements/${a.id}`)).json()).poll;
    expect(before.resultsVisible).toBe(false);
    expect(before.options[0].count).toBeNull();

    let v = (await (await t.eb.post(`/announcements/${a.id}/vote`, { optionIds: [o1, o2] })).json()).poll;
    expect(v.myVotes.sort()).toEqual([o1, o2].sort());
    expect(v.options.map((o: any) => o.count)).toEqual([1, 1, 0]);
    expect(v.options[0].names).toEqual(['eb']);
    v = (await (await t.eb.post(`/announcements/${a.id}/vote`, { optionIds: [o3] })).json()).poll;
    expect(v.options.map((o: any) => o.count)).toEqual([0, 0, 1]);
    // whoever is not a recipient does not even see the poll
    expect((await t.anna.post(`/announcements/${a.id}/vote`, { optionIds: [o1] })).status).toBe(404);

    await t.vorstand.post(`/announcements/${a.id}/poll/close`, { closed: true });
    expect((await t.eb.post(`/announcements/${a.id}/vote`, { optionIds: [o1] })).status).toBe(409);
    // a poll with votes can no longer be changed
    expect((await t.vorstand.put(`/announcements/${a.id}`, { title: 'X', body: 'Y', audience: [], poll: { options: ['a', 'b'] } })).status).toBe(409);
  });

  it('single choice takes one answer, anonymous results have no names, a reminder goes out once before the end', async () => {
    const t = await kita();
    const a = await (
      await t.vorstand.post('/announcements', {
        title: 'Essensanbieter',
        body: '?',
        audience: [{ kind: 'rolle', roleKey: 'erziehungsberechtigt' }],
        poll: { kind: 'single', options: ['A', 'B'], anonymous: true, closesAt: '2027-03-10', showResults: 'immer' },
        publish: true,
      })
    ).json();
    const [o1, o2] = a.poll.options.map((o: any) => o.id);
    expect((await t.eb.post(`/announcements/${a.id}/vote`, { optionIds: [o1, o2] })).status).toBe(400);
    const v = (await (await t.eb.post(`/announcements/${a.id}/vote`, { optionIds: [o1] })).json()).poll;
    expect(v.options[0]).toMatchObject({ count: 1, names: null });
    // the day before: only those who have not voted; the sender is no recipient
    await t.createUser({ email: 'p3@test.local', name: 'p3', password: PW, roles: ['erziehungsberechtigt'] });
    expect(await t.runJob('announcements.poll_reminders', { date: '2027-03-09' })).toBe(1);
    expect(await t.runJob('announcements.poll_reminders', { date: '2027-03-09' })).toBe(0);
  });
});

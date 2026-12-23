import { describe, expect, it } from 'vitest';
import { audienceRules, audiences, comments, events, notifications, subjectWatchers } from './schema/index.js';
import { PW, setup } from './helpers.js';

describe('Notifications', () => {
  it('inbox: entries, unread count, marking as read', async () => {
    const t = await setup();
    const anna = await t.as('anna@test.local');
    const vorstand = await t.as('vorstand@test.local');
    await anna.post('/vacation/requests', { startDate: '2027-03-01', endDate: '2027-03-02' });

    const inbox = await (await vorstand.get('/notifications')).json();
    expect(inbox.unread).toBe(1);
    expect(inbox.items[0]).toMatchObject({ category: 'urlaub', kind: 'vacation.requested', title: 'Neuer Urlaubsantrag: anna', link: '/urlaub/antraege', readAt: null });
    expect(await (await vorstand.post(`/notifications/${inbox.items[0].id}/read`)).json()).toEqual({ unread: 0 });
    // entries of others can't be marked as read
    await anna.post('/vacation/requests', { startDate: '2027-04-01', endDate: '2027-04-01' });
    const next = (await (await vorstand.get('/notifications')).json()).items[0];
    await anna.post(`/notifications/${next.id}/read`);
    expect((await (await vorstand.get('/notifications/unread')).json()).unread).toBe(1);
    await vorstand.post('/notifications/read-all');
    expect((await (await vorstand.get('/notifications/unread')).json()).unread).toBe(0);
  });

  it('e-mail can be switched off per topic, the entry in the inbox stays', async () => {
    const t = await setup();
    const anna = await t.as('anna@test.local');
    const vorstand = await t.as('vorstand@test.local');
    const prefs = await (await vorstand.get('/notifications/preferences')).json();
    expect(prefs.find((p: any) => p.category === 'urlaub')).toMatchObject({ email: true, label: 'Urlaub' });
    await vorstand.put('/notifications/preferences', { category: 'urlaub', email: false });
    await anna.post('/vacation/requests', { startDate: '2027-03-01', endDate: '2027-03-02' });
    expect(t.mailer.sent).toHaveLength(0);
    expect((await (await vorstand.get('/notifications')).json()).unread).toBe(1);
  });

  it('the head is told about leave requests if the head decides on leave', async () => {
    const t = await setup();
    await t.createUser({ email: 'lea@test.local', name: 'lea', password: PW, roles: ['mitarbeiter', 'leitung'] });
    const admin = await t.as('admin@test.local');
    await admin.patch('/settings', { leitungDecidesVacation: true });
    const anna = await t.as('anna@test.local');
    await anna.post('/vacation/requests', { startDate: '2027-03-01', endDate: '2027-03-02' });
    expect(t.mailer.sent.flatMap((m) => m.to).sort()).toEqual(['lea@test.local', 'vorstand@test.local']);
  });

  it('the sign-in link goes through the outbox, with a sender name', async () => {
    const t = await setup();
    await t.app.request('/api/auth/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'eb@test.local' }) });
    await t.app.outbox.flush();
    expect(t.mailer.sent.at(-1)).toMatchObject({ to: ['eb@test.local'], });
    expect(t.mailer.sent.at(-1)!.subject).toMatch(/^Dein Anmeldecode: \d{6}$/);
    expect(t.mailer.sent.at(-1)!.fromName).toBeTruthy();
  });
});

describe('Comments and watching', () => {
  async function withEvent() {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const ev = await (
      await vorstand.post('/events', { title: 'Sommerfest', startDate: '2027-06-05', participantIds: [t.users.anna.id], audience: [{ kind: 'rolle', roleKey: 'mitarbeiter' }] })
    ).json();
    return { ...t, vorstand, ev, anna: await t.as('anna@test.local'), ben: await t.as('ben@test.local'), eb: await t.as('eb@test.local') };
  }

  it('comments notify watchers and are visible to those who see the event', async () => {
    const t = await withEvent();
    const s = t.ev.subjectId;
    // Anna was added as a participant: an invitation in her inbox
    expect((await (await t.anna.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'event.invited', subjectId: s });

    // guardians don't see the team event, so no comments either
    expect((await t.eb.get(`/subjects/${s}/comments`)).status).toBe(404);
    expect((await t.eb.post(`/subjects/${s}/comments`, { body: 'Hallo' })).status).toBe(404);

    const list = await (await t.ben.post(`/subjects/${s}/comments`, { body: 'Ich bringe Kuchen mit.' })).json();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ authorName: 'ben', mine: true, body: 'Ich bringe Kuchen mit.' });

    // creator (board) and participant (Anna) are notified, Ben himself is not
    const forAnna = (await (await t.anna.get('/notifications')).json()).items[0];
    expect(forAnna).toMatchObject({ kind: 'comment.created', title: 'ben hat „Sommerfest“ kommentiert', link: `/kalender?termin=${t.ev.id}` });
    expect((await (await t.vorstand.get('/notifications')).json()).items[0].kind).toBe('comment.created');
    expect((await (await t.ben.get('/notifications')).json()).items).toHaveLength(0);

    // Anna mutes: no notification about the next reply
    expect(await (await t.anna.put(`/subjects/${s}/watch`, { watching: false })).json()).toEqual({ watching: false, muted: true });
    const reply = await (await t.vorstand.post(`/subjects/${s}/comments`, { body: 'Super!', parentId: list[0].id })).json();
    expect(reply[1]).toMatchObject({ parentId: list[0].id });
    expect((await (await t.anna.get('/notifications')).json()).items[0].kind).toBe('comment.created'); // only the first one
    expect((await (await t.anna.get('/notifications')).json()).items.filter((n: any) => n.kind === 'comment.created')).toHaveLength(1);
    // Ben commented, so he watches
    expect((await (await t.ben.get('/notifications')).json()).items[0].title).toBe('vorstand hat „Sommerfest“ kommentiert');
  });

  it('edit only your own, delete your own or as a moderator (audited)', async () => {
    const t = await withEvent();
    const s = t.ev.subjectId;
    const [k] = await (await t.ben.post(`/subjects/${s}/comments`, { body: 'Tippfeler' })).json();
    expect((await t.anna.patch(`/subjects/comments/${k.id}`, { body: 'X' })).status).toBe(403);
    const edited = await (await t.ben.patch(`/subjects/comments/${k.id}`, { body: 'Tippfehler' })).json();
    expect(edited[0]).toMatchObject({ body: 'Tippfehler' });
    expect(edited[0].editedAt).not.toBeNull();
    expect((await t.anna.del(`/subjects/comments/${k.id}`)).status).toBe(403);
    const afterDelete = await (await t.vorstand.del(`/subjects/comments/${k.id}`)).json();
    expect(afterDelete[0]).toMatchObject({ body: '' });
    expect(afterDelete[0].deletedAt).not.toBeNull();
    const log = await (await t.vorstand.get('/audit?entityType=comment')).json();
    expect(log[0]).toMatchObject({ action: 'comment.deleted', actorName: 'vorstand' });
  });

  it('deleting an event removes its subject, comments and audience', async () => {
    const t = await withEvent();
    await t.ben.post(`/subjects/${t.ev.subjectId}/comments`, { body: 'Hallo' });
    await t.vorstand.del(`/events/${t.ev.id}`);
    expect((await t.vorstand.get(`/subjects/${t.ev.subjectId}/comments`)).status).toBe(404);
    expect(await t.db.$count(comments)).toBe(0);
    expect(await t.db.$count(audiences)).toBe(0);
    expect(await t.db.$count(subjectWatchers)).toBe(0);
    // notifications stay, but lose the reference
    expect((await t.db.select().from(notifications).all()).every((n) => n.subjectId === null)).toBe(true);
  });
});

describe('Reminders', () => {
  it('watchers are reminded exactly once, the day before', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    await vorstand.post('/events', { title: 'Gespräch', isPrivate: true, startDate: '2027-03-02', allDay: false, startTime: '13:00', participantIds: [t.users.anna.id] });
    expect(await t.runJob('events.reminders', { date: '2027-02-28' })).toBe(0); // too early
    expect(await t.runJob('events.reminders', { date: '2027-03-01' })).toBe(2); // board and Anna
    expect(await t.runJob('events.reminders', { date: '2027-03-01' })).toBe(0); // not again
    const anna = await t.as('anna@test.local');
    expect((await (await anna.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'event.reminder', title: 'Erinnerung: Gespräch', body: 'morgen, 02.03.2027, 13:00 Uhr' });
  });
});

describe('Audit log', () => {
  it('events, decisions on leave, roles and settings are recorded', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const admin = await t.as('admin@test.local');
    const anna = await t.as('anna@test.local');
    const ev = await (await vorstand.post('/events', { title: 'Fest', startDate: '2027-06-05' })).json();
    await vorstand.put(`/events/${ev.id}`, { title: 'Sommerfest', startDate: '2027-06-05' });
    const req = await (await anna.post('/vacation/requests', { startDate: '2027-03-01', endDate: '2027-03-02' })).json();
    await vorstand.post(`/vacation/requests/${req.id}/decide`, { decision: 'genehmigt' });
    await admin.put(`/users/${t.users.ben.id}/roles`, { roles: ['mitarbeiter', 'leitung'] });
    await vorstand.patch('/settings', { rosterVisibleToGuardians: true });

    expect((await anna.get('/audit')).status).toBe(403);
    const log = await (await vorstand.get('/audit')).json();
    expect(log.map((e: any) => e.action)).toEqual(['settings.updated', 'user.roles', 'vacation.genehmigt', 'event.updated', 'event.created']);
    expect(log.find((e: any) => e.action === 'event.updated').changes).toEqual({ title: ['Fest', 'Sommerfest'] });
    expect(log.find((e: any) => e.action === 'user.roles').changes).toEqual({ roles: [['mitarbeiter'], ['leitung', 'mitarbeiter']] });
    expect(log.find((e: any) => e.action === 'settings.updated').changes).toEqual({ rosterVisibleToGuardians: [false, true] });
    const byEvent = await (await vorstand.get(`/audit?entityType=event&entityId=${ev.id}`)).json();
    expect(byEvent).toHaveLength(2);
  });
});

describe('Audience in the calendar', () => {
  it('everybody sees what is for all, for their role, their group or themselves', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const g = await (await vorstand.post('/groups', { name: 'Sonnen' })).json();
    await vorstand.put(`/vacation/staff/${t.users.anna.id}/groups/${g.id}`, { kind: 'stamm' });
    const audience = async (rule: Omit<typeof audienceRules.$inferInsert, 'audienceId'>) => {
      const [a] = await t.db.insert(audiences).values({}).returning().all();
      await t.db.insert(audienceRules).values({ ...rule, audienceId: a!.id }).run();
      return a!.id;
    };
    const mk = async (title: string, audienceId: number | null) => await t.db.insert(events).values({ title, startDate: '2027-01-01', endDate: '2027-01-01', audienceId }).run();
    await mk('alle', null);
    await mk('team-sonnen', await audience({ kind: 'gruppe_team', groupId: g.id }));
    await mk('ben', await audience({ kind: 'person', userId: t.users.ben.id }));
    await mk('eltern', await audience({ kind: 'rolle', roleKey: 'erziehungsberechtigt' }));
    // the calendar filters in SQL
    const visible = async (email: string) =>
      ((await (await (await t.as(email)).get('/calendar?from=2027-01-01&to=2027-01-01')).json()) as { kind: string; title: string }[]).filter((i) => i.kind === 'termin').map((i) => i.title).sort();
    expect(await visible('anna@test.local')).toEqual(['alle', 'team-sonnen']);
    expect(await visible('ben@test.local')).toEqual(['alle', 'ben']);
    expect(await visible('eb@test.local')).toEqual(['alle', 'eltern']);
  });
});


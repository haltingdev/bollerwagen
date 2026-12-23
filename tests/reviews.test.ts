import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { reviews } from './schema/index.js';
import { setup } from './helpers.js';

async function kita() {
  const t = await setup();
  return { ...t, vorstand: await t.as('vorstand@test.local'), anna: await t.as('anna@test.local'), ben: await t.as('ben@test.local'), eb: await t.as('eb@test.local') };
}

describe('Staff reviews', () => {
  it('360: questionnaires to team and families, answers with names only for the board, feedback once shared', async () => {
    const t = await kita();
    expect((await t.anna.post('/reviews', { employeeId: t.users.anna.id, title: 'X' })).status).toBe(403);

    const created = await t.vorstand.post('/reviews', {
      employeeId: t.users.anna.id,
      title: 'Mitarbeitergespräch 2027',
      respondentRules: [{ kind: 'rolle', roleKey: 'mitarbeiter' }],
      respondentIds: [t.users.eb.id],
      dueDate: '2027-02-15',
      meetingDate: '2027-03-01',
      meetingTime: '14:00',
    });
    expect(created.status).toBe(201);
    const r = await created.json();
    // Anna gets no questionnaire about herself; Ben (team) and eb (chosen) do
    expect(r.respondents.map((x: any) => x.name).sort()).toEqual(['ben', 'eb']);
    expect(r.questions[0].text).toBe('Was schätzt du an der Zusammenarbeit mit anna?');
    expect((await (await t.ben.get('/notifications')).json()).items[0]).toMatchObject({ category: 'feedback', title: 'Fragebogen zu anna' });

    // Ben fills it in
    const list = await (await t.ben.get('/reviews/questionnaires')).json();
    expect(list).toEqual([expect.objectContaining({ employeeName: 'anna', open: true, submittedAt: null })]);
    const qb = await (await t.ben.get(`/reviews/questionnaires/${list[0].id}`)).json();
    const [q1, q2] = qb.questions;
    expect((await t.ben.put(`/reviews/questionnaires/${list[0].id}`, { answers: { [q2.id]: '7' } })).status).toBe(400);
    await t.ben.put(`/reviews/questionnaires/${list[0].id}`, { answers: { [q1.id]: 'Sehr hilfsbereit', [q2.id]: '5' }, submit: true });
    // nobody sees the questionnaires of others
    expect((await t.eb.get(`/reviews/questionnaires/${list[0].id}`)).status).toBe(404);

    // the board sees answers with names, Anna sees none of it
    const d = await (await t.vorstand.get(`/reviews/${r.id}`)).json();
    expect(d.respondents.find((x: any) => x.name === 'ben').answers[q1.id]).toBe('Sehr hilfsbereit');
    expect(d.respondents.find((x: any) => x.name === 'eb').answers).toEqual({});
    expect((await t.anna.get(`/reviews/${r.id}`)).status).toBe(403);
    expect((await (await t.anna.get('/reviews/mine')).json())[0]).toMatchObject({ feedback: null, meetingDate: '2027-03-01' });

    // write feedback and share it: Anna sees it, questionnaires are closed
    expect((await t.vorstand.post(`/reviews/${r.id}/share`)).status).toBe(400);
    await t.vorstand.patch(`/reviews/${r.id}`, { feedback: 'Danke für dein Engagement im Garten.' });
    await t.vorstand.post(`/reviews/${r.id}/share`);
    expect((await (await t.anna.get('/reviews/mine')).json())[0].feedback).toBe('Danke für dein Engagement im Garten.');
    expect((await (await t.anna.get('/notifications')).json()).items[0]).toMatchObject({ category: 'feedback', link: '/mein-feedback' });
    expect((await t.eb.put(`/reviews/questionnaires/${list[0].id}`, { answers: {} })).status).toBe(404);

    // calendar: Anna and the board see the meeting, Ben doesn't
    const cal = async (c: any) => (await (await c.get('/calendar?from=2027-03-01&to=2027-03-01')).json()).filter((i: any) => i.ref?.type === 'review');
    expect((await cal(t.anna))[0]).toMatchObject({ kind: 'termin', tags: ['Mitarbeitergespräch'], title: 'Mitarbeitergespräch 2027', startTime: '14:00' });
    expect((await cal(t.vorstand))[0].title).toBe('Mitarbeitergespräch: anna');
    expect(await cal(t.ben)).toEqual([]);
  });

  it('without 360: the board writes feedback directly; can be switched off for all', async () => {
    const t = await kita();
    await t.vorstand.patch('/settings', { reviews360: false });
    const r = await (await t.vorstand.post('/reviews', { employeeId: t.users.ben.id, title: 'Jahresgespräch', withSelf: false, respondentRules: [{ kind: 'rolle', roleKey: 'mitarbeiter' }] })).json();
    expect(r).toMatchObject({ with360: false, status: 'auswertung', respondents: [] });
    expect(await (await t.anna.get('/reviews/questionnaires')).json()).toEqual([]);
  });

  it('retention: answers are deleted after the period, feedback stays; the template can be adapted', async () => {
    const t = await kita();
    const qs = await (await t.vorstand.put('/reviews/questions', { questions: [{ text: 'Wie läuft es mit {name}?', kind: 'text' }] })).json();
    expect(qs).toHaveLength(1);
    const r = await (await t.vorstand.post('/reviews', { employeeId: t.users.anna.id, title: 'G', respondentIds: [t.users.ben.id] })).json();
    expect(r.questions).toEqual([expect.objectContaining({ text: 'Wie läuft es mit anna?' })]);
    await t.vorstand.patch(`/reviews/${r.id}`, { feedback: 'Gut' });
    await t.vorstand.post(`/reviews/${r.id}/close`);
    await t.db.update(reviews).set({ closedAt: '2026-01-01T00:00:00.000Z' }).where(eq(reviews.id, r.id)).run();
    expect(await t.runJob('reviews.retention', { date: '2028-12-31' })).toBe(0); // 36 months are not over yet
    expect(await t.runJob('reviews.retention', { date: '2029-02-01' })).toBe(1);
    const d = await (await t.vorstand.get(`/reviews/${r.id}`)).json();
    expect(d).toMatchObject({ respondents: [], feedback: 'Gut' });
    expect(d.answersDeletedAt).toBeTruthy();
  });

  it('after sharing, only a changed meeting is reported', async () => {
    const t = await kita();
    const r = await (await t.vorstand.post('/reviews', { employeeId: t.users.anna.id, title: 'G', with360: false, withSelf: false, meetingDate: '2027-03-01', meetingTime: '14:00' })).json();
    await t.vorstand.patch(`/reviews/${r.id}`, { feedback: 'Gut' });
    await t.vorstand.post(`/reviews/${r.id}/share`);
    const reported = async () => (await (await t.anna.get('/notifications')).json()).items.filter((n: any) => n.kind === 'review.meeting').length;
    await t.vorstand.patch(`/reviews/${r.id}`, { meetingDate: '2027-03-01' });
    expect(await reported()).toBe(0);
    await t.vorstand.patch(`/reviews/${r.id}`, { meetingTime: '15:00' });
    expect(await reported()).toBe(1);
  });

  it('the area can be switched off', async () => {
    const t = await kita();
    await t.vorstand.put('/settings/modules', { off: ['gespraeche'] });
    expect((await t.vorstand.get('/reviews')).status).toBe(404);
  });

  it('self-assessment: in the first person, only for the person and the board, apart from the others, also without 360', async () => {
    const t = await kita();
    const r = await (await t.vorstand.post('/reviews', { employeeId: t.users.anna.id, title: 'Gespräch', respondentIds: [t.users.ben.id] })).json();
    expect(r).toMatchObject({ withSelf: true, requests: 1, self: { submittedAt: null } });
    expect((await (await t.anna.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'review.self' });

    const mine = await (await t.anna.get('/reviews/mine')).json();
    const selfId = mine[0].self.requestId;
    const q = await (await t.anna.get(`/reviews/questionnaires/${selfId}`)).json();
    expect(q.isSelf).toBe(true);
    expect(q.questions[1].text).toBe('Wie zuverlässig und verbindlich erlebst du dich selbst?');
    await t.anna.put(`/reviews/questionnaires/${selfId}`, { answers: { [q.questions[1].id]: '3' }, submit: true });
    expect((await t.ben.get(`/reviews/questionnaires/${selfId}`)).status).toBe(404);

    const d = await (await t.vorstand.get(`/reviews/${r.id}`)).json();
    expect(d.self.answers[q.questions[1].id]).toBe('3');
    expect(d.respondents.map((x: any) => x.name)).toEqual(['ben']); // not among the others

    // without 360, only the self-assessment
    await t.vorstand.patch('/settings', { reviews360: false });
    const r2 = await (await t.vorstand.post('/reviews', { employeeId: t.users.ben.id, title: 'Nur selbst' })).json();
    expect(r2).toMatchObject({ with360: false, withSelf: true, status: 'fragebogen', respondents: [], self: { submittedAt: null } });
  });
});

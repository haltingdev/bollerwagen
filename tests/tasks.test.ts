import { describe, expect, it } from 'vitest';
import { PW, setup } from './helpers.js';

async function kita() {
  const t = await setup();
  const vorstand = await t.as('vorstand@test.local');
  await t.createUser({ email: 'lea@test.local', name: 'lea', password: PW, roles: ['mitarbeiter', 'leitung'] });
  // eb belongs to a family, for crediting help as a duty
  const mia = (await (await vorstand.post('/families/children', { firstName: 'Mia', lastName: 'M' })).json()).id;
  await vorstand.put(`/families/children/${mia}/guardians/${t.users.eb.id}`, {});
  return { ...t, vorstand, eb: await t.as('eb@test.local'), anna: await t.as('anna@test.local'), ben: await t.as('ben@test.local'), lea: await t.as('lea@test.local'), admin: await t.as('admin@test.local') };
}

const titles = async (c: any) => (await (await c.get('/tasks')).json()).map((x: any) => x.title);

describe('Tasks', () => {
  it('everybody can create; visible by audience, inherited from the project', async () => {
    const t = await kita();
    await t.anna.post('/tasks', { title: 'Lampe im Flur defekt', category: 'reparatur' });
    await t.vorstand.post('/tasks', { title: 'Mietvertrag prüfen', audience: [{ kind: 'rolle', roleKey: 'vorstand' }] });
    const proj = await (await t.lea.post('/projects', { title: 'Team-Fortbildung', audience: [{ kind: 'rolle', roleKey: 'mitarbeiter' }] })).json();
    await t.lea.post('/tasks', { title: 'Referentin anfragen', projectId: proj.id });
    expect((await t.eb.post('/projects', { title: 'X', audience: [] })).status).toBe(403);

    expect(await titles(t.eb)).toEqual(['Lampe im Flur defekt']);
    expect(await titles(t.ben)).toEqual(expect.arrayContaining(['Lampe im Flur defekt', 'Referentin anfragen']));
    expect(await titles(t.ben)).not.toContain('Mietvertrag prüfen');
    // the head doesn't get around "board only"
    expect(await titles(t.lea)).not.toContain('Mietvertrag prüfen');
    const ref = (await (await t.ben.get('/tasks')).json()).find((x: any) => x.title === 'Referentin anfragen');
    expect(ref).toMatchObject({ audienceFromProject: true, canEdit: false, project: { title: 'Team-Fortbildung' } });
    const projects = await (await t.ben.get('/projects')).json();
    expect(projects[0]).toMatchObject({ title: 'Team-Fortbildung', total: 1, done: 0 });
    expect(await (await t.eb.get('/projects')).json()).toEqual([]);
  });

  it('board: status and order, done notifies the creator, permissions', async () => {
    const t = await kita();
    const a = await (await t.anna.post('/tasks', { title: 'A' })).json();
    const b = await (await t.anna.post('/tasks', { title: 'B' })).json();
    expect(b.sortOrder).toBeGreaterThan(a.sortOrder);
    // move B before A
    await t.anna.patch(`/tasks/${b.id}`, { sortOrder: a.sortOrder - 1 });
    expect((await titles(t.anna)).slice(0, 2)).toEqual(['B', 'A']);
    // others can't move it, the head can
    expect((await t.ben.patch(`/tasks/${a.id}`, { status: 'in_arbeit' })).status).toBe(403);
    const moved = await (await t.lea.patch(`/tasks/${a.id}`, { status: 'erledigt' })).json();
    expect(moved).toMatchObject({ status: 'erledigt', completedBy: expect.any(Number) });
    expect((await (await t.anna.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'task.done', title: 'Erledigt: A' });
    const reopened = await (await t.anna.patch(`/tasks/${a.id}`, { status: 'offen' })).json();
    expect(reopened.completedAt).toBeNull();
    expect((await t.ben.del(`/tasks/${a.id}`)).status).toBe(403);
    expect((await t.anna.del(`/tasks/${a.id}`)).status).toBe(204);
    expect((await (await t.vorstand.get('/audit?entityType=task')).json()).map((e: any) => e.action)).toEqual(['task.deleted', 'task.updated', 'task.updated', 'task.created', 'task.created']);
  });

  it('assignees: only head and board assign; help wanted → volunteer', async () => {
    const t = await kita();
    expect((await t.anna.post('/tasks', { title: 'X', assigneeIds: [t.users.ben.id] })).status).toBe(403);
    const task = await (await t.vorstand.post('/tasks', { title: 'Sandkasten auffüllen', category: 'garten', helpWanted: true, dueDate: '2027-04-10', assigneeIds: [t.users.anna.id] })).json();
    expect((await (await t.anna.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'task.assigned', title: 'vorstand hat dir eine Aufgabe gegeben: Sandkasten auffüllen' });
    // Anna (assigned) can't add others
    expect((await t.anna.put(`/tasks/${task.id}/assignees`, { userIds: [t.users.anna.id, t.users.ben.id] })).status).toBe(403);
    // eb volunteers
    const taken = await (await t.eb.post(`/tasks/${task.id}/take`)).json();
    expect(taken.assignees.map((a: any) => [a.name, a.self])).toEqual([['anna', false], ['eb', true]]);
    expect((await t.eb.post(`/tasks/${task.id}/take`)).status).toBe(409);
    expect((await (await t.vorstand.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'task.helper', title: 'eb hilft mit: Sandkasten auffüllen' });
    // now assigned, eb may edit the task
    expect((await t.eb.patch(`/tasks/${task.id}`, { status: 'in_arbeit' })).status).toBe(200);
    // calendar: own tasks that are due
    const cal = await (await t.eb.get('/calendar?from=2027-04-01&to=2027-04-30')).json();
    expect(cal.filter((i: any) => i.kind === 'aufgabe').map((i: any) => i.title)).toEqual(['Sandkasten auffüllen']);
    // one reminder to all assignees the day before
    expect(await t.runJob('tasks.reminders', { date: '2027-04-09' })).toBe(2);
    expect(await t.runJob('tasks.reminders', { date: '2027-04-09' })).toBe(0);

    // credit the help as a family duty (coordinator, board)
    expect((await t.eb.post(`/tasks/${task.id}/credit`, { userId: t.users.eb.id, minutes: 120 })).status).toBe(403);
    expect((await t.vorstand.post(`/tasks/${task.id}/credit`, { userId: t.users.anna.id, minutes: 120 })).status).toBe(400); // no family
    expect((await t.vorstand.post(`/tasks/${task.id}/credit`, { userId: t.users.eb.id, minutes: 120, date: '2026-10-01' })).status).toBe(200);
    expect((await t.vorstand.post(`/tasks/${task.id}/credit`, { userId: t.users.eb.id, minutes: 60 })).status).toBe(409);
    const fam = (await (await t.eb.get('/families/households/mine')).json())[0];
    const acc = await (await t.eb.get(`/duties/accounts/${fam.id}?year=2026`)).json();
    expect(acc.account.corrections).toBe(120);
    expect(acc.corrections[0].note).toBe('Aufgabe: Sandkasten auffüllen (eb)');
  });

  it('purchase: the board approves, those involved are notified', async () => {
    const t = await kita();
    const task = await (await t.anna.post('/tasks', { title: 'Neuer Toaster', category: 'anschaffung', purchase: { estimatedCost: 35 } })).json();
    expect(task.purchase).toMatchObject({ estimatedCost: 35, approval: 'offen', purchaseStatus: 'offen' });
    expect((await (await t.vorstand.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'purchase.requested' });
    expect((await t.lea.post(`/tasks/${task.id}/purchase/decide`, { approval: 'freigegeben' })).status).toBe(403);
    const ok = await (await t.vorstand.post(`/tasks/${task.id}/purchase/decide`, { approval: 'freigegeben', note: 'Bitte beim Elektromarkt' })).json();
    expect(ok.purchase).toMatchObject({ approval: 'freigegeben', approvalNote: 'Bitte beim Elektromarkt' });
    expect((await (await t.anna.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'purchase.decided', title: 'Anschaffung freigegeben: Neuer Toaster' });
    const bought = await (await t.anna.put(`/tasks/${task.id}/purchase`, { actualCost: 32.9, purchaseStatus: 'gekauft' })).json();
    expect(bought.purchase).toMatchObject({ actualCost: 32.9, purchaseStatus: 'gekauft', approval: 'freigegeben' });
  });

  it('comments on tasks; an admin without another role sees only tasks for everybody', async () => {
    const t = await kita();
    const task = await (await t.anna.post('/tasks', { title: 'Elternabend vorbereiten', audience: [{ kind: 'rolle', roleKey: 'mitarbeiter' }] })).json();
    expect((await t.ben.post(`/subjects/${task.subjectId}/comments`, { body: 'Ich mach die Einladung' })).status).toBe(201);
    expect((await t.eb.get(`/subjects/${task.subjectId}/comments`)).status).toBe(404);
    expect((await (await t.anna.get('/notifications')).json()).items[0]).toMatchObject({ kind: 'comment.created', link: `/aufgaben?aufgabe=${task.id}` });
    expect(await titles(t.admin)).not.toContain('Elternabend vorbereiten');
  });
});

import { describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

type State = { flags: string[]; checklist: null | { hidden: boolean; completedAt: string | null; steps: { key: string; done: boolean }[] } };

describe('Introductions per person', () => {
  it('remembers which ones somebody has seen, until they reset them; only known keys', async () => {
    const t = await setup();
    const eb = await t.as('eb@test.local');
    expect(await (await eb.get('/onboarding')).json()).toEqual({ flags: [], checklist: null });
    await eb.put('/onboarding/flags/tour.welcome', { on: true });
    // setting it twice is no error
    expect((await eb.put('/onboarding/flags/tour.welcome', { on: true })).status).toBe(200);
    const s = (await (await eb.put('/onboarding/flags/area.duties', { on: true })).json()) as State;
    expect(s.flags.sort()).toEqual(['area.duties', 'tour.welcome']);
    // others are not affected
    const anna = await t.as('anna@test.local');
    expect(((await (await anna.get('/onboarding')).json()) as State).flags).toEqual([]);
    expect(((await (await eb.put('/onboarding/flags/area.duties', { on: false })).json()) as State).flags).toEqual(['tour.welcome']);
    expect(((await (await eb.del('/onboarding/flags')).json()) as State).flags).toEqual([]);
    expect((await eb.put('/onboarding/flags/irgendwas', { on: true })).status).toBe(400);
    expect((await eb.put('/onboarding/flags/area.X', { on: true })).status).toBe(400);
    expect((await t.app.request('/api/onboarding')).status).toBe(401);
  });
});

describe('First steps of the kita', () => {
  it('the steps follow the data, are shared by all who set up the kita, and stay completed', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const admin = await t.as('admin@test.local');
    const eb = await t.as('eb@test.local');
    const get = async (who = vorstand) => ((await (await who.get('/onboarding')).json()) as State).checklist!;
    const steps = async () => Object.fromEntries((await get()).steps.map((s) => [s.key, s.done]));
    // the test accounts already include staff and a guardian
    expect(await steps()).toEqual({ profile: false, groups: false, team: true, children: false, guardians: true, modules: false });
    expect((await eb.patch('/onboarding/checklist', { hidden: true })).status).toBe(403);

    // hidden for everybody who sets up the kita
    await vorstand.patch('/onboarding/checklist', { hidden: true });
    expect((await get(admin)).hidden).toBe(true);
    await admin.patch('/onboarding/checklist', { hidden: false, modulesReviewed: true });

    await vorstand.patch('/kita', { street: 'Weg 1', postalCode: '50667', city: 'Köln', email: 'info@kita.test' });
    expect((await vorstand.post('/groups', { name: 'Sonnen' })).status).toBe(201);
    expect(await steps()).toMatchObject({ profile: true, groups: true, modules: true, children: false });
    expect((await get()).completedAt).toBeNull();

    expect((await vorstand.post('/families/children', { firstName: 'Mia', lastName: 'M' })).status).toBe(201);
    const done = await get();
    expect(done.steps.every((s) => s.done)).toBe(true);
    expect(done.completedAt).toBeTruthy();
    // a step is open again: the set-up stays completed
    await vorstand.patch('/kita', { street: '' });
    expect((await get()).completedAt).toBe(done.completedAt);
  });
});

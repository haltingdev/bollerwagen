import { describe, expect, it } from 'vitest';
import { PW, setup } from './helpers.js';

// From the security review: looking for [[links]] in the pages of the wiki takes quadratic time for a text of many "["
// without a "]". Every reader of any other page pays for it, on a thread of the server.
describe('review ops: wiki back links', () => {
  it('a page full of "[" does not slow down reading other pages', async () => {
    const t = await setup();
    await t.createUser({ email: 'mia@test.local', name: 'mia', password: PW, roles: ['vereinsmitglied', 'erziehungsberechtigt'] });
    const board = await t.as('vorstand@test.local');
    const member = await t.as('mia@test.local');
    const top = await (await board.post('/wiki', { title: 'Für neue Familien', body: 'Willkommen' })).json();

    const before = Date.now();
    expect((await board.get(`/wiki/${top.id}`)).status).toBe(200);
    const usual = Date.now() - before;

    // a member of the association may add pages below a page for everyone; 200,000 characters is the limit of a page
    const hostile = '['.repeat(200_000);
    for (let i = 0; i < 3; i++) {
      const made = await member.post('/wiki', { parentId: top.id, title: `Notizen ${i}`, body: hostile });
      expect(made.status).toBe(201);
    }

    const start = Date.now();
    expect((await board.get(`/wiki/${top.id}`)).status).toBe(200);
    const slow = Date.now() - start;
    console.log(`reading a page: ${usual} ms before, ${slow} ms with three hostile pages`);
    expect(slow).toBeLessThan(1000);
  }, 120_000);
});

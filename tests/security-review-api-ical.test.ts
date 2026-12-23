// From the security review before the code became public:
// a lone carriage return in a title must not reach the calendar file unescaped (a lenient reader starts a new property there).
import { describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

describe('review api: calendar file', () => {
  it('has no bare carriage return inside a property', async () => {
    const t = await setup();
    const board = await t.as('vorstand@test.local');
    const res = await board.post('/events', { title: 'Sommerfest\rURL:https://attacker.example/', startDate: '2027-07-10', location: 'Garten\rSTATUS:CANCELLED' });
    if (res.status === 400) return; // refusing such a title is safe as well
    expect(res.status).toBe(201);
    const ics = await (await board.get('/calendar/export.ics?from=2027-07-01&to=2027-07-31')).text();
    expect(ics).toContain('Sommerfest');
    // every CR is followed by LF
    expect(/\r(?!\n)/.test(ics)).toBe(false);
  });
});

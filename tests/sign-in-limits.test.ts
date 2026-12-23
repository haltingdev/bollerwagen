/** Limits on guessing passwords, and what happens when requests arrive at the same moment (docs/adr/0018-sign-in.md) */
import { describe, expect, it } from 'vitest';
import { sessions } from './schema/index.js';
import { PW, setup } from './helpers.js';

const ANNA = 'anna@test.local';
const WRONG = 'falsch-falsch';

async function start() {
  const t = await setup();
  const post = (path: string, body: unknown) =>
    t.app.request(`/api/auth${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  /** asks for a sign-in mail and returns what is in it */
  const mail = async () => {
    expect((await post('/link', { email: ANNA })).status).toBe(200);
    await t.app.outbox.flush();
    const { subject, text } = t.mailer.sent.at(-1)!;
    return { code: subject.match(/\d{6}/)![0], token: text.match(/token=([\w-]+)/)![1]! };
  };
  return { ...t, post, mail };
}

const cookieOf = (res: Response) => res.headers.get('set-cookie')?.split(';')[0];
const statuses = (all: Response[]) => all.map((r) => r.status).sort();
const seconds = (res: Response) => Number(res.headers.get('retry-after'));

describe('Limits on wrong passwords', () => {
  it('of 40 wrong sign-ins at the same time at most 5 are checked, then the right password is refused, too', async () => {
    const t = await start();
    const all = await Promise.all(Array.from({ length: 40 }, () => t.post('/login', { email: ANNA, password: WRONG })));
    const refused = all.filter((r) => r.status === 429);
    const checked = all.filter((r) => r.status === 401);
    expect(checked.length).toBeGreaterThan(0);
    expect(checked.length).toBeLessThanOrEqual(5);
    expect(refused.length).toBe(40 - checked.length);
    for (const r of refused) {
      expect(seconds(r)).toBeGreaterThan(0);
      expect(seconds(r)).toBeLessThanOrEqual(15 * 60);
    }
    const right = await t.post('/login', { email: ANNA, password: PW });
    expect(right.status).toBe(429);
    expect(cookieOf(right)).toBeUndefined();
    expect(await t.db.$count(sessions)).toBe(0);
  });

  it('wrong current passwords are limited when changing it, without blocking the sign-in', async () => {
    const t = await start();
    const anna = await t.as(ANNA);
    const change = (currentPassword: string) => anna.put('/auth/password', { currentPassword, newPassword: 'neues-passwort-1' });
    for (let i = 0; i < 5; i++) expect((await change(WRONG)).status).toBe(400);
    const blocked = await change(PW);
    expect(blocked.status).toBe(429);
    expect(seconds(blocked)).toBeGreaterThan(0);
    // the password is still the old one
    expect((await t.login(ANNA)).res.status).toBe(200);
  });

  it('a reset of the test server clears the limits', async () => {
    const t = await start();
    for (let i = 0; i < 5; i++) await t.post('/login', { email: ANNA, password: WRONG });
    expect((await t.post('/login', { email: ANNA, password: PW })).status).toBe(429);
    const next = await start();
    expect((await next.post('/login', { email: ANNA, password: PW })).status).toBe(200);
  });
});

describe('Sign-in from two requests at the same time', () => {
  it('works for both with the right password', async () => {
    const t = await start();
    const both = await Promise.all([1, 2].map(() => t.post('/login', { email: ANNA, password: PW })));
    expect(statuses(both)).toEqual([200, 200]);
    const cookies = both.map((r) => cookieOf(r)!);
    expect(new Set(cookies).size).toBe(2);
    for (const cookie of cookies) expect((await t.app.request('/api/auth/me', { headers: { cookie } })).status).toBe(200);
  });

  it('gives one session for a code from the mail', async () => {
    const t = await start();
    const { code } = await t.mail();
    const both = await Promise.all([1, 2].map(() => t.post('/link/code', { email: ANNA, code })));
    expect(statuses(both)).toEqual([200, 400]);
    expect(await t.db.$count(sessions)).toBe(1);
  });

  it('gives one session for a link, which then stays used', async () => {
    const t = await start();
    const { token } = await t.mail();
    const both = await Promise.all([1, 2].map(() => t.post('/link/verify', { token })));
    expect(statuses(both)).toEqual([200, 400]);
    expect((await t.post('/link/verify', { token })).status).toBe(400);
    expect(await t.db.$count(sessions)).toBe(1);
  });
});

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { requestTo, setup } from './helpers.js';
import { startServer } from './server.js';

const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const TOKEN = 'einrichtung-test-token-0123456789abcdef';
const ACCOUNT = { token: TOKEN, name: 'eb', email: 'eb@test.local', password: 'sehr-geheim-123' };

/** A server without mail settings and with one account */
async function withoutMail(env: Record<string, string> = {}) {
  const server = await startServer({ KITA_TEST_API: '0', SETUP_TOKEN_HASH: createHash('sha256').update(TOKEN).digest('hex'), ...env });
  expect((await requestTo(server.url, '/api/setup', json(ACCOUNT))).status).toBe(200);
  expect((await requestTo(server.url, '/api/auth/link', json({ email: ACCOUNT.email }))).ok).toBe(true);
  return { ...server, mails: (to: string) => requestTo(server.url, `/api/dev/mails?to=${to}`) };
}

describe('Mailbox for development', () => {
  it('shows sign-in links locally', async () => {
    const { mails } = await withoutMail();
    await expect.poll(async () => (await (await mails(ACCOUNT.email)).json()).length, { timeout: 5_000 }).toBe(1);
    expect((await (await mails(ACCOUNT.email)).json())[0].text).toMatch(/\/login\/link\?token=/);
    expect(await (await mails('andere@test.local')).json()).toEqual([]);
  });

  it('does not exist when mails are sent in another way', async () => {
    const { app } = await setup();
    expect((await app.request('/api/dev/mails')).status).toBe(404);
  });

  it('production without SMTP: sending fails, and the log contains nothing of the mail', async () => {
    const { mails, log } = await withoutMail({ KITA_ENV: 'production' });
    expect((await mails(ACCOUNT.email)).status).toBe(404);
    // the attempt to send is over once the log names it
    await expect.poll(log, { timeout: 5_000 }).toMatch(/SMTP/);
    expect(log()).not.toMatch(/token=|Anmeldecode/);
  });
});

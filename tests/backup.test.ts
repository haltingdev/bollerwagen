/** Backups through the API and by schedule. Format, retention and rotation are tested in `server/src/backup.rs`. */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { setup } from './helpers.js';
import { startServer } from './server.js';

/** a public key; the tests never decrypt */
const RECIPIENT = 'age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p';

async function withBackup() {
  const dir = mkdtempSync(join(tmpdir(), 'kita-backup-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const { url } = await startServer({ BACKUP_DIR: dir, BACKUP_AGE_RECIPIENTS: RECIPIENT });
  const t = await setup({}, url);
  const vorstand = await t.as('vorstand@test.local');
  return { ...t, dir, vorstand, status: async () => (await vorstand.get('/settings/backup')).json() as Promise<any> };
}

describe('Backup', () => {
  it('runs once a day from 02:30 Berlin time and reports failures to the board', async () => {
    const t = await withBackup();
    const ids = async () => (await t.status()).backups.map((b: any) => b.id);
    await t.runJob('backup.tick', { date: '2026-11-14', time: '02:00' });
    expect(await ids()).toEqual([]);
    await t.runJob('backup.tick', { date: '2026-11-14', time: '02:31' });
    await t.runJob('backup.tick', { date: '2026-11-14', time: '06:00' });
    expect(await ids()).toEqual(['20261114T013100Z-daily']);

    // the store fails: tried again every hour, reported once
    rmSync(t.dir, { recursive: true });
    writeFileSync(t.dir, '');
    await t.runJob('backup.tick', { date: '2026-11-15', time: '02:31' });
    await t.runJob('backup.tick', { date: '2026-11-15', time: '02:46' });
    await t.runJob('backup.tick', { date: '2026-11-15', time: '03:40' });
    const kinds = async (email: string) => (await (await (await t.as(email)).get('/notifications')).json() as any).items.map((n: any) => n.kind);
    expect(await kinds('vorstand@test.local')).toEqual(['backup.failed']);
    expect(await kinds('anna@test.local')).toEqual([]);
    expect((await t.status()).status).toMatchObject({ lastAttemptAt: '2026-11-15T02:40:00.000Z', lastErrorAt: '2026-11-15T02:40:00.000Z', lastSuccessId: '20261114T013100Z-daily' });

    // more than 48 hours without a backup
    await t.runJob('backup.tick', { date: '2026-11-16', time: '03:00' });
    expect(await kinds('vorstand@test.local')).toContain('backup.stale');
  });

  it('shows the board the state and allows a backup by hand', async () => {
    const t = await withBackup();
    expect((await (await t.as('anna@test.local')).get('/settings/backup')).status).toBe(403);
    expect((await (await t.as('anna@test.local')).post('/settings/backup')).status).toBe(403);
    expect((await t.vorstand.post('/settings/backup')).status).toBe(200);
    const status = await t.status();
    expect(status.configured).toBe(true);
    expect(status.backups.map((b: any) => b.kind)).toEqual(['manual']);
    expect(status.status.lastSuccessId).toBe(status.backups[0].id);
    // encrypted on disk
    const [db] = readdirSync(join(t.dir, 'db'));
    expect(readFileSync(join(t.dir, 'db', db!)).subarray(0, 21).toString()).toBe('age-encryption.org/v1');
  });
});

describe('Backup without a store', () => {
  it('says that it is not set up and names the retention; only for those who manage settings', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    expect(await (await vorstand.get('/settings/backup')).json()).toEqual({
      configured: false,
      platform: false,
      status: {},
      retention: { daily: 14, weekly: 8, monthly: 6, extra: 3, extraDays: 30, maxMonths: 6 },
    });
    expect((await vorstand.post('/settings/backup')).status).toBe(409);
    const anna = await t.as('anna@test.local');
    expect((await anna.get('/settings/backup')).status).toBe(403);
    expect((await anna.post('/settings/backup')).status).toBe(403);
    expect((await t.app.request('/api/settings/backup')).status).toBe(401);
  });
});

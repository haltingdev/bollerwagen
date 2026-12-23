import { describe, expect, it } from 'vitest';
import { requestTo, setup } from './helpers.js';
import { startServer } from './server.js';

describe('GET /api/health', () => {
  it('reports build, migrations and state without sign-in', async () => {
    const { app } = await setup();
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.database.status).toBe('ok');
    expect(body.database.migrations).toBeGreaterThan(20);
    expect(body.database.lastMigration).toMatch(/^\d{4}_/);
    expect(body.storage.kind).toBe('memory');
    // the scheduler doesn't run in tests
    expect(body.scheduler.status).toBe('off');
  });

  it('reads the build from the environment, with placeholders locally', async () => {
    const build = async (env: Record<string, string>) => (await (await requestTo((await startServer(env)).url, '/api/health')).json()).build;
    expect(await build({})).toEqual({ version: 'dev', gitSha: 'unknown', builtAt: null });
    expect(await build({ APP_VERSION: '1.5.0', GIT_SHA: 'abc123', BUILT_AT: '2026-11-15T10:00:00Z' })).toEqual({
      version: '1.5.0',
      gitSha: 'abc123',
      builtAt: '2026-11-15T10:00:00Z',
    });
  });

  it('answers 503 as soon as the server is shutting down', async () => {
    const { url, stop } = await startServer({ KITA_TEST_API: '0', DRAIN_DELAY_MS: '3000' });
    stop();
    await expect.poll(async () => (await requestTo(url, '/api/health')).status, { timeout: 2_000 }).toBe(503);
  });
});

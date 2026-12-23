/**
 * A server of its own for tests that need other settings than the shared test servers: the binary under test, started
 * with these environment variables, and stopped when the test ends.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';

const freePort = () =>
  new Promise<number>((done) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => done(port));
    });
  });

interface Started {
  url: string;
  /** what the server has written so far */
  log: () => string;
  /** asks the server to stop (SIGTERM) */
  stop: () => void;
}

/** `KITA_TEST_API: '0'` starts it as it runs in production or development, with a database in an empty folder */
export async function startServer(env: Record<string, string> = {}): Promise<Started> {
  const binary = process.env.KITA_RUST_BIN;
  if (!binary) throw new Error('KITA_RUST_BIN is not set: run the tests with scripts/test-http.sh');
  const dir = mkdtempSync(join(tmpdir(), 'kita-test-'));
  const port = await freePort();
  const child = spawn(binary, {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      TMPDIR: process.env.TMPDIR,
      MIGRATIONS_DIR: process.env.MIGRATIONS_DIR ?? join(import.meta.dirname, '../migrations'),
      KITA_TEST_API: '1',
      DATABASE_PATH: join(dir, 'kita.db'),
      FILES_DIR: join(dir, 'files'),
      PORT: String(port),
      ...env,
    },
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const exited = new Promise<void>((done) => child.once('close', () => done()));
  onTestFinished(async () => {
    child.kill('SIGKILL');
    await exited;
    rmSync(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 200; i++) {
    if (child.exitCode !== null) break;
    if (await fetch(`${url}/api/health`).then((r) => r.ok, () => false)) return { url, log: () => log, stop: () => child.kill('SIGTERM') };
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`The server did not start:\n${log}`);
}

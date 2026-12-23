/**
 * What every test starts from: `setup()` gives a fresh database on the test server of this worker, with five accounts.
 *
 * The tests know the server only over HTTP. `scripts/test-http.sh` starts one server per worker with `KITA_TEST_API=1`;
 * beside the real API it offers `/api/__test/*` (`server/src/testing.rs`): SQL, accounts, background jobs, and what
 * went out by mail, webhook and push. Servers with other settings are started by the test itself (`server.ts`).
 *
 * Every answer is checked against the description of the API (`contract.ts`).
 */
import { drizzle, type SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import { checkAnswer } from './contract.js';
import * as schema from './schema/index.js';

/** Password of all accounts of the test server */
export const PW = 'test-passwort-123';

export type DB = SqliteRemoteDatabase<typeof schema>;

export interface Mail {
  to: string[];
  subject: string;
  text: string;
  html?: string;
  fromName?: string;
  replyTo?: string;
}

/** A delivery to the push service of a browser; `body` is the encrypted content (aes128gcm) in base64 */
export interface PushCall {
  url: string;
  headers: Record<string, string>;
  body: string;
}

export interface NewTestUser {
  email: string;
  name?: string;
  /** without: an account that cannot sign in with a password */
  password?: string;
  roles: string[];
}

export interface TestUser {
  id: number;
  email: string;
  name: string;
  active: boolean;
  createdAt: string;
  hasLogin: boolean;
  roles: string[];
}
export type TestUsers = Record<'admin' | 'vorstand' | 'anna' | 'ben' | 'eb', TestUser>;

export type AudienceRule = { kind: string; roleKey?: string; groupId?: number; familyId?: number; userId?: number };

export interface Notification {
  userIds: number[];
  category: string;
  kind: string;
  title: string;
  body?: string;
  link?: string;
  [key: string]: unknown;
}

interface SetupOptions {
  /** gets every webhook the server sent, when the test flushes them */
  webhookFetch?: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => unknown;
  /** how the receivers of webhooks answer (200) */
  webhookStatus?: number;
  /** how the push services answer (201) */
  pushStatus?: number;
}

/** The test server of this worker */
export function testServer(): string {
  const urls = (process.env.KITA_TEST_URLS ?? '').split(',').filter(Boolean);
  if (!urls.length) throw new Error('No test server: run the tests with scripts/test-http.sh');
  const worker = Number(process.env.VITEST_POOL_ID ?? 1);
  return urls[(worker - 1) % urls.length]!;
}

/** The test endpoints of a server */
export const controlOf =
  (base: string) =>
  async <T>(path: string, body?: unknown, method = 'POST'): Promise<T> => {
    const res = await fetch(`${base}/api/__test${path}`, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`Test server ${method} ${path}: ${res.status} ${await res.text()}`);
    return (res.status === 204 ? undefined : await res.json()) as T;
  };

/** A request to a server; its answer has to fit the description of the API */
export async function requestTo(base: string, path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(`${base}${path}`, { redirect: 'manual', ...init });
  await checkAnswer(base, init?.method ?? 'GET', path, res);
  return res;
}

export async function setup(opts: SetupOptions = {}, base = testServer()) {
  const control = controlOf(base);
  const { users } = await control<{ users: TestUsers }>('/reset', { pushStatus: opts.pushStatus, webhookStatus: opts.webhookStatus });
  const db: DB = drizzle(async (sql, params, method) => control<{ rows: any[] }>('/sql', { sql, params, method }), { schema });

  // new mails are appended: a test may empty the list
  const mailer = { sent: [] as Mail[] };
  let mailsSeen = 0;
  const syncMails = async () => {
    const all = await control<Mail[]>('/mails', undefined, 'GET');
    mailer.sent.push(...all.slice(mailsSeen));
    mailsSeen = all.length;
  };

  let webhooksSeen = 0;
  const app = {
    async request(path: string, init?: RequestInit): Promise<Response> {
      const res = await requestTo(base, path, init);
      await syncMails();
      return res;
    },
    outbox: {
      flush: async () => {
        await control('/flush');
        await syncMails();
      },
    },
    webhooks: {
      flush: async () => {
        await control('/webhooks/flush');
        const all = await control<{ url: string; headers: Record<string, string>; body: string }[]>('/outbound', undefined, 'GET');
        for (const o of all.slice(webhooksSeen)) await opts.webhookFetch?.(o.url, { method: 'POST', headers: o.headers, body: o.body });
        webhooksSeen = all.length;
      },
    },
  };

  const pushCalls: PushCall[] = [];

  async function login(email: string, password = PW) {
    const res = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const cookie = res.headers.get('set-cookie')?.split(';')[0];
    await app.outbox.flush();
    return { res, cookie };
  }

  /** Requests as this person */
  async function as(email: string): Promise<Client> {
    const { cookie } = await login(email);
    if (!cookie) throw new Error(`Sign-in failed for ${email}`);
    const call = (method: string) => async (path: string, body?: unknown) => {
      const res = await app.request(`/api${path}`, {
        method,
        headers: { cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      // so that a test can look at the mails right away
      await app.outbox.flush();
      return res;
    };
    const upload = async (name: string, content: Uint8Array | string, type = 'application/octet-stream', query = '') => {
      const form = new FormData();
      form.append('file', new File([typeof content === 'string' ? content : (content as Uint8Array<ArrayBuffer>)], name, { type }));
      return app.request(`/api/files${query}`, { method: 'POST', headers: { cookie }, body: form });
    };
    return { get: call('GET'), post: call('POST'), put: call('PUT'), patch: call('PATCH'), del: call('DELETE'), upload };
  }

  return {
    db,
    app,
    users,
    mailer,
    login,
    as,
    /** another account */
    createUser: (u: NewTestUser) => control<TestUser>('/users', u),
    /** runs a background job now; the keys are in `server/src/testing.rs` */
    runJob: async (key: string, args: { date?: string; time?: string } = {}) => (await control<{ result: unknown }>(`/jobs/${key}`, args)).result,
    /** a notification as the server itself sends them: inbox, mail, push */
    notify: async (n: Notification) => {
      await control('/notify', n);
      await syncMails();
    },
    /** a subject without an area of its own, for comments, watching, attachments and audiences */
    subject: (s: { title: string; audience?: AudienceRule[]; canComment?: boolean; authorId?: number }) => control<{ subjectId: number }>('/subject', s),
    push: {
      calls: pushCalls,
      /** waits for running deliveries and loads the new ones */
      idle: async () => {
        await control('/push/idle');
        const all = await control<PushCall[]>('/push', undefined, 'GET');
        pushCalls.push(...all.slice(pushCalls.length));
      },
    },
  };
}

type Call = (path: string, body?: unknown) => Promise<Response>;
export interface Client {
  get: Call;
  post: Call;
  put: Call;
  patch: Call;
  del: Call;
  /** `query` e.g. `?sensitive=1` */
  upload(name: string, content: Uint8Array | string, type?: string, query?: string): Promise<Response>;
}

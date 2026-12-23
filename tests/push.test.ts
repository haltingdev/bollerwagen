import { createECDH, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { pushSubscriptions } from './schema/index.js';
import { setup } from './helpers.js';

const ece = createRequire(import.meta.url)('http_ece') as { decrypt: (buf: Buffer, p: object) => Buffer };

/** A "browser" with real keys, so that the test can read the encrypted content */
function device(host = 'fcm.googleapis.com') {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    sub: { endpoint: `https://${host}/fcm/send/${randomBytes(8).toString('hex')}`, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') }, label: 'Testgerät' },
    /** decrypts the body of a push call (base64) */
    read: (body: string) => JSON.parse(ece.decrypt(Buffer.from(body, 'base64'), { version: 'aes128gcm', privateKey: ecdh, authSecret: auth.toString('base64url') }).toString()),
  };
}

describe('Web push', () => {
  it('accepts only the push services of browsers', async () => {
    const t = await setup();
    const anna = await t.as('anna@test.local');
    const { keys } = device().sub;
    const accepted = async (endpoint: string) => {
      const { status } = await anna.post('/notifications/push/devices', { endpoint, keys, label: 'Testgerät' });
      expect([200, 400]).toContain(status);
      return status === 200;
    };
    expect(await accepted('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(await accepted('https://updates.push.services.mozilla.com/wpush/v2/abc')).toBe(true);
    expect(await accepted('https://web.push.apple.com/abc')).toBe(true);
    expect(await accepted('https://wns2-par02p.notify.windows.com/w/?token=abc')).toBe(true);
    expect(await accepted('http://fcm.googleapis.com/fcm/send/abc')).toBe(false);
    expect(await accepted('https://fcm.googleapis.com:8443/x')).toBe(false);
    expect(await accepted('https://169.254.169.254/latest')).toBe(false);
    expect(await accepted('https://fcm.googleapis.com.evil.example/x')).toBe(false);
    expect(await accepted('https://user@fcm.googleapis.com/x')).toBe(false);
  });

  it('a registered device gets notifications encrypted, and a test message', async () => {
    const t = await setup();
    const anna = await t.as('anna@test.local');
    const key = await (await anna.get('/notifications/push/key')).json();
    expect(key.publicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/);
    // the same key every time
    expect((await (await anna.get('/notifications/push/key')).json()).publicKey).toBe(key.publicKey);

    expect((await anna.post('/notifications/push/devices', { ...device().sub, endpoint: 'https://169.254.169.254/x' })).status).toBe(400);
    const d = device();
    expect((await anna.post('/notifications/push/devices', d.sub)).status).toBe(200);
    const devices = await (await anna.get('/notifications/push/devices')).json();
    expect(devices).toHaveLength(1);
    expect(devices[0].label).toBe('Testgerät');

    await t.notify({ userIds: [t.users.anna.id], category: 'urlaub', kind: 'vacation.decided', title: 'Urlaub genehmigt', body: '1.–2. März', link: '/urlaub', subjectId: null });
    await t.push.idle();
    expect(t.push.calls).toHaveLength(1);
    const call = t.push.calls[0]!;
    expect(call.url).toBe(d.sub.endpoint);
    expect(call.headers.authorization).toMatch(/^vapid t=.+, k=/);
    expect(call.headers['content-encoding']).toBe('aes128gcm');
    expect(call.headers.ttl).toBe('86400');
    expect(d.read(call.body)).toEqual({ title: 'Urlaub genehmigt', body: '1.–2. März', url: '/urlaub' });

    const test = await (await anna.post('/notifications/push/test')).json();
    expect(test).toEqual({ devices: 1, delivered: 1 });
    await t.push.idle();
    expect(d.read(t.push.calls[1]!.body).title).toBe('Testnachricht');
    expect((await t.db.select().from(pushSubscriptions).get())!.lastSuccessAt).not.toBeNull();
  });

  it('push can be turned off per topic; for absence reports it is on by default', async () => {
    const t = await setup();
    const anna = await t.as('anna@test.local');
    await anna.post('/notifications/push/devices', device().sub);
    const prefs = await (await anna.get('/notifications/preferences')).json();
    const care = prefs.find((p: { category: string }) => p.category === 'betreuung');
    expect(care).toMatchObject({ email: false, push: true, pushDefault: true });

    const res = await (await anna.put('/notifications/preferences', { category: 'urlaub', push: false })).json();
    expect(res).toEqual({ category: 'urlaub', email: true, push: false });
    // changing one of push and mail leaves the other alone
    expect(await (await anna.put('/notifications/preferences', { category: 'urlaub', email: false })).json()).toEqual({ category: 'urlaub', email: false, push: false });
    expect((await anna.put('/notifications/preferences', { category: 'urlaub' })).status).toBe(400);

    await t.notify({ userIds: [t.users.anna.id], category: 'urlaub', kind: 'x', title: 'still' });
    await t.notify({ userIds: [t.users.anna.id], category: 'betreuung', kind: 'x', title: 'laut' });
    await t.push.idle();
    expect(t.push.calls).toHaveLength(1);
  });

  it('a discreet device gets only the topic, no names on the lock screen', async () => {
    const t = await setup();
    const anna = await t.as('anna@test.local');
    const ben = await t.as('ben@test.local');
    const phone = device();
    const laptop = device('updates.push.services.mozilla.com');
    await anna.post('/notifications/push/devices', phone.sub);
    await anna.post('/notifications/push/devices', laptop.sub);
    const phoneId = (await (await anna.get('/notifications/push/devices')).json()).find((d: { endpoint: string }) => d.endpoint === phone.sub.endpoint).id;
    // not the device of somebody else
    expect((await ben.patch(`/notifications/push/devices/${phoneId}`, { discreet: true })).status).toBe(404);
    expect((await anna.patch(`/notifications/push/devices/${phoneId}`, { discreet: true })).status).toBe(200);

    await t.notify({ userIds: [t.users.anna.id], category: 'betreuung', kind: 'attendance.report_created', title: 'Lotta ist krank gemeldet', body: 'Fieber', link: '/anwesenheit', subjectId: null });
    await t.push.idle();
    const byUrl = Object.fromEntries(t.push.calls.map((c) => [c.url, c.body]));
    expect(phone.read(byUrl[phone.sub.endpoint]!)).toEqual({ title: 'Betreuung & Meldungen', body: 'Neue Benachrichtigung – zum Lesen öffnen', url: '/anwesenheit' });
    expect(laptop.read(byUrl[laptop.sub.endpoint]!).title).toBe('Lotta ist krank gemeldet');
  });

  it('expired subscriptions are deleted; a device belongs to whoever registered it last, and only they remove it', async () => {
    // 410: the subscription has expired
    const t = await setup({ pushStatus: 410 });
    const anna = await t.as('anna@test.local');
    const ben = await t.as('ben@test.local');
    const d1 = device();
    await anna.post('/notifications/push/devices', d1.sub);
    await t.notify({ userIds: [t.users.anna.id], category: 'urlaub', kind: 'x', title: 'weg' });
    await t.push.idle();
    expect(await t.db.select().from(pushSubscriptions).all()).toHaveLength(0);

    const d2 = device('updates.push.services.mozilla.com');
    await anna.post('/notifications/push/devices', d2.sub);
    // a shared device: once Ben turns push on, Anna gets nothing there any more
    await ben.post('/notifications/push/devices', d2.sub);
    const rows = await t.db.select().from(pushSubscriptions).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.userId).toBe(t.users.ben.id);
    await anna.post('/notifications/push/devices/remove', { endpoint: d2.sub.endpoint });
    expect(await t.db.select().from(pushSubscriptions).all()).toHaveLength(1);
    await ben.post('/notifications/push/devices/remove', { endpoint: d2.sub.endpoint });
    expect(await t.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, t.users.ben.id)).all()).toHaveLength(0);
  });
});

import { describe, expect, it } from 'vitest';
import { mailOutbox } from './schema/index.js';
import { setup } from './helpers.js';
import { startServer } from './server.js';

const PDF = new TextEncoder().encode('%PDF-1.7 intern');

describe('Security', () => {
  it('sent mails lose their content at once and are deleted after 30 days', async () => {
    const t = await setup();
    await t.app.request('/api/auth/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'eb@test.local' }) });
    await t.app.outbox.flush();
    expect(t.mailer.sent.at(-1)!.text).toContain('token=');
    const row = (await t.db.select().from(mailOutbox).all()).at(-1)!;
    expect(row.sentAt).not.toBeNull();
    expect(row.body).toBe('');
    expect(await t.runJob('mail.prune')).toEqual({ sent: 0, failed: 0 });
    await t.db.update(mailOutbox).set({ sentAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString() }).run();
    expect(await t.runJob('mail.prune')).toEqual({ sent: 1, failed: 0 });
    expect(await t.db.select().from(mailOutbox).all()).toHaveLength(0);
  });

  it('whoever uploaded a file loses it with the subject it belongs to; a file in use cannot be used elsewhere', async () => {
    const t = await setup();
    const vorstand = await t.as('vorstand@test.local');
    const anna = await t.as('anna@test.local');
    const task = await (await vorstand.post('/tasks', { title: 'Dienstplan prüfen', audience: [{ kind: 'rolle', roleKey: 'mitarbeiter' }] })).json();
    const f = await (await anna.upload('Dienstplan.pdf', PDF, 'application/pdf')).json();
    expect((await anna.post(`/subjects/${task.subjectId}/attachments`, { fileIds: [f.id] })).status).toBe(201);
    expect((await anna.get(`/files/${f.id}`)).status).toBe(200);
    // now for the board only: the uploader does not see the file any more either
    await vorstand.patch(`/tasks/${task.id}`, { audience: [{ kind: 'rolle', roleKey: 'vorstand' }] });
    expect((await anna.get(`/files/${f.id}`)).status).toBe(404);

    // the file of a protected document cannot be attached to an open event
    const internal = await (await vorstand.upload('Protokoll.pdf', PDF, 'application/pdf')).json();
    const boardFolder = await (await vorstand.post('/documents/folders', { name: 'Vorstand', audience: [{ kind: 'rolle', roleKey: 'vorstand' }] })).json();
    await vorstand.post('/documents', { folderId: boardFolder.id, title: 'Protokoll', fileId: internal.id });
    const ev = await (await vorstand.post('/events', { title: 'Fest', startDate: '2027-06-05' })).json();
    expect((await vorstand.post(`/subjects/${ev.subjectId}/attachments`, { fileIds: [internal.id] })).status).toBe(400);
    expect((await vorstand.put('/kita/logo', { fileId: internal.id })).status).toBe(400);
    const doc2 = await (await vorstand.post('/documents/folders', { name: 'Offen', audience: [] })).json();
    expect((await vorstand.post('/documents', { folderId: doc2.id, title: 'Kopie', fileId: internal.id })).status).toBe(400);
    expect((await (await t.as('eb@test.local')).get(`/files/${internal.id}`)).status).toBe(404);
  });

  it('behind a proxy the last address in X-Forwarded-For counts, not the ones a client invents', async () => {
    const { url } = await startServer({ TRUST_PROXY: '1' });
    const t = await setup({}, url);
    const attempt = (spoof: string) =>
      t.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': `${spoof}, 203.0.113.7` },
        body: JSON.stringify({ email: `x${spoof}@test.local`, password: 'falsch-falsch' }),
      });
    for (let i = 0; i < 30; i++) expect((await attempt(`10.0.0.${i}`)).status).toBe(401);
    // blocked in spite of the new address: the one added by the proxy is the same
    expect((await attempt('10.9.9.9')).status).toBe(429);
  });
});

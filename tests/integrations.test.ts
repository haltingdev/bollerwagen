import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { apiTokens, webhookDeliveries } from './schema/index.js';
import { addDays, mondayOf, today } from '@bollerwagen/shared/dates';
import { REPORT_KINDS } from './schema/attendance.js';
import { EVENT_REPEAT } from './schema/events.js';
import { valuesOf } from './catalogue.js';
import { TASK_CATEGORIES, TASK_PRIORITY, TASK_STATUS } from './schema/tasks.js';
import { setup } from './helpers.js';

type Sent = { url: string; headers: Record<string, string>; body: string };

async function kita(opts: { fail?: boolean } = {}) {
  const sent: Sent[] = [];
  const t = await setup({
    webhookStatus: opts.fail ? 500 : 200,
    webhookFetch: (url, init) => {
      sent.push({ url, headers: init.headers, body: init.body });
    },
  });
  const vorstand = await t.as('vorstand@test.local');
  const sun = await (await vorstand.post('/groups', { name: 'Sonnen' })).json();
  const mia = await (await vorstand.post('/families/children', { firstName: 'Mia', lastName: 'M', groupId: sun.id })).json();
  await vorstand.put(`/families/children/${mia.id}/guardians/${t.users.eb.id}`, {});
  const eb = await t.as('eb@test.local');
  const anna = await t.as('anna@test.local');

  /** creates a key of this person */
  const token = async (who: typeof eb, body: Record<string, unknown> = {}) => {
    const res = await who.post('/integrations/tokens', { name: 'Test', scopes: null, ...body });
    expect(res.status).toBe(201);
    return (await res.json()).token as string;
  };
  /** calls the public API with a key */
  const v1 = async (key: string, method: string, path: string, body?: unknown) =>
    t.app.request(`/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  const mcp = async (key: string, method: string, params?: unknown, id: number | undefined = 1) => {
    const res = await t.app.request('/api/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', ...(id !== undefined ? { id } : {}), method, ...(params ? { params } : {}) }),
    });
    return res;
  };
  return { ...t, vorstand, eb, anna, sun, mia, token, v1, mcp, sent };
}

describe('Public API: keys', () => {
  it('a key is shown once and works for /api/v1 and /api/mcp only', async () => {
    const t = await kita();
    const key = await t.token(t.eb);
    expect(key).toMatch(/^kk_/);
    const list = await (await t.eb.get('/integrations/tokens')).json();
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(key);
    expect(list[0].prefix).toBe(key.slice(0, 9));

    const me = await (await t.v1(key, 'GET', '/me')).json();
    expect(me.person.email).toBe('eb@test.local');
    expect(me.permissions).toContain('attendance.report');

    // the internal API takes no keys
    expect((await t.app.request('/api/tasks', { headers: { authorization: `Bearer ${key}` } })).status).toBe(401);
    expect((await t.app.request('/api/v1/me')).status).toBe(401);
    expect((await t.v1('kk_falsch', 'GET', '/me')).status).toBe(401);
  });

  it('scopes narrow the rights of the person and never add any; a read-only key cannot write', async () => {
    const t = await kita();
    // eb does not have this right
    expect((await t.eb.post('/integrations/tokens', { name: 'X', scopes: ['attendance.view'] })).status).toBe(400);

    const vKey = await t.token(t.vorstand, { scopes: ['calendar.view'] });
    const me = await (await t.v1(vKey, 'GET', '/me')).json();
    expect(me.permissions).toEqual(['calendar.view']);
    expect((await t.v1(vKey, 'GET', '/attendance/day')).status).toBe(403);
    expect((await t.v1(vKey, 'GET', `/calendar?from=${today()}&to=${addDays(today(), 7)}`)).status).toBe(200);

    const ro = await t.token(t.vorstand, { readOnly: true });
    expect((await t.v1(ro, 'POST', '/tasks', { title: 'Zaun reparieren' })).status).toBe(403);
    expect((await t.v1(ro, 'GET', '/tasks')).status).toBe(200);
  });

  it('a key ends when it is revoked, expires or its owner is deactivated', async () => {
    const t = await kita();
    const key = await t.token(t.eb);
    const [{ id }] = await (await t.eb.get('/integrations/tokens')).json();
    // others cannot revoke it; whoever has users.manage sees all keys
    expect((await t.anna.del(`/integrations/tokens/${id}`)).status).toBe(404);
    const all = await (await t.vorstand.get('/integrations/tokens/all')).json();
    expect(all.map((x: { owner: string }) => x.owner)).toContain('eb');
    expect((await t.eb.del(`/integrations/tokens/${id}`)).status).toBe(204);
    expect((await t.v1(key, 'GET', '/me')).status).toBe(401);

    const key2 = await t.token(t.eb);
    expect((await t.v1(key2, 'GET', '/me')).status).toBe(200);
    expect((await t.vorstand.patch(`/users/${t.users.eb.id}`, { active: false })).status).toBe(200);
    expect((await t.v1(key2, 'GET', '/me')).status).toBe(401);

    // expired
    const key3 = await t.token(t.anna, { expiresInDays: 1 });
    await t.db.update(apiTokens).set({ expiresAt: new Date(Date.now() - 1000).toISOString() }).run();
    expect((await t.v1(key3, 'GET', '/me')).status).toBe(401);
  });

  it('a key cannot manage keys', async () => {
    const t = await kita();
    const key = await t.token(t.eb);
    expect((await t.app.request('/api/integrations/tokens', { headers: { authorization: `Bearer ${key}` } })).status).toBe(401);
  });
});

describe('Public API: operations', () => {
  it('absence reports follow the same rules as in the app', async () => {
    const t = await kita();
    const key = await t.token(t.eb);
    const kids = await (await t.v1(key, 'GET', '/attendance/children')).json();
    expect(kids.map((k: { firstName: string }) => k.firstName)).toEqual(['Mia']);

    const bad = await t.v1(key, 'POST', '/attendance/reports', { childId: t.mia.id, kind: 'spaeter', startDate: today() });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toContain('Uhrzeit');
    // not in the past
    expect((await t.v1(key, 'POST', '/attendance/reports', { childId: t.mia.id, kind: 'krank', startDate: addDays(today(), -1) })).status).toBe(400);

    const res = await t.v1(key, 'POST', '/attendance/reports', { childId: t.mia.id, kind: 'krank', startDate: today() });
    expect(res.status).toBe(201);
    const report = await res.json();
    const list = await (await t.v1(key, 'GET', '/attendance/reports')).json();
    expect(list.map((r: { id: number }) => r.id)).toContain(report.id);
    expect((await t.v1(key, 'POST', `/attendance/reports/${report.id}/cancel`)).status).toBe(200);
  });

  it('an area that is switched off answers 404 and has no tools', async () => {
    const t = await kita();
    const key = await t.token(t.vorstand);
    expect((await t.v1(key, 'GET', '/tasks')).status).toBe(200);
    expect((await t.vorstand.put('/settings/modules', { off: ['aufgaben'] })).status).toBe(200);
    expect((await t.v1(key, 'GET', '/tasks')).status).toBe(404);
    const tools = (await (await t.mcp(key, 'tools/list')).json()).result.tools.map((x: { name: string }) => x.name);
    expect(tools).not.toContain('list_tasks');
    expect(tools).toContain('list_calendar');
  });

  it('tasks can be created, filtered and completed', async () => {
    const t = await kita();
    const key = await t.token(t.vorstand);
    const task = await (await t.v1(key, 'POST', '/tasks', { title: 'Zaun reparieren', category: 'reparatur', helpWanted: true })).json();
    await t.v1(key, 'POST', '/tasks', { title: 'Sand bestellen' });
    expect((await (await t.v1(key, 'GET', '/tasks?helpWanted=true')).json()).map((x: { title: string }) => x.title)).toEqual(['Zaun reparieren']);
    expect((await t.v1(key, 'PATCH', `/tasks/${task.id}`, { status: 'erledigt' })).status).toBe(200);
    expect((await (await t.v1(key, 'GET', '/tasks?status=erledigt')).json()).map((x: { id: number }) => x.id)).toEqual([task.id]);
  });

  it('the OpenAPI description contains operations, parameters and answers', async () => {
    const t = await kita();
    const doc = await (await t.app.request('/api/v1/openapi.json')).json();
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.paths['/attendance/reports'].post.operationId).toBe('create_absence_report');
    expect(doc.paths['/tasks/{id}'].patch.parameters[0]).toMatchObject({ name: 'id', in: 'path', required: true });
    expect(doc.paths['/calendar'].get.parameters.map((p: { name: string }) => p.name)).toEqual(['from', 'to', 'groupId']);
    expect(doc.paths['/me'].get.responses['2XX'].content['application/json'].schema.properties.permissions.type).toBe('array');
  });

  it('the listed values are those the areas use', () => {
    expect(valuesOf('create_absence_report', 'kind')).toEqual([...REPORT_KINDS]);
    expect(valuesOf('update_task', 'status')).toEqual([...TASK_STATUS]);
    expect(valuesOf('update_task', 'priority')).toEqual([...TASK_PRIORITY]);
    expect(valuesOf('update_task', 'category')).toEqual([...TASK_CATEGORIES]);
    expect(valuesOf('create_event', 'repeat')).toEqual([...EVENT_REPEAT]);
  });
});

describe('MCP server', () => {
  it('offers the tools the person has rights for, runs them and reports errors', async () => {
    const t = await kita();
    const key = await t.token(t.eb);
    const init = await (await t.mcp(key, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })).json();
    expect(init.result.protocolVersion).toBe('2025-06-18');
    expect(init.result.capabilities.tools).toBeDefined();
    expect((await t.mcp(key, 'notifications/initialized', undefined, undefined)).status).toBe(202);

    const tools = (await (await t.mcp(key, 'tools/list')).json()).result.tools;
    const names = tools.map((x: { name: string }) => x.name);
    expect(names).toContain('create_absence_report');
    expect(names).not.toContain('get_attendance_day'); // eb may not see the attendance list
    expect(tools.find((x: { name: string }) => x.name === 'create_absence_report').inputSchema.required).toContain('childId');

    const call = await (await t.mcp(key, 'tools/call', { name: 'create_absence_report', arguments: { childId: t.mia.id, kind: 'krank', startDate: today() } })).json();
    expect(call.result.isError).toBeUndefined();
    expect(call.result.structuredContent.kind).toBe('krank');

    const err = await (await t.mcp(key, 'tools/call', { name: 'create_absence_report', arguments: { childId: t.mia.id } })).json();
    expect(err.result.isError).toBe(true);
    expect((await (await t.mcp(key, 'tools/call', { name: 'gibt_es_nicht' })).json()).error.code).toBe(-32602);
    expect((await (await t.mcp(key, 'foo/bar')).json()).error.code).toBe(-32601);
  });

  it('a read-only key gets no writing tools; 401 without a key, 405 for GET', async () => {
    const t = await kita();
    const ro = await t.token(t.vorstand, { readOnly: true });
    const names = (await (await t.mcp(ro, 'tools/list')).json()).result.tools.map((x: { name: string }) => x.name);
    expect(names).toContain('get_attendance_day');
    expect(names.some((n: string) => n.startsWith('create_'))).toBe(false);
    expect((await t.app.request('/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(401);
    expect((await t.app.request('/api/mcp', { headers: { authorization: `Bearer ${ro}` } })).status).toBe(405);
  });

  it('holidays can be listed, set, deleted and restored', async () => {
    const t = await kita();
    const key = await t.token(t.vorstand);
    const tool = async (name: string, args: Record<string, unknown>) => (await (await t.mcp(key, 'tools/call', { name, arguments: args })).json()).result;
    const y = Number(today().slice(0, 4)) + 1;
    await t.vorstand.patch('/settings', { federalState: 'HE' });

    const listed = JSON.parse((await tool('list_holidays', { year: y })).content[0].text) as { date: string; name: string; source: string }[];
    expect(listed.find((h) => h.name === 'Fronleichnam')).toMatchObject({ source: 'state' });
    expect((await tool('set_holiday', { date: `${y}-06-15`, name: 'Heinerfest' })).structuredContent).toEqual({ date: `${y}-06-15`, name: 'Heinerfest', source: 'manual' });
    expect((await tool('delete_holiday', { date: `${y}-12-26` })).isError).toBeUndefined();
    expect((await t.v1(key, 'GET', `/vacation/holidays?year=${y}`).then((r) => r.json())).some((h: { date: string }) => h.date === `${y}-12-26`)).toBe(false);
    expect((await tool('restore_state_holidays', { year: y })).isError).toBeUndefined();
    expect((await t.v1(key, 'GET', `/vacation/holidays?year=${y}`).then((r) => r.json())).some((h: { date: string }) => h.date === `${y}-12-26`)).toBe(true);

    // staff without the right to manage leave only read
    const names = (await (await t.mcp(await t.token(t.anna), 'tools/list')).json()).result.tools.map((x: { name: string }) => x.name);
    expect(names).toContain('list_holidays');
    expect(names).not.toContain('set_holiday');
  });

  it('working time, overtime and time off for it add up', async () => {
    const t = await kita();
    await t.vorstand.patch('/settings', { timeTrackingMode: 'work_times' });
    const vkey = await t.token(t.vorstand);
    const akey = await t.token(t.anna);
    const tool = async (key: string, name: string, args: Record<string, unknown>) => (await (await t.mcp(key, 'tools/call', { name, arguments: args })).json()).result;
    const annaId = t.users.anna.id;
    expect((await tool(vkey, 'set_staff_workdays', { userId: annaId, validFrom: '2000-01-01', weekdays: [1, 2, 3, 4, 5], weeklyHours: 39 })).isError).toBeUndefined();

    const day = addDays(mondayOf(today()), -7);
    expect((await tool(akey, 'log_work_time', { date: day, start: '07:30', end: '16:00' })).structuredContent).toMatchObject({ start: '07:30', end: '16:00' });
    const week = (await tool(akey, 'list_work_times', { from: day, to: day })).structuredContent;
    expect(week.days[0]).toMatchObject({ target: 468, worked: 510, diff: 42 });
    expect((await tool(vkey, 'book_staff_overtime', { userId: annaId, date: day, minutes: 60, note: 'Übertrag' })).isError).toBeUndefined();
    expect((await tool(akey, 'get_staff_overtime_balance', {})).structuredContent).toMatchObject({ balance: 102 });

    const next = addDays(mondayOf(today()), 7);
    const off = (await tool(akey, 'enter_staff_overtime_off', { startDate: next, endDate: next, startHalf: true })).structuredContent;
    expect(off).toMatchObject({ kind: 'overtime_off', status: 'beantragt', minutes: 234 });
    expect((await (await t.v1(vkey, 'GET', '/vacation/overtime/staff')).json()).find((s: { userId: number }) => s.userId === annaId)).toMatchObject({ pendingOffMinutes: 234 });
  });
});

describe('Webhooks', () => {
  it('only for those who manage the settings; events are delivered signed and without names', async () => {
    const t = await kita();
    expect((await t.anna.post('/integrations/webhooks', { name: 'X', url: 'https://example.org/hook', events: ['*'] })).status).toBe(403);
    const created = await (await t.vorstand.post('/integrations/webhooks', { name: 'n8n', url: 'https://example.org/hook', events: ['attendance.report_created'] })).json();
    expect(created.secret).toMatch(/^whsec_/);
    expect(JSON.stringify(await (await t.vorstand.get('/integrations/webhooks')).json())).not.toContain(created.secret);

    // events also come from what people do in the app
    await t.eb.post('/attendance/reports', { childId: t.mia.id, kind: 'krank', startDate: today() });
    await t.app.webhooks.flush();
    // not subscribed
    await t.vorstand.post('/tasks', { title: 'X' });
    await t.app.webhooks.flush();
    expect(t.sent).toHaveLength(1);
    const [s] = t.sent;
    expect(s!.url).toBe('https://example.org/hook');
    expect(s!.headers['x-kita-event']).toBe('attendance.report_created');
    const event = JSON.parse(s!.body);
    expect(event.data).toMatchObject({ childId: t.mia.id, startDate: today() });
    expect(s!.body).not.toContain('Mia'); // no names
    const [, ts, sig] = s!.headers['x-kita-signature']!.match(/^t=(\d+),v1=([0-9a-f]+)$/)!;
    expect(sig).toBe(createHmac('sha256', created.secret).update(`${ts}.${s!.body}`).digest('hex'));

    const deliveries = await (await t.vorstand.get(`/integrations/webhooks/${created.id}/deliveries`)).json();
    expect(deliveries[0]).toMatchObject({ eventType: 'attendance.report_created', lastStatus: 200 });
    expect(deliveries[0].deliveredAt).toBeTruthy();
  });

  it('a failed delivery is repeated later, not at once; other addresses than http are refused', async () => {
    const t = await kita({ fail: true });
    expect((await t.vorstand.post('/integrations/webhooks', { name: 'X', url: 'ftp://example.org', events: ['*'] })).status).toBe(400);
    const h = await (await t.vorstand.post('/integrations/webhooks', { name: 'X', url: 'https://example.org/hook', events: ['*'] })).json();
    expect((await t.vorstand.post(`/integrations/webhooks/${h.id}/test`)).status).toBe(202);
    await t.app.webhooks.flush();
    expect(t.sent).toHaveLength(1);
    const d = (await t.db.select().from(webhookDeliveries).all())[0]!;
    expect(d.deliveredAt).toBeNull();
    expect(d.attempts).toBe(1);
    expect(d.lastStatus).toBe(500);
    expect(d.nextAttemptAt > new Date().toISOString()).toBe(true);
    // not due yet: no second attempt
    await t.app.webhooks.flush();
    expect(t.sent).toHaveLength(1);
  });
});

describe('Webhooks for Slack', () => {
  it('only addresses of hooks.slack.com; an incoming webhook gets blocks without names', async () => {
    const t = await kita();
    const bad = await t.vorstand.post('/integrations/webhooks', { name: 'Slack', url: 'https://example.org/services/x', format: 'slack', events: ['*'] });
    expect(bad.status).toBe(400);
    expect((await t.vorstand.post('/integrations/webhooks', { name: 'Slack', url: 'https://hooks.slack.com/other/x', format: 'slack', events: ['*'] })).status).toBe(400);
    const h = await (
      await t.vorstand.post('/integrations/webhooks', { name: 'Slack', url: 'https://hooks.slack.com/services/T0/B0/xyz', format: 'slack', events: ['attendance.report_created', 'event.created'] })
    ).json();
    expect(h.format).toBe('slack');

    await t.eb.post('/attendance/reports', { childId: t.mia.id, kind: 'krank', startDate: today(), note: 'Fieber' });
    await t.vorstand.post('/events', { title: 'Elternabend <Sonnen> & Co', startDate: '2027-01-12', endDate: '2027-01-12' });
    await t.app.webhooks.flush();
    expect(t.sent).toHaveLength(2);
    const report = JSON.parse(t.sent[0]!.body);
    expect(report.text).toContain('Gruppe Sonnen');
    // neither the name nor the kind of report nor the note
    expect(t.sent[0]!.body).not.toMatch(/Mia|krank|Fieber/);
    expect(t.sent[0]!.headers['x-kita-signature']).toBeUndefined();
    const ev = JSON.parse(t.sent[1]!.body);
    expect(ev.text).toBe('Termin angelegt · Elternabend <Sonnen> & Co · 12.01.2027');
    expect(ev.blocks[0].text.text).toBe('*Termin angelegt* · Elternabend &lt;Sonnen&gt; &amp; Co · 12.01.2027');
    expect(ev.blocks[1].elements[0].text).toMatch(/\/kalender\|In der App ansehen>$/);
  });

  it('a workflow trigger gets plain texts; the format stays when something else changes', async () => {
    const t = await kita();
    const h = await (await t.vorstand.post('/integrations/webhooks', { name: 'Workflow', url: 'https://hooks.slack.com/triggers/T0/1/abc', format: 'slack', events: ['task.created'] })).json();
    await t.vorstand.post('/tasks', { title: 'Sandkasten auffüllen', dueDate: '2027-03-01' });
    await t.app.webhooks.flush();
    const body = JSON.parse(t.sent[0]!.body);
    expect(body).toMatchObject({ event: 'task.created', label: 'Aufgabe angelegt', title: 'Sandkasten auffüllen', date: '01.03.2027' });
    expect(Object.values(body).every((v) => typeof v === 'string')).toBe(true);

    expect((await (await t.vorstand.patch(`/integrations/webhooks/${h.id}`, { name: 'Neu' })).json()).format).toBe('slack');
    // another address is fine for the standard format, but not for Slack
    expect((await t.vorstand.patch(`/integrations/webhooks/${h.id}`, { format: 'standard', url: 'https://example.org/hook' })).status).toBe(200);
    expect((await t.vorstand.patch(`/integrations/webhooks/${h.id}`, { format: 'slack' })).status).toBe(400);
  });
});

describe('Public API: everyday use', () => {
  it('staff tick off children, acknowledge reports and get statistics, also as CSV', async () => {
    const t = await kita();
    const k = await t.token(t.anna);
    expect((await (await t.v1(k, 'GET', '/me')).json()).permissions).toContain('attendance.record');

    const d = today();
    const rec = await t.v1(k, 'PUT', `/attendance/day/${d}/children/${t.mia.id}`, { status: 'da' });
    expect(rec.status).toBe(200);
    expect((await rec.json()).status.status).toBe('da');

    const ebKey = await t.token(t.eb);
    const report = await (await t.v1(ebKey, 'POST', '/attendance/reports', { childId: t.mia.id, kind: 'krank', startDate: addDays(d, 1) })).json();
    expect((await t.v1(k, 'POST', `/attendance/reports/${report.id}/ack`)).status).toBe(200);

    const stats = await (await t.v1(k, 'GET', `/attendance/stats?from=${d}&to=${addDays(d, 6)}`)).json();
    expect(stats.length).toBe(5); // working days only
    expect(stats.every((s: { date: string }) => s.date >= d)).toBe(true);
    // rights are checked here, too
    expect((await t.v1(ebKey, 'GET', `/attendance/stats?from=${d}&to=${d}`)).status).toBe(403);
    expect((await t.v1(k, 'GET', `/attendance/stats?from=${d}&to=${addDays(d, 200)}`)).status).toBe(400);

    const csv = await t.v1(k, 'GET', `/attendance/stats?from=${d}&to=${addDays(d, 6)}&format=csv`);
    expect(csv.headers.get('content-type')).toContain('text/csv');
    const bytes = new Uint8Array(await csv.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // BOM for Excel
    expect(new TextDecoder().decode(bytes).split('\r\n')[0]).toBe('date;closed;total;expected;present;pickedUp;sick;open;unacknowledged');
    expect((await t.v1(k, 'GET', '/me?format=csv')).status).toBe(406);
  });

  it('an announcement made through the API is always a draft', async () => {
    const t = await kita();
    const key = await t.token(t.vorstand);
    const res = await t.v1(key, 'POST', '/announcements', { title: 'Morgen geschlossen', body: 'Wegen Fortbildung', publish: true });
    expect(res.status).toBe(201);
    expect((await res.json()).publishedAt).toBeNull();
    // families do not see the draft
    const ebKey = await t.token(t.eb);
    const list = await (await t.v1(ebKey, 'GET', '/announcements')).json();
    expect(JSON.stringify(list)).not.toContain('Morgen geschlossen');
  });

  it('documents, the overview of duties and notifications can be read', async () => {
    const t = await kita();
    const key = await t.token(t.vorstand);
    expect((await t.v1(key, 'GET', '/documents/folders')).status).toBe(200);
    expect((await t.v1(key, 'GET', '/documents')).status).toBe(200);
    expect((await t.v1(key, 'GET', '/duties/overview')).status).toBe(200);
    expect((await t.v1(key, 'GET', '/notifications')).status).toBe(200);
  });
});

describe('Keys of the kita (service account)', () => {
  it('only the board creates them; they have exactly the chosen rights, never those to manage accounts', async () => {
    const t = await kita();
    expect((await t.anna.post('/integrations/kita-keys', { name: 'n8n', scopes: ['calendar.view'] })).status).toBe(403);
    expect((await t.vorstand.post('/integrations/kita-keys', { name: 'n8n', scopes: ['users.manage'] })).status).toBe(400);
    expect((await t.vorstand.post('/integrations/kita-keys', { name: 'n8n', scopes: [] })).status).toBe(400);

    const res = await t.vorstand.post('/integrations/kita-keys', { name: 'n8n Küche', scopes: ['tasks.create', 'calendar.view'], readOnly: false });
    expect(res.status).toBe(201);
    const { token: key } = await res.json();
    const me = await (await t.v1(key, 'GET', '/me')).json();
    expect(me.person.name).toBe('Integration: n8n Küche');
    expect(me.permissions.sort()).toEqual(['calendar.view', 'tasks.create']);
    expect(me.person.roles).toEqual([]);

    // task and audit log name the integration
    const task = await (await t.v1(key, 'POST', '/tasks', { title: 'Milch bestellen' })).json();
    expect(task.createdByName ?? task.createdBy).toBeTruthy();
    const log = await (await t.vorstand.get('/audit?entityType=task')).json();
    expect(log[0].actorName).toBe('Integration: n8n Küche');
    expect((await t.v1(key, 'GET', '/attendance/day')).status).toBe(403);
  });

  it('the account does not appear as a person, gets no mails and cannot sign in', async () => {
    const t = await kita();
    const created = await (await t.vorstand.post('/integrations/kita-keys', { name: 'Skript', scopes: ['calendar.view'] })).json();
    const users = await (await t.vorstand.get('/users')).json();
    expect(users.map((u: { name: string }) => u.name)).not.toContain('Integration: Skript');
    const hits = await (await t.vorstand.get('/search?q=Integration')).json();
    expect(JSON.stringify(hits)).not.toContain('Integration: Skript');
    const before = t.mailer.sent.length;
    const email = ((await t.db.select().from((await import('./schema/index.js')).users).all()).find((u) => u.isService) as { email: string; id: number });
    await t.app.request('/api/auth/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: email.email }) });
    await t.app.outbox.flush();
    expect(t.mailer.sent.length).toBe(before);
    // the user administration does not know it
    expect((await t.vorstand.put(`/users/${email.id}/roles`, { roles: ['vorstand'] })).status).toBe(404);

    // listed with the keys of the kita, not with those of people
    expect((await (await t.vorstand.get('/integrations/kita-keys')).json()).map((k: { name: string }) => k.name)).toEqual(['Skript']);
    expect(JSON.stringify(await (await t.vorstand.get('/integrations/tokens/all')).json())).not.toContain('Skript');
    expect((await t.vorstand.del(`/integrations/kita-keys/${created.id}`)).status).toBe(204);
    expect((await t.v1(created.token, 'GET', '/me')).status).toBe(401);
  });

  it('works on when the board changes', async () => {
    const t = await kita();
    const { token: key } = await (await t.vorstand.post('/integrations/kita-keys', { name: 'Tabelle', scopes: ['calendar.view'] })).json();
    // a second board member, then the first one leaves
    await t.vorstand.put(`/users/${t.users.admin.id}/roles`, { roles: ['vorstand'] });
    const successor = await t.as('admin@test.local');
    expect((await successor.patch(`/users/${t.users.vorstand.id}`, { active: false })).status).toBe(200);
    expect((await t.v1(key, 'GET', '/me')).status).toBe(200);
  });
});

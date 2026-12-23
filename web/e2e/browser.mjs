/**
 * Opens and uses the web app in a real browser, on a server with the demo data. Started by run.sh.
 *
 *   node e2e/browser.mjs pages <url> [--write]             opens every page for every role
 *   node e2e/browser.mjs actions <user>[:1/3] <url>        clicks every button, fills in and submits every form
 *
 * Always an error: script errors, console errors, answers from 500 on, empty pages. `pages` also compares each page
 * with pages.json: its heading, the API operations it calls (with the status, if that is not 2xx) and an error text
 * it shows. So a page that loses its content, an answer that suddenly is a 403 and a call that disappears are all
 * noticed; after an intended change `--write` updates the file, and the diff shows what changed. `actions` changes
 * data: use a fresh database for each run.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const PASSWORD = 'demo-passwort-1'; // DEMO_PASSWORD in server/src/demo.rs
const ROLES = ['vorstand', 'anna', 'ben', 'emil', 'visitor'];
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const [mode, ...rest] = process.argv.slice(2);
const write = rest.includes('--write');
const args = rest.filter((a) => a !== '--write');
const base = args.at(-1); // e.g. http://localhost:3000

// From the router, so that a new page is included by itself; pages with an id open an entry and a missing one
const router = read('../src/router.tsx');
const all = (re) => [...router.matchAll(re)].map((m) => m[1]);
const ids = mode === 'pages' ? [1, 9999] : [1];
const paths = all(/\b(?:route|moved)\('([^']+)'/g).flatMap((p) => (p.includes('$id') ? ids.map((id) => p.replace('$id', id)) : [p]));
const publicPaths = [...all(/path === '([^']+)'/g), '/', '/stellen/1', '/gibt-es-nicht'];
if (paths.length < 50 || publicPaths.length < 8) throw new Error('hardly any pages found: does the pattern above still fit src/router.tsx?');

/** Operations of the API as in openapi.json; the fixed path wins over one with a parameter */
const operations = Object.entries(JSON.parse(read('../../openapi.json')).paths)
  .flatMap(([path, methods]) => Object.keys(methods).map((m) => ({ name: `${m.toUpperCase()} ${path}`, re: new RegExp(`^${m.toUpperCase()} ${path.replace(/[.]/g, '\\.').replace(/\{[^}]+\}/g, '[^/]+')}$`) })))
  .sort((a, b) => a.name.split('{').length - b.name.split('{').length);
const operation = (method, path) => {
  const call = `${method} ${path.replace(/^\/api/, '')}`;
  return operations.find((o) => o.re.test(call))?.name;
};

/** Waits until the text no longer changes: live connections stay open, so „networkidle“ never comes */
async function settled(page) {
  let text = '';
  for (let same = 0, i = 0; same < 5 && i < 100; i++) {
    await page.waitForTimeout(80);
    const now = await page.locator('body').innerText();
    same = now === text && now.length > 0 && page.open === 0 ? same + 1 : 0;
    text = now;
  }
  return text;
}

async function openPage(ctx) {
  const page = await ctx.newPage();
  Object.assign(page, { open: 0, calls: [], problems: [] });
  page.on('pageerror', (e) => page.problems.push(`script error: ${e.message.slice(0, 300)}`));
  page.on('console', (m) => {
    // the browser repeats answers from 400 on here; those are counted below, with their address
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) page.problems.push(`console error: ${m.text().slice(0, 300)}`);
  });
  page.on('dialog', (d) => d.accept('Test').catch(() => {}));
  const counts = (r) => r.url().startsWith(base) && !r.url().includes('/stream');
  page.on('request', (r) => counts(r) && page.open++);
  page.on('requestfailed', (r) => counts(r) && page.open--);
  page.on('requestfinished', async (r) => {
    if (!counts(r)) return;
    const response = await r.response();
    page.open--;
    const [path, status] = [new URL(r.url()).pathname, response?.status() ?? 0];
    if (!path.startsWith('/api/')) {
      if (status >= 400) page.problems.push(`${status} for the file ${path}`);
      return;
    }
    if (path.startsWith('/api/dev/')) return; // mailbox for development, on purpose not in openapi.json
    const name = operation(r.method(), path);
    if (!name) page.problems.push(`not in openapi.json: ${r.method()} ${path}`);
    if (status >= 500) page.problems.push(`${status} from ${r.method()} ${path}`);
    page.calls.push({ name: name ?? `${r.method()} ${path}`, status });
  });
  return page;
}

/** What the page shows now and what happened since the last look */
async function take(page) {
  const text = await settled(page);
  const { calls, problems } = page;
  Object.assign(page, { calls: [], problems: [] });
  const visible = async (selector) => (await page.locator(selector).filter({ visible: true }).allInnerTexts()).map((t) => t.trim().replace(/\s+/g, ' ')).filter(Boolean);
  // public pages have no navigation around them and partly no <main>
  const content = (await page.locator('main').count()) ? await page.locator('main').first().innerText() : text;
  if (!content.trim()) problems.push('empty page');
  const heading = (await visible('main :is(h1, h2)'))[0] ?? (await visible('h1'))[0] ?? content.trim().replace(/\s+/g, ' ').slice(0, 100);
  const errors = await visible('.notice-danger');
  return {
    problems,
    calls: calls.sort((a, b) => a.name.localeCompare(b.name)),
    shows: heading,
    ...(errors.length ? { error: errors.join(' | ') } : {}),
  };
}

const browser = await chromium.launch({ channel: 'chrome' });
async function context(user) {
  const ctx = await browser.newContext({ locale: 'de-DE', timezoneId: 'Europe/Berlin', viewport: { width: 1280, height: 900 } });
  if (user === 'visitor') return ctx;
  const r = await ctx.request.post(`${base}/api/auth/login`, { data: { email: `${user}@kita.local`, password: PASSWORD }, headers: { origin: base } });
  if (!r.ok()) throw new Error(`login as ${user} failed (${r.status()})`);
  // the introduction at the first login covers every page
  const page = await ctx.newPage();
  await page.goto(base);
  await page.getByRole('button', { name: 'Überspringen' }).click();
  await page.locator('dialog').waitFor({ state: 'hidden' });
  await page.close();
  return ctx;
}

let steps = 0;
let bad = 0;
function report(label, problems) {
  steps++;
  if (!problems.length) return;
  bad++;
  console.log(`\n# ${label}\n  ${[...new Set(problems)].join('\n  ')}`);
}

// --- pages ---------------------------------------------------------------------------------------

const LIST = '../e2e/pages.json';

/** { path: { role: { shows, error?, calls } } } from the file, where roles with the same result share an entry */
function expected() {
  const { everywhere, pages } = JSON.parse(read(LIST));
  const out = {};
  for (const [path, entries] of Object.entries(pages))
    for (const [roles, e] of Object.entries(entries))
      for (const role of roles.split(' ')) (out[path] ??= {})[role] = { ...e, calls: [...e.calls, ...everywhere[role]].sort() };
  return out;
}

/** The other way round. What a role calls on every page is listed once. */
function save(found) {
  const everywhere = {};
  for (const role of ROLES) {
    const lists = Object.values(found).flatMap((p) => (p[role] ? [p[role].calls] : []));
    everywhere[role] = lists[0].filter((c) => lists.every((l) => l.includes(c)));
  }
  const pages = Object.entries(found).map(([path, byRole]) => {
    const groups = new Map();
    for (const role of ROLES.filter((r) => byRole[r])) {
      const entry = JSON.stringify({ ...byRole[role], calls: byRole[role].calls.filter((c) => !everywhere[role].includes(c)) });
      groups.set(entry, [...(groups.get(entry) ?? []), role]);
    }
    return `    ${JSON.stringify(path)}: {\n${[...groups].map(([entry, roles]) => `      ${JSON.stringify(roles.join(' '))}: ${entry}`).join(',\n')}\n    }`;
  });
  const lists = Object.entries(everywhere).map(([role, calls]) => `    ${JSON.stringify(role)}: ${JSON.stringify(calls)}`);
  writeFileSync(new URL(LIST, import.meta.url), `{\n  "everywhere": {\n${lists.join(',\n')}\n  },\n  "pages": {\n${pages.join(',\n')}\n  }\n}\n`);
}

function differences(want, got) {
  if (!want) return ['not in pages.json yet'];
  const only = (a, b) => a.calls.filter((c) => !b.calls.includes(c));
  return [
    ...(want.shows === got.shows ? [] : [`shows „${got.shows}“, expected „${want.shows}“`]),
    ...(want.error === got.error ? [] : [`error text ${JSON.stringify(got.error ?? null)}, expected ${JSON.stringify(want.error ?? null)}`]),
    ...only(got, want).map((c) => `unexpected call: ${c}`),
    ...only(want, got).map((c) => `call is missing: ${c}`),
  ];
}

async function pages() {
  const list = write ? {} : expected();
  const jobs = [];
  for (const role of ROLES) {
    const ctx = await context(role);
    jobs.push(...(role === 'visitor' ? publicPaths : paths).map((path) => ({ role, path, ctx })));
  }
  const found = Object.fromEntries([...paths, ...publicPaths].map((p) => [p, {}]));
  const worker = async () => {
    for (let job; (job = jobs.shift()); ) {
      const { role, path, ctx, before, looks = 1 } = job;
      const page = await openPage(ctx);
      await page.goto(base + path, { waitUntil: 'load' });
      const { problems, calls, ...rest } = await take(page);
      await page.close();
      const got = { ...rest, calls: [...new Set(calls.map((c) => (c.status < 300 ? c.name : `${c.name} ${c.status}`)))].sort() };
      // when writing: with the first look
      const other = differences(write ? before : list[path]?.[role], got);
      // Pages open side by side, one may change what another shows, and some do something only the first time.
      // So look again; real errors count at once.
      if (!problems.length && other.length && looks < 3) jobs.push({ ...job, before: got, looks: looks + 1 });
      else report(`${role} ${path}`, [...problems, ...other]);
      found[path][role] = got;
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  if (!write) for (const path of Object.keys(list)) if (!found[path]) report(path, ['in pages.json, but no longer in the router']);
  if (write && !bad) save(found);
  if (write) console.log(bad ? 'pages.json not written because of the errors above' : 'pages.json written: check the diff');
  else if (bad) console.log('\nIf the changes are intended: web/e2e/run.sh pages --write');
}

// --- actions -------------------------------------------------------------------------------------

/** Fills every empty field of the page's forms and returns how many there were */
async function fillIn(page) {
  let n = 0;
  for (const el of await page.locator('main form :is(input, textarea, select):visible:enabled').all()) {
    const field = await el.evaluate((e) => ({ tag: e.tagName, type: e.type, value: e.value, required: e.required, min: e.min })).catch(() => null);
    if (!field) continue;
    const { tag, type, value, required, min } = field;
    if (tag === 'SELECT') {
      if (!value) await el.selectOption({ index: 1 }, { timeout: 500 }).catch(() => {});
      n++;
    } else if (['checkbox', 'radio'].includes(type)) {
      if (required) await el.check({ timeout: 500 }).catch(() => {});
    } else if (!['file', 'submit', 'color', 'hidden', 'search'].includes(type) && !value) {
      const year = new Date().getFullYear() + 1;
      const texts = { date: `${year}-03-10`, time: '09:00', month: `${year}-03`, email: 'test@kita.local', tel: '030 23125003', url: 'https://example.org', number: String(Math.max(2, Number(min) || 0)), 'datetime-local': `${year}-03-10T09:00` };
      await el.fill(texts[type] ?? 'Testeintrag', { timeout: 500 }).catch(() => {});
      n++;
    }
  }
  // file fields are usually hidden behind their own button
  for (const el of await page.locator('main input[type="file"]').all()) {
    const accept = (await el.getAttribute('accept').catch(() => null)) ?? '';
    const file = /csv/.test(accept)
      ? { name: 'test.csv', mimeType: 'text/csv', buffer: Buffer.from('Vorname;Nachname;Geburtsdatum\nMia;Test;01.02.2023\n') }
      : { name: 'test.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') };
    await el.setInputFiles(file, { timeout: 500 }).then(() => n++, () => {});
  }
  return n;
}

async function actions() {
  const [who, share = '1/1'] = args[0].split(':'); // „vorstand:2/3“: the second of three parts of the pages
  const [part, parts] = share.split('/').map(Number);
  const page = await openPage(await context(who));
  const writes = {};
  const missed = [];
  /** Refused input is fine, the texts are made up: 400, 409, and 403 where it depends on whom an entry is for.
      Apart from that, what the interface offers must exist and be allowed. */
  const refusable = ['POST /events 403', 'POST /announcements 403']; // educators only for the team and their own groups
  const check = async (label) => {
    const { problems, calls } = await take(page);
    for (const c of calls) {
      if (!c.name.startsWith('GET ')) (writes[c.name] ??= new Set()).add(c.status);
      if (c.status > 400 && c.status !== 409 && c.status < 500 && !refusable.includes(`${c.name} ${c.status}`)) problems.push(`${c.status} from ${c.name}`);
    }
    report(label, problems);
  };
  const buttons = page.locator('main button:visible:enabled');
  const submit = page.locator('main form button:not([type="button"]):visible:enabled');
  // signs out or changes the own password, which would end the session of this run; goes to the page before
  const skip = /abmelden|passwort|^zurück$/i;
  for (const path of paths.filter((_, i) => i % parts === part - 1)) {
    const tried = {};
    const sent = new Set(); // each form once per page, not again after every button
    for (let clicks = 0; clicks < 60; clicks++) {
      await page.goto(base + path, { waitUntil: 'load' });
      await take(page); // drop what loading the page brought; that is up to `pages`
      // read again each time: buttons come and go with what was clicked before (new entries, remembered views)
      const labels = await buttons.evaluateAll((l) => l.map((b) => (b.innerText || b.ariaLabel || b.title).trim()));
      const kind = (label) => label.replace(/\d+/g, '0');
      const count = {};
      const index = labels.findIndex((label) => {
        const k = kind(label);
        count[k] = (count[k] ?? 0) + 1;
        // the first two of the same kind, the rest are further rows of a list
        return !skip.test(label) && count[k] <= 2 && count[k] > (tried[k] ?? 0);
      });
      if (index < 0) break;
      tried[kind(labels[index])] = (tried[kind(labels[index])] ?? 0) + 1;
      const name = `${who} ${path} „${labels[index].replace(/\s+/g, ' ').slice(0, 40)}“`;
      if (!(await buttons.nth(index).click({ timeout: 1500 }).then(() => true, () => false))) {
        missed.push(name);
        continue;
      }
      await check(name);
      const form = await page.locator('main form').evaluateAll((l) => l.map((f) => [...f.elements].map((e) => e.id || e.name || e.tagName).join()).join('|'));
      if (sent.has(form)) continue;
      sent.add(form);
      if ((await fillIn(page)) === 0) continue;
      // an upload runs and changes the page after the file was chosen: saving earlier would be a race
      await settled(page);
      if (await submit.last().click({ timeout: 800 }).then(() => true, () => false)) await check(`${name} → submit`);
    }
  }
  if (missed.length) console.log(`\nnot clickable:\n  ${missed.join('\n  ')}`);
  const list = Object.entries(writes).map(([name, s]) => `${name} ${[...s].sort().join('/')}`).sort();
  const done = list.filter((l) => / 2\d\d/.test(l)).length;
  console.log(`\nwriting operations used: ${list.length}, ${done} of them successfully\n  ${list.join('\n  ')}`);
}

await (mode === 'pages' ? pages() : actions());
await browser.close();
console.log(`\n${mode}${mode === 'actions' ? ` ${args[0]}` : ''}: ${steps} steps, ${bad} with errors`);
process.exit(bad || steps === 0 ? 1 : 0);

/**
 * Markdown → safe HTML for wiki pages.
 * GitHub flavour (tables, checklists), links to pages as [[page title]] or [[page title|text]], to records
 * as in references.ts.
 * The result always goes through DOMPurify: page content cannot inject its own script or HTML.
 */
import DOMPurify from 'dompurify';
import { Marked } from 'marked';
import { RECORD_LABELS, reference, refKey, type LinkRecord } from './references';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Text for a link: as `esc`, and no character in it is read as Markdown (a title with `*` or `|`) */
const text = (s: string) => esc(s).replace(/[*_`~[\]|\\]/g, (c) => `&#${c.charCodeAt(0)};`);

export interface LinkTargets {
  pages: { id: number; title: string }[];
  /** titles of linked records; undefined while they load */
  records?: Map<string, LinkRecord> | undefined;
  /** a link to a page that does not exist yet leads to creating it below this page, if the person may */
  createUnder?: number | undefined;
}

/** Replaces [[title]] and [[aufgabe:12]] with links; what does not exist (for this person) is only marked. */
function wikiLinks(md: string, { pages, records, createUnder }: LinkTargets) {
  const titles = new Map(pages.map((p) => [p.title.toLowerCase(), p.id]));
  return md.replace(/\[\[([^\]|\n]{1,200})(?:\|([^\]\n]{1,200}))?\]\]/g, (_, rawTitle: string, rawText?: string) => {
    // inside a table the bar has a backslash in front
    const title = (rawText === undefined ? rawTitle : rawTitle.replace(/\\$/, '')).trim();
    const own = rawText?.trim();
    const link = (href: string, label: string) => `<a href="${esc(href)}" data-wiki-link>${text(label)}</a>`;
    const missing = (label: string, hint: string) => `<span class="wiki-missing" title="${esc(hint)}">${text(label)}</span>`;
    const ref = reference(title);
    if (ref?.kind === 'wiki') {
      const page = pages.find((p) => p.id === ref.id);
      return page ? link(`/wiki/${page.id}`, own || page.title) : missing(own || 'Seite', GONE);
    }
    if (ref) {
      const record = records?.get(refKey(ref));
      const label = own || record?.title || RECORD_LABELS[ref.kind]!;
      return record ? link(record.link, label) : records ? missing(label, GONE) : `<span>${text(label)}</span>`;
    }
    const id = titles.get(title.toLowerCase());
    if (id) return link(`/wiki/${id}`, own || title);
    const hint = `Seite „${title}“ gibt es noch nicht`;
    if (createUnder === undefined) return missing(own || title, hint);
    return `<a class="wiki-missing" href="/wiki/neu?parent=${createUnder}&amp;titel=${encodeURIComponent(title)}" title="${esc(hint)} – anlegen">${text(own || title)}</a>`;
  });
}
const GONE = 'Gibt es nicht mehr, oder du darfst es nicht sehen';

export interface TocEntry {
  id: string;
  text: string;
  depth: number;
}

const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)));
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

/**
 * Renders Markdown and collects the headings (levels 1–3) for the table of contents.
 * Headings get anchors `abschnitt-…` (a prefix, so that they never clash with IDs of the app).
 */
export function renderMarkdown(md: string, targets: LinkTargets): { html: string; toc: TocEntry[] } {
  const toc: TocEntry[] = [];
  const used = new Map<string, number>();
  const m = new Marked({
    gfm: true,
    breaks: true,
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        const text = decode(inner.replace(/<[^>]+>/g, '')).trim();
        const base = `abschnitt-${slug(text) || 'ohne-titel'}`;
        const n = used.get(base) ?? 0;
        used.set(base, n + 1);
        const id = n ? `${base}-${n + 1}` : base;
        if (depth <= 3) toc.push({ id, text, depth });
        return `<h${depth} id="${id}">${inner}</h${depth}>\n`;
      },
    },
  });
  const html = m.parse(wikiLinks(md, targets), { async: false });
  return { html: DOMPurify.sanitize(html, SAFE), toc };
}

/**
 * Pages are written by many people and read inside the app (ADR 19). Beyond scripts, a page must not be able to pose
 * as the app or call other servers: no forms (a fake sign-in), no styles or classes of the app (covering the
 * interface), no images or media from elsewhere (they would tell a stranger's server who reads the page). So only
 * what Markdown itself produces gets through, as a list of what is allowed, not of what is forbidden.
 */
const SAFE = {
  ALLOWED_TAGS: [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'em', 'strong', 'del', 'a',
    'img', 'input', 'span', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'sub', 'sup', 'kbd', 'details', 'summary',
  ],
  ALLOWED_ATTR: ['href', 'src', 'alt', 'title', 'id', 'type', 'checked', 'disabled', 'align', 'start', 'class', 'data-wiki-link'],
  ALLOW_DATA_ATTR: false,
};
/** Does the address stay in the app? Resolved as the browser does, which drops tabs and line breaks inside it. */
function own(url: string): boolean {
  try {
    return new URL(url, location.origin).origin === location.origin;
  } catch {
    return false;
  }
}
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  // classes only as this file and the code highlighting write them, never the app's own
  const cls = (node.getAttribute('class') ?? '').split(/\s+/).filter((c) => c === 'wiki-missing' || /^language-[\w-]+$/.test(c));
  if (cls.length) node.setAttribute('class', cls.join(' '));
  else node.removeAttribute('class');
  // the boxes of a checklist stay, as marks that cannot be used
  if (node.nodeName === 'INPUT') {
    if (node.getAttribute('type') === 'checkbox') node.setAttribute('disabled', '');
    else node.remove();
  }
  if (node.nodeName === 'IMG' && !own(node.getAttribute('src') ?? '')) node.removeAttribute('src');
});

/** Line diff (LCS) for comparing versions and conflicts */
export type DiffLine = { kind: 'same' | 'add' | 'del'; text: string };
export function diffLines(a: string, b: string): DiffLine[] {
  const x = a.split('\n');
  const y = b.split('\n');
  // avoid quadratic work on very long pages: then only match head and tail
  if (x.length * y.length > 4_000_000) return [...x.map((t) => ({ kind: 'del' as const, text: t })), ...y.map((t) => ({ kind: 'add' as const, text: t }))];
  const m = x.length;
  const n = y.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) dp[i]![j] = x[i] === y[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (x[i] === y[j]) {
      out.push({ kind: 'same', text: x[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ kind: 'del', text: x[i++]! });
    else out.push({ kind: 'add', text: y[j++]! });
  }
  while (i < m) out.push({ kind: 'del', text: x[i++]! });
  while (j < n) out.push({ kind: 'add', text: y[j++]! });
  return out;
}

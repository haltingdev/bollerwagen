/**
 * Wiki: page tree on the left, content on the right.
 *   /wiki                    start (tree, search, new top-level pages)
 *   /wiki/$id                read a page (sub-pages, comments) and edit it in place (InlineEditor)
 *   /wiki/$id/bearbeiten     form with Markdown, preview and a note on the change; conflicts on saving are shown
 *   /wiki/neu?parent=…       new page
 *   /wiki/$id/verlauf        compare and restore versions
 */
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { ArrowDown, ArrowUp, BookOpen, ChevronRight, FilePlus2, FileText, History, ImagePlus, Images, Loader2, Pencil, Settings2, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, call, type AudienceRule } from '../../api';
import { AudienceBadge, AudiencePicker } from '../../components/AudiencePicker';
import { Comments } from '../../components/Comments';
import { Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { fmtDate } from '../../lib/dates';
import { uploadFile } from '../../lib/files';
import { relTime } from '../../lib/notifications';
import { ConflictPanel, Diff } from './ConflictPanel';
import { InlineEditor } from './InlineEditor';
import { renderMarkdown, type TocEntry } from './markdown';
import { MarkdownEditor, PickList, ToolButton, ToolPopover, type EditorApi } from './MarkdownEditor';
import { useRecords } from './references';
import type { RichHandle } from './RichEditor';
import { RichField } from './RichField';
import { STARTERS } from './starters';
import { MediaPicker } from './WikiMedia';
import { fetchWikiPage, useWikiActions, useWikiPage, useWikiRevision, useWikiRevisions, useWikiTree, type WikiPage } from './queries';

// --- Frame with page tree ---

/** Frame: the page tree is in the app's sidebar (WikiNav), the content has the full width */
function Shell({ children }: { current?: number; children: ReactNode }) {
  return (
    <RequirePermission perm="wiki.view">
      <div className="min-w-0">{children}</div>
    </RequirePermission>
  );
}

// --- Start ---

export function WikiStartPage() {
  const tree = useWikiTree();
  const [q, setQ] = useState('');
  const term = q.trim();
  const results = useQuery({
    queryKey: ['search', term],
    queryFn: () => call(api.search.$get({ query: { q: term } })),
    enabled: term.length >= 2,
  });
  const hits = results.data?.find((g) => g.kind === 'wiki')?.hits ?? [];
  const top = (tree.data?.pages ?? []).filter((p) => p.parentId === null);
  const recent = [...(tree.data?.pages ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6);

  return (
    <Shell>
      <PageHeader title="Wiki" description="Gemeinsames Wissen der Kita: Abläufe, Checklisten, Einarbeitung, Übergaben." />
      <input className="input mb-8 h-10 max-w-md" placeholder="Im Wiki suchen" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Im Wiki suchen" />
      {term.length >= 2 ? (
        <section className="card">
          <h2 className="section-title mb-3">Treffer</h2>
          {results.isPending ? (
            <Loading />
          ) : hits.length ? (
            <ul className="divide-y divide-slate-100">
              {hits.map((h) => (
                <li key={h.id}>
                  <Link to="/wiki/$id" params={{ id: String(h.id) }} className="block py-3">
                    <span className="block text-sm font-medium text-slate-900">{h.title}</span>
                    {h.subtitle && <span className="mt-0.5 block text-xs text-slate-500">{h.subtitle}</span>}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>Nichts gefunden.</Empty>
          )}
        </section>
      ) : (
        <div className="grid gap-6 md:grid-cols-2">
          <section className="card min-w-0">
            <h2 className="section-title mb-3">Bereiche</h2>
            {top.length ? (
              <ul className="space-y-1">
                {top.map((p) => (
                  <li key={p.id}>
                    <Link to="/wiki/$id" params={{ id: String(p.id) }} className="-mx-2 flex items-center gap-2 rounded-lg px-2 py-2 text-sm text-slate-900 hover:bg-slate-50">
                      <FileText className="size-4 text-slate-500" />
                      {p.title}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>{tree.data?.canCreateTop ? 'Lege den ersten Bereich an, z. B. „Für neue Familien“ oder „Team“.' : 'Noch keine Seiten.'}</Empty>
            )}
          </section>
          <section className="card min-w-0">
            <h2 className="section-title mb-3">Zuletzt geändert</h2>
            <ul className="space-y-1">
              {recent.map((p) => (
                <li key={p.id}>
                  <Link to="/wiki/$id" params={{ id: String(p.id) }} className="-mx-2 flex items-center justify-between gap-3 rounded-lg px-2 py-2 text-sm hover:bg-slate-50">
                    <span className="truncate text-slate-900">{p.title}</span>
                    <span className="shrink-0 text-xs text-slate-500">{relTime(p.updatedAt)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </Shell>
  );
}

// --- Read a page ---

const useId = () => Number((useParams({ strict: false }) as { id: string }).id);

/** Rendered content; internal links go through the router */
function Content({ body, createUnder, withToc = false, onEdit }: { body: string; createUnder?: number; withToc?: boolean; onEdit?: (point: { x: number; y: number }) => void }) {
  const tree = useWikiTree();
  const router = useRouter();
  const records = useRecords(body);
  const { html, toc } = useMemo(() => renderMarkdown(body, { pages: tree.data?.pages ?? [], records, createUnder }), [body, tree.data, records, createUnder]);
  return (
    <>
      {withToc && toc.length >= 3 && <Toc entries={toc} />}
    <div
      className="wiki-content"
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest('a');
        const href = a?.getAttribute('href');
        if (href?.startsWith('/') && !href.startsWith('/api/') && !e.metaKey && !e.ctrlKey) {
          e.preventDefault();
          router.history.push(href);
        }
        // a click into the text edits it there; selecting, links, images and folded parts keep what they do
        if (!onEdit || a || (e.target as HTMLElement).closest('img, summary') || !getSelection()?.isCollapsed) return;
        const box = e.currentTarget.getBoundingClientRect();
        onEdit({ x: e.clientX - box.left, y: e.clientY - box.top });
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
    </>
  );
}

/** Table of contents from the headings (from three headings on) */
function Toc({ entries }: { entries: TocEntry[] }) {
  const min = Math.min(...entries.map((e) => e.depth));
  return (
    <nav aria-label="Auf dieser Seite" className="mb-8 max-w-[72ch] rounded-xl bg-slate-50 px-5 py-4">
      <div className="mb-2 text-xs font-medium text-slate-500">Auf dieser Seite</div>
      <ol className="space-y-1 text-sm">
        {entries.map((e) => (
          <li key={e.id} style={{ paddingLeft: `${(e.depth - min) * 1}rem` }}>
            <a href={`#${e.id}`} className="text-slate-700 hover:text-brand-700 hover:underline">{e.text}</a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** Hint: others are editing the page right now */
function EditingNotice({ people, self }: { people: { id: number; name: string }[]; self?: boolean }) {
  if (people.length === 0) return null;
  const names = people.map((p) => p.name.split(' ')[0]).join(', ');
  return (
    <p className="mb-6 flex items-center gap-2 notice-warning px-4 py-3 text-sm" role="status">
      <Pencil className="size-4 shrink-0" />
      {self
        ? `${names} ${people.length === 1 ? 'bearbeitet' : 'bearbeiten'} diese Seite gerade auch. Sprecht euch ab – beim Speichern zeigt der Editor, was sich inzwischen geändert hat.`
        : `${names} ${people.length === 1 ? 'bearbeitet' : 'bearbeiten'} diese Seite gerade.`}
    </p>
  );
}

function Crumbs({ page }: { page: Pick<WikiPage, 'breadcrumb'> }) {
  return (
    <nav aria-label="Pfad" className="mb-2 flex flex-wrap items-center gap-1 text-sm text-slate-500">
      <Link to="/wiki" className="hover:text-slate-800">Wiki</Link>
      {page.breadcrumb.map((b) => (
        <span key={b.id} className="inline-flex items-center gap-1">
          <ChevronRight className="size-3.5" />
          <Link to="/wiki/$id" params={{ id: String(b.id) }} className="hover:text-slate-800">{b.title}</Link>
        </span>
      ))}
    </nav>
  );
}

export function WikiViewPage() {
  const id = useId();
  // a new page starts anew, also with editing
  return <View key={id} id={id} />;
}

function View({ id }: { id: number }) {
  const search = useSearch({ strict: false }) as { bearbeiten?: boolean };
  const navigate = useNavigate();
  const page = useWikiPage(id, true);
  const [editing, setEditing] = useState<{ point?: { x: number; y: number } } | null>(search.bearbeiten ? { point: { x: 0, y: 0 } } : null);
  const [settings, setSettings] = useState(false);
  const p = page.data;
  return (
    <Shell current={id}>
      {!p ? (
        page.isPending ? <Loading /> : <ErrorText error={page.error} />
      ) : (
        <>
          <Crumbs page={p} />
          <PageHeader
            title={editing && p.canEdit ? 'Seite bearbeiten' : p.title}
            meta={
              <span className="inline-flex flex-wrap items-center gap-2">
                Zuletzt geändert {relTime(p.updatedAt)}{p.updatedByName ? ` von ${p.updatedByName}` : ''}
                <AudienceBadge rules={p.effectiveAudience} inherited={p.audience === null && p.effectiveAudience !== null} compact />
              </span>
            }
          >
            {p.canEdit && !editing && (
              <button type="button" className="btn-primary" onClick={() => setEditing({ point: { x: 0, y: 0 } })}>
                <Pencil className="size-4" />
                Bearbeiten
              </button>
            )}
            {p.canCreateChild && (
              <Link to="/wiki/neu" search={{ parent: p.id }} className="btn-secondary">
                <FilePlus2 className="size-4" />
                Unterseite
              </Link>
            )}
            <Link to="/wiki/$id/verlauf" params={{ id: String(p.id) }} className="btn-ghost">
              <History className="size-4" />
              Verlauf
            </Link>
            {p.canManage && (
              <button className="btn-ghost" onClick={() => setSettings((s) => !s)} aria-expanded={settings}>
                <Settings2 className="size-4" />
                Einstellungen
              </button>
            )}
          </PageHeader>

          {settings && <SettingsPanel page={p} onClose={() => setSettings(false)} />}
          <EditingNotice people={p.editingBy} self={!!editing} />

          {editing && p.canEdit ? (
            <>
              <Presence page={p} />
              <InlineEditor
                page={p}
                {...editing}
                onDone={() => {
                  setEditing(null);
                  if (search.bearbeiten) void navigate({ to: '/wiki/$id', params: { id: String(p.id) }, replace: true });
                }}
              />
            </>
          ) : (
            <article className="card px-6 py-7 sm:px-8">
              {p.body.trim() ? (
                <Content body={p.body} createUnder={p.canCreateChild ? p.id : undefined} withToc {...(p.canEdit ? { onEdit: (point: { x: number; y: number }) => setEditing({ point }) } : {})} />
              ) : (
                <p className="text-sm text-slate-500">Diese Seite ist noch leer.</p>
              )}
            </article>
          )}

          {p.linkedFrom.length > 0 && (
            <section className="mt-8">
              <h2 className="section-title mb-3">Verlinkt von</h2>
              <ul className="flex flex-wrap gap-2">
                {p.linkedFrom.map((l) => (
                  <li key={l.id}>
                    <Link to="/wiki/$id" params={{ id: String(l.id) }} className="badge tone-neutral hover:bg-slate-200">
                      <FileText className="size-3" />
                      {l.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {p.children.length > 0 && (
            <section className="mt-8">
              <h2 className="section-title mb-3">Unterseiten</h2>
              <ul className="grid gap-2 sm:grid-cols-2">
                {p.children.map((c) => (
                  <li key={c.id}>
                    <Link to="/wiki/$id" params={{ id: String(c.id) }} className="card flex items-center gap-2 px-4 py-3 text-sm text-slate-900 transition-colors hover:border-brand-200">
                      <FileText className="size-4 text-slate-500" />
                      {c.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {p.subjectId && (
            <section className="card mt-8">
              <Comments subjectId={p.subjectId} />
            </section>
          )}
        </>
      )}
    </Shell>
  );
}

/** Location, read and edit permissions, deleting (wiki.manage) */
function SettingsPanel({ page, onClose }: { page: WikiPage; onClose: () => void }) {
  const tree = useWikiTree();
  const { settings, remove, move } = useWikiActions();
  const navigate = useNavigate();
  const [parentId, setParentId] = useState<number | null>(page.parentId);
  const [audience, setAudience] = useState<AudienceRule[]>(page.audience ?? []);
  const [editAudience, setEditAudience] = useState<AudienceRule[]>(page.editAudience ?? []);
  const [isTemplate, setIsTemplate] = useState(page.isTemplate);
  // no page below itself
  const pages = tree.data?.pages ?? [];
  const below = (id: number): boolean => {
    for (let p = pages.find((x) => x.id === id); p; p = pages.find((x) => x.id === p!.parentId)) if (p.id === page.id) return true;
    return false;
  };
  const targets = pages.filter((p) => !below(p.id));
  // order among the siblings (the alternative to dragging for keyboard and touch)
  const siblings = pages.filter((p) => p.parentId === page.parentId);
  const idx = siblings.findIndex((p) => p.id === page.id);
  const moveBy = (d: -1 | 1) =>
    move.mutate({ id: page.id, parentId: page.parentId, beforeId: d === -1 ? siblings[idx - 1]!.id : (siblings[idx + 2]?.id ?? null) });
  return (
    <section className="card mb-6 space-y-6">
      <div>
        <label className="label" htmlFor="wiki-parent">Liegt unter</label>
        <select id="wiki-parent" className="input w-auto" value={parentId ?? ''} onChange={(e) => setParentId(e.target.value ? Number(e.target.value) : null)}>
          <option value="">oberste Ebene</option>
          {targets.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
        </select>
      </div>
      {siblings.length > 1 && (
        <div>
          <span className="label">Reihenfolge</span>
          <div className="flex gap-2">
            <button type="button" className="btn-secondary" disabled={idx <= 0 || move.isPending} onClick={() => moveBy(-1)}>
              <ArrowUp className="size-4" />
              Nach oben
            </button>
            <button type="button" className="btn-secondary" disabled={idx >= siblings.length - 1 || move.isPending} onClick={() => moveBy(1)}>
              <ArrowDown className="size-4" />
              Nach unten
            </button>
          </div>
        </div>
      )}
      <AudiencePicker value={audience} onChange={setAudience} legend="Lesen dürfen" {...(page.parentId ? { emptyLabel: 'wie die übergeordnete Seite' } : {})} />
      <AudiencePicker value={editAudience} onChange={setEditAudience} legend="Bearbeiten dürfen" emptyLabel={page.parentId ? 'wie die übergeordnete Seite' : 'alle mit Wiki-Schreibrecht'} />
      <p className="text-xs text-slate-500">Unterseiten ohne eigene Einstellung übernehmen diese Rechte. Leitung und Vorstand können alle Seiten bearbeiten, die sie sehen.</p>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" className="accent-brand-600" checked={isTemplate} onChange={(e) => setIsTemplate(e.target.checked)} />
        Als Vorlage für neue Seiten anbieten
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn-primary" disabled={settings.isPending} onClick={() => settings.mutate({ id: page.id, parentId, audience, editAudience, isTemplate }, { onSuccess: onClose })}>Speichern</button>
        <button className="btn-ghost" onClick={onClose}>Abbrechen</button>
        <button
          className="link-danger ml-auto"
          disabled={remove.isPending || page.children.length > 0}
          title={page.children.length ? 'Erst die Unterseiten löschen oder verschieben' : undefined}
          onClick={() => confirm(`„${page.title}“ in den Papierkorb legen? Dort bleibt die Seite 30 Tage.`) && remove.mutate(page.id, { onSuccess: () => void navigate({ to: page.parentId ? '/wiki/$id' : '/wiki', params: { id: String(page.parentId) } }) })}
        >
          <Trash2 className="size-4" />
          Seite löschen
        </button>
      </div>
      <ErrorText error={settings.error ?? remove.error ?? move.error} />
    </section>
  );
}

// --- Edit ---

export function WikiEditPage() {
  const id = useId();
  const page = useWikiPage(id);
  return (
    <Shell current={id}>
      {page.data ? <Editor key={page.data.id} page={page.data} /> : page.isPending ? <Loading /> : <ErrorText error={page.error} />}
    </Shell>
  );
}

export function WikiNewPage() {
  const search = useSearch({ strict: false }) as { parent?: number | string; titel?: string };
  const parentId = search.parent ? Number(search.parent) : null;
  const parent = useWikiPage(parentId);
  const tree = useWikiTree();
  // the links here are only shown to those who may; this is for whoever types the address
  const allowed = parentId === null ? tree.data?.canCreateTop : parent.data?.canCreateChild;
  if (allowed === false) return <Shell><Empty>Du darfst hier keine Seite anlegen.</Empty></Shell>;
  return (
    <Shell current={parentId ?? undefined}>
      <Editor key={`${parentId}-${search.titel ?? ''}`} parent={parentId === null ? null : parent.data ?? undefined} initialTitle={search.titel ? String(search.titel) : ''} />
    </Shell>
  );
}

/** Presence: reports editing every 20 s and signs off on leaving; gives other editors, and whether there is a newer version */
function usePresence(page?: Pick<WikiPage, 'id' | 'version'>) {
  const [others, setOthers] = useState<{ id: number; name: string }[]>([]);
  const [newer, setNewer] = useState(false);
  const { id, version } = page ?? {};
  useEffect(() => {
    if (id === undefined) return;
    const ping = (active: boolean) =>
      call(api.wiki[':id'].editing.$post({ param: { id: String(id) }, json: { active } }))
        .then((r) => {
          if (!active) return;
          setOthers(r.editingBy);
          setNewer(r.version > version!);
        })
        .catch(() => undefined);
    void ping(true);
    const t = setInterval(() => void ping(true), 20_000);
    return () => {
      clearInterval(t);
      void ping(false);
    };
    // the version at the start: saving in place raises it all the time
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  return { others, newer };
}

/** Reports editing in place; the page itself shows the others */
function Presence({ page }: { page: WikiPage }) {
  usePresence(page);
  return null;
}

/** Templates to choose from: built in, and pages marked as one */
function TemplatePicker({ onPick }: { onPick: (t: { title: string; body: string }) => void }) {
  const tree = useWikiTree();
  const [error, setError] = useState<unknown>(null);
  const pages = (tree.data?.pages ?? []).filter((p) => p.isTemplate);
  async function pick(value: string) {
    setError(null);
    const starter = STARTERS.find((s) => s.key === value);
    try {
      onPick(starter ?? (await fetchWikiPage(Number(value))));
    } catch (e) {
      setError(e);
    }
  }
  return (
    <div>
      <label className="label" htmlFor="wiki-template">Mit Vorlage beginnen (optional)</label>
      <select id="wiki-template" className="input w-auto" value="" onChange={(e) => void pick(e.target.value)}>
        <option value="">Vorlage wählen</option>
        {pages.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
        {STARTERS.map((s) => <option key={s.key} value={s.key}>{s.title}</option>)}
      </select>
      <ErrorText error={error} />
    </div>
  );
}

/** New page (`parent` set, or null for the top level) or edit an existing one */
function Editor({ page, parent, initialTitle = '' }: { page?: WikiPage; parent?: WikiPage | null; initialTitle?: string }) {
  const navigate = useNavigate();
  const tree = useWikiTree();
  const { create, save, addImage } = useWikiActions();
  const [title, setTitle] = useState(page?.title ?? initialTitle);
  const [body, setBody] = useState(page?.body ?? '');
  const [summary, setSummary] = useState('');
  const [base, setBase] = useState(page?.version ?? 0);
  const [conflict, setConflict] = useState<WikiPage | null>(null);
  const [preview, setPreview] = useState(false);
  // an existing page is edited in place; who comes here wants Markdown
  const [rich, setRich] = useState(!page);
  const [round, setRound] = useState(0); // a new text from outside: start the rich editor again
  const richApi = useRef<RichHandle | null>(null);
  /** the text as it is now; the rich editor reports changes a moment later */
  const bodyNow = () => (rich ? (richApi.current?.getMarkdown() ?? body) : body);
  const [uploading, setUploading] = useState(false);
  const editorApi = useRef<EditorApi | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const docs = useQuery({ queryKey: ['documents', 'list', 'all'], queryFn: () => call(api.documents.$get({ query: { q: ' ' } })), staleTime: 60_000 });
  const pages = tree.data?.pages ?? [];

  const { others, newer } = usePresence(page);

  async function submit() {
    const text = bodyNow();
    setBody(text);
    if (page) {
      save.mutate(
        { id: page.id, title, body: text, baseVersion: base, summary: summary || null },
        {
          onSuccess: (p) => void navigate({ to: '/wiki/$id', params: { id: String(p.id) } }),
          onError: async (e) => {
            if (e instanceof ApiError && e.status === 409) setConflict(await call(api.wiki[':id'].$get({ param: { id: String(page.id) } })));
          },
        },
      );
      return;
    }
    create.mutate(
      { parentId: parent?.id ?? null, title, body: text },
      {
        onSuccess: async (p) => {
          // images that came with a template belong to its page: readers of the new page need them here
          const images = new Set([...text.matchAll(/\/api\/files\/(\d+)/g)].map((m) => Number(m[1])));
          await Promise.allSettled([...images].map((fileId) => addImage.mutateAsync({ id: p.id, fileId })));
          void navigate({ to: '/wiki/$id', params: { id: String(p.id) } });
        },
      },
    );
  }

  async function onImage(f: File | undefined) {
    if (!f || !page) return;
    setUploading(true);
    try {
      const up = await uploadFile(f);
      const img = await addImage.mutateAsync({ id: page.id, fileId: up.id });
      editorApi.current?.insertBlock(`![${img.name.replace(/[[\]]/g, '')}](/api/files/${img.id}?inline=1)`);
    } finally {
      setUploading(false);
    }
  }

  const busy = save.isPending || create.isPending;
  return (
    <>
      {page ? <Crumbs page={page} /> : parent && <Crumbs page={{ breadcrumb: [...parent.breadcrumb, { id: parent.id, title: parent.title }] }} />}
      <PageHeader title={page ? 'Seite bearbeiten' : parent ? `Neue Seite unter „${parent.title}“` : 'Neuer Bereich'} />

      {page && <EditingNotice people={others} self />}
      {newer && !conflict && (
        <p className="mb-6 notice-warning px-4 py-3 text-sm" role="status">
          Jemand hat die Seite gespeichert, während du sie bearbeitest. Beim Speichern siehst du die Unterschiede und entscheidest, welche Fassung gilt.
        </p>
      )}
      {conflict && (
        <ConflictPanel
          conflict={conflict}
          body={bodyNow()}
          keepLabel="Meine Fassung behalten und erneut speichern"
          onKeep={() => {
            setBase(conflict.version);
            setConflict(null);
          }}
          onDiscard={() => {
            setTitle(conflict.title);
            setBody(conflict.body);
            setRound((n) => n + 1);
            setBase(conflict.version);
            setConflict(null);
          }}
        />
      )}

      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div>
          <label className="label" htmlFor="wiki-title">Titel</label>
          <input id="wiki-title" className="input h-10 text-base" required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>

        {!page && (
          <TemplatePicker
            onPick={(t) => {
              if (bodyNow().trim() && !confirm('Den bisherigen Text durch die Vorlage ersetzen?')) return;
              setTitle((old) => old || t.title);
              setBody(t.body);
              setRound((n) => n + 1);
            }}
          />
        )}

        <div className="flex justify-end">
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              setBody(bodyNow());
              setPreview(false);
              setRich(!rich);
            }}
          >
            {rich ? 'Als Markdown bearbeiten' : 'Zurück zum Editor'}
          </button>
        </div>
        {rich ? (
          <div className="card px-6 py-5">
            <RichField key={round} initial={body} onChange={() => undefined} onSave={() => void submit()} onReady={(h) => (richApi.current = h)} {...(page ? { pageId: page.id } : {})} />
          </div>
        ) : (
        <MarkdownEditor
          value={body}
          onChange={setBody}
          onSave={() => void submit()}
          preview={preview ? body.trim() ? <Content body={body} /> : <p className="text-sm text-slate-500">Noch kein Inhalt.</p> : null}
          renderPreview={setPreview}
          placeholder={'Text mit Markdown, z. B.\n\n## Ablauf\n- [ ] Fenster schließen\n- [ ] Licht aus\n\nVerweis auf eine andere Seite: [[Seitentitel]]'}
          tools={(api) => {
            editorApi.current = api;
            return (
              <>
                <ToolPopover icon={BookOpen} label="Wiki-Seite verlinken">
                  {(close) => (
                    <PickList
                      items={pages.filter((p) => p.id !== page?.id)}
                      label={(p) => p.title}
                      filterText={(p) => p.title}
                      empty="Keine Seite gefunden"
                      onPick={(p) => {
                        api.wrap(`[[${p.title}]]`);
                        close();
                      }}
                    />
                  )}
                </ToolPopover>
                <ToolPopover icon={FileText} label="Dokument verlinken">
                  {(close) => (
                    <PickList
                      items={docs.data ?? []}
                      label={(d) => (
                        <>
                          {d.title}
                          {d.folderName && <span className="ml-1 text-xs text-slate-500">· {d.folderName}</span>}
                        </>
                      )}
                      filterText={(d) => `${d.title} ${d.folderName ?? ''}`}
                      empty="Kein Dokument gefunden"
                      onPick={(d) => {
                        api.wrap(`[${d.title}](/dokumente?dokument=${d.id})`);
                        close();
                      }}
                    />
                  )}
                </ToolPopover>
                {page && (
                  <>
                    <ToolButton icon={uploading ? Loader2 : ImagePlus} label={uploading ? 'Bild wird hochgeladen …' : 'Bild hochladen'} onClick={() => fileInput.current?.click()} disabled={uploading} />
                    <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp,image/gif" className="hidden" onChange={(e) => void onImage(e.target.files?.[0])} />
                    <ToolPopover icon={Images} label="Bild aus der Mediathek">
                      {(close) => (
                        <MediaPicker
                          onPick={async (m) => {
                            close();
                            const img = await addImage.mutateAsync({ id: page.id, fileId: m.id });
                            api.insertBlock(`![${img.name.replace(/[[\]]/g, '')}](/api/files/${img.id}?inline=1)`);
                          }}
                        />
                      )}
                    </ToolPopover>
                  </>
                )}
              </>
            );
          }}
        />
        )}
        {!page && <p className="text-xs text-slate-500">Bilder kannst du nach dem ersten Speichern einfügen.</p>}

        <div className="flex flex-wrap items-end gap-3">
          {page && (
            <div className="min-w-64 flex-1">
              <label className="label" htmlFor="wiki-summary">Was hast du geändert? (optional)</label>
              <input id="wiki-summary" className="input" maxLength={300} value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="z. B. Telefonliste aktualisiert" />
            </div>
          )}
          <button className="btn-primary" disabled={busy || !!conflict}>{busy ? 'Speichert …' : page ? 'Speichern' : 'Seite anlegen'}</button>
          <Link to={page ? '/wiki/$id' : '/wiki'} params={{ id: String(page?.id ?? '') }} className="btn-ghost">Abbrechen</Link>
        </div>
        {!conflict && <ErrorText error={save.error ?? create.error ?? addImage.error} />}
      </form>
    </>
  );
}

// --- History ---

export function WikiHistoryPage() {
  const id = useId();
  const user = useUser();
  const page = useWikiPage(id);
  const revs = useWikiRevisions(id);
  const { restore } = useWikiActions();
  const navigate = useNavigate();
  const [sel, setSel] = useState<number | null>(null);
  const list = revs.data ?? [];
  const selected = sel ?? list[0]?.version ?? null;
  const prevVersion = list.find((r) => selected !== null && r.version < selected)?.version ?? null;
  const cur = useWikiRevision(id, selected);
  const prev = useWikiRevision(id, prevVersion);
  const p = page.data;

  return (
    <Shell current={id}>
      {p && <Crumbs page={{ breadcrumb: [...p.breadcrumb, { id: p.id, title: p.title }] }} />}
      <PageHeader title="Verlauf" description="Jede gespeicherte Fassung bleibt erhalten. Wiederherstellen legt eine neue Version mit dem alten Inhalt an." />
      <div className="grid items-start gap-6 2xl:grid-cols-[18rem_minmax(0,1fr)]">
        <ol className="card divide-y divide-slate-100 p-0">
          {list.map((r) => (
            <li key={r.version}>
              <button onClick={() => setSel(r.version)} className={`block w-full px-4 py-3 text-left transition-colors ${r.version === selected ? 'bg-brand-50' : 'hover:bg-slate-50'}`}>
                <span className="block text-sm font-medium text-slate-900">
                  Version {r.version}
                  {r.version === p?.version && <span className="badge tone-brand ml-2">aktuell</span>}
                </span>
                <span className="block text-xs text-slate-500">{r.authorName ?? '–'} · {fmtDate(r.createdAt.slice(0, 10))}</span>
                {r.summary && <span className="mt-0.5 block text-xs text-slate-600">{r.summary}</span>}
              </button>
            </li>
          ))}
        </ol>
        <section className="card min-w-0">
          {cur.data ? (
            <>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h2 className="section-title">
                  Version {cur.data.version}
                  {prevVersion ? ` gegenüber Version ${prevVersion}` : ' (erste Fassung)'}
                </h2>
                {p?.canEdit && cur.data.version !== p.version && can(user, 'wiki.edit') && (
                  <button
                    className="btn-secondary"
                    disabled={restore.isPending}
                    onClick={() =>
                      confirm(`Version ${cur.data!.version} wiederherstellen? Die aktuelle Fassung bleibt im Verlauf.`) &&
                      restore.mutate({ id, version: cur.data!.version, baseVersion: p.version }, { onSuccess: () => void navigate({ to: '/wiki/$id', params: { id: String(id) } }) })
                    }
                  >
                    Diese Version wiederherstellen
                  </button>
                )}
              </div>
              {prev.data && prev.data.title !== cur.data.title && (
                <p className="mb-3 text-sm text-slate-600">Titel: „{prev.data.title}“ → „{cur.data.title}“</p>
              )}
              <Diff from={prev.data?.body ?? ''} to={cur.data.body} />
              <ErrorText error={restore.error} />
            </>
          ) : (
            <Loading />
          )}
        </section>
      </div>
    </Shell>
  );
}

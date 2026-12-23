import { useNavigate, useSearch } from '@tanstack/react-router';
import { ChevronRight, Download, Eye, FileText, Folder, FolderOpen, FolderPlus, History, Image as ImageIcon, Lock, Pencil, Trash2, Upload, X } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type { AudienceRule, DocFolder, DocItem } from '../../api';
import { AudienceBadge, AudiencePicker } from '../../components/AudiencePicker';
import { Comments } from '../../components/Comments';
import { CardHeader, Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { InfoHint } from '../../components/help';
import { SearchInput } from '../../components/people';
import { can, useUser } from '../../lib/auth';
import { fmtDate } from '../../lib/dates';
import { ACCEPT, fmtSize, isImage, uploadFile } from '../../lib/files';
import { useDocumentActions, useDocuments, useFolders } from './queries';

export function DocumentsPage() {
  return (
    <RequirePermission perm={['documents.view', 'documents.upload', 'documents.manage']}>
      <Documents />
    </RequirePermission>
  );
}

function Documents() {
  const me = useUser();
  const manage = can(me, 'documents.manage');
  const upload = can(me, 'documents.upload', 'documents.manage');
  const folders = useFolders();
  const search = useSearch({ strict: false }) as { ordner?: number | string; dokument?: number | string };
  const navigate = useNavigate();
  const folderId = search.ordner ? Number(search.ordner) : null;
  const [q, setQ] = useState('');
  const docs = useDocuments(folderId, q);
  const [adding, setAdding] = useState<'doc' | 'folder' | null>(null);
  const go = (s: { ordner?: number; dokument?: number }) => void navigate({ to: '/dokumente', search: s });
  const current = folders.data?.find((f) => f.id === folderId);
  const path = useMemo(() => {
    const out: DocFolder[] = [];
    for (let f = current; f; f = folders.data?.find((x) => x.id === f!.parentId)) out.unshift(f);
    return out;
  }, [current, folders.data]);
  const children = (folders.data ?? []).filter((f) => f.parentId === folderId);
  const selected = docs.data?.find((d) => d.id === Number(search.dokument));

  return (
    <>
      <PageHeader title="Dokumente" description="Satzung, Protokolle, Formulare, Konzeption, mit Ordnern, Versionen und Sichtbarkeit je Ordner.">
        {manage && (
          <button className="btn-secondary" onClick={() => setAdding('folder')}>
            <FolderPlus className="size-4" />
            Ordner
          </button>
        )}
        {upload && (
          <button className="btn-primary" onClick={() => setAdding('doc')}>
            <Upload className="size-4" />
            Hochladen
          </button>
        )}
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <nav aria-label="Ordner" className="flex flex-wrap items-center gap-1 text-sm">
          <button className={`rounded-md px-2 py-1 ${folderId === null ? 'font-semibold text-slate-900' : 'text-brand-700 hover:bg-brand-50'}`} onClick={() => go({})}>
            Alle Ordner
          </button>
          {path.map((f) => (
            <span key={f.id} className="flex items-center gap-1">
              <ChevronRight className="size-3.5 text-slate-300" />
              <button className={`rounded-md px-2 py-1 ${f.id === folderId ? 'font-semibold text-slate-900' : 'text-brand-700 hover:bg-brand-50'}`} onClick={() => go({ ordner: f.id })}>
                {f.name}
              </button>
            </span>
          ))}
        </nav>
        <div className="ml-auto">
          <SearchInput value={q} onChange={setQ} placeholder="In allen Dokumenten suchen …" />
        </div>
      </div>

      {adding === 'folder' && <FolderForm parentId={folderId} onDone={() => setAdding(null)} />}
      {adding === 'doc' && <UploadForm folderId={folderId} onDone={(id) => { setAdding(null); if (id) go({ ...(folderId ? { ordner: folderId } : {}), dokument: id }); }} />}
      {current && manage && <FolderTools folder={current} onDeleted={() => go(current.parentId ? { ordner: current.parentId } : {})} />}

      {selected && (
        <DocPanel key={selected.id} doc={selected} onClose={() => go(folderId ? { ordner: folderId } : {})} />
      )}

      <section className="card p-0">
        {!q && children.length > 0 && (
          <ul className="grid gap-2 border-b border-slate-100 p-3 sm:grid-cols-2 lg:grid-cols-3">
            {children.map((f) => (
              <li key={f.id}>
                <button onClick={() => go({ ordner: f.id })} className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-slate-50">
                  <Folder className="size-5 text-slate-500" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-slate-800">{f.name}</span>
                    <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                      <span className="whitespace-nowrap">{f.documentCount} {f.documentCount === 1 ? 'Dokument' : 'Dokumente'}</span>
                      <FolderAudience folder={f} />
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {docs.isPending ? (
          <Loading />
        ) : docs.data?.length ? (
          <ul className="divide-y divide-slate-100">
            {docs.data.map((d) => (
              <li key={d.id} className={`group flex items-center hover:bg-slate-50 ${selected?.id === d.id ? 'bg-brand-50/60' : ''}`}>
                <button onClick={() => go({ ...(folderId ? { ordner: folderId } : {}), dokument: d.id })} className="flex min-w-0 flex-1 flex-wrap items-center gap-3 py-3 pl-4 text-left">
                  {d.current && isImage(d.current.file.contentType) ? <ImageIcon className="size-5 text-slate-500" /> : <FileText className="size-5 text-slate-500" />}
                  <span className="min-w-48 flex-1">
                    <span className="flex items-center gap-1.5 font-medium text-slate-900">
                      {d.title}
                      {d.sensitive && <Lock className="size-3.5 text-slate-500" aria-label="vertraulich" />}
                    </span>
                    <span className="text-xs text-slate-500">
                      {[q && d.folderName, d.current?.file.name, d.current && `Version ${d.current.version}`, d.current && fmtDate((d.updatedAt ?? d.createdAt).slice(0, 10))].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  {d.audience && <AudienceBadge rules={d.audience as AudienceRule[]} />}
                  {d.current && <span className="text-xs text-slate-500">{fmtSize(d.current.file.size)}</span>}
                </button>
                {d.current && (
                  <a
                    href={d.current.file.url}
                    className="btn-ghost mx-2 size-9 shrink-0 px-0 text-slate-500 hover:text-brand-700"
                    aria-label={`${d.title} herunterladen`}
                    title={`Herunterladen (${d.current.file.name})`}
                  >
                    <Download className="size-4" />
                  </a>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <Empty
            hint={!q && !children.length && upload ? 'Lade Satzung, Protokolle oder Formulare hoch, damit alle die aktuelle Fassung finden.' : undefined}
            action={
              !q && !children.length && upload ? (
                <button className="btn-secondary" onClick={() => setAdding('doc')}>
                  <Upload className="size-4" />
                  Dokument hochladen
                </button>
              ) : undefined
            }
          >
            {q ? 'Nichts gefunden.' : children.length ? 'Keine Dokumente direkt in diesem Ordner.' : 'Hier liegen noch keine Dokumente.'}
          </Empty>
        )}
        <ErrorText error={folders.error ?? docs.error} />
      </section>
    </>
  );
}

function FolderForm({ parentId, initial, onDone }: { parentId: number | null; initial?: DocFolder; onDone: () => void }) {
  const { createFolder, updateFolder } = useDocumentActions();
  const [name, setName] = useState(initial?.name ?? '');
  const [audience, setAudience] = useState<AudienceRule[]>((initial?.audience ?? []) as AudienceRule[]);
  const save = initial ? updateFolder : createFolder;
  return (
    <form
      className="card mb-4 space-y-3 border-brand-200"
      onSubmit={(e) => {
        e.preventDefault();
        if (initial) updateFolder.mutate({ id: initial.id, name, audience }, { onSuccess: onDone });
        else createFolder.mutate({ name, parentId, audience }, { onSuccess: onDone });
      }}
    >
      <CardHeader title={initial ? 'Ordner bearbeiten' : 'Neuer Ordner'}>
        <button type="button" className="btn-ghost size-8 px-0" onClick={onDone} aria-label="Schließen"><X className="size-4" /></button>
      </CardHeader>
      <div>
        <label className="label" htmlFor="fo-name">Name</label>
        <input id="fo-name" className="input" required autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="z. B. Protokolle" />
      </div>
      <AudiencePicker value={audience} onChange={setAudience} />
      <p className="flex items-center gap-1 text-xs text-slate-500">
        Leer = wie der übergeordnete Ordner (oberste Ebene: alle Angemeldeten). Unterordner und Dokumente erben die Sichtbarkeit.
        <InfoHint label="Sichtbarkeit von Ordnern">
          Die Sichtbarkeit bestimmt, wer den Ordner und alles darin sieht – z. B. „Vorstand intern“ nur für den Vorstand. Unterordner übernehmen sie und können nur enger sein, nicht weiter.
        </InfoHint>
      </p>
      <div className="flex gap-2">
        <button className="btn-primary" disabled={save.isPending}>Speichern</button>
        <button type="button" className="btn-secondary" onClick={onDone}>Abbrechen</button>
      </div>
      <ErrorText error={save.error} />
    </form>
  );
}

function FolderTools({ folder, onDeleted }: { folder: DocFolder; onDeleted: () => void }) {
  const { removeFolder } = useDocumentActions();
  const [editing, setEditing] = useState(false);
  if (editing) return <FolderForm parentId={folder.parentId} initial={folder} onDone={() => setEditing(false)} />;
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 text-sm text-slate-500">
      <FolderOpen className="size-4 text-slate-500" />
      <span>Sichtbar für</span>
      <FolderAudience folder={folder} full />
      {!folder.audience && folder.inherited && <span className="text-xs text-slate-500">(vom übergeordneten Ordner)</span>}
      <button className="btn-ghost h-8 text-xs" onClick={() => setEditing(true)}><Pencil className="size-3.5" />Ordner bearbeiten</button>
      <button className="btn-ghost h-8 text-xs hover:text-danger" onClick={() => confirm(`Ordner „${folder.name}“ löschen? Geht nur, wenn er leer ist.`) && removeFolder.mutate(folder.id, { onSuccess: onDeleted })}>
        <Trash2 className="size-3.5" />Löschen
      </button>
      <ErrorText error={removeFolder.error} />
    </div>
  );
}

function UploadForm({ folderId, onDone }: { folderId: number | null; onDone: (id?: number) => void }) {
  const { create } = useDocumentActions();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [audience, setAudience] = useState<AudienceRule[]>([]);
  const [sensitive, setSensitive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const manage = can(useUser(), 'documents.manage');
  return (
    <form
      className="card mb-4 space-y-3 border-brand-200"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!file) return;
        setBusy(true);
        setError(null);
        try {
          const f = await uploadFile(file, { sensitive });
          const d = await create.mutateAsync({ folderId, title: title || file.name.replace(/\.[^.]+$/, ''), description: description || null, audience, fileId: f.id, sensitive });
          onDone(d.id);
        } catch (err) {
          setError(err);
        } finally {
          setBusy(false);
        }
      }}
    >
      <CardHeader title="Dokument hochladen" description="Bilder, PDF, Office-Dateien, bis 25 MB.">
        <button type="button" className="btn-ghost size-8 px-0" onClick={() => onDone()} aria-label="Schließen"><X className="size-4" /></button>
      </CardHeader>
      <div>
        <label className="label" htmlFor="doc-file">Datei</label>
        <input id="doc-file" type="file" required accept={ACCEPT} className="input py-1.5" onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); if (f && !title) setTitle(f.name.replace(/\.[^.]+$/, '')); }} />
      </div>
      <div>
        <label className="label" htmlFor="doc-title">Titel</label>
        <input id="doc-title" className="input" required value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div>
        <label className="label" htmlFor="doc-desc">Beschreibung (optional)</label>
        <textarea id="doc-desc" className="input h-auto min-h-16 py-2" value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
      <AudiencePicker value={audience} onChange={setAudience} />
      <p className="text-xs text-slate-500">Leer = wie der Ordner.</p>
      {manage && (
        <label className="flex items-start gap-2 text-sm text-slate-700">
          <input type="checkbox" className="mt-0.5 accent-brand-600" checked={sensitive} onChange={(e) => setSensitive(e.target.checked)} />
          <span>
            Vertraulich ablegen
            <span className="block text-xs text-slate-500">Verschlüsselt gespeichert; der Inhalt wird nicht durchsucht (nur Titel und Beschreibung).</span>
          </span>
        </label>
      )}
      <div className="flex gap-2">
        <button className="btn-primary" disabled={busy || !file}>{busy ? 'Lädt hoch …' : 'Hochladen'}</button>
        <button type="button" className="btn-secondary" onClick={() => onDone()}>Abbrechen</button>
      </div>
      <ErrorText error={error} />
    </form>
  );
}

function DocPanel({ doc, onClose }: { doc: DocItem; onClose: () => void }) {
  const a = useDocumentActions();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(doc.title);
  const [description, setDescription] = useState(doc.description ?? '');
  const [audience, setAudience] = useState<AudienceRule[]>((doc.audience ?? []) as AudienceRule[]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const input = useRef<HTMLInputElement>(null);
  const cur = doc.current;
  const preview = cur && (isImage(cur.file.contentType) || cur.file.contentType === 'application/pdf');

  return (
    <section className="card mb-4 border-brand-200">
      <CardHeader
        title={doc.title}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {[doc.folderName, doc.createdByName && `von ${doc.createdByName}`, cur && `Version ${cur.version}`].filter(Boolean).join(' · ')}
            {doc.audience && <AudienceBadge rules={doc.audience as AudienceRule[]} />}
          </span>
        }
      >
        {cur && (
          <>
            {preview && <a className="btn-secondary" href={`${cur.file.url}?inline=1`} target="_blank" rel="noreferrer"><Eye className="size-4" />Ansehen</a>}
            <a className="btn-primary" href={cur.file.url}><Download className="size-4" />Herunterladen</a>
          </>
        )}
        {doc.canEdit && !editing && <button className="btn-ghost size-8 px-0" aria-label="Bearbeiten" onClick={() => setEditing(true)}><Pencil className="size-4" /></button>}
        {doc.canEdit && (
          <button className="btn-ghost size-8 px-0 text-slate-500 hover:text-danger" aria-label="Löschen" onClick={() => confirm(`„${doc.title}“ mit allen Versionen löschen?`) && a.remove.mutate(doc.id, { onSuccess: onClose })}>
            <Trash2 className="size-4" />
          </button>
        )}
        <button className="btn-ghost size-8 px-0" onClick={onClose} aria-label="Schließen"><X className="size-4" /></button>
      </CardHeader>

      {editing ? (
        <form
          className="mb-4 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            a.update.mutate({ id: doc.id, title, description: description || null, audience }, { onSuccess: () => setEditing(false) });
          }}
        >
          <input className="input" required value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Titel" />
          <textarea className="input h-auto min-h-16 py-2" value={description} onChange={(e) => setDescription(e.target.value)} aria-label="Beschreibung" />
          <AudiencePicker value={audience} onChange={setAudience} />
          <div className="flex gap-2">
            <button className="btn-primary" disabled={a.update.isPending}>Speichern</button>
            <button type="button" className="btn-secondary" onClick={() => setEditing(false)}>Abbrechen</button>
          </div>
        </form>
      ) : (
        doc.description && <p className="mb-4 text-sm whitespace-pre-line text-slate-700">{doc.description}</p>
      )}

      {cur && isImage(cur.file.contentType) && <img src={`${cur.file.url}?inline=1`} alt={doc.title} className="mb-4 max-h-80 rounded-xl object-contain ring-1 ring-slate-200" />}

      <div className="grid gap-5 lg:grid-cols-2">
        <div>
          <h3 className="eyebrow mb-2 flex items-center gap-1.5"><History className="size-3.5" />Versionen</h3>
          <ul className="space-y-1.5 text-sm">
            {doc.versions.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center gap-2">
                <span className={`badge ${v.version === cur?.version ? 'tone-brand' : 'tone-muted'}`}>v{v.version}</span>
                <a href={v.file.url} className="truncate text-brand-700 hover:text-brand-900">{v.file.name}</a>
                <span className="text-xs text-slate-500">{fmtDate(v.createdAt.slice(0, 10))}{v.createdByName ? ` · ${v.createdByName}` : ''} · {fmtSize(v.file.size)}</span>
                {v.note && <span className="basis-full pl-9 text-xs text-slate-500">{v.note}</span>}
              </li>
            ))}
          </ul>
          {doc.canEdit && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <input className="input h-8 min-w-40 flex-1 text-xs" placeholder="Was ist neu? (optional)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Hinweis zur neuen Version" />
              <input
                ref={input}
                type="file"
                accept={ACCEPT}
                className="hidden"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  setBusy(true);
                  setError(null);
                  try {
                    const up = await uploadFile(f, { sensitive: doc.sensitive });
                    await a.addVersion.mutateAsync({ id: doc.id, fileId: up.id, note: note || null });
                    setNote('');
                  } catch (err) {
                    setError(err);
                  } finally {
                    setBusy(false);
                    e.target.value = '';
                  }
                }}
              />
              <button className="btn-secondary h-8" disabled={busy} onClick={() => input.current?.click()}><Upload className="size-3.5" />{busy ? 'Lädt hoch …' : 'Neue Version'}</button>
            </div>
          )}
        </div>
        <div>{doc.subjectId && <Comments subjectId={doc.subjectId} />}</div>
      </div>
      <ErrorText error={error ?? a.update.error ?? a.remove.error} />
    </section>
  );
}


/** Who sees the folder: its own audience, otherwise the inherited one (dashed), otherwise everyone */
function FolderAudience({ folder, full = false }: { folder: DocFolder; full?: boolean }) {
  const own = folder.audience as AudienceRule[] | null;
  const inherited = folder.inherited as AudienceRule[] | null;
  return <AudienceBadge rules={own ?? inherited} inherited={!own && !!inherited} compact={!full} />;
}

/**
 * Documents about a child or a person (care contract, certificates, employment contract …).
 * Always confidential: stored encrypted, content not in the full-text search. The document type
 * sets the retention period.
 */
import { useSearch } from '@tanstack/react-router';
import { Eye, EyeOff, FileUp, Lock, Plus, Trash2, Upload } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { DocItem } from '../api';
import { fmtDate } from '../lib/dates';
import { ACCEPT, fmtSize, uploadFile } from '../lib/files';
import { useKitaSettings } from '../lib/kita';
import { useDocumentActions, useDocumentTypes, useTargetDocuments } from '../pages/documents';
import { CardHeader, Empty, ErrorText, Loading, Pill } from './ui';

type Target = { childId: number } | { personId: number };

/** only if the documents area is turned on */
export function TargetDocumentsCard(props: Parameters<typeof DocumentsCard>[0]) {
  const settings = useKitaSettings();
  if (!settings.data || (settings.data.modulesOff as string[]).includes('dokumente')) return null;
  return <DocumentsCard {...props} />;
}

function DocumentsCard({
  target,
  canUpload,
  canRelease = false,
  description,
  hideWhenEmpty = false,
}: {
  target: Target;
  /** upload new documents */
  canUpload: boolean;
  /** share a child's documents with the guardians (lead/board) */
  canRelease?: boolean;
  description?: string;
  /** show nothing without documents and without upload (e.g. a guardian's own account) */
  hideWhenEmpty?: boolean;
}) {
  const docs = useTargetDocuments(target);
  const [adding, setAdding] = useState(false);
  const search = useSearch({ strict: false }) as { dokument?: number | string };
  const linked = search.dokument ? Number(search.dokument) : null;
  if (hideWhenEmpty && !canUpload && !docs.data?.length) return null;
  return (
    <section className="card">
      <CardHeader title="Dokumente" description={description ?? 'Vertraulich: verschlüsselt gespeichert, Inhalte werden nicht durchsucht.'}>
        {canUpload && !adding && (
          <button className="btn-secondary h-8 text-xs" onClick={() => setAdding(true)}>
            <Plus className="size-3.5" />
            Hochladen
          </button>
        )}
      </CardHeader>
      {adding && <UploadForm target={target} canRelease={canRelease} onDone={() => setAdding(false)} />}
      {docs.isPending ? (
        <Loading />
      ) : docs.data?.length ? (
        <ul className="divide-y divide-slate-100">
          {docs.data.map((d) => (
            <DocRow key={d.id} d={d} canRelease={canRelease} linked={d.id === linked} />
          ))}
        </ul>
      ) : (
        !adding && <Empty>Noch keine Dokumente.</Empty>
      )}
      <ErrorText error={docs.error} />
    </section>
  );
}

function UploadForm({ target, canRelease, onDone }: { target: Target; canRelease: boolean; onDone: () => void }) {
  const scope = 'childId' in target ? 'kind' : 'person';
  const types = useDocumentTypes();
  const { create } = useDocumentActions();
  const [file, setFile] = useState<File | null>(null);
  const [typeKey, setTypeKey] = useState('');
  const [title, setTitle] = useState('');
  const [guardianVisible, setGuardianVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const idPrefix = useId();
  const options = (types.data ?? []).filter((t) => t.scope === scope && !t.archived);
  const type = options.find((t) => t.key === typeKey);

  return (
    <form
      className="mb-4 space-y-3 rounded-xl border border-slate-200 p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!file) return;
        setBusy(true);
        setError(null);
        try {
          const f = await uploadFile(file, { sensitive: true });
          await create.mutateAsync({
            ...target,
            folderId: null,
            typeKey: typeKey || null,
            ...(scope === 'kind' && canRelease ? { guardianVisible } : {}),
            title: title.trim() || type?.label || file.name.replace(/\.[^.]+$/, ''),
            audience: [],
            fileId: f.id,
          });
          onDone();
        } catch (err) {
          setError(err);
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="grid gap-3">
        <div>
          <label className="label" htmlFor={`${idPrefix}-file`}>Datei</label>
          <input id={`${idPrefix}-file`} className="input py-1.5" type="file" accept={ACCEPT} required onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </div>
        <div>
          <label className="label" htmlFor={`${idPrefix}-type`}>Art</label>
          <select id={`${idPrefix}-type`} className="input" value={typeKey} onChange={(e) => setTypeKey(e.target.value)}>
            <option value="">ohne Art (keine Löschfrist)</option>
            {options.map((t) => (
              <option key={t.key} value={t.key}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
      </div>
      {type?.hint && <p className="text-xs text-slate-500">{type.hint}</p>}
      <div>
        <label className="label" htmlFor={`${idPrefix}-title`}>Titel</label>
        <input id={`${idPrefix}-title`} className="input" value={title} maxLength={200} placeholder={type?.label ?? file?.name ?? 'z. B. Betreuungsvertrag 2026'} onChange={(e) => setTitle(e.target.value)} />
      </div>
      {scope === 'kind' && canRelease && (
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" className="accent-brand-600" checked={guardianVisible} onChange={(e) => setGuardianVisible(e.target.checked)} />
          Für die Erziehungsberechtigten sichtbar
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary" disabled={!file || busy}>
          <Upload className="size-4" />
          {busy ? 'Wird verschlüsselt hochgeladen …' : 'Hochladen'}
        </button>
        <button type="button" className="btn-ghost" onClick={onDone}>
          Abbrechen
        </button>
      </div>
      <ErrorText error={error} />
    </form>
  );
}

function DocRow({ d, canRelease, linked }: { d: DocItem; canRelease: boolean; linked: boolean }) {
  const ref = useRef<HTMLLIElement>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (linked) ref.current?.scrollIntoView({ block: 'center' });
  }, [linked]);
  const file = d.current?.file;
  return (
    <li ref={ref} className={`flex flex-wrap items-start gap-3 py-3 ${linked ? '-mx-2 rounded-lg bg-brand-50 px-2' : ''}`}>
      <span className="icon-chip size-8 tone-neutral" title="Vertraulich – verschlüsselt gespeichert">
        <Lock className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        {file ? (
          <a href={`${file.url}?inline=1`} target="_blank" rel="noreferrer" className="font-medium text-slate-900 hover:underline">
            {d.title}
          </a>
        ) : (
          <span className="font-medium text-slate-900">{d.title}</span>
        )}
        <p className="text-xs text-slate-500">
          {[d.typeLabel, d.current && `Version ${d.current.version} vom ${fmtDate(d.current.createdAt.slice(0, 10))}`, d.current?.createdByName, file && fmtSize(file.size)]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          {d.childId !== null && d.guardianVisible && <Pill className="tone-info">für Erziehungsberechtigte</Pill>}
          {d.deleteOn && <Pill className="tone-warning">wird am {fmtDate(d.deleteOn)} gelöscht</Pill>}
          {d.canEdit && <Actions d={d} canRelease={canRelease} onError={setError} />}
        </div>
        <ErrorText error={error} />
      </div>
    </li>
  );
}

function Actions({ d, canRelease, onError }: { d: DocItem; canRelease: boolean; onError: (e: unknown) => void }) {
  const a = useDocumentActions();
  const versionInput = useRef<HTMLInputElement>(null);
  return (
    <div className="ml-auto flex items-center gap-1">
      {canRelease && d.childId !== null && (
        <button
          className="btn-ghost size-8 px-0"
          title={d.guardianVisible ? 'Für Erziehungsberechtigte ausblenden' : 'Für Erziehungsberechtigte freigeben'}
          aria-label={d.guardianVisible ? `${d.title} für Erziehungsberechtigte ausblenden` : `${d.title} für Erziehungsberechtigte freigeben`}
          onClick={() => a.update.mutate({ id: d.id, guardianVisible: !d.guardianVisible }, { onError })}
        >
          {d.guardianVisible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      )}
      <button className="btn-ghost size-8 px-0" title="Neue Version hochladen" aria-label={`Neue Version von ${d.title}`} onClick={() => versionInput.current?.click()}>
        <FileUp className="size-4" />
      </button>
      <input
        ref={versionInput}
        type="file"
        accept={ACCEPT}
        className="hidden"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          onError(null);
          try {
            const up = await uploadFile(f, { sensitive: true });
            await a.addVersion.mutateAsync({ id: d.id, fileId: up.id });
          } catch (err) {
            onError(err);
          }
        }}
      />
      <button className="btn-ghost size-8 px-0 hover:text-danger" title="Löschen" aria-label={`${d.title} löschen`} onClick={() => confirm(`„${d.title}“ mit allen Versionen löschen?`) && a.remove.mutate(d.id, { onError })}>
        <Trash2 className="size-4" />
      </button>
    </div>
  );
}

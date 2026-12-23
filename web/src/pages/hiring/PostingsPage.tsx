/** Advertise jobs: /personal/stellen (hiring.manage) */
import { Link } from '@tanstack/react-router';
import { Copy, ExternalLink, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { fmtDate } from '../../lib/dates';
import { KIND_LABEL, useHiringActions, usePostings, type Posting, type PostingInput, type PostingKind } from './queries';

export function PostingsPage() {
  return (
    <RequirePermission perm="hiring.manage">
      <Postings />
    </RequirePermission>
  );
}

const STATUS_LABEL = { entwurf: { label: 'Entwurf', tone: 'tone-neutral' }, offen: { label: 'Ausgeschrieben', tone: 'tone-success' }, geschlossen: { label: 'Geschlossen', tone: 'tone-muted' } } as const;

function Postings() {
  const list = usePostings();
  const [editing, setEditing] = useState<Posting | 'new' | null>(null);
  const publicUrl = `${window.location.origin}/stellen`;
  return (
    <>
      <PageHeader title="Stellen" description="Ausschreibungen erscheinen nach dem Veröffentlichen öffentlich unter /stellen – zum Verlinken auf der Website, in Jobbörsen oder auf Aushängen.">
        <button className="btn-primary" onClick={() => setEditing('new')}><Plus className="size-4" />Stelle anlegen</button>
        <button className="btn-secondary" onClick={() => void navigator.clipboard?.writeText(publicUrl)} title={publicUrl}><Copy className="size-4" />Link kopieren</button>
        <a className="btn-ghost" href="/stellen" target="_blank" rel="noreferrer"><ExternalLink className="size-4" />Ansehen</a>
      </PageHeader>
      {editing && <PostingForm key={editing === 'new' ? 'new' : editing.id} initial={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}
      <section className="card p-0">
        {list.isPending ? <Loading /> : list.data?.length ? (
          <ul className="divide-y divide-slate-100">
            {list.data.map((p) => <Row key={p.id} p={p} onEdit={() => setEditing(p)} />)}
          </ul>
        ) : (
          <Empty hint="Lege eine Stelle an, prüfe den Text und veröffentliche sie dann.">Noch keine Stellen.</Empty>
        )}
        <ErrorText error={list.error} />
      </section>
    </>
  );
}

function Row({ p, onEdit }: { p: Posting; onEdit: () => void }) {
  const { postingStatus, removePosting } = useHiringActions();
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3">
      <button className="min-w-56 flex-1 text-left" onClick={onEdit}>
        <span className="block font-medium text-slate-900">{p.title}</span>
        <span className="text-xs text-slate-500">
          {p.kindLabel} · {p.hoursText}
          {p.startDate ? ` · ab ${fmtDate(p.startDate)}` : ''}
          {p.publishedAt ? ` · veröffentlicht ${fmtDate(p.publishedAt.slice(0, 10))}` : ''}
        </span>
      </button>
      <Link to="/personal/bewerbungen" className="text-sm text-brand-700 hover:underline">
        {p.applications.total ? `${p.applications.total} Bewerbung${p.applications.total === 1 ? '' : 'en'}${p.applications.open ? ` (${p.applications.open} offen)` : ''}` : 'keine Bewerbungen'}
      </Link>
      <span className={`badge ${STATUS_LABEL[p.status].tone}`}>{STATUS_LABEL[p.status].label}</span>
      <span className="flex gap-1">
        {p.status !== 'offen' && <button className="btn-secondary h-8" disabled={postingStatus.isPending} onClick={() => postingStatus.mutate({ id: p.id, status: 'offen' })}>Veröffentlichen</button>}
        {p.status === 'offen' && <button className="btn-ghost h-8" disabled={postingStatus.isPending} onClick={() => postingStatus.mutate({ id: p.id, status: 'geschlossen' })}>Schließen</button>}
        {p.applications.total === 0 && (
          <button className="btn-ghost h-8 px-2 hover:text-danger" aria-label={`${p.title} löschen`} onClick={() => confirm(`Stelle „${p.title}“ löschen?`) && removePosting.mutate(p.id)}>
            <Trash2 className="size-4" />
          </button>
        )}
      </span>
      <div className="basis-full"><ErrorText error={postingStatus.error ?? removePosting.error} /></div>
    </li>
  );
}

const EMPTY: PostingInput = { title: '', kind: 'fachkraft', hoursMin: null, hoursMax: null, startDate: null, fixedTermUntil: null, description: '' };

function PostingForm({ initial, onDone }: { initial: Posting | null; onDone: () => void }) {
  const { savePosting } = useHiringActions();
  const [v, setV] = useState<PostingInput>(() =>
    initial ? { title: initial.title, kind: initial.kind, hoursMin: initial.hoursMin, hoursMax: initial.hoursMax, startDate: initial.startDate, fixedTermUntil: initial.fixedTermUntil, description: initial.description } : EMPTY,
  );
  const num = (s: string) => (s === '' ? null : Number(s));
  return (
    <form
      className="card mb-4 space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        savePosting.mutate({ ...v, id: initial?.id }, { onSuccess: onDone });
      }}
    >
      <h2 className="text-base font-semibold">{initial ? 'Stelle bearbeiten' : 'Neue Stelle'}</h2>
      <div className="grid gap-3 sm:grid-cols-6">
        <div className="sm:col-span-4">
          <label className="label" htmlFor="po-title">Titel</label>
          <input id="po-title" className="input" required maxLength={150} placeholder="z. B. Erzieher*in (m/w/d) für unsere Krippengruppe" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="po-kind">Art</label>
          <select id="po-kind" className="input" value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value as PostingKind })}>
            {Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
        <div className="sm:col-span-1">
          <label className="label" htmlFor="po-hmin">Std./Woche von</label>
          <input id="po-hmin" className="input" type="number" min={1} max={60} step={0.5} value={v.hoursMin ?? ''} onChange={(e) => setV({ ...v, hoursMin: num(e.target.value) })} />
        </div>
        <div className="sm:col-span-1">
          <label className="label" htmlFor="po-hmax">bis</label>
          <input id="po-hmax" className="input" type="number" min={1} max={60} step={0.5} value={v.hoursMax ?? ''} onChange={(e) => setV({ ...v, hoursMax: num(e.target.value) })} />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="po-start">Beginn (leer = ab sofort)</label>
          <input id="po-start" className="input" type="date" value={v.startDate ?? ''} onChange={(e) => setV({ ...v, startDate: e.target.value || null })} />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="po-term">Befristet bis (leer = unbefristet)</label>
          <input id="po-term" className="input" type="date" value={v.fixedTermUntil ?? ''} onChange={(e) => setV({ ...v, fixedTermUntil: e.target.value || null })} />
        </div>
        <div className="sm:col-span-6">
          <label className="label" htmlFor="po-desc">Text der Ausschreibung</label>
          <textarea id="po-desc" className="input min-h-48" maxLength={10_000} placeholder={'Wer wir sind, was dich erwartet, was du mitbringst, was wir bieten (Bezahlung, Fortbildung, Team) …'} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />
        </div>
      </div>
      <div className="flex gap-2">
        <button className="btn-primary" disabled={savePosting.isPending}>Speichern</button>
        <button type="button" className="btn-ghost" onClick={onDone}>Abbrechen</button>
      </div>
      <ErrorText error={savePosting.error} />
    </form>
  );
}

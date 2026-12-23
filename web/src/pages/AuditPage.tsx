import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useState } from 'react';
import { api, call, type AuditEntry } from '../api';
import { Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../components/ui';

const TYPES: Record<string, string> = { event: 'Termine', leave_request: 'Urlaub', user: 'Nutzer', settings: 'Einstellungen', comment: 'Kommentare' };

export function AuditPage() {
  return (
    <RequirePermission perm="audit.view">
      <Audit />
    </RequirePermission>
  );
}

const fmt = (v: unknown) => (v === null || v === undefined || v === '' ? '–' : Array.isArray(v) ? (v.length ? v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ') : '–') : typeof v === 'boolean' ? (v ? 'ja' : 'nein') : typeof v === 'object' ? JSON.stringify(v) : String(v));

function Audit() {
  const [type, setType] = useState('');
  // from the search: /protokoll?eintrag=ID shows the entries from this (older) entry on
  const search = useSearch({ strict: false }) as { eintrag?: number | string };
  const navigate = useNavigate();
  const linkedId = search.eintrag ? Number(search.eintrag) : null;
  const query = { ...(type ? { entityType: type } : {}), ...(linkedId ? { before: String(linkedId + 1) } : {}) };
  const log = useQuery({ queryKey: ['audit', type, linkedId], queryFn: () => call(api.audit.$get({ query })) });
  return (
    <>
      <PageHeader title="Protokoll" description="Wer hat wann was geändert – Termine, Urlaubsentscheidungen, Rollen und Einstellungen.">
        <select className="input w-auto" value={type} onChange={(e) => setType(e.target.value)} aria-label="Bereich">
          <option value="">Alle Bereiche</option>
          {Object.entries(TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </PageHeader>
      {linkedId && (
        <p className="mb-3 flex flex-wrap items-center gap-3 text-sm text-slate-600">
          Einträge bis zum gesuchten Eintrag.
          <button className="font-medium text-brand-700 hover:underline" onClick={() => void navigate({ to: '/protokoll', search: {} })}>Neueste anzeigen</button>
        </p>
      )}
      <section className="card p-0">
        {log.isPending ? <Loading /> : log.data?.length ? (
          <ul className="divide-y divide-slate-100">{log.data.map((e) => <Row key={e.id} e={e} linked={e.id === linkedId} />)}</ul>
        ) : <Empty>Noch keine Einträge.</Empty>}
        <ErrorText error={log.error} />
      </section>
    </>
  );
}

function Row({ e, linked }: { e: AuditEntry; linked: boolean }) {
  const at = new Date(e.at);
  return (
    <li className={`flex flex-wrap gap-x-4 gap-y-1 px-5 py-3 text-sm ${linked ? 'bg-brand-50' : ''}`} aria-current={linked || undefined}>
      <span className="w-32 shrink-0 text-xs text-slate-500 tabular-nums">
        {at.toLocaleDateString('de-DE')} {at.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}
      </span>
      <span className="min-w-0 flex-1">
        <span className="text-slate-800">{e.summary}</span>
        <span className="ml-2 text-xs text-slate-500">{e.actorName ?? 'System'}</span>
        {e.changes && (
          <ul className="mt-1 space-y-0.5 text-xs text-slate-500">
            {Object.entries(e.changes).map(([f, [a, b]]) => (
              <li key={f}>
                <span className="font-medium text-slate-600">{f}</span>: <span className="line-through decoration-slate-300">{fmt(a)}</span> → {fmt(b)}
              </li>
            ))}
          </ul>
        )}
      </span>
    </li>
  );
}

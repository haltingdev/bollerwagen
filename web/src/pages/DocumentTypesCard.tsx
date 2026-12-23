/**
 * Settings, document types: types for documents about children and people, with a retention period.
 * Types with documents can only be archived (no longer selectable, the period still applies), others can be deleted.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, call } from '../api';
import { ErrorText, Loading } from '../components/ui';

type Type = Awaited<ReturnType<typeof fetchTypes>>[number];
type Draft = Omit<Type, 'key' | 'archived'> & { key?: string; archived: boolean };
const fetchTypes = () => call(api.documents.types.$get());

export function DocumentTypesCard() {
  const q = useQuery({ queryKey: ['documents', 'types'], queryFn: fetchTypes });
  if (q.isPending) return <Loading />;
  if (!q.data) return <ErrorText error={q.error} />;
  return <Editor key={JSON.stringify(q.data)} initial={q.data} />;
}

const SCOPE = { kind: 'Kinder', person: 'Personen' } as const;

function Editor({ initial }: { initial: Draft[] }) {
  const qc = useQueryClient();
  const [rows, setRows] = useState(initial);
  const save = useMutation({
    mutationFn: () =>
      call(
        api.documents.types.$put({
          json: { types: rows.map(({ key, label, scope, retentionMonths, from, hint, archived }) => ({ key, label, scope, retentionMonths, from, hint, archived })) },
        }),
      ),
    onSuccess: (data) => {
      qc.setQueryData(['documents', 'types'], data);
      void qc.invalidateQueries({ queryKey: ['documents'] });
    },
  });
  const dirty = JSON.stringify(rows) !== JSON.stringify(initial);
  const set = (i: number, patch: Partial<Draft>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <div className="space-y-6">
      {(['kind', 'person'] as const).map((scope) => (
        <section key={scope} className="card">
          <h2 className="mb-1 text-base font-semibold">Dokumente zu {SCOPE[scope]}</h2>
          <p className="mb-3 text-sm text-slate-500">
            {scope === 'kind'
              ? 'Frist ab Austritt = ab dem Betreuungsende des Kindes.'
              : 'Frist ab Austritt = ab dem Deaktivieren des Kontos (Nutzerverwaltung).'}
          </p>
          <ul className="divide-y divide-slate-100">
            {rows.map((r, i) =>
              r.scope !== scope ? null : (
                <li key={r.key ?? `neu-${i}`} className={`flex flex-wrap items-start gap-3 py-3 ${r.archived ? 'opacity-60' : ''}`}>
                  <div className="grid min-w-60 flex-1 gap-2">
                    <input className="input" value={r.label} placeholder="Bezeichnung, z. B. Betreuungsvertrag" aria-label="Bezeichnung" maxLength={80} onChange={(e) => set(i, { label: e.target.value })} />
                    <div className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
                      Löschen
                      <select
                        className="input w-auto"
                        aria-label="Löschfrist"
                        value={r.retentionMonths === null ? '' : String(r.retentionMonths)}
                        onChange={(e) => set(i, { retentionMonths: e.target.value === '' ? null : Number(e.target.value) })}
                      >
                        <option value="">nie automatisch</option>
                        {[0, 1, 3, 6, 12, 24, 36, 60, 72, 120].map((m) => (
                          <option key={m} value={m}>
                            {m === 0 ? 'sofort' : m === 1 ? 'nach 1 Monat' : `nach ${m} Monaten`}
                          </option>
                        ))}
                      </select>
                      {r.retentionMonths !== null && (
                        <select className="input w-auto" aria-label="Frist ab" value={r.from} onChange={(e) => set(i, { from: e.target.value as Draft['from'] })}>
                          <option value="austritt">ab Austritt</option>
                          <option value="hochladen">ab Hochladen</option>
                        </select>
                      )}
                    </div>
                    <input className="input text-sm" value={r.hint} placeholder="Hinweis beim Hochladen (optional)" aria-label="Hinweis" maxLength={300} onChange={(e) => set(i, { hint: e.target.value })} />
                    <span className="text-xs text-slate-500">
                      {r.archived ? 'Archiviert – nicht mehr wählbar, die Frist gilt für vorhandene Dokumente weiter. ' : ''}
                      {r.key ? (r.documents ? `${r.documents} ${r.documents === 1 ? 'Dokument' : 'Dokumente'}` : 'noch keine Dokumente') : 'neu'}
                    </span>
                  </div>
                  {r.documents > 0 ? (
                    <button className="btn-ghost size-8 px-0" onClick={() => set(i, { archived: !r.archived })} aria-label={r.archived ? `${r.label} wieder wählbar machen` : `${r.label} archivieren`} title={r.archived ? 'Wieder wählbar' : 'Archivieren'}>
                      {r.archived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
                    </button>
                  ) : (
                    <button className="btn-ghost size-8 px-0 hover:text-danger" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={`${r.label || 'Eintrag'} löschen`} title="Löschen">
                      <Trash2 className="size-4" />
                    </button>
                  )}
                </li>
              ),
            )}
          </ul>
          <button className="btn-secondary mt-3" onClick={() => setRows([...rows, { label: '', scope, retentionMonths: 12, from: 'austritt', hint: '', archived: false, documents: 0 }])}>
            <Plus className="size-4" />
            Art hinzufügen
          </button>
        </section>
      ))}
      {dirty && (
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn-primary" disabled={save.isPending || rows.some((r) => !r.label.trim())} onClick={() => save.mutate()}>
            Speichern
          </button>
          <button className="btn-ghost" onClick={() => (setRows(initial), save.reset())}>
            Verwerfen
          </button>
        </div>
      )}
      <ErrorText error={save.error} />
    </div>
  );
}

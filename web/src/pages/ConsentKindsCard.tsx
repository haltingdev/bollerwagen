/**
 * Settings, consents: which consents guardians are asked for.
 * Kinds with answers can only be archived (the answers stay visible), those without can be deleted.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, call } from '../api';
import { ErrorText, Loading } from '../components/ui';

type Kind = Awaited<ReturnType<typeof fetchKinds>>[number];
type Draft = { key?: string; label: string; hint: string; archived: boolean; answers: number };
const fetchKinds = () => call(api.settings['consent-kinds'].$get());
const toDraft = (k: Kind): Draft => ({ key: k.key, label: k.label, hint: k.hint, archived: k.archived, answers: k.answers });

export function ConsentKindsCard() {
  const q = useQuery({ queryKey: ['settings', 'consent-kinds'], queryFn: fetchKinds });
  if (q.isPending) return <Loading />;
  if (!q.data) return <ErrorText error={q.error} />;
  return <Editor key={JSON.stringify(q.data)} initial={q.data.map(toDraft)} />;
}

function Editor({ initial }: { initial: Draft[] }) {
  const qc = useQueryClient();
  const [rows, setRows] = useState(initial);
  const save = useMutation({
    mutationFn: () => call(api.settings['consent-kinds'].$put({ json: { kinds: rows.map(({ key, label, hint, archived }) => ({ key, label, hint, archived })) } })),
    onSuccess: (data) => {
      qc.setQueryData(['settings', 'consent-kinds'], data);
      void qc.invalidateQueries({ queryKey: ['my'] });
      void qc.invalidateQueries({ queryKey: ['families'] });
    },
  });
  const dirty = JSON.stringify(rows) !== JSON.stringify(initial);
  const set = (i: number, patch: Partial<Draft>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...rows];
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    setRows(next);
  };

  return (
    <div className="card">
      <ul className="divide-y divide-slate-100">
        {rows.map((r, i) => (
          <li key={r.key ?? `neu-${i}`} className={`flex flex-wrap items-start gap-3 py-3 ${r.archived ? 'opacity-60' : ''}`}>
            <div className="grid min-w-60 flex-1 gap-2">
              <input className="input" value={r.label} placeholder="Bezeichnung, z. B. Ausflüge" aria-label="Bezeichnung" maxLength={80} onChange={(e) => set(i, { label: e.target.value })} />
              <input className="input text-sm" value={r.hint} placeholder="Erläuterung für die Familien (optional)" aria-label="Erläuterung" maxLength={300} onChange={(e) => set(i, { hint: e.target.value })} />
              <span className="text-xs text-slate-500">
                {r.archived ? 'Archiviert – wird nicht mehr abgefragt, vorhandene Antworten bleiben sichtbar. ' : ''}
                {r.key ? (r.answers ? `${r.answers} ${r.answers === 1 ? 'Antwort' : 'Antworten'}` : 'noch keine Antworten') : 'neu'}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button className="btn-ghost size-8 px-0" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`${r.label || 'Eintrag'} nach oben`}>
                <ArrowUp className="size-4" />
              </button>
              <button className="btn-ghost size-8 px-0" disabled={i === rows.length - 1} onClick={() => move(i, 1)} aria-label={`${r.label || 'Eintrag'} nach unten`}>
                <ArrowDown className="size-4" />
              </button>
              {r.answers > 0 ? (
                <button className="btn-ghost size-8 px-0" onClick={() => set(i, { archived: !r.archived })} aria-label={r.archived ? `${r.label} wieder abfragen` : `${r.label} archivieren`} title={r.archived ? 'Wieder abfragen' : 'Archivieren'}>
                  {r.archived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
                </button>
              ) : (
                <button className="btn-ghost size-8 px-0 hover:text-danger" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={`${r.label || 'Eintrag'} löschen`} title="Löschen">
                  <Trash2 className="size-4" />
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
        <button className="btn-secondary" onClick={() => setRows([...rows, { label: '', hint: '', archived: false, answers: 0 }])}>
          <Plus className="size-4" />
          Einverständniserklärung hinzufügen
        </button>
        {dirty && (
          <>
            <button className="btn-primary ml-auto" disabled={save.isPending || rows.some((r) => !r.label.trim())} onClick={() => save.mutate()}>
              Speichern
            </button>
            <button className="btn-ghost" onClick={() => (setRows(initial), save.reset())}>
              Verwerfen
            </button>
          </>
        )}
      </div>
      <ErrorText error={save.error} />
    </div>
  );
}

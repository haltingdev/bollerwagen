/**
 * Import from CSV/Excel: pick a kind → file → map columns → dry run with a check per row → apply.
 * The file is only read, not stored; the import never sends invitations.
 * Used in the settings and in the setup wizard.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CircleAlert, CircleCheck, Download, FileSpreadsheet, Loader2, RotateCcw, Upload } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { api, ApiError, call } from '../api';
import { ErrorText, Loading } from './ui';

type Kind = 'children' | 'team' | 'members';
type Parsed = { fileName: string; headers: string[]; rows: string[][]; truncated: boolean; mapping: (string | null)[] };
type Preview = Awaited<ReturnType<typeof previewCall>>;
const previewCall = (json: Parameters<typeof api.import.preview.$post>[0]['json']) => call(api.import.preview.$post({ json }));

const KINDS: Record<Kind, { label: string; hint: string }> = {
  children: { label: 'Kinderliste', hint: 'Kinder mit Gruppe und bis zu zwei Erziehungsberechtigten je Zeile – daraus entstehen die Familien.' },
  team: { label: 'Team', hint: 'Mitarbeitende und Leitung mit E-Mail, Rolle und Stammgruppe.' },
  members: { label: 'Vereinsmitglieder', hint: 'Mitglieder des Trägervereins mit Anschrift und Eintrittsdatum.' },
};

const STATUS: Record<string, { label: string; tone: string }> = {
  new: { label: 'neu', tone: 'tone-success' },
  partial: { label: 'neu, mit Hinweis', tone: 'tone-warning' },
  existing: { label: 'schon da', tone: 'tone-neutral' },
  error: { label: 'Fehler', tone: 'tone-danger' },
};

async function parseFile(kind: Kind, file: File): Promise<Parsed> {
  const form = new FormData();
  form.append('kind', kind);
  form.append('file', file);
  const res = await fetch('/api/import/parse', { method: 'POST', body: form, credentials: 'same-origin' });
  const body = (await res.json().catch(() => null)) as (Parsed & { error?: string }) | null;
  if (!res.ok || !body) throw new ApiError(body?.error ?? `Fehler ${res.status}`, res.status);
  return body;
}

export function ImportFlow({ initialKind = 'children', onDone }: { initialKind?: Kind; onDone?: () => void }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<Kind>(initialKind);
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [mapping, setMapping] = useState<(string | null)[]>([]);
  const [createGroups, setCreateGroups] = useState(true);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<Preview | null>(null);
  const fields = useQuery({ queryKey: ['import', 'fields'], queryFn: () => call(api.import.fields.$get()), staleTime: Infinity });

  const upload = useMutation({
    mutationFn: (file: File) => parseFile(kind, file),
    onSuccess: (p) => (setParsed(p), setMapping(p.mapping), setPreview(null), setResult(null)),
  });
  const input = () => ({ kind, headers: parsed!.headers, rows: parsed!.rows, mapping, createGroups, fileName: parsed!.fileName });
  const check = useMutation({ mutationFn: () => previewCall(input()), onSuccess: setPreview });
  const commit = useMutation({
    mutationFn: () => call(api.import.$post({ json: input() })),
    onSuccess: (r) => {
      setResult(r);
      setPreview(null);
      setParsed(null);
      void qc.invalidateQueries();
      onDone?.();
    },
  });
  const reset = () => (setParsed(null), setPreview(null), setResult(null), upload.reset(), check.reset(), commit.reset());

  if (result) return <Done result={result} kind={kind} onAgain={reset} />;

  // 1. Kind and file
  if (!parsed)
    return (
      <div className="space-y-5">
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-slate-900">Was möchtet ihr übernehmen?</legend>
          <div className="grid gap-3 md:grid-cols-3">
            {(Object.keys(KINDS) as Kind[]).map((k) => (
              <label key={k} className={`card cursor-pointer !p-4 ring-2 ${k === kind ? 'ring-brand-600' : 'ring-transparent hover:ring-slate-200'}`}>
                <input type="radio" name="import-kind" className="sr-only" checked={k === kind} onChange={() => setKind(k)} />
                <span className="block font-semibold text-slate-900">{KINDS[k].label}</span>
                <span className="mt-1 block text-sm text-slate-500">{KINDS[k].hint}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="card flex flex-wrap items-center gap-4">
          <span className="icon-chip tone-neutral shrink-0">
            <FileSpreadsheet className="size-[18px]" />
          </span>
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-semibold text-slate-900">Datei auswählen (CSV oder Excel)</p>
            <p className="mt-0.5 text-slate-500">
              Erste Zeile mit Überschriften, eine Zeile je {kind === 'children' ? 'Kind' : 'Person'}. Die Datei wird nur gelesen und nicht gespeichert.{' '}
              <a className="font-medium text-brand-700 hover:underline" href={`/api/import/templates/${kind}.csv`} download>
                <Download className="inline size-3.5" /> Vorlage herunterladen
              </a>
            </p>
          </div>
          <label className="btn-primary cursor-pointer">
            {upload.isPending ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
            Datei wählen
            <input
              type="file"
              className="sr-only"
              accept=".csv,.txt,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) upload.mutate(f);
                e.target.value = '';
              }}
            />
          </label>
        </div>
        <ErrorText error={upload.error} />
      </div>
    );

  // 3. Dry run
  if (preview)
    return (
      <div className="space-y-5">
        <Summary kind={kind} p={preview} dry />
        <RowTable p={preview} />
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn-secondary" onClick={() => setPreview(null)}>
            <ArrowLeft className="size-4" /> Zuordnung ändern
          </button>
          <button className="btn-primary" disabled={commit.isPending || rowsToTake(kind, preview) === 0} onClick={() => commit.mutate()}>
            {commit.isPending ? <Loader2 className="size-4 animate-spin" /> : <CircleCheck className="size-4" />}
            Übernehmen
          </button>
          {preview.counts.errors > 0 && <span className="text-sm text-slate-500">Zeilen mit Fehlern werden übersprungen.</span>}
        </div>
        <ErrorText error={commit.error} />
      </div>
    );

  // 2. Map columns
  const options = fields.data?.[kind] ?? [];
  const sample = (i: number) => parsed.rows.find((r) => (r[i] ?? '').trim())?.[i] ?? '';
  return (
    <div className="space-y-5">
      <p className="text-sm text-slate-600">
        <strong className="font-medium text-slate-900">{parsed.fileName}</strong>: {parsed.rows.length} Zeilen{parsed.truncated ? ' (mehr als 2000 – nur die ersten werden übernommen)' : ''}. Bitte prüft, welche Spalte wohin gehört. Spalten ohne Ziel – etwa Gesundheitsangaben – werden nicht übernommen.
      </p>
      {fields.isPending ? (
        <Loading />
      ) : (
        <div className="card overflow-x-auto !p-0">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2 font-medium">Spalte in der Datei</th>
                <th className="px-4 py-2 font-medium">Beispiel</th>
                <th className="px-4 py-2 font-medium">wird zu</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {parsed.headers.map((h, i) => (
                <tr key={i}>
                  <td className="px-4 py-2 font-medium text-slate-800">{h}</td>
                  <td className="max-w-[14rem] truncate px-4 py-2 text-slate-500">{sample(i) || '–'}</td>
                  <td className="px-4 py-2">
                    <select
                      className="input w-auto min-w-[16rem]"
                      aria-label={`Ziel für Spalte ${h}`}
                      value={mapping[i] ?? ''}
                      onChange={(e) => setMapping((m) => m.map((v, j) => (j === i ? e.target.value || null : v === e.target.value ? null : v)))}
                    >
                      <option value="">– wird ignoriert –</option>
                      {options.map((o) => (
                        <option key={o.key} value={o.key}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {kind !== 'members' && (
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" className="accent-brand-700" checked={createGroups} onChange={(e) => setCreateGroups(e.target.checked)} />
          Unbekannte Gruppen anlegen
        </label>
      )}
      <div className="flex flex-wrap gap-3">
        <button className="btn-secondary" onClick={reset}>
          <ArrowLeft className="size-4" /> Andere Datei
        </button>
        <button className="btn-primary" disabled={check.isPending} onClick={() => check.mutate()}>
          {check.isPending && <Loader2 className="size-4 animate-spin" />}
          Prüfen
        </button>
      </div>
      <ErrorText error={check.error} />
    </div>
  );
}

/** "1 Kind" / "3 Kinder" */
const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const rowsToTake = (kind: Kind, p: Preview) => (kind === 'children' ? p.counts.children : kind === 'team' ? p.counts.team : p.counts.members);

function Summary({ kind, p, dry }: { kind: Kind; p: Preview; dry?: boolean }) {
  const c = p.counts;
  const parts: ReactNode[] =
    kind === 'children'
      ? [n(c.children, 'Kind', 'Kinder'), `${c.guardiansNew} Erziehungsberechtigte neu`, c.guardiansLinked ? `${c.guardiansLinked} schon vorhanden (${dry ? 'werden' : 'wurden'} verknüpft)` : null, n(c.families, 'Familie', 'Familien')]
      : kind === 'team'
        ? [n(c.team, 'Person', 'Personen') + ' im Team']
        : [n(c.members, 'Vereinsmitglied', 'Vereinsmitglieder')];
  if (c.groups) parts.push(`${n(c.groups, 'Gruppe', 'Gruppen')} neu (${p.newGroups.join(', ')})`);
  return (
    <div className={`${c.errors ? 'tone-warning' : 'tone-success'} flex gap-3 rounded-xl px-4 py-3 text-sm`}>
      {c.errors ? <CircleAlert className="mt-0.5 size-4 shrink-0" /> : <CircleCheck className="mt-0.5 size-4 shrink-0" />}
      <div>
        <p className="font-semibold">
          {dry ? 'Probelauf: ' : 'Übernommen: '}
          {parts.filter(Boolean).join(' · ')}
        </p>
        <p className="mt-0.5">
          {c.errors ? `${n(c.errors, 'Zeile', 'Zeilen')} mit Fehlern ${dry ? (c.errors === 1 ? 'wird' : 'werden') : c.errors === 1 ? 'wurde' : 'wurden'} übersprungen. ` : ''}
          {c.skipped ? `${c.skipped} schon vorhanden. ` : ''}
          {p.ignored.length ? `Nicht übernommen: ${p.ignored.join(', ')}.` : ''}
        </p>
      </div>
    </div>
  );
}

function RowTable({ p }: { p: Preview }) {
  const [all, setAll] = useState(false);
  const problems = p.rows.filter((r) => r.status !== 'new' || r.notes.length);
  const shown = all ? p.rows : problems;
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-slate-900">{all ? 'Alle Zeilen' : problems.length ? 'Zeilen mit Hinweisen' : 'Alle Zeilen sind in Ordnung'}</h3>
        <button className="btn-ghost h-8 text-xs" onClick={() => setAll(!all)}>
          {all ? 'Nur Hinweise' : `Alle ${p.rows.length} Zeilen zeigen`}
        </button>
      </div>
      {shown.length > 0 && (
        <div className="card max-h-[28rem] overflow-auto !p-0">
          <table className="min-w-full text-sm">
            <tbody className="divide-y divide-slate-100">
              {shown.map((r) => (
                <tr key={r.line} className="align-top">
                  <td className="w-16 px-4 py-2 text-xs text-slate-400 tabular-nums">Z. {r.line}</td>
                  <td className="px-4 py-2 font-medium text-slate-800">{r.label}</td>
                  <td className="px-4 py-2">
                    <span className={`${STATUS[r.status]!.tone} rounded px-1.5 py-0.5 text-xs font-medium`}>{STATUS[r.status]!.label}</span>
                  </td>
                  <td className="px-4 py-2 text-slate-600">{r.notes.join(' · ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Done({ result, kind, onAgain }: { result: Preview; kind: Kind; onAgain: () => void }) {
  return (
    <div className="space-y-4">
      <Summary kind={kind} p={result} />
      <p className="text-sm text-slate-600">Niemand wurde eingeladen. Einladungen verschickt ihr, wenn ihr so weit seid – in der Einrichtung oder unter Einstellungen → Nutzer & Rollen. Bis dahin lässt sich der Import 7 Tage lang zurücknehmen.</p>
      <button className="btn-secondary" onClick={onAgain}>
        Weitere Datei importieren
      </button>
    </div>
  );
}

const KIND_LABEL: Record<Kind, string> = { children: 'Kinderliste', team: 'Team', members: 'Vereinsmitglieder' };

/** Previous imports with undo */
export function ImportHistory() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['import', 'batches'], queryFn: () => call(api.import.batches.$get()) });
  const undo = useMutation({
    mutationFn: (id: number) => call(api.import.batches[':id'].$delete({ param: { id: String(id) } })),
    onSuccess: () => void qc.invalidateQueries(),
  });
  if (!q.data?.length) return null;
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold text-slate-900">Bisherige Importe</h2>
      <ul className="card divide-y divide-slate-100 py-1">
        {q.data.map((b) => (
          <li key={b.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-slate-900">
                {KIND_LABEL[b.kind]} {b.fileName ? `· ${b.fileName}` : ''}
              </p>
              <p className="text-slate-500">
                {new Date(`${b.createdAt.replace(' ', 'T')}Z`).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })}
                {b.createdBy ? ` · ${b.createdBy}` : ''} · {b.kind === 'children' ? `${b.counts.children} Kinder, ${b.counts.guardiansNew} Erziehungsberechtigte` : b.kind === 'team' ? `${b.counts.team} Personen` : `${b.counts.members} Mitglieder`}
                {b.undoneAt ? ' · zurückgenommen' : ''}
              </p>
            </div>
            {b.canUndo ? (
              <button
                className="btn-secondary h-8 text-xs"
                disabled={undo.isPending}
                onClick={() => {
                  if (window.confirm('Alles, was dieser Import angelegt hat, wird gelöscht – auch Änderungen, die seitdem an diesen Kindern und Personen gemacht wurden. Fortfahren?')) undo.mutate(b.id);
                }}
              >
                <RotateCcw className="size-3.5" /> Rückgängig
              </button>
            ) : (
              !b.undoneAt && <span className="text-xs text-slate-400">{b.undoBlocker}</span>
            )}
          </li>
        ))}
      </ul>
      <ErrorText error={undo.error} />
    </section>
  );
}

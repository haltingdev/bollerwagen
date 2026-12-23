/**
 * Sick reports: card on the start page (report, extend, well again) and team overview for lead/board.
 * Health data: only they see that someone is sick.
 */
import { useMutation, useQuery } from '@tanstack/react-query';
import { Baby, Thermometer } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { api, call } from '../../api';
import { ErrorText, Loading, Pill } from '../../components/ui';
import { addDays, fmtDate, fmtRange, todayIso } from '../../lib/dates';
import { useInvalidateVacation } from './queries';

export type SickInfo = Awaited<ReturnType<typeof fetchSick>>;
export type SickEntry = SickInfo['entries'][number];
const fetchSick = (userId?: number, year?: number) =>
  call(api.vacation.sick.$get({ query: { ...(userId ? { userId: String(userId) } : {}), ...(year ? { year: String(year) } : {}) } }));

export const useSick = (userId?: number, year?: number) => useQuery({ queryKey: ['vacation', 'sick', userId ?? 'me', year ?? 'now'], queryFn: () => fetchSick(userId, year) });
export const useSickOverview = (enabled = true) => useQuery({ queryKey: ['vacation', 'sick', 'overview'], queryFn: () => call(api.vacation.sick.overview.$get()), enabled });

export const SICK_LABEL = { sick: 'krank', child_sick: 'Kind krank' } as const;

export function useSickActions() {
  const invalidate = useInvalidateVacation();
  const report = useMutation({
    mutationFn: (json: { kind: 'sick' | 'child_sick'; startDate?: string; endDate?: string; userId?: number; comment?: string }) => call(api.vacation.sick.$post({ json })),
    onSuccess: invalidate,
  });
  const update = useMutation({
    mutationFn: ({ id, ...json }: { id: number; endDate?: string; sickNote?: boolean }) => call(api.vacation.sick[':id'].$patch({ param: { id: String(id) }, json })),
    onSuccess: invalidate,
  });
  const withdraw = useMutation({
    mutationFn: (id: number) => call(api.vacation.requests[':id'].cancel.$post({ param: { id: String(id) } })),
    onSuccess: invalidate,
  });
  return { report, update, withdraw, error: report.error ?? update.error ?? withdraw.error, busy: report.isPending || update.isPending || withdraw.isPending };
}

/** Hint about the sick note (only for the own report) */
function SickNoteHint({ e }: { e: SickEntry }) {
  if (!e.needsSickNote || e.sickNote) return null;
  return (
    <p className="notice-warning px-3 py-2 text-sm">
      {e.kind === 'child_sick'
        ? 'Für Kinderkrankentage brauchst du eine ärztliche Bescheinigung für dein Kind – bitte an die Leitung.'
        : 'Ab dem 4. Krankheitstag brauchst du eine Arbeitsunfähigkeitsbescheinigung (AU) – bitte beim Arzt holen und der Leitung Bescheid geben.'}
    </p>
  );
}

/**
 * Start page: report sick with one click (today), child sick, several days; with a running report extend it,
 * report well again or (on the same day) withdraw it.
 */
export function SickQuickCard({ wide = false }: { wide?: boolean }) {
  const sick = useSick();
  const { report, update, withdraw, error, busy } = useSickActions();
  const [more, setMore] = useState(false);
  const today = todayIso();
  const [kind, setKind] = useState<'sick' | 'child_sick'>('sick');
  const [from, setFrom] = useState(today);
  const [until, setUntil] = useState(today);
  const [extendTo, setExtendTo] = useState('');

  if (sick.isPending) return <Loading />;
  const current = sick.data?.current ?? null;

  if (current) {
    const started = current.startDate <= today;
    return (
      <div className="space-y-3">
        <div className="flex items-start gap-3 rounded-xl bg-danger-soft px-3 py-2.5">
          <span className="icon-chip size-8 tone-danger">{current.kind === 'child_sick' ? <Baby className="size-4" /> : <Thermometer className="size-4" />}</span>
          <div className="text-sm">
            <div className="font-medium text-slate-900">
              {started ? 'Du bist krank gemeldet' : 'Krankmeldung eingetragen'}
              {current.kind === 'child_sick' && ' (Kind krank)'}
            </div>
            <div className="text-slate-600">{fmtRange(current.startDate, current.endDate)} – gute Besserung!</div>
          </div>
        </div>
        <SickNoteHint e={current} />
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn-secondary" disabled={busy} onClick={() => update.mutate({ id: current.id, endDate: addDays(current.endDate, 1) })}>
            Noch krank: bis {fmtDate(addDays(current.endDate, 1)).slice(0, 6)}
          </button>
          {current.endDate > today && started && (
            <button className="btn-secondary" disabled={busy} onClick={() => update.mutate({ id: current.id, endDate: today })}>
              Ab morgen wieder da
            </button>
          )}
          {current.startDate >= today && (
            <button className="link-danger" disabled={busy} onClick={() => confirm('Krankmeldung zurückziehen?') && withdraw.mutate(current.id)}>
              Zurückziehen
            </button>
          )}
        </div>
        <form
          className="flex flex-wrap items-center gap-2 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            if (extendTo) update.mutate({ id: current.id, endDate: extendTo }, { onSuccess: () => setExtendTo('') });
          }}
        >
          <label htmlFor="sick-extend" className="text-slate-600">krank bis</label>
          <input id="sick-extend" className="input h-8 w-40" type="date" min={current.startDate} value={extendTo} onChange={(e) => setExtendTo(e.target.value)} />
          <button className="btn-ghost h-8" disabled={busy || !extendTo}>Ändern</button>
        </form>
        <ErrorText error={error} />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className={`grid gap-2 ${wide ? 'sm:grid-cols-2' : ''}`}>
        <BigButton icon={<Thermometer className="size-5" />} label="Ich bin heute krank" disabled={busy} onClick={() => report.mutate({ kind: 'sick' })} />
        <BigButton icon={<Baby className="size-5" />} label="Mein Kind ist krank" disabled={busy} onClick={() => report.mutate({ kind: 'child_sick' })} />
      </div>
      {!more ? (
        <button className="text-left text-sm font-medium text-brand-700 hover:underline" onClick={() => setMore(true)}>
          Mehrere Tage oder anderes Datum …
        </button>
      ) : (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            report.mutate({ kind, startDate: from, endDate: until }, { onSuccess: () => setMore(false) });
          }}
        >
          <div>
            <label className="label" htmlFor="sick-kind">Grund</label>
            <select id="sick-kind" className="input w-auto" value={kind} onChange={(e) => setKind(e.target.value as 'sick' | 'child_sick')}>
              <option value="sick">ich bin krank</option>
              <option value="child_sick">Kind krank</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="sick-from">Von</label>
            <input id="sick-from" className="input w-40" type="date" required value={from} onChange={(e) => { setFrom(e.target.value); if (until < e.target.value) setUntil(e.target.value); }} />
          </div>
          <div>
            <label className="label" htmlFor="sick-until">Bis (voraussichtlich)</label>
            <input id="sick-until" className="input w-40" type="date" required min={from} value={until} onChange={(e) => setUntil(e.target.value)} />
          </div>
          <button className="btn-primary" disabled={busy}>Melden</button>
          <button type="button" className="btn-ghost" onClick={() => setMore(false)}>Abbrechen</button>
        </form>
      )}
      <p className="text-xs text-slate-500">Leitung und Vorstand werden sofort benachrichtigt. Kolleg:innen sehen nur, dass du nicht da bist.</p>
      <ErrorText error={error} />
    </div>
  );
}

function BigButton({ icon, label, disabled, onClick }: { icon: ReactNode; label: string; disabled: boolean; onClick: () => void }) {
  return (
    <button
      className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-left font-medium text-slate-800 shadow-sm transition hover:border-danger-line hover:bg-danger-soft disabled:opacity-50"
      disabled={disabled}
      onClick={() => confirm(`${label} – jetzt für heute melden?`) && onClick()}
    >
      <span className="text-danger">{icon}</span>
      {label}
    </button>
  );
}

/** Start page (lead/board): sick in the team today, missing sick notes */
export function SickTeamCard() {
  const ov = useSickOverview();
  if (ov.isPending) return <Loading />;
  if (!ov.data) return <ErrorText error={ov.error} />;
  const { today, missingSickNote } = ov.data;
  return (
    <div className="space-y-3 text-sm">
      {today.length ? (
        <ul className="space-y-1.5">
          {today.map((e) => (
            <li key={e.id} className="flex items-center justify-between gap-2">
              <span className="font-medium text-slate-800">{e.userName}</span>
              <span className="text-slate-500">
                {e.kind === 'child_sick' && <Pill className="tone-danger mr-2">Kind krank</Pill>}
                bis {fmtDate(e.endDate).slice(0, 6)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-slate-500">Heute ist niemand krank gemeldet.</p>
      )}
      {missingSickNote.length > 0 && (
        <p className="text-warning-strong">
          <Pill className="tone-warning mr-2">{missingSickNote.length}</Pill>
          AU fehlt
        </p>
      )}
    </div>
  );
}

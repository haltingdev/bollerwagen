/** Display and form for reports, the same for team and guardians. */
import { AlarmClock, Clock, HelpCircle, UserRoundCheck, UserRoundX, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import type { Report } from '../../api';
import { ErrorText } from '../../components/ui';
import { addDays, fmtDate, todayIso } from '../../lib/dates';
import { usePickup, type ReportInput } from './queries';

export const REPORT_KIND: Record<Report['kind'], { label: string; icon: LucideIcon; chip: string; tone: string }> = {
  krank: { label: 'Abwesend', icon: UserRoundX, chip: 'tone-danger', tone: 'tone-danger' },
  spaeter: { label: 'Kommt später', icon: Clock, chip: 'tone-warning', tone: 'tone-warning' },
  abholung: { label: 'Andere Abholung', icon: UserRoundCheck, chip: 'tone-info', tone: 'tone-info' },
  sonstiges: { label: 'Sonstiges', icon: HelpCircle, chip: 'bg-slate-100 text-slate-700', tone: 'tone-neutral' },
};

/** Short description, e.g. "kommt um 9:30" or "Abholung 14:00 durch Oma Erna" */
export function reportSummary(r: Pick<Report, 'kind' | 'time' | 'pickupBy' | 'startDate' | 'endDate'>, withDates = false) {
  const t = r.time?.replace(/^0/, '');
  const text =
    r.kind === 'spaeter'
      ? `kommt um ${t}`
      : r.kind === 'abholung'
        ? `Abholung ${t ?? ''}${r.pickupBy ? ` durch ${r.pickupBy}` : ''}`
        : REPORT_KIND[r.kind].label;
  if (!withDates) return text;
  const range = r.startDate === r.endDate ? fmtDate(r.startDate) : `${fmtDate(r.startDate)} – ${fmtDate(r.endDate)}`;
  return `${range} · ${text}`;
}

export function ReportChip({ r, withDates }: { r: Report; withDates?: boolean }) {
  const k = REPORT_KIND[r.kind];
  return (
    <span className={`badge ${k.chip}`} title={r.note ?? undefined}>
      <k.icon className="size-3" />
      {reportSummary(r, withDates)}
      {r.note && <span className="max-w-40 truncate opacity-70">· {r.note}</span>}
    </span>
  );
}

/** "08:12" → "8:12" */
export const fmtTime = (t: string) => t.replace(/^0/, '');

/**
 * Hint for guardians: the group's attendance list is already running today, so the team may notice a report
 * for today only later.
 */
export function LateNotice({ since, className = '' }: { since: string; className?: string }) {
  return (
    <p className={`tone-warning flex items-start gap-2 rounded-lg px-3 py-2 text-sm ${className}`} role="note">
      <AlarmClock className="mt-0.5 size-4 shrink-0" />
      <span>Die Anwesenheitsliste läuft heute schon seit {fmtTime(since)} Uhr. Das Team sieht die Meldung, ist aber vielleicht gerade mit den Kindern beschäftigt – wenn es eilt, ruf bitte zusätzlich kurz an.</span>
    </p>
  );
}

/**
 * Form for a report. `allowPast` for the team (enter later), `initialKind` for quick actions,
 * `initial` for editing (a running report then keeps its start).
 */
export function ReportForm({
  childId,
  allowPast,
  initialKind = 'krank',
  initial,
  listStartedAt,
  hint,
  saving,
  error,
  onSubmit,
  onCancel,
}: {
  childId: number;
  allowPast?: boolean;
  initialKind?: Report['kind'];
  initial?: Report;
  /** the group's list has been running today since … (hint on reports for today) */
  listStartedAt?: string | null;
  /** extra above the buttons, e.g. for which children the report is */
  hint?: string;
  saving?: boolean;
  error?: unknown;
  onSubmit: (r: ReportInput) => void;
  onCancel: () => void;
}) {
  const pickup = usePickup(childId);
  const today = todayIso();
  const [kind, setKind] = useState<Report['kind']>(initial?.kind ?? initialKind);
  const [startDate, setStart] = useState(initial?.startDate ?? today);
  const [endDate, setEnd] = useState(initial?.endDate ?? today);
  const [time, setTime] = useState(initial?.time ?? '');
  const [pickupPersonId, setPickupId] = useState(initial?.pickupPersonId ? String(initial.pickupPersonId) : '');
  const [pickupName, setPickupName] = useState(initial?.pickupName ?? '');
  const [note, setNote] = useState(initial?.note ?? '');
  const needsTime = kind === 'spaeter' || kind === 'abholung';
  // running report: guardians can no longer change its start
  const startLocked = !allowPast && !!initial && initial.startDate < today;
  const coversToday = startDate <= today && (kind === 'krank' || kind === 'sonstiges' ? endDate : startDate) >= today;

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({
          childId,
          kind,
          startDate,
          endDate: kind === 'krank' || kind === 'sonstiges' ? endDate : startDate,
          ...(needsTime ? { time } : {}),
          ...(kind === 'abholung' && pickupPersonId ? { pickupPersonId: Number(pickupPersonId) } : {}),
          ...(kind === 'abholung' && !pickupPersonId && pickupName ? { pickupName } : {}),
          ...(note ? { note } : {}),
        });
      }}
    >
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {(Object.keys(REPORT_KIND) as Report['kind'][]).filter((k) => !startLocked || k === 'krank' || k === 'sonstiges').map((k) => {
          const K = REPORT_KIND[k];
          return (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              onClick={() => setKind(k)}
              className={`flex flex-col items-center gap-1.5 rounded-xl border px-2 py-3 text-xs font-medium transition ${
                kind === k ? 'border-brand-400 tone-brand ring-2 ring-brand-200' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
              }`}
            >
              <span className={`icon-chip size-8 ${K.tone}`}>
                <K.icon className="size-4" />
              </span>
              {K.label}
            </button>
          );
        })}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="rp-start">{kind === 'krank' || kind === 'sonstiges' ? 'Von' : 'Am'}</label>
          <input
            id="rp-start"
            className="input"
            type="date"
            required
            disabled={startLocked}
            min={allowPast || startLocked ? undefined : today}
            value={startDate}
            onChange={(e) => {
              setStart(e.target.value);
              if (endDate < e.target.value) setEnd(e.target.value);
            }}
          />
          {startLocked && <p className="mt-1 text-xs text-slate-500">Hat schon begonnen – der Beginn bleibt.</p>}
        </div>
        {(kind === 'krank' || kind === 'sonstiges') && (
          <div>
            <label className="label" htmlFor="rp-end">Bis einschließlich</label>
            <input id="rp-end" className="input" type="date" required min={startLocked && startDate < today ? today : startDate} max={addDays(startDate, 90)} value={endDate} onChange={(e) => setEnd(e.target.value)} />
          </div>
        )}
        {needsTime && (
          <div>
            <label className="label" htmlFor="rp-time">{kind === 'spaeter' ? 'Ankunft um' : 'Abholung um'}</label>
            <input id="rp-time" className="input" type="time" step={300} required value={time} onChange={(e) => setTime(e.target.value)} />
          </div>
        )}
      </div>

      {kind === 'abholung' && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="rp-pickup">Wer holt ab?</label>
            <select id="rp-pickup" className="input" value={pickupPersonId} onChange={(e) => setPickupId(e.target.value)}>
              <option value="">Erziehungsberechtigte / andere Person</option>
              {pickup.data?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.relation ? ` (${p.relation})` : ''}
                </option>
              ))}
            </select>
          </div>
          {!pickupPersonId && (
            <div>
              <label className="label" htmlFor="rp-pickup-name">Name (falls nicht hinterlegt)</label>
              <input id="rp-pickup-name" className="input" value={pickupName} onChange={(e) => setPickupName(e.target.value)} />
            </div>
          )}
        </div>
      )}

      <div>
        <label className="label" htmlFor="rp-note">Hinweis fürs Team (optional)</label>
        <input id="rp-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder={kind === 'krank' ? 'z. B. krank, Urlaub, Arzttermin – keine Diagnosen nötig' : ''} />
      </div>

      {listStartedAt && coversToday && <LateNotice since={listStartedAt} />}
      {hint && <p className="text-sm text-slate-600">{hint}</p>}
      <div className="flex gap-2">
        <button className="btn-primary" disabled={saving}>{initial ? 'Speichern' : 'Melden'}</button>
        <button type="button" className="btn-secondary" onClick={onCancel}>Abbrechen</button>
      </div>
      <ErrorText error={error} />
    </form>
  );
}

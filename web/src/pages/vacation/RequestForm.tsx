import { useState } from 'react';
import { CardHeader, ErrorText } from '../../components/ui';
import { useUser } from '../../lib/auth';
import { fmtDays, leaveDays, overtimeOffMinutes } from '../../lib/dates';
import { useKitaSettings } from '../../lib/kita';
import { fmtHours } from '@bollerwagen/shared/time';
import { useCreateRequest, useNonRequestDays, useSchedules, useStaff } from './queries';
import { Check } from './Check';

/**
 * Form for a vacation period.
 * - `self`: staff request their own vacation
 * - `onBehalf`: the board enters vacation for someone (optionally approved at once)
 */
export function RequestForm({ mode }: { mode: 'self' | 'onBehalf' }) {
  const me = useUser();
  const onBehalf = mode === 'onBehalf';
  const staff = useStaff(onBehalf);
  const { combined } = useNonRequestDays();

  const [userId, setUserId] = useState<number | undefined>(onBehalf ? undefined : me.id);
  const [startDate, setStart] = useState('');
  const [endDate, setEnd] = useState('');
  const [startHalf, setStartHalf] = useState(false);
  const [endHalf, setEndHalf] = useState(false);
  const [comment, setComment] = useState('');
  const [approve, setApprove] = useState(true);
  const [kind, setKind] = useState<'vacation' | 'overtime_off'>('vacation');
  const schedules = useSchedules(userId);
  const overtimeOn = (useKitaSettings().data?.timeTrackingMode ?? 'off') !== 'off';
  const off = overtimeOn && kind === 'overtime_off';

  const single = startDate !== '' && startDate === endDate;
  const valid = startDate && endDate && endDate >= startDate;
  const days =
    valid && userId !== undefined && schedules.data
      ? leaveDays({ startDate, endDate, startHalf, endHalf: !single && endHalf }, combined, schedules.data)
      : null;
  const offMinutes =
    off && valid && userId !== undefined && schedules.data
      ? overtimeOffMinutes({ startDate, endDate, startHalf, endHalf: !single && endHalf }, combined, schedules.data)
      : undefined;

  const reset = () => {
    setStart('');
    setEnd('');
    setStartHalf(false);
    setEndHalf(false);
    setComment('');
  };

  const create = useCreateRequest();
  const submit = () =>
    create.mutate(
      {
        startDate,
        endDate,
        startHalf,
        endHalf: !single && endHalf,
        comment: comment || undefined,
        kind: off ? 'overtime_off' : 'vacation',
        ...(onBehalf ? { userId, approve } : {}),
      },
      { onSuccess: reset },
    );

  return (
    <form
      className="card space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <CardHeader title={onBehalf ? `${off ? 'Überstundenabbau' : 'Urlaub'} für Mitarbeiter eintragen` : `${off ? 'Überstundenabbau' : 'Urlaub'} beantragen`}>
        {overtimeOn && (
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5" role="radiogroup" aria-label="Art">
            {(
              [
                ['vacation', 'Urlaub'],
                ['overtime_off', 'Überstundenabbau'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={kind === k}
                className={`rounded-md px-3 py-1 text-sm font-medium ${kind === k ? 'tone-strong' : 'text-slate-600 hover:text-slate-900'}`}
                onClick={() => setKind(k)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </CardHeader>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[repeat(4,minmax(0,1fr))]">
        {onBehalf && (
          <div>
            <label className="label" htmlFor="rf-user">Mitarbeiter</label>
            <select
              id="rf-user"
              className="input"
              required
              value={userId ?? ''}
              onChange={(e) => setUserId(e.target.value ? Number(e.target.value) : undefined)}
            >
              <option value="">– auswählen –</option>
              {staff.data?.filter((s) => s.id !== me.id).map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </div>
        )}
        <div>
          <label className="label" htmlFor="rf-start">Von</label>
          <input
            id="rf-start"
            className="input"
            type="date"
            required
            value={startDate}
            onChange={(e) => {
              setStart(e.target.value);
              if (!endDate || endDate < e.target.value) setEnd(e.target.value);
            }}
          />
          <Check label={single ? 'nur halber Tag' : 'erster Tag halb (ab mittags)'} checked={startHalf} onChange={setStartHalf} />
        </div>
        <div>
          <label className="label" htmlFor="rf-end">Bis</label>
          <input id="rf-end" className="input" type="date" required min={startDate} value={endDate} onChange={(e) => setEnd(e.target.value)} />
          {!single && <Check label="letzter Tag halb (bis mittags)" checked={endHalf} onChange={setEndHalf} />}
        </div>
        <div className={onBehalf ? '' : 'lg:col-span-2'}>
          <label className="label" htmlFor="rf-comment">Kommentar (optional)</label>
          <input id="rf-comment" className="input" value={comment} onChange={(e) => setComment(e.target.value)} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button className="btn-primary" disabled={create.isPending || days === 0 || userId === undefined || offMinutes === null}>
          {onBehalf ? (approve ? 'Genehmigt eintragen' : 'Als Antrag eintragen') : 'Beantragen'}
        </button>
        {onBehalf && <Check label="direkt genehmigen" checked={approve} onChange={setApprove} />}
        {days !== null && (
          <span className="text-sm text-slate-600">
            {days === 0
              ? 'Im Zeitraum liegen keine Arbeitstage – nur freie Tage, Feiertage oder Schließzeit.'
              : off
                ? offMinutes === null
                  ? 'Für Überstundenabbau fehlt die Wochenarbeitszeit (wird unter „Urlaub & Schließzeiten“ bei den Arbeitstagen eingetragen).'
                  : `${fmtDays(days)} Überstundenabbau = ${fmtHours(offMinutes ?? 0)} h vom Überstundenkonto`
                : `${fmtDays(days)} Urlaub (nur Arbeitstage, ohne Feiertage und Schließzeiten)`}
          </span>
        )}
      </div>
      {create.isSuccess && onBehalf && <p className="text-sm text-success">Eingetragen. Die Person wird benachrichtigt.</p>}
      <ErrorText error={create.error} />
    </form>
  );
}

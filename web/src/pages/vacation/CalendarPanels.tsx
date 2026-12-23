import { useState } from 'react';
import type { CalendarEntry } from '../../api';
import { ErrorText, StatusBadge } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { fmtDays, fmtNum, fmtSpan, leaveDays, todayIso, type Schedule } from '../../lib/dates';
import { useCancelRequest, useCreateRequest, useDecideRequest, useNonRequestDays } from './queries';
import { OverlapHints } from './OverlapHints';
import { Check } from './Check';

export interface Selection {
  userId: number;
  userName: string;
  startDate: string;
  endDate: string;
}

/** New entry from a selection in the calendar. */
export function SelectionPanel({
  sel,
  schedules,
  onChange,
  onClose,
}: {
  sel: Selection;
  schedules: Schedule[] | undefined;
  onChange: (s: Selection) => void;
  onClose: () => void;
}) {
  const me = useUser();
  const onBehalf = sel.userId !== me.id;
  const { combined } = useNonRequestDays();
  const [startHalf, setStartHalf] = useState(false);
  const [endHalf, setEndHalf] = useState(false);
  const [comment, setComment] = useState('');
  const [approve, setApprove] = useState(true);
  const create = useCreateRequest();

  const single = sel.startDate === sel.endDate;
  const valid = sel.endDate >= sel.startDate;
  const span = { startDate: sel.startDate, endDate: sel.endDate, startHalf, endHalf: !single && endHalf };
  const days = valid && schedules ? leaveDays(span, combined, schedules) : null;

  return (
    <form
      className="card mt-4 space-y-3 border-brand-300"
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate(
          { ...span, comment: comment || undefined, ...(onBehalf ? { userId: sel.userId, approve } : {}) },
          { onSuccess: onClose },
        );
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <h2 className="font-medium">
          {onBehalf ? `Urlaub für ${sel.userName} eintragen` : 'Urlaub beantragen'}
        </h2>
        <button type="button" className="text-sm text-slate-500 hover:text-slate-800" onClick={onClose} aria-label="Schließen">
          ✕
        </button>
      </div>
      <div className="grid gap-3 sm:grid-cols-[repeat(3,minmax(0,1fr))]">
        <div>
          <label className="label" htmlFor="sel-start">Von</label>
          <input
            id="sel-start"
            className="input"
            type="date"
            required
            value={sel.startDate}
            onChange={(e) => onChange({ ...sel, startDate: e.target.value, endDate: sel.endDate < e.target.value ? e.target.value : sel.endDate })}
          />
          <Check label={single ? 'nur halber Tag' : 'erster Tag halb (ab mittags)'} checked={startHalf} onChange={setStartHalf} />
        </div>
        <div>
          <label className="label" htmlFor="sel-end">Bis</label>
          <input
            id="sel-end"
            className="input"
            type="date"
            required
            min={sel.startDate}
            value={sel.endDate}
            onChange={(e) => onChange({ ...sel, endDate: e.target.value })}
          />
          {!single && <Check label="letzter Tag halb (bis mittags)" checked={endHalf} onChange={setEndHalf} />}
        </div>
        <div>
          <label className="label" htmlFor="sel-comment">Kommentar (optional)</label>
          <input id="sel-comment" className="input" value={comment} onChange={(e) => setComment(e.target.value)} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button className="btn-primary" disabled={create.isPending || !valid || days === 0}>
          {onBehalf ? (approve ? 'Genehmigt eintragen' : 'Als Antrag eintragen') : 'Beantragen'}
        </button>
        <button type="button" className="btn-secondary" onClick={onClose}>Abbrechen</button>
        {onBehalf && <Check label="direkt genehmigen" checked={approve} onChange={setApprove} />}
        {days !== null && (
          <span className="text-sm text-slate-600">
            {days === 0 ? 'Im Zeitraum liegen keine Arbeitstage – nur freie Tage, Feiertage oder Schließzeit.' : `${fmtDays(days)} Urlaub`}
          </span>
        )}
      </div>
      <ErrorText error={create.error} />
    </form>
  );
}

/** View, cancel or decide an existing entry in the calendar. */
export function EntryPanel({ entry, onClose }: { entry: CalendarEntry; onClose: () => void }) {
  const me = useUser();
  const [note, setNote] = useState('');
  const cancel = useCancelRequest();
  const decide = useDecideRequest();
  const own = entry.userId === me.id;
  const mayDecide = can(me, 'vacation.decide');
  // same rules as on the server
  const canCancel = mayDecide || (own && (entry.status === 'beantragt' || entry.startDate > todayIso()));
  const canDecide = mayDecide && !own && entry.status === 'beantragt';
  const busy = cancel.isPending || decide.isPending;

  return (
    <div className="card mt-4 space-y-3 border-brand-300">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="font-medium">{entry.userName}</div>
          <div className="text-sm">
            {entry.kind === 'overtime_off' && 'Überstundenabbau · '}
            {fmtSpan(entry)} · {fmtNum(entry.days)} {entry.days === 1 ? 'Tag' : 'Tage'} <StatusBadge status={entry.status} />
          </div>
        </div>
        <button className="text-sm text-slate-500 hover:text-slate-800" onClick={onClose} aria-label="Schließen">
          ✕
        </button>
      </div>
      {canDecide && <OverlapHints requestId={entry.id} />}
      <div className="flex flex-wrap items-center gap-2">
        {canDecide && (
          <>
            <input className="input min-w-40 flex-1" placeholder="Notiz (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
            <button className="btn-primary" disabled={busy} onClick={() => decide.mutate({ id: entry.id, decision: 'genehmigt', note }, { onSuccess: onClose })}>
              Genehmigen
            </button>
            <button className="btn-danger" disabled={busy} onClick={() => decide.mutate({ id: entry.id, decision: 'abgelehnt', note }, { onSuccess: onClose })}>
              Ablehnen
            </button>
          </>
        )}
        {canCancel && (
          <button
            className="btn-danger"
            disabled={busy}
            onClick={() => confirm(`${entry.kind === 'overtime_off' ? 'Überstundenabbau' : 'Urlaub'} von ${entry.userName} stornieren?`) && cancel.mutate(entry.id, { onSuccess: onClose })}
          >
            Stornieren
          </button>
        )}
        {!canCancel && !canDecide && <span className="text-sm text-slate-500">Keine Aktionen möglich.</span>}
      </div>
      <ErrorText error={cancel.error ?? decide.error} />
    </div>
  );
}

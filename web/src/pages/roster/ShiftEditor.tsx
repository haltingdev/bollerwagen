import { Plus, Trash2, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { CardHeader, ErrorText } from '../../components/ui';
import { GroupSelect, useGroups } from '../../lib/groups';
import { fmtHours, hasOverlap, shiftMinutes, type ShiftInput } from './queries';

/** Edits all shifts of a person on a day (week) or weekday (template). */
export function ShiftEditor({
  title,
  description,
  initial,
  withNotes,
  presets,
  saving,
  error,
  onSave,
  onClose,
}: {
  title: ReactNode;
  description?: ReactNode;
  initial: ShiftInput[];
  withNotes?: boolean;
  /** quick choices, e.g. the shifts of the template */
  presets?: { label: string; shifts: ShiftInput[] }[];
  saving?: boolean;
  error?: unknown;
  onSave: (shifts: ShiftInput[]) => void;
  onClose: () => void;
}) {
  const [rows, setRows] = useState<ShiftInput[]>(initial.map((s) => ({ start: s.start, end: s.end, note: s.note ?? '', groupId: s.groupId ?? null })));
  const hasGroups = !!useGroups().data?.length;
  const invalid = rows.find((r) => !r.start || !r.end || r.end <= r.start);
  const overlap = !invalid && hasOverlap(rows);
  const total = rows.reduce((sum, r) => sum + (r.start && r.end && r.end > r.start ? shiftMinutes(r) : 0), 0);
  const update = (i: number, patch: Partial<ShiftInput>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <form
      className="card mt-4 border-brand-200"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(rows.map((r) => ({ start: r.start, end: r.end, groupId: r.groupId ?? null, ...(withNotes && r.note ? { note: r.note } : {}) })));
      }}
    >
      <CardHeader title={title} description={description}>
        <button type="button" className="btn-ghost size-8 px-0" onClick={onClose} aria-label="Schließen">
          <X className="size-4" />
        </button>
      </CardHeader>

      <div className="space-y-2">
        {rows.length === 0 && <p className="rounded-xl bg-slate-50 px-3 py-3 text-sm text-slate-500">Kein Dienst – frei.</p>}
        {rows.map((r, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2">
            <div>
              <label className="label" htmlFor={`se-start-${i}`}>Von</label>
              <input id={`se-start-${i}`} className="input w-28" type="time" step={300} required value={r.start} onChange={(e) => update(i, { start: e.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor={`se-end-${i}`}>Bis</label>
              <input id={`se-end-${i}`} className="input w-28" type="time" step={300} required value={r.end} onChange={(e) => update(i, { end: e.target.value })} />
            </div>
            {hasGroups && (
              <div>
                <label className="label" htmlFor={`se-group-${i}`}>Gruppe</label>
                <GroupSelect id={`se-group-${i}`} className="input w-40" value={r.groupId ?? null} emptyLabel="Stammgruppe" onChange={(groupId) => update(i, { groupId })} />
              </div>
            )}
            {withNotes && (
              <div className="min-w-40 flex-1">
                <label className="label" htmlFor={`se-note-${i}`}>Notiz</label>
                <input id={`se-note-${i}`} className="input" placeholder="z. B. Vertretung, Entwicklungsgespräch" value={r.note ?? ''} onChange={(e) => update(i, { note: e.target.value })} />
              </div>
            )}
            <button type="button" className="btn-ghost size-9 px-0 text-slate-500 hover:text-danger" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Dienst entfernen">
              <Trash2 className="size-4" />
            </button>
          </div>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn-secondary"
          disabled={rows.length >= 4}
          onClick={() => setRows([...rows, rows.length ? { start: rows[rows.length - 1]!.end, end: '' } : { start: '07:30', end: '14:00' }])}
        >
          <Plus className="size-4" />
          Dienst
        </button>
        {presets?.map((p) => (
          <button key={p.label} type="button" className="btn-ghost" onClick={() => setRows(p.shifts.map((s) => ({ ...s, note: '', groupId: s.groupId ?? null })))}>
            {p.label}
          </button>
        ))}
        {rows.length > 0 && (
          <button type="button" className="btn-ghost" onClick={() => setRows([])}>
            Frei
          </button>
        )}
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
        <button className="btn-primary" disabled={saving || !!invalid || overlap}>
          Speichern
        </button>
        <button type="button" className="btn-secondary" onClick={onClose}>
          Abbrechen
        </button>
        <span className="text-sm text-slate-500">
          {invalid ? 'Ende muss nach dem Beginn liegen.' : overlap ? 'Dienste überschneiden sich.' : `${fmtHours(total)} Std.`}
        </span>
      </div>
      <ErrorText error={error} />
    </form>
  );
}

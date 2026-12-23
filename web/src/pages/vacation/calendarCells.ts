import type { CSSProperties } from 'react';
import type { CalendarEntry } from '../../api';
import { fmtSpan, isoWeekday, weekdaysOn, type Schedule } from '../../lib/dates';

/** Row in the team calendar (month and year) */
export interface Row {
  userId: number;
  name: string;
  entries: CalendarEntry[];
  /** working days, if known (board: all; staff: only their own) */
  schedules?: Schedule[];
}

export const PENDING_BG =
  'bg-amber-300 bg-[repeating-linear-gradient(45deg,transparent,transparent_3px,rgba(255,255,255,.5)_3px,rgba(255,255,255,.5)_6px)]';
export const NON_WORKING_BG =
  'bg-slate-50 bg-[repeating-linear-gradient(135deg,transparent,transparent_3px,rgba(120,113,108,.15)_3px,rgba(120,113,108,.15)_5px)]';

const ENTRY_LABEL: Record<string, string> = { overtime_off: 'Überstundenabbau ', sick: 'krank ', child_sick: 'Kind krank ', absent: 'abwesend ' };

export const isAway = (e: CalendarEntry) => e.kind === 'sick' || e.kind === 'child_sick' || e.kind === 'absent';

/**
 * Look of a day in a row: entry (vacation, requested, sick …), otherwise the kind of day (closure, public holiday,
 * weekend, not a working day). `off` = weekend, public holiday or closure.
 */
export function cellLook(d: string, row: Row, baseClass: string, off: boolean) {
  const entry = row.entries.find((x) => x.startDate <= d && x.endDate >= d);
  const nonWorking = !off && !!row.schedules && !weekdaysOn(row.schedules, d).includes(isoWeekday(d));
  let cls = nonWorking ? NON_WORKING_BG : baseClass;
  let style: CSSProperties | undefined;
  const away = !!entry && isAway(entry);
  /** counts as away on this day (on a working day) */
  const counts = !!entry && !off && !nonWorking;
  if (entry && counts && away) cls = entry.kind === 'absent' ? 'bg-slate-300' : 'bg-rose-300';
  else if (entry && counts) {
    const color = entry.status === 'genehmigt' ? '#34d399' : '#fcd34d';
    // half days: from noon → right half, until noon → left half
    const fromNoon = d === entry.startDate && entry.startHalf;
    const untilNoon = d === entry.endDate && entry.endHalf && entry.startDate !== entry.endDate;
    if (fromNoon || untilNoon) style = { background: `linear-gradient(to ${fromNoon ? 'left' : 'right'}, ${color} 50%, transparent 50%)` };
    else cls = entry.status === 'genehmigt' ? 'bg-emerald-400' : PENDING_BG;
  }
  const title = entry
    ? `${row.name}: ${ENTRY_LABEL[entry.kind] ?? ''}${fmtSpan(entry)}${away ? '' : ` (${entry.status})`}`
    : nonWorking
      ? `${row.name}: kein Arbeitstag`
      : undefined;
  return { entry, cls, style, title, counts };
}

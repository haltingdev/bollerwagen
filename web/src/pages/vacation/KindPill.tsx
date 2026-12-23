import type { LeaveRequest } from '../../api';
import { Pill } from '../../components/ui';
import { fmtHours } from '@bollerwagen/shared/time';

/** Marks requests for time off in lieu of overtime (vacation stays unmarked) */
export function KindPill({ r }: { r: Pick<LeaveRequest, 'kind'> }) {
  if (r.kind === 'overtime_off') return <Pill className="tone-info ml-2">Überstundenabbau</Pill>;
  if (r.kind === 'sick') return <Pill className="tone-danger ml-2">krank</Pill>;
  if (r.kind === 'child_sick') return <Pill className="tone-danger ml-2">Kind krank</Pill>;
  return null;
}

/** Hours that time off in lieu takes from the overtime account */
export function OffHours({ r }: { r: Pick<LeaveRequest, 'kind' | 'minutes'> }) {
  return r.kind === 'overtime_off' && r.minutes != null ? <span className="text-slate-500"> ({fmtHours(r.minutes)} h)</span> : null;
}

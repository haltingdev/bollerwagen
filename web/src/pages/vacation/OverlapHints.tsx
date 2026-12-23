import { useQuery } from '@tanstack/react-query';
import { CalendarClock, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { api, call } from '../../api';
import { fmtSpan } from '../../lib/dates';

type Overlap = { id: number; userName: string; startDate: string; endDate: string; startHalf: boolean; endHalf: boolean; kind: string };

/**
 * Before deciding an open request: overlaps with others in the team, split into approved vacation and other
 * open requests.
 */
export function OverlapHints({ requestId }: { requestId: number }) {
  const q = useQuery({
    queryKey: ['vacation', 'overlaps', requestId],
    queryFn: () => call(api.vacation.requests[':id'].overlaps.$get({ param: { id: String(requestId) } })),
  });
  if (!q.data) return null;
  const { approved, pending } = q.data;
  if (!approved.length && !pending.length) return null;
  return (
    <div className="space-y-2">
      {approved.length > 0 && (
        <Hint className="notice-warning" icon={<TriangleAlert className="size-4" />} title="Überschneidet sich mit genehmigtem Urlaub" items={approved} />
      )}
      {pending.length > 0 && (
        <Hint className="rounded-lg tone-info" icon={<CalendarClock className="size-4" />} title="Überschneidet sich mit anderen offenen Anträgen" items={pending} />
      )}
    </div>
  );
}

function Hint({ className, icon, title, items }: { className: string; icon: ReactNode; title: string; items: Overlap[] }) {
  return (
    <div className={`${className} flex gap-2 px-3 py-2 text-sm`}>
      <span className="mt-0.5 shrink-0">{icon}</span>
      <div className="min-w-0">
        <div className="font-medium">{title}</div>
        <ul>
          {items.map((o) => (
            <li key={o.id}>
              {o.userName} · {fmtSpan(o)}
              {o.kind === 'overtime_off' && ' (Überstundenabbau)'}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, call, type LeaveRequest } from '../../api';
import { Lock } from 'lucide-react';
import { CardHeader, Empty, ErrorText, Loading, PageHeader, RequirePermission, StatusBadge, YearSelect } from '../../components/ui';
import { currentYear, fmtDays, fmtNum, fmtRange, fmtSpan, todayIso } from '../../lib/dates';
import { BalanceCard } from './BalanceCard';
import { RequestForm } from './RequestForm';
import { KindPill, OffHours } from './KindPill';
import { useBalance, useClosures, useInvalidateVacation } from './queries';

export function MyVacationPage() {
  return (
    <RequirePermission perm={'vacation.request'}>
      <MyVacation />
    </RequirePermission>
  );
}

function MyVacation() {
  const [year, setYear] = useState(currentYear());
  const balance = useBalance(year);
  const closures = useClosures(year);
  const requests = useQuery({
    queryKey: ['vacation', 'requests', 'mine', year],
    queryFn: () => call(api.vacation.requests.$get({ query: { year: String(year) } })),
  });

  return (
    <>
      <PageHeader title="Urlaub" description="Dein Urlaubskonto, deine Anträge und die Schließzeiten der Kita.">
        <YearSelect value={year} onChange={setYear} />
      </PageHeader>
      <div className="space-y-6">
        {balance.data ? <BalanceCard balance={balance.data} /> : <Loading />}

        <RequestForm mode="self" />

        <section className="card">
          <CardHeader title={`Meine Anträge ${year}`} />
          {requests.isPending ? <Loading /> : requests.data?.length ? <RequestTable rows={requests.data} /> : <Empty>Noch keine Anträge in {year}.</Empty>}
          <ErrorText error={requests.error} />
        </section>

        <section className="card">
          <CardHeader title={`Schließzeiten ${year}`} description="Diese Tage gehen ohne Antrag vom Urlaubskonto ab." />
          {closures.data?.length ? (
            <ul className="space-y-2 text-sm">
              {closures.data.map((c) => (
                <li key={c.id} className="flex items-center gap-3 rounded-xl bg-slate-50 px-3 py-2.5">
                  <span className="icon-chip size-8 tone-neutral">
                    <Lock className="size-4" />
                  </span>
                  <span>
                    <span className="block font-medium text-slate-800">{c.name}</span>
                    <span className="text-slate-500">
                      {fmtRange(c.startDate, c.endDate)} · {fmtDays(c.days)}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>Keine Schließzeiten eingetragen.</Empty>
          )}
        </section>
      </div>
    </>
  );
}

function RequestTable({ rows }: { rows: LeaveRequest[] }) {
  const invalidate = useInvalidateVacation();
  const cancel = useMutation({
    mutationFn: (id: number) => call(api.vacation.requests[':id'].cancel.$post({ param: { id: String(id) } })),
    onSuccess: invalidate,
  });
  const today = todayIso();
  const canCancel = (r: LeaveRequest) => r.status === 'beantragt' || (r.status === 'genehmigt' && r.startDate > today);

  return (
    <div className="overflow-x-auto">
      <table className="table">
        <thead>
          <tr>
            <th>Zeitraum</th>
            <th>Tage</th>
            <th>Status</th>
            <th>Notizen</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="whitespace-nowrap">
                {fmtSpan(r)}
                <KindPill r={r} />
              </td>
              <td className="whitespace-nowrap">
                {fmtNum(r.days)}
                <OffHours r={r} />
              </td>
              <td><StatusBadge status={r.status} /></td>
              <td className="text-slate-600">
                {r.comment}
                {r.decisionNote && <span className="block text-xs text-slate-500">Rückmeldung: {r.decisionNote}</span>}
                {r.createdBy && <span className="block text-xs text-slate-500">für dich eingetragen</span>}
              </td>
              <td className="text-right">
                {canCancel(r) && (
                  <button
                    className="link-danger"
                    disabled={cancel.isPending}
                    onClick={() => confirm('Antrag wirklich stornieren?') && cancel.mutate(r.id)}
                  >
                    Stornieren
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ErrorText error={cancel.error} />
    </div>
  );
}

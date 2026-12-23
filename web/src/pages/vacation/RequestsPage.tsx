import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, call, type LeaveRequest } from '../../api';
import { Avatar, CardHeader, Empty, ErrorText, Loading, PageHeader, Pill, RequirePermission, StatusBadge, YearSelect } from '../../components/ui';
import { currentYear, fmtDate, fmtDays, fmtNum, fmtSpan } from '../../lib/dates';
import { useUser } from '../../lib/auth';
import { RequestForm } from './RequestForm';
import { OverlapHints } from './OverlapHints';
import { KindPill, OffHours } from './KindPill';
import { useOvertime } from './time';
import { fmtSignedHours } from '@bollerwagen/shared/time';
import { useBalance, useCancelRequest, useInvalidateVacation } from './queries';

export function RequestsPage() {
  return (
    <RequirePermission perm={'vacation.decide'}>
      <Requests />
    </RequirePermission>
  );
}

function Requests() {
  const [year, setYear] = useState(currentYear());
  const open = useQuery({
    queryKey: ['vacation', 'requests', 'open'],
    queryFn: () => call(api.vacation.requests.$get({ query: { status: 'beantragt' } })),
  });
  const all = useQuery({
    queryKey: ['vacation', 'requests', 'all', year],
    queryFn: () => call(api.vacation.requests.$get({ query: { year: String(year) } })),
  });

  return (
    <>
      <PageHeader
        title="Urlaubsanträge"
        description="Anträge entscheiden oder Urlaub für Mitarbeiter eintragen. Schneller geht es oft im Teamkalender (Kalender → Teamkalender)."
      />
      <section className="mb-8">
        <h2 className="eyebrow mb-3 flex items-center gap-2">
          Offen <Pill className="tone-accent">{open.data?.length ?? 0}</Pill>
        </h2>
        {open.isPending ? (
          <Loading />
        ) : open.data?.length ? (
          <div className="grid gap-4 xl:grid-cols-2">
            {open.data.map((r) => (
              <OpenRequest key={r.id} r={r} />
            ))}
          </div>
        ) : (
          <div className="card"><Empty>Keine offenen Anträge.</Empty></div>
        )}
        <ErrorText error={open.error} />
      </section>

      <section className="card">
        <CardHeader title="Alle Anträge">
          <YearSelect value={year} onChange={setYear} />
        </CardHeader>
        {all.isPending ? <Loading /> : all.data?.length ? <AllTable rows={all.data} /> : <Empty>Keine Anträge in {year}.</Empty>}
      </section>

      <div className="mt-8">
        <RequestForm mode="onBehalf" />
      </div>
    </>
  );
}

function OpenRequest({ r }: { r: LeaveRequest }) {
  const me = useUser();
  const invalidate = useInvalidateVacation();
  const [note, setNote] = useState('');
  const year = Number(r.startDate.slice(0, 4));
  const balance = useBalance(year, r.userId);
  const decide = useMutation({
    mutationFn: (decision: 'genehmigt' | 'abgelehnt') =>
      call(api.vacation.requests[':id'].decide.$post({ param: { id: String(r.id) }, json: { decision, note: note || undefined } })),
    onSuccess: invalidate,
  });
  const own = r.userId === me.id;

  return (
    <div className="card space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <Avatar name={r.userName} />
          <div className="min-w-0">
            <div className="font-semibold text-slate-900">{r.userName}</div>
            <div className="text-sm text-slate-700">
              {fmtSpan(r)} · <strong>{fmtNum(r.days)} {r.days === 1 ? 'Tag' : 'Tage'}</strong>
              <OffHours r={r} />
              <KindPill r={r} />
            </div>
            <div className="text-xs text-slate-500">beantragt am {fmtDate(r.createdAt.slice(0, 10))}</div>
          </div>
        </div>
        {r.kind === 'overtime_off' ? (
          <OvertimeBadge userId={r.userId} />
        ) : balance.data && (
          <div
            className={`shrink-0 rounded-xl px-3 py-2 text-right text-xs ${
              balance.data.available < 0 ? 'tone-danger' : 'bg-brand-50 text-brand-700'
            }`}
          >
            verfügbar {year}
            <div className="font-display text-xl leading-tight font-semibold">{fmtNum(balance.data.available)}</div>
            {!balance.data.entitlementSet && <div className="text-warning">kein Anspruch</div>}
          </div>
        )}
      </div>
      {r.comment && <p className="rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-600">„{r.comment}“</p>}
      <OverlapHints requestId={r.id} />
      {own ? (
        <p className="text-sm text-slate-500">Eigener Antrag – den entscheidet jemand anderes.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          <input className="input min-w-40 flex-1" placeholder="Notiz (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          <button className="btn-primary" disabled={decide.isPending} onClick={() => decide.mutate('genehmigt')}>Genehmigen</button>
          <button className="btn-danger" disabled={decide.isPending} onClick={() => decide.mutate('abgelehnt')}>Ablehnen</button>
        </div>
      )}
      <ErrorText error={decide.error} />
    </div>
  );
}

/** The person's overtime account for requests for time off in lieu (instead of the vacation account) */
function OvertimeBadge({ userId }: { userId: number }) {
  const o = useOvertime(userId);
  if (!o.data) return null;
  return (
    <div className={`shrink-0 rounded-xl px-3 py-2 text-right text-xs ${o.data.available < 0 ? 'tone-danger' : 'bg-brand-50 text-brand-700'}`}>
      Überstunden nach Abbau
      <div className="font-display text-xl leading-tight font-semibold">{fmtSignedHours(o.data.available)} h</div>
    </div>
  );
}

function AllTable({ rows }: { rows: LeaveRequest[] }) {
  const cancel = useCancelRequest();
  return (
    <div className="overflow-x-auto">
      <table className="table">
        <thead>
          <tr>
            <th>Mitarbeiter</th>
            <th>Zeitraum</th>
            <th>Status</th>
            <th>Notizen</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>
                <span className="font-medium whitespace-nowrap text-slate-800">{r.userName}</span>
              </td>
              <td className="whitespace-nowrap">
                {fmtSpan(r)}
                <KindPill r={r} />
                <span className="block text-xs text-slate-500">
                  {fmtDays(r.days)}
                  <OffHours r={r} />
                </span>
              </td>
              <td><StatusBadge status={r.status} /></td>
              <td className="text-slate-600">
                {r.comment}
                {r.decisionNote && <span className="block text-xs text-slate-500">Rückmeldung: {r.decisionNote}</span>}
                {r.createdBy && <span className="block text-xs text-slate-500">für die Person eingetragen</span>}
              </td>
              <td className="text-right">
                {(r.status === 'beantragt' || r.status === 'genehmigt') && (
                  <button className="link-danger" disabled={cancel.isPending} onClick={() => confirm(`Antrag von ${r.userName} stornieren?`) && cancel.mutate(r.id)}>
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

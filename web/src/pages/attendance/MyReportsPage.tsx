import { Link } from '@tanstack/react-router';
import { Megaphone } from 'lucide-react';
import { useState } from 'react';
import type { MyChild } from '../../api';
import { CardHeader, Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { GROUP_COLOR, GroupBadge } from '../../lib/groups';
import { useAttendanceActions, useAttendanceLive, useMyChildren } from './queries';
import { LateNotice, ReportChip, ReportForm } from './reports';

export function MyReportsPage() {
  return (
    <RequirePermission perm="attendance.report">
      <MyReports />
    </RequirePermission>
  );
}

function MyReports() {
  const kids = useMyChildren();
  useAttendanceLive();
  return (
    <>
      <PageHeader
        title="Meldungen"
        description="Melde Abwesenheit (z. B. Krankheit oder Urlaub), späteres Kommen oder eine andere Abholung. Das Team sieht es sofort in der Anwesenheitsliste."
      />
      {kids.isPending ? (
        <Loading />
      ) : kids.data?.length ? (
        <div className="space-y-6">
          {kids.data.map((k) => (
            <ChildCard key={k.id} k={k} />
          ))}
        </div>
      ) : (
        <div className="card">
          <Empty>Dir sind noch keine Kinder zugeordnet. Bitte wende dich an die Kita.</Empty>
        </div>
      )}
      <ErrorText error={kids.error} />
    </>
  );
}

function ChildCard({ k }: { k: MyChild }) {
  const { report, update, cancel } = useAttendanceActions();
  const [reporting, setReporting] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  /** Report for today arrived after the list was started */
  const [late, setLate] = useState<string | null>(null);
  const saved = (r: { listStartedAt: string | null }) => setLate(r.listStartedAt);
  const color = k.group ? GROUP_COLOR[k.group.color] : GROUP_COLOR.slate;
  return (
    <section className="card overflow-hidden p-0">
      <div className={`flex flex-wrap items-center gap-3 px-5 py-4 ${color.soft}`}>
        <span className={`inline-flex size-11 items-center justify-center rounded-full text-base font-semibold ${color.badge}`}>{k.firstName[0]}</span>
        <div className="flex-1">
          <h2 className="text-lg font-semibold">
            {k.firstName} {k.lastName}
          </h2>
          <GroupBadge group={k.group} />
        </div>
        {!reporting && (
          <button className="btn-primary" onClick={() => (setEditing(null), setLate(null), setReporting(true))}>
            <Megaphone className="size-4" />
            Melden
          </button>
        )}
      </div>

      <div className="space-y-5 px-5 py-4">
        {reporting && (
          <ReportForm
            childId={k.id}
            listStartedAt={k.listStartedAt}
            saving={report.isPending}
            error={report.error}
            onSubmit={(r) => report.mutate(r, { onSuccess: (res) => (setReporting(false), saved(res)) })}
            onCancel={() => setReporting(false)}
          />
        )}
        {late && <LateNotice since={late} />}

        <div>
          <h3 className="eyebrow mb-2">Aktuelle Meldungen</h3>
          {k.reports.length ? (
            <ul className="space-y-2">
              {k.reports.map((r) =>
                editing === r.id ? (
                  <li key={r.id} className="rounded-xl border border-slate-200 p-4">
                    <ReportForm
                      childId={k.id}
                      initial={r}
                      listStartedAt={k.listStartedAt}
                      saving={update.isPending}
                      error={update.error}
                      onSubmit={(input) => update.mutate({ id: r.id, input }, { onSuccess: (res) => (setEditing(null), saved(res)) })}
                      onCancel={() => (setEditing(null), update.reset())}
                    />
                  </li>
                ) : (
                  <li key={r.id} className="flex flex-wrap items-center gap-2">
                    <ReportChip r={r} withDates />
                    <span className="text-xs text-slate-500">{r.acknowledgedAt ? 'vom Team gesehen' : 'noch nicht gesehen'}</span>
                    <span className="ml-auto flex gap-2">
                      <button className="inline-flex h-8 items-center rounded px-1.5 text-xs font-medium text-brand-700 hover:underline" onClick={() => (setReporting(false), setLate(null), setEditing(r.id))}>
                        Bearbeiten
                      </button>
                      <button className="link-danger h-8 px-1.5 text-xs" disabled={cancel.isPending} onClick={() => confirm('Meldung zurückziehen?') && cancel.mutate(r.id)}>
                        Zurückziehen
                      </button>
                    </span>
                  </li>
                ),
              )}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">Keine Meldungen.</p>
          )}
          <ErrorText error={cancel.error} />
        </div>

        <p className="text-xs text-slate-500">
          Wer {k.firstName} dauerhaft abholen darf und Notfallkontakte pflegst du unter{' '}
          <Link to="/meine-kinder" className="font-medium text-brand-700 underline">Meine Kinder</Link>.
        </p>
      </div>
    </section>
  );
}

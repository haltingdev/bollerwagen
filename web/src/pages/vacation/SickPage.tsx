import { useState } from 'react';
import { Avatar, CardHeader, Empty, ErrorText, Loading, PageHeader, Pill, RequirePermission, StatTile, YearSelect } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { currentYear, fmtNum, fmtRange, todayIso } from '../../lib/dates';
import { useStaff } from './queries';
import { SICK_LABEL, SickQuickCard, useSick, useSickActions, useSickOverview, type SickEntry } from './sick';

/** Own sick reports: report, extend, history of the year */
export function SickPage() {
  return (
    <RequirePermission perm="vacation.request">
      <Sick />
    </RequirePermission>
  );
}

function Sick() {
  const [year, setYear] = useState(currentYear());
  const sick = useSick(undefined, year);
  return (
    <>
      <PageHeader title="Krankmeldung" description="Krank melden, verlängern und wieder gesund melden. Leitung und Vorstand werden benachrichtigt; Kolleg:innen sehen nur, dass du nicht da bist.">
        <YearSelect value={year} onChange={setYear} />
      </PageHeader>
      <div className="space-y-6">
        <section className="card">
          <CardHeader title="Melden" />
          <SickQuickCard wide />
        </section>
        {sick.data && (
          <div className="grid gap-4 sm:grid-cols-2">
            <StatTile label={`Krankheitstage ${year}`} value={fmtNum(sick.data.sickDays)} hint="Arbeitstage" />
            <StatTile label={`Kinderkrankentage ${year}`} value={fmtNum(sick.data.childSickDays)} hint="Arbeitstage" />
          </div>
        )}
        <section className="card">
          <CardHeader title={`Meine Krankmeldungen ${year}`} />
          {sick.isPending ? <Loading /> : sick.data?.entries.length ? <SickTable rows={sick.data.entries} /> : <Empty>Keine Krankmeldungen in {year}.</Empty>}
          <ErrorText error={sick.error} />
        </section>
      </div>
    </>
  );
}

function SickTable({ rows, showName, canMark }: { rows: SickEntry[]; showName?: boolean; canMark?: (e: SickEntry) => boolean }) {
  const { update, withdraw, error, busy } = useSickActions();
  return (
    <div className="overflow-x-auto">
      <table className="table">
        <thead>
          <tr>
            {showName && <th>Mitarbeiter</th>}
            <th>Zeitraum</th>
            <th>Art</th>
            <th className="text-right">Arbeitstage</th>
            <th>AU</th>
            {canMark && <th />}
          </tr>
        </thead>
        <tbody>
          {rows.map((e) => (
            <tr key={e.id}>
              {showName && <td className="font-medium text-slate-800">{e.userName}</td>}
              <td className="whitespace-nowrap">{fmtRange(e.startDate, e.endDate)}</td>
              <td>{SICK_LABEL[e.kind]}</td>
              <td className="text-right tabular-nums">{fmtNum(e.workdays)}</td>
              <td>
                {canMark?.(e) ? (
                  <label className="flex items-center gap-1.5 text-sm">
                    <input type="checkbox" className="accent-brand-700" checked={e.sickNote} disabled={busy} onChange={(ev) => update.mutate({ id: e.id, sickNote: ev.target.checked })} />
                    liegt vor
                  </label>
                ) : e.sickNote ? (
                  <Pill className="tone-success">liegt vor</Pill>
                ) : e.needsSickNote ? (
                  <Pill className="tone-warning">fehlt</Pill>
                ) : (
                  <span className="text-slate-400">–</span>
                )}
              </td>
              {canMark && (
                <td className="text-right">
                  {canMark(e) && (
                    <button className="link-danger" disabled={busy} onClick={() => confirm(`Krankmeldung von ${e.userName} löschen?`) && withdraw.mutate(e.id)}>
                      Löschen
                    </button>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      <ErrorText error={error} />
    </div>
  );
}

/** Sick reports of the team (lead/board) */
export function SickTeamPage() {
  return (
    <RequirePermission perm={['vacation.viewAll', 'roster.edit']}>
      <SickTeam />
    </RequirePermission>
  );
}

function SickTeam() {
  const me = useUser();
  const ov = useSickOverview(can(me, 'vacation.viewAll', 'roster.edit'));
  const canMark = (e: SickEntry) => e.userId !== me.id;
  const now = todayIso();

  return (
    <>
      <PageHeader
        title="Krankmeldungen"
        description="Wer krank ist, wo die AU noch fehlt und wie viele Krankheitstage es gab. Als Gesundheitsdaten nur für Leitung und Vorstand sichtbar."
      />
      {ov.isPending ? (
        <Loading />
      ) : ov.data ? (
        <div className="space-y-6">
          <section className="card">
            <CardHeader title="Heute und demnächst" />
            {ov.data.today.length + ov.data.upcoming.length ? (
              <SickTable rows={[...ov.data.today, ...ov.data.upcoming]} showName canMark={canMark} />
            ) : (
              <Empty>Heute ist niemand krank gemeldet.</Empty>
            )}
          </section>
          <section className="card">
            <CardHeader title="AU fehlt" description="Letzte 90 Tage. Nötig bei „krank“ ab dem 4. Kalendertag, bei „Kind krank“ ab dem 1. Tag. Krank im Urlaub mit AU: Die Tage werden als Urlaub gutgeschrieben." />
            {ov.data.missingSickNote.length ? <SickTable rows={ov.data.missingSickNote} showName canMark={canMark} /> : <Empty>Alles vollständig.</Empty>}
          </section>
          <ReportForOther />
          <section className="card">
            <CardHeader title={`Krankheitstage ${now.slice(0, 4)}`} description="Arbeitstage je Person" />
            <div className="overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th>Mitarbeiter</th>
                    <th className="text-right">krank</th>
                    <th className="text-right">Kind krank</th>
                    <th className="text-right">Meldungen</th>
                  </tr>
                </thead>
                <tbody>
                  {ov.data.perPerson.map((p) => (
                    <tr key={p.userId}>
                      <td>
                        <span className="flex items-center gap-2.5">
                          <Avatar name={p.userName} size="sm" />
                          {p.userName}
                        </span>
                      </td>
                      <td className="text-right tabular-nums">{fmtNum(p.sickDays)}</td>
                      <td className="text-right tabular-nums">{fmtNum(p.childSickDays)}</td>
                      <td className="text-right tabular-nums text-slate-500">{p.reports}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      ) : null}
      <ErrorText error={ov.error} />
    </>
  );
}

function ReportForOther() {
  const me = useUser();
  const staff = useStaff();
  const { report, error, busy } = useSickActions();
  const now = todayIso();
  const [userId, setUserId] = useState<number | undefined>();
  const [kind, setKind] = useState<'sick' | 'child_sick'>('sick');
  const [from, setFrom] = useState(now);
  const [until, setUntil] = useState(now);
  return (
    <form
      className="card flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (userId) report.mutate({ userId, kind, startDate: from, endDate: until }, { onSuccess: () => setUserId(undefined) });
      }}
    >
      <CardHeader title="Für jemanden krank melden" description="Z. B. nach einem Anruf. Die Person wird benachrichtigt." />
      <div className="basis-full" />
      <div>
        <label className="label" htmlFor="so-user">Mitarbeiter</label>
        <select id="so-user" className="input w-auto" required value={userId ?? ''} onChange={(e) => setUserId(e.target.value ? Number(e.target.value) : undefined)}>
          <option value="">– auswählen –</option>
          {staff.data?.filter((s) => s.id !== me.id).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </div>
      <div>
        <label className="label" htmlFor="so-kind">Grund</label>
        <select id="so-kind" className="input w-auto" value={kind} onChange={(e) => setKind(e.target.value as 'sick' | 'child_sick')}>
          <option value="sick">krank</option>
          <option value="child_sick">Kind krank</option>
        </select>
      </div>
      <div>
        <label className="label" htmlFor="so-from">Von</label>
        <input id="so-from" className="input w-40" type="date" required value={from} onChange={(e) => { setFrom(e.target.value); if (until < e.target.value) setUntil(e.target.value); }} />
      </div>
      <div>
        <label className="label" htmlFor="so-until">Bis</label>
        <input id="so-until" className="input w-40" type="date" required min={from} value={until} onChange={(e) => setUntil(e.target.value)} />
      </div>
      <button className="btn-primary" disabled={busy || !userId}>Eintragen</button>
      <div className="basis-full"><ErrorText error={error} /></div>
    </form>
  );
}

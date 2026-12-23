import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, call } from '../../api';
import { Avatar, CardHeader, Empty, ErrorText, Loading, PageHeader, Pill, RequirePermission } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { useKitaSettings } from '../../lib/kita';
import { fmtHours, fmtSignedHours } from '@bollerwagen/shared/time';
import { OvertimeBookings, OvertimeSummary, useOvertime, WorkWeek } from './time';

/** Overtime accounts of the team; details, log and corrections per person */
export function OvertimePage() {
  return (
    <RequirePermission perm="vacation.viewAll">
      <Overtime />
    </RequirePermission>
  );
}

function Overtime() {
  const me = useUser();
  const settings = useKitaSettings();
  const staff = useQuery({ queryKey: ['vacation', 'overtime', 'staff'], queryFn: () => call(api.vacation.overtime.staff.$get()) });
  const [selected, setSelected] = useState<number | null>(null);
  const mode = settings.data?.timeTrackingMode;

  return (
    <>
      <PageHeader
        title="Überstunden"
        description="Überstundenkonten des Teams. Überstundenabbau geht vom Konto ab, nicht vom Jahresurlaub. Korrekturen am eigenen Konto trägt jemand anderes ein."
      />
      <section className="card mb-6">
        <CardHeader title="Team" />
        {staff.isPending ? (
          <Loading />
        ) : staff.data?.length ? (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th>Mitarbeiter</th>
                  <th className="text-right">Überstunden</th>
                  <th className="text-right">Abbau beantragt</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {staff.data.map((s) => (
                  <tr key={s.userId} className={selected === s.userId ? 'bg-brand-50/60' : undefined}>
                    <td>
                      <button className="flex items-center gap-2.5 text-left font-medium text-slate-800 hover:text-brand-700" onClick={() => setSelected(s.userId)}>
                        <Avatar name={s.userName} size="sm" />
                        {s.userName}
                      </button>
                    </td>
                    <td className={`text-right tabular-nums ${s.balance < 0 ? 'text-danger-strong' : ''}`}>{fmtSignedHours(s.balance)} h</td>
                    <td className="text-right tabular-nums text-slate-500">{s.pendingOffMinutes ? `${fmtHours(s.pendingOffMinutes)} h` : ''}</td>
                    <td className="text-right">{!s.weeklyHoursSet && <Pill className="tone-warning">Wochenstunden fehlen</Pill>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>Keine Mitarbeiter.</Empty>
        )}
        <ErrorText error={staff.error} />
      </section>
      {selected !== null && mode && mode !== 'off' && (
        <Person key={selected} userId={selected} name={staff.data?.find((s) => s.userId === selected)?.userName ?? ''} meId={me.id} manage={can(me, 'vacation.manage')} workTimes={mode === 'work_times'} />
      )}
    </>
  );
}

function Person({ userId, name, meId, manage, workTimes }: { userId: number; name: string; meId: number; manage: boolean; workTimes: boolean }) {
  const overtime = useOvertime(userId);
  const own = userId === meId;
  return (
    <div className="space-y-6">
      <h2 className="eyebrow">{name}</h2>
      {overtime.isPending ? <Loading /> : overtime.data && <OvertimeSummary data={overtime.data} />}
      {workTimes && <WorkWeek userId={own ? undefined : userId} editable={manage && !own} />}
      {overtime.data && <OvertimeBookings data={overtime.data} userId={userId} meId={meId} own={false} correct={manage && !own} />}
      <ErrorText error={overtime.error} />
    </div>
  );
}

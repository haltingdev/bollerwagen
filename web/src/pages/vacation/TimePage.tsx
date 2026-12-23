import { Link } from '@tanstack/react-router';
import { Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { useUser } from '../../lib/auth';
import { useKitaSettings } from '../../lib/kita';
import { OvertimeBookings, OvertimeSummary, useOvertime, WorkWeek } from './time';

/** Own working time and overtime account */
export function TimePage() {
  return (
    <RequirePermission perm="vacation.request">
      <Time />
    </RequirePermission>
  );
}

function Time() {
  const me = useUser();
  const settings = useKitaSettings();
  const overtime = useOvertime();
  const mode = settings.data?.timeTrackingMode;

  if (settings.isPending || overtime.isPending) return <Loading />;
  if (mode === 'off')
    return (
      <>
        <PageHeader title="Arbeitszeit" />
        <div className="card"><Empty>Die Kita führt kein Überstundenkonto.</Empty></div>
      </>
    );

  return (
    <>
      <PageHeader
        title="Arbeitszeit"
        description={
          mode === 'work_times'
            ? `Trage ein, wann du gearbeitet hast. Überstunden ergeben sich aus der Sollzeit.${settings.data?.timeTrackingRequired ? ' Das Protokoll ist Pflicht – fehlende Arbeitstage sind markiert.' : ''}`
            : 'Trage deine Überstunden ein. Überstundenabbau beantragst du wie Urlaub.'
        }
      />
      <div className="space-y-6">
        {overtime.data && <OvertimeSummary data={overtime.data} />}
        {mode === 'work_times' && <WorkWeek editable />}
        {overtime.data && (mode === 'overtime_only' || overtime.data.entries.length > 0) && (
          <OvertimeBookings data={overtime.data} meId={me.id} own={mode === 'overtime_only'} correct={false} />
        )}
        <p className="text-sm text-slate-500">
          Überstundenabbau beantragst du im Reiter{' '}
          <Link to="/urlaub" className="font-medium text-brand-700 hover:underline">Urlaub</Link>: dort oben „Überstundenabbau“ wählen.
        </p>
      </div>
      <ErrorText error={settings.error ?? overtime.error} />
    </>
  );
}

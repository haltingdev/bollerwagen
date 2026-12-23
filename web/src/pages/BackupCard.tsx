/** Settings, backups: state, existing backups, backup by hand (board) */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, DatabaseBackup, Loader2, TriangleAlert } from 'lucide-react';
import { api, call } from '../api';
import { ErrorText, Loading } from '../components/ui';
import { relTime } from '../lib/notifications';
import { fmtDateTime } from '../lib/dates';
import { fmtBytes } from '../lib/files';

const fetchBackup = () => call(api.settings.backup.$get());

const KIND_LABEL: Record<string, string> = { daily: 'täglich', manual: 'von Hand', migration: 'vor Update' };

export function BackupCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['settings', 'backup'], queryFn: fetchBackup });
  const run = useMutation({
    mutationFn: () => call(api.settings.backup.$post()),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['settings', 'backup'] }),
  });
  if (q.isPending) return <Loading />;
  if (!q.data) return <ErrorText error={q.error} />;
  const d = q.data;
  const r = d.retention;
  const lastOk = d.status.lastSuccessAt;
  const stale = !lastOk || Date.now() - new Date(lastOk).getTime() > 48 * 3_600_000;

  if (!d.configured && d.platform)
    return (
      <div className="card flex gap-3">
        <span className="icon-chip tone-success shrink-0"><CircleCheck className="size-[18px]" /></span>
        <div className="text-sm">
          <p className="font-semibold text-slate-900">Gesichert durch den Betreiber</p>
          <p className="mt-1 text-slate-600">
            Datenbank und hochgeladene Dateien sichert der Betreiber der Plattform, auf der diese Kita läuft. Wie oft und wie lange, steht im Vertrag mit ihm. Für eine Wiederherstellung meldet euch dort.
          </p>
        </div>
      </div>
    );

  if (!d.configured)
    return (
      <div className="card flex gap-3">
        <span className="icon-chip tone-warning shrink-0"><TriangleAlert className="size-[18px]" /></span>
        <div className="text-sm">
          <p className="font-semibold text-slate-900">Nicht eingerichtet – es werden keine Sicherungen angelegt</p>
          <p className="mt-1 text-slate-600">
            Für den Betrieb eine eigene Backup-Zone (<code>BACKUP_S3_…</code>) und die öffentlichen Schlüssel des Vereins (<code>BACKUP_AGE_RECIPIENTS</code>) hinterlegen. Anleitung: <code>docs/backup.md</code>.
          </p>
        </div>
      </div>
    );

  return (
    <div className="card">
      <div className="flex flex-wrap items-start gap-3">
        <span className={`icon-chip shrink-0 ${stale ? 'tone-warning' : 'tone-success'}`}>
          {stale ? <CircleAlert className="size-[18px]" /> : <CircleCheck className="size-[18px]" />}
        </span>
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-semibold text-slate-900">{lastOk ? `Letzte Sicherung ${relTime(lastOk)} (${fmtDateTime(lastOk)})` : 'Noch keine Sicherung'}</p>
          <p className="mt-0.5 text-slate-500">
            Täglich ab 2:30 Uhr und vor jedem Update. Verschlüsselt mit {d.recipients === 1 ? 'einem Schlüssel' : `${d.recipients} Schlüsseln`} des Vereins – der Server selbst kann sie nicht lesen. Aufbewahrt: {r.daily} Tage täglich, {r.weekly} Wochen wöchentlich, {r.monthly} Monate monatlich.
          </p>
          {d.status.lastError && (
            <p className="mt-2 text-danger-strong">
              Fehlgeschlagen {d.status.lastErrorAt ? relTime(d.status.lastErrorAt) : ''}: {d.status.lastError}
            </p>
          )}
          {d.listError && <p className="mt-2 text-danger-strong">Backup-Zone nicht erreichbar: {d.listError}</p>}
        </div>
        <button className="btn-secondary" disabled={run.isPending || d.busy} onClick={() => run.mutate()}>
          {run.isPending || d.busy ? <Loader2 className="size-4 animate-spin" /> : <DatabaseBackup className="size-4" />}
          Jetzt sichern
        </button>
      </div>
      <ErrorText error={run.error} />
      {d.backups.length > 0 && (
        <details className="mt-4 border-t border-slate-100 pt-3">
          <summary className="text-sm font-medium text-slate-700">Vorhandene Sicherungen ({d.backups.length})</summary>
          <table className="mt-3 w-full text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 font-medium">Zeitpunkt</th>
                <th className="py-1 font-medium">Art</th>
                <th className="py-1 text-right font-medium">Datenbank</th>
                <th className="py-1 text-right font-medium">Dateien</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {d.backups.map((b) => (
                <tr key={b.id}>
                  <td className="py-1.5 tabular-nums">{fmtDateTime(b.createdAt)}</td>
                  <td className="py-1.5 text-slate-600">{KIND_LABEL[b.kind] ?? b.kind}</td>
                  <td className="py-1.5 text-right tabular-nums text-slate-600">{fmtBytes(b.size)}</td>
                  <td className="py-1.5 text-right tabular-nums text-slate-600">
                    {b.files}
                    {b.missingFiles > 0 && <span className="ml-1 text-warning" title="Diese Dateien waren beim Sichern nicht im Dateispeicher und fehlen in der Sicherung">(+{b.missingFiles} fehlend)</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}

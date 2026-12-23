/**
 * Settings, data export (permission `data.export`, by default the board): all data of the kita as a ZIP with
 * readable tables per area and all files. Works even while the kita is read-only or locked (the layout shows
 * this page instead of the lock notice). The download is a normal link, so that the browser saves straight to
 * disk; even several GB never sit in the memory of the page.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, Download, HeartPulse, Info, TableProperties } from 'lucide-react';
import { api, call } from '../api';
import { ErrorText, Loading, PageHeader, RequirePermission } from '../components/ui';
import { relTime } from '../lib/notifications';
import { fmtDateTime } from '../lib/dates';
import { fmtBytes } from '../lib/files';

const fetchExport = () => call(api.export.$get());


export function ExportPage() {
  return (
    <RequirePermission perm="data.export">
      <PageHeader
        title="Daten exportieren"
        description="Alle Daten eurer Kita in einem ZIP: jede Liste als Tabelle (CSV für Excel und JSON), dazu alle Dokumente, Anhänge, Wiki-Seiten und das Logo – auch aus ausgeschalteten Bereichen. Das geht jederzeit, auch nach Ende des Abos bis zur Löschung."
      />
      <ExportContent />
    </RequirePermission>
  );
}

function ExportContent() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['export'], queryFn: fetchExport });
  if (q.isPending) return <Loading />;
  if (!q.data) return <ErrorText error={q.error} />;
  const d = q.data;
  // The audit entry is written when the download starts; reload shortly after
  const started = () => window.setTimeout(() => void qc.invalidateQueries({ queryKey: ['export'] }), 1500);

  return (
    <div className="space-y-8">
      <div className="grid gap-4 md:grid-cols-2">
        <a href="/api/export/download?files=1" download onClick={started} className="card group flex items-start gap-4 hover:border-brand-300">
          <span className="icon-chip tone-brand shrink-0">
            <Archive className="size-[18px]" />
          </span>
          <span className="min-w-0">
            <span className="block font-semibold text-brand-700 group-hover:underline">Alles herunterladen</span>
            <span className="mt-0.5 block text-sm text-slate-600">
              Daten und {d.files.count === 1 ? 'eine Datei' : `${d.files.count} Dateien`} (etwa {fmtBytes(d.files.bytes)}). Bei vielen Dateien kann das einige Minuten dauern – das Fenster dabei offen lassen.
            </span>
          </span>
          <Download className="ml-auto size-4 shrink-0 text-slate-400" />
        </a>
        <a href="/api/export/download?files=0" download onClick={started} className="card group flex items-start gap-4 hover:border-brand-300">
          <span className="icon-chip tone-neutral shrink-0">
            <TableProperties className="size-[18px]" />
          </span>
          <span className="min-w-0">
            <span className="block font-semibold text-brand-700 group-hover:underline">Nur Daten</span>
            <span className="mt-0.5 block text-sm text-slate-600">Alle Tabellen und Wiki-Seiten ohne Dateien – klein und in Sekunden fertig.</span>
          </span>
          <Download className="ml-auto size-4 shrink-0 text-slate-400" />
        </a>
      </div>

      <div className="tone-warning flex gap-3 rounded-xl px-4 py-3 text-sm">
        <HeartPulse className="mt-0.5 size-4 shrink-0" />
        <p>
          <strong>Enthält Gesundheitsdaten und vertrauliche Unterlagen:</strong> Allergien und Hinweise zu Kindern, Krankmeldungen, Personalunterlagen und Antworten aus Mitarbeitergesprächen – vertrauliche Dokumente entschlüsselt. Bitte den Export so sorgfältig aufbewahren wie die Akten im Büro und löschen, wenn er nicht mehr gebraucht wird. Jeder Export steht im Protokoll.
        </p>
      </div>

      <div className="tone-info flex gap-3 rounded-xl px-4 py-3 text-sm">
        <Info className="mt-0.5 size-4 shrink-0" />
        <p>
          <strong>Kein Backup:</strong> Der Export ist für eure Unterlagen und den Umzug in andere Programme. Er lässt sich nicht wieder einspielen – gesichert wird eure Kita unabhängig davon. Nicht enthalten sind Kennwörter, Anmeldesitzungen, Zugangsschlüssel und andere Geheimnisse; was genau, steht im LIESMICH im ZIP.
        </p>
      </div>

      <section>
        <h2 className="mb-3 text-lg font-semibold text-slate-900">Was drin ist</h2>
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white text-sm">
          {d.areas.map((a) => (
            <li key={a.key} className="flex items-baseline justify-between gap-4 px-4 py-2.5">
              <span className="text-slate-800">
                {a.label}
                {a.off && <span className="ml-2 text-xs text-slate-500">ausgeschaltet – Daten trotzdem dabei</span>}
              </span>
              <span className="shrink-0 tabular-nums text-slate-500">{a.rows.toLocaleString('de-DE')} Einträge</span>
            </li>
          ))}
          <li className="flex items-baseline justify-between gap-4 px-4 py-2.5">
            <span className="text-slate-800">Dateien: Dokumente mit allen Fassungen, Anhänge, Wiki-Bilder, Logo</span>
            <span className="shrink-0 tabular-nums text-slate-500">{fmtBytes(d.files.bytes)}</span>
          </li>
        </ul>
      </section>

      {d.recent.length > 0 && (
        <section>
          <h2 className="mb-3 text-lg font-semibold text-slate-900">Letzte Exporte</h2>
          <ul className="space-y-1 text-sm text-slate-600">
            {d.recent.map((r) => (
              <li key={r.at}>
                {fmtDateTime(r.at)} ({relTime(r.at)}) · {r.by ?? 'unbekannt'} · {r.summary.replace(/^Datenexport heruntergeladen /, '')}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

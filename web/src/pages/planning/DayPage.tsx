import { Link, useSearch } from '@tanstack/react-router';
import { useState } from 'react';
import { Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { fmtDate, todayIso } from '../../lib/dates';
import { GROUP_COLOR } from '../../lib/groups';
import { num, signed, useDay } from './queries';

export function DayPage() {
  return (
    <RequirePermission perm="planning.view">
      <Day />
    </RequirePermission>
  );
}

function Day() {
  const search = useSearch({ strict: false }) as { date?: string };
  const [date, setDate] = useState(typeof search.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(search.date) ? search.date : todayIso());
  const q = useDay(date);
  const d = q.data;
  return (
    <>
      <PageHeader
        title="Tagesschlüssel"
        description="Je Gruppe: Stunden, die den erwarteten Kindern nach dem Schlüssel zustehen, gegen die Dienste im Dienstplan, dazu Kinder je Fachkraft Stunde für Stunde."
      >
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Tag
          <input type="date" className="input w-auto" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        </label>
      </PageHeader>
      {q.isPending ? <Loading /> : d ? (
        d.closed ? (
          <Empty>Am {fmtDate(d.date)} ist die Kita geschlossen ({d.closed.name}).</Empty>
        ) : (
          <>
            {!d.rosterPublished && <div className="notice-warning mb-6 px-3 py-2 text-sm">Für diesen Tag stehen keine Dienste im Dienstplan – es fehlen die geplanten Stunden.</div>}
            {d.groups.some((g) => g.short) && (
              <div className="notice-danger mb-6 px-3 py-2 text-sm">
                Unterbesetzt: {d.groups.filter((g) => g.short).map((g) => g.name).join(', ')}. Ausgefallene Dienste stehen bei der Gruppe; ändern lässt sich der Plan unter{' '}
                <Link to="/dienstplan" className="font-medium underline">Dienstplan</Link>.
              </div>
            )}
            <div className="space-y-5">
              {d.groups.map((g) => (
                <section key={g.groupId ?? 'none'} className={`card ${g.short ? 'ring-1 ring-danger/40' : ''}`} aria-label={g.name}>
                  <div className="mb-3 flex flex-wrap items-baseline justify-between gap-3">
                    <h2 className="flex items-center gap-2 text-base font-semibold">
                      {g.color && <span className={`inline-block size-2.5 rounded-full ${GROUP_COLOR[g.color as keyof typeof GROUP_COLOR]?.dot ?? 'bg-slate-400'}`} />}
                      {g.name}
                    </h2>
                    <p className="text-sm text-slate-600">
                      {g.expected} erwartet · {g.present} da · Schlüssel {num(g.needHours, 1)} Std. · Dienstplan {num(g.rosterHours, 1)} Std. ·{' '}
                      <span className={`font-semibold ${g.diffHours < -0.05 ? 'text-danger' : 'text-success'}`}>{signed(g.diffHours, 1)} Std.</span>
                    </p>
                  </div>
                  {d.rosterPublished && g.slots.length > 0 && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-xs text-slate-500">
                            <th className="py-1 pr-3 text-left font-medium">Uhrzeit</th>
                            {g.slots.map((s) => <th key={s.hour} className="px-1.5 py-1 text-center font-medium">{s.hour}</th>)}
                          </tr>
                        </thead>
                        <tbody className="tabular-nums">
                          <tr>
                            <th scope="row" className="py-1 pr-3 text-left font-normal whitespace-nowrap text-slate-600">Fachkräfte</th>
                            {g.slots.map((s) => <td key={s.hour} className="px-1.5 py-1 text-center">{s.staff ? num(s.staff, s.staff % 1 ? 1 : 0) : '–'}</td>)}
                          </tr>
                          <tr>
                            <th scope="row" className="py-1 pr-3 text-left font-normal whitespace-nowrap text-slate-600">Kinder{g.slots[0]?.fromAttendance ? ' (da)' : ' (erwartet)'}</th>
                            {g.slots.map((s) => <td key={s.hour} className="px-1.5 py-1 text-center">{s.children || '–'}</td>)}
                          </tr>
                          <tr>
                            <th scope="row" className="py-1 pr-3 text-left font-normal whitespace-nowrap text-slate-600">Kinder je Fachkraft</th>
                            {g.slots.map((s) => (
                              <td key={s.hour} className={`px-1.5 py-1 text-center font-medium ${s.children > 0 && !s.staff ? (s.fromAttendance ? 'rounded bg-danger/10 text-danger' : 'rounded bg-warning-soft text-warning-strong') : ''}`}
                                title={s.children > 0 && !s.staff ? (s.fromAttendance ? 'Kinder da, keine Fachkraft im Dienst' : 'erwartete Kinder, keine Fachkraft im Dienst') : undefined}>
                                {s.childrenPerStaff != null ? num(s.childrenPerStaff, 1) : s.children > 0 ? '!' : '–'}
                              </td>
                            ))}
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  )}
                  {g.shifts.length > 0 && (
                    <p className="mt-3 text-xs text-slate-500">Dienste: {g.shifts.map((s) => `${s.name} ${s.start}–${s.end}`).join(' · ')}</p>
                  )}
                  {g.absent.length > 0 && (
                    <p className="mt-1 text-xs text-danger">Fallen aus: {g.absent.map((s) => `${s.name} ${s.start}–${s.end} (${s.label})`).join(' · ')}</p>
                  )}
                </section>
              ))}
            </div>
            <p className="mt-4 text-xs text-slate-500">
              Stunden nach Schlüssel = Stellenanteil der erwarteten Kinder × {num(d.dailyHoursPerFte, 2)} Std. je Vollzeitstelle und Tag. Gezählt wird pädagogisches Personal mit seiner Anrechnung; Dienste ohne Gruppe gelten für die Stammgruppe. Dienste von Personen mit Urlaub oder Krankmeldung zählen nicht. Unterbesetzt heißt: mehr als eine halbe Stunde unter dem Schlüssel oder Stunden, in denen laut Tagesliste Kinder da sind, aber keine Fachkraft im Dienst ist – dann geht morgens ein Hinweis an Leitung und Vorstand.
            </p>
          </>
        )
      ) : null}
      <ErrorText error={q.error} />
    </>
  );
}

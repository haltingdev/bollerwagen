/** Parts for working time and overtime account, used by the own page and the team's overtime page. */
import { useMutation, useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useState } from 'react';
import { api, call } from '../../api';
import { CardHeader, DownloadLink, Empty, ErrorText, exportUrl, Loading, Pill, StatTile } from '../../components/ui';
import { addDays, fmtDate, mondayOf, todayIso, WEEKDAYS_SHORT, weekday } from '../../lib/dates';
import { fmtHours, fmtSignedHours } from '@bollerwagen/shared/time';
import { useInvalidateVacation } from './queries';

export type Overtime = Awaited<ReturnType<typeof fetchOvertime>>;
const fetchOvertime = (userId?: number) => call(api.vacation.overtime.$get({ query: userId ? { userId: String(userId) } : {} }));

export const useOvertime = (userId?: number) => useQuery({ queryKey: ['vacation', 'overtime', userId ?? 'me'], queryFn: () => fetchOvertime(userId) });

/** "1:30", "1,5", "-0:45", "2" → minutes; null = invalid */
export function parseDuration(input: string): number | null {
  const s = input.trim().replace('−', '-');
  const m = /^(-)?(\d{1,3})(?::([0-5]\d))?$/.exec(s) ?? null;
  if (m) return (m[1] ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
  const d = /^(-)?(\d{1,3})[.,](\d{1,2})$/.exec(s);
  if (d) return (d[1] ? -1 : 1) * Math.round(Number(`${d[2]}.${d[3]}`) * 60);
  return null;
}

const hours = (m: number) => `${fmtHours(Math.abs(m))} h`;
const signed = (m: number) => `${fmtSignedHours(m)} h`;

// --- Account ---

export function OvertimeSummary({ data: o }: { data: Overtime }) {
  return (
    <div>
      {!o.weeklyHoursSet && (
        <p className="mb-3 notice-warning px-3 py-2 text-sm">
          Für dich ist keine Wochenarbeitszeit hinterlegt. Ohne sie gibt es keine Sollzeit und kein Überstundenabbau – bitte an den Vorstand wenden.
        </p>
      )}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <StatTile emphasis label="Überstunden" value={signed(o.balance)} hint={o.pendingOffMinutes ? `nach beantragtem Überstundenabbau ${signed(o.available)}` : 'Stand heute'} />
        <div className="card grid grid-cols-2 gap-4 xl:grid-cols-4">
          {o.mode === 'work_times' && <Mini label="Aus dem Protokoll" value={signed(o.loggedMinutes)} />}
          <Mini label={o.mode === 'overtime_only' ? 'Eingetragen' : 'Buchungen'} value={signed(o.bookedMinutes)} />
          <Mini label="Abgebaut" value={hours(o.takenOffMinutes)} />
          <Mini label="Abbau beantragt" value={hours(o.pendingOffMinutes)} />
        </div>
      </div>
      {o.daysWithoutTarget > 0 && (
        <p className="mt-2 text-sm text-slate-500">{o.daysWithoutTarget} protokollierte Tage zählen nicht, weil dafür keine Wochenarbeitszeit hinterlegt ist.</p>
      )}
    </div>
  );
}

function Mini({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="truncate text-xs font-medium text-slate-500">{label}</div>
      <div className="font-display mt-1 text-2xl font-semibold text-slate-900 tabular-nums">{value}</div>
    </div>
  );
}

// --- Log of working time (week) ---

export function WorkWeek({ userId, editable }: { userId?: number; editable: boolean }) {
  const invalidate = useInvalidateVacation();
  const [week, setWeek] = useState(() => mondayOf(todayIso()));
  const to = addDays(week, 6);
  const log = useQuery({
    queryKey: ['vacation', 'time', userId ?? 'me', week],
    queryFn: () => call(api.vacation.time.$get({ query: { from: week, to, ...(userId ? { userId: String(userId) } : {}) } })),
  });
  const remove = useMutation({
    mutationFn: (id: number) => call(api.vacation.time[':id'].$delete({ param: { id: String(id) } })),
    onSuccess: invalidate,
  });
  const today = todayIso();
  const sum = (log.data?.days ?? []).reduce((a, d) => ({ worked: a.worked + d.worked, diff: a.diff + (d.diff ?? 0) }), { worked: 0, diff: 0 });

  return (
    <section className="card">
      <CardHeader title="Arbeitszeit" description="Pausen sind Lücken zwischen den Einträgen eines Tages.">
        <div className="flex items-center gap-1">
          <button className="btn-ghost px-2" aria-label="Vorige Woche" onClick={() => setWeek(addDays(week, -7))}><ChevronLeft className="size-4" /></button>
          <button className="btn-secondary" onClick={() => setWeek(mondayOf(today))} disabled={week === mondayOf(today)}>Diese Woche</button>
          <button className="btn-ghost px-2" aria-label="Nächste Woche" onClick={() => setWeek(addDays(week, 7))} disabled={week >= mondayOf(today)}><ChevronRight className="size-4" /></button>
          {/* month of the week's Thursday (like the week number) */}
          <DownloadLink
            className="btn-ghost"
            href={exportUrl('get_work_time_month', 'csv', { month: addDays(week, 3).slice(0, 7), userId }, `Arbeitszeit ${addDays(week, 3).slice(0, 7)}`)}
            title="Arbeitszeitprotokoll des Monats mit Soll, Ist und Differenz je Tag"
          >
            Monat (CSV)
          </DownloadLink>
        </div>
      </CardHeader>
      <p className="-mt-2 mb-3 text-sm text-slate-500">{fmtDate(week)} – {fmtDate(to)}</p>
      {log.isPending ? (
        <Loading />
      ) : (
        <div className="overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>Tag</th>
                <th>Zeiten</th>
                <th className="text-right">Soll</th>
                <th className="text-right">Ist</th>
                <th className="text-right">±</th>
              </tr>
            </thead>
            <tbody>
              {log.data?.days.map((d) => {
                const entries = log.data.entries.filter((e) => e.date === d.date);
                return (
                  <tr key={d.date} className={d.date === today ? 'bg-brand-50/50' : undefined}>
                    <td className="whitespace-nowrap align-top">
                      <span className="font-medium text-slate-800">{WEEKDAYS_SHORT[weekday(d.date)]}</span> <span className="text-slate-500">{fmtDate(d.date).slice(0, 6)}</span>
                    </td>
                    <td className="align-top">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {entries.map((e) => (
                          <span key={e.id} className="badge tone-neutral gap-1" title={e.note ?? undefined}>
                            {e.start}–{e.end}
                            {editable && (
                              <button aria-label={`${e.start}–${e.end} löschen`} className="text-slate-400 hover:text-danger" disabled={remove.isPending} onClick={() => remove.mutate(e.id)}>
                                <X className="size-3" />
                              </button>
                            )}
                          </span>
                        ))}
                        {d.missing && <Pill className="tone-warning">fehlt</Pill>}
                        {d.absence && d.absence.kind !== 'frei' && <Pill className="tone-muted">{d.absence.label ?? ABSENCE[d.absence.kind] ?? d.absence.kind}</Pill>}
                        {editable && d.date <= today && <AddEntry date={d.date} userId={userId} />}
                      </div>
                    </td>
                    <td className="text-right align-top tabular-nums text-slate-500">{d.target === null ? '–' : d.target ? fmtHours(d.target) : ''}</td>
                    <td className="text-right align-top tabular-nums">{d.worked ? fmtHours(d.worked) : ''}</td>
                    <td className={`text-right align-top tabular-nums ${d.diff && d.diff < 0 ? 'text-danger-strong' : d.diff ? 'text-success' : 'text-slate-500'}`}>{d.diff === null ? '' : fmtSignedHours(d.diff)}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="font-medium">
                <td colSpan={3}>Woche</td>
                <td className="text-right tabular-nums">{fmtHours(sum.worked)}</td>
                <td className="text-right tabular-nums">{fmtSignedHours(sum.diff)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <ErrorText error={log.error ?? remove.error} />
    </section>
  );
}

const ABSENCE: Record<string, string> = { feiertag: 'Feiertag', schliesszeit: 'Schließzeit', urlaub: 'Urlaub', urlaub_halb: 'halber Tag Urlaub', beantragt: 'Urlaub beantragt' };

function AddEntry({ date, userId }: { date: string; userId?: number }) {
  const invalidate = useInvalidateVacation();
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const add = useMutation({
    mutationFn: () => call(api.vacation.time.$post({ json: { date, start, end, ...(userId ? { userId } : {}) } })),
    onSuccess: () => {
      setStart('');
      setEnd('');
      setOpen(false);
      invalidate();
    },
  });
  if (!open)
    return (
      <button className="text-sm font-medium text-brand-700 hover:underline" onClick={() => setOpen(true)}>
        + Zeit
      </button>
    );
  return (
    <form
      className="flex flex-wrap items-center gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate();
      }}
    >
      <input className="input h-8 w-24" type="time" required aria-label="von" value={start} onChange={(e) => setStart(e.target.value)} autoFocus />
      <span className="text-slate-400">–</span>
      <input className="input h-8 w-24" type="time" required aria-label="bis" value={end} onChange={(e) => setEnd(e.target.value)} />
      <button className="btn-primary h-8" disabled={add.isPending}>Eintragen</button>
      <button type="button" className="btn-ghost h-8" onClick={() => setOpen(false)}>Abbrechen</button>
      <ErrorText error={add.error} />
    </form>
  );
}

// --- Bookings ---

/**
 * Bookings on the account. `own`: enter own overtime (only in the mode that tracks just overtime);
 * `correct`: correction/carry-over for the person (administration, not on the own account).
 */
export function OvertimeBookings({ data, userId, meId, own, correct }: { data: Overtime; userId?: number; meId: number; own: boolean; correct: boolean }) {
  const invalidate = useInvalidateVacation();
  const [date, setDate] = useState(todayIso());
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const minutes = parseDuration(amount);
  const add = useMutation({
    mutationFn: () => call(api.vacation.overtime.$post({ json: { date, minutes: minutes!, note: note || undefined, ...(userId ? { userId } : {}) } })),
    onSuccess: () => {
      setAmount('');
      setNote('');
      invalidate();
    },
  });
  const remove = useMutation({
    mutationFn: (id: number) => call(api.vacation.overtime[':id'].$delete({ param: { id: String(id) } })),
    onSuccess: invalidate,
  });
  const canDelete = (e: Overtime['entries'][number]) => (correct ? true : own && e.createdBy === meId);
  const canAdd = own || correct;

  return (
    <section className="card">
      <CardHeader
        title={own ? 'Überstunden' : 'Buchungen'}
        description={own ? 'Trage Überstunden mit Datum und Dauer ein, z. B. 1:30 oder 1,5.' : 'Korrekturen, Überträge und Auszahlungen. Negative Werte ziehen ab.'}
      />
      {data.entries.length ? (
        <ul className="mb-4 divide-y divide-slate-100 text-sm">
          {data.entries.map((e) => (
            <li key={e.id} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0">
                <span className="inline-block w-24 text-slate-500">{fmtDate(e.date)}</span>
                <span className={`font-medium tabular-nums ${e.minutes < 0 ? 'text-danger-strong' : 'text-slate-900'}`}>{signed(e.minutes)}</span>
                {e.note && <span className="text-slate-600"> · {e.note}</span>}
                {e.createdBy !== data.userId && e.createdByName && <span className="text-xs text-slate-500"> · von {e.createdByName}</span>}
              </span>
              {canDelete(e) && (
                <button className="link-danger" disabled={remove.isPending} onClick={() => confirm('Buchung löschen?') && remove.mutate(e.id)}>
                  Löschen
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <Empty>Keine Buchungen.</Empty>
      )}
      {canAdd && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <div>
            <label className="label" htmlFor="ot-date">Datum</label>
            <input id="ot-date" className="input w-40" type="date" required max={own ? todayIso() : undefined} value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="ot-amount">Stunden</label>
            <input id="ot-amount" className="input w-28" inputMode="decimal" placeholder={correct ? '-2:00' : '1:30'} required value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="min-w-48 flex-1">
            <label className="label" htmlFor="ot-note">{correct ? 'Grund' : 'Notiz (optional)'}</label>
            <input id="ot-note" className="input" required={correct} placeholder={correct ? 'z. B. Übertrag aus Excel, Auszahlung' : 'z. B. Elternabend'} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <button className="btn-primary" disabled={add.isPending || minutes === null || minutes === 0 || (own && !correct && minutes < 0)}>
            {correct ? 'Buchen' : 'Eintragen'}
          </button>
          {amount && minutes === null && <span className="basis-full text-sm text-danger-strong">Bitte als Stunden:Minuten (1:30) oder Dezimalzahl (1,5) angeben.</span>}
        </form>
      )}
      <ErrorText error={add.error ?? remove.error} />
    </section>
  );
}

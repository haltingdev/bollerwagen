import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, call } from '../../api';
import { Avatar, CardHeader, Empty, ErrorText, Loading, PageHeader, Pill, RequirePermission, YearSelect } from '../../components/ui';
import { scheduleOn } from '@bollerwagen/shared/leave-days';
import { currentYear, fmtDate, fmtDays, fmtNum, fmtRange, fmtWeekdays, ISO_WEEKDAYS, todayIso, weekdaysOn } from '../../lib/dates';
import type { StaffMember } from '../../api';
import { useClosures, useHolidays, useInvalidateVacation, useStaff } from './queries';
import { Link } from '@tanstack/react-router';
import { can, useUser } from '../../lib/auth';
import { FEDERAL_STATE_CODES, FEDERAL_STATES, type FederalState } from '@bollerwagen/shared/state-holidays';
import { useKitaSettings } from '../../lib/kita';

export function SettingsPage() {
  return (
    <RequirePermission perm={'vacation.manage'}>
      <Settings />
    </RequirePermission>
  );
}

function Settings() {
  const [year, setYear] = useState(currentYear());
  return (
    <>
      <PageHeader title="Urlaub & Schließzeiten" description="Urlaubsansprüche, Arbeitstage, Schließzeiten und Feiertage für die ganze Kita.">
        <YearSelect value={year} onChange={setYear} />
      </PageHeader>
      <div className="space-y-6">
        <Entitlements year={year} />
        <Schedules />
        <div className="grid gap-6 lg:grid-cols-2">
          <Closures year={year} />
          <Holidays year={year} />
        </div>
      </div>
    </>
  );
}

type EntitlementRow = Awaited<ReturnType<typeof fetchEntitlements>>[number];
const fetchEntitlements = (year: number) => call(api.vacation.entitlements.$get({ query: { year: String(year) } }));

function Entitlements({ year }: { year: number }) {
  const rows = useQuery({ queryKey: ['vacation', 'entitlements', year], queryFn: () => fetchEntitlements(year) });
  return (
    <section className="card">
      <CardHeader title={`Urlaubsansprüche ${year}`} description="Anspruch und Übertrag je Mitarbeiter für das gewählte Jahr. Verplant = Schließzeit (blau), genommen (grün), beantragt (gelb)." />
      {rows.isPending ? (
        <Loading />
      ) : rows.data?.length ? (
        <div className="overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>Mitarbeiter</th>
                <th>Anspruch</th>
                <th>Übertrag</th>
                <th title="Schließzeit · genommen · beantragt">Verplant</th>
                <th>Verfügbar</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.data.map((r) => (
                <EntitlementRowEdit key={`${r.userId}-${year}`} row={r} year={year} />
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty>Noch keine Mitarbeiter. Vergib die Rolle „Mitarbeiter“ unter Einstellungen → Nutzer &amp; Rollen.</Empty>
      )}
      <ErrorText error={rows.error} />
    </section>
  );
}

function EntitlementRowEdit({ row, year }: { row: EntitlementRow; year: number }) {
  const invalidate = useInvalidateVacation();
  const [days, setDays] = useState(row.entitlementSet ? String(row.entitlement) : '');
  const [carried, setCarried] = useState(String(row.carriedOver));
  const dirty = days !== (row.entitlementSet ? String(row.entitlement) : '') || carried !== String(row.carriedOver);
  const save = useMutation({
    mutationFn: () =>
      call(
        api.vacation.entitlements[':userId'][':year'].$put({
          param: { userId: String(row.userId), year: String(year) },
          json: { days: Number(days), carriedOver: Number(carried || 0) },
        }),
      ),
    onSuccess: invalidate,
  });
  return (
    <tr>
      <td>
        <span className="font-medium whitespace-nowrap text-slate-800">{row.userName}</span>
      </td>
      <td><input className="input w-16" type="number" min={0} step={0.5} placeholder="–" value={days} onChange={(e) => setDays(e.target.value)} /></td>
      <td><input className="input w-16" type="number" min={0} step={0.5} value={carried} onChange={(e) => setCarried(e.target.value)} /></td>
      <td>
        <span className="flex gap-1">
          <Pill className="tone-info">
            <span title="Schließzeit">{fmtNum(row.closureDays)}</span>
          </Pill>
          <Pill className="tone-success">
            <span title="genommen">{fmtNum(row.taken)}</span>
          </Pill>
          <Pill className="tone-warning">
            <span title="beantragt">{fmtNum(row.pending)}</span>
          </Pill>
        </span>
      </td>
      <td className={`font-display text-base font-semibold ${row.available < 0 ? 'text-danger' : 'text-brand-700'}`}>
        {row.entitlementSet ? fmtNum(row.available) : '–'}
      </td>
      <td className="text-right">
        <button className="btn-primary" disabled={!dirty || days === '' || save.isPending} onClick={() => save.mutate()}>
          Speichern
        </button>
        {save.error && <div className="text-xs text-danger-strong">{save.error.message}</div>}
      </td>
    </tr>
  );
}

function Schedules() {
  const staff = useStaff();
  return (
    <section className="card">
      <CardHeader title="Arbeitstage und Wochenstunden" description="An welchen Tagen und wie viele Stunden jemand arbeitet. Urlaub und Schließzeiten zählen nur an Arbeitstagen; aus den Wochenstunden ergibt sich die Sollzeit für Überstunden. Ohne Eintrag gilt Mo–Fr. Eine Änderung gilt ab dem gewählten Datum." />
      {staff.isPending ? (
        <Loading />
      ) : staff.data?.length ? (
        <div className="divide-y divide-slate-100">
          {staff.data.map((s) => (
            <ScheduleRow key={s.id} member={s} />
          ))}
        </div>
      ) : (
        <Empty>Noch keine Mitarbeiter.</Empty>
      )}
    </section>
  );
}

function ScheduleRow({ member }: { member: StaffMember }) {
  const invalidate = useInvalidateVacation();
  const current = weekdaysOn(member.schedules, todayIso());
  const [editing, setEditing] = useState(false);
  const [validFrom, setValidFrom] = useState(todayIso());
  const [days, setDays] = useState<number[]>([...current]);
  const currentMinutes = scheduleOn(member.schedules, todayIso())?.weeklyMinutes ?? null;
  const [weekly, setWeekly] = useState(currentMinutes === null ? '' : fmtNum(currentMinutes / 60));
  const weeklyHours = weekly.trim() === '' ? null : Number(weekly.replace(',', '.'));
  const param = (d: string) => ({ userId: String(member.id), validFrom: d });
  const save = useMutation({
    mutationFn: () => call(api.vacation.schedules[':userId'][':validFrom'].$put({ param: param(validFrom), json: { weekdays: days, weeklyHours } })),
    onSuccess: () => {
      setEditing(false);
      invalidate();
    },
  });
  const remove = useMutation({
    mutationFn: (d: string) => call(api.vacation.schedules[':userId'][':validFrom'].$delete({ param: param(d) })),
    onSuccess: invalidate,
  });

  return (
    <div className="py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <Avatar name={member.name} size="sm" />
          <span className="font-medium text-slate-800">{member.name}</span>
          <span className="badge tone-neutral">{fmtWeekdays(current)}</span>
          {currentMinutes !== null && <span className="badge tone-neutral">{fmtNum(currentMinutes / 60)} h/Woche</span>}
        </div>
        {!editing && (
          <button className="btn-secondary" onClick={() => setEditing(true)}>
            Ändern
          </button>
        )}
      </div>
      {member.schedules.length > 0 && (
        <ul className="mt-1.5 ml-[42px] space-y-0.5 text-xs text-slate-500">
          {member.schedules.map((s) => (
            <li key={s.validFrom} className="flex items-center gap-2">
              ab {fmtDate(s.validFrom)}: {fmtWeekdays(s.weekdays)}
              {s.weeklyMinutes != null && `, ${fmtNum(s.weeklyMinutes / 60)} h/Woche`}
              <button
                className="text-danger-strong hover:underline"
                disabled={remove.isPending}
                onClick={() => confirm(`Eintrag ab ${fmtDate(s.validFrom)} löschen?`) && remove.mutate(s.validFrom)}
              >
                löschen
              </button>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <form
          className="mt-3 flex flex-wrap items-end gap-3 rounded-xl bg-slate-50 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div>
            <span className="label">Arbeitstage</span>
            <div className="flex gap-1">
              {ISO_WEEKDAYS.map((w) => {
                const on = days.includes(w.iso);
                return (
                  <button
                    type="button"
                    key={w.iso}
                    aria-pressed={on}
                    className={`h-8 w-9 rounded-md border text-xs font-medium ${on ? 'border-brand-700 tone-strong' : 'border-slate-300 bg-white text-slate-600'}`}
                    onClick={() => setDays(on ? days.filter((d) => d !== w.iso) : [...days, w.iso])}
                  >
                    {w.short}
                  </button>
                );
              })}
            </div>
          </div>
          <div>
            <label className="label" htmlFor={`wh-${member.id}`}>Stunden/Woche</label>
            <input id={`wh-${member.id}`} className="input w-24" inputMode="decimal" placeholder="z. B. 39" value={weekly} onChange={(e) => setWeekly(e.target.value)} />
          </div>
          <div>
            <label className="label">gültig ab</label>
            <input className="input" type="date" required value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
          </div>
          <button className="btn-primary" disabled={save.isPending || days.length === 0 || (weeklyHours !== null && !(weeklyHours >= 0.5 && weeklyHours <= 60))}>Speichern</button>
          <button type="button" className="btn-secondary" onClick={() => setEditing(false)}>Abbrechen</button>
          <ErrorText error={save.error} />
        </form>
      )}
      <ErrorText error={remove.error} />
    </div>
  );
}

function Closures({ year }: { year: number }) {
  const invalidate = useInvalidateVacation();
  const closures = useClosures(year);
  const [startDate, setStart] = useState('');
  const [endDate, setEnd] = useState('');
  const [name, setName] = useState('');
  const add = useMutation({
    mutationFn: () => call(api.vacation.closures.$post({ json: { startDate, endDate, name } })),
    onSuccess: () => {
      setStart('');
      setEnd('');
      setName('');
      invalidate();
    },
  });
  const remove = useMutation({
    mutationFn: (id: number) => call(api.vacation.closures[':id'].$delete({ param: { id: String(id) } })),
    onSuccess: invalidate,
  });

  return (
    <section className="card">
      <CardHeader title={`Schließzeiten ${year}`} description="Pflichturlaub für alle Mitarbeiter – wird ohne Antrag vom Konto abgezogen." />
      {closures.data?.length ? (
        <ul className="mb-4 divide-y divide-slate-100 text-sm">
          {closures.data.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-2 py-2">
              <span>
                <span className="font-medium">{c.name}</span> · {fmtRange(c.startDate, c.endDate)}{' '}
                <span className="text-slate-500">({fmtDays(c.days)})</span>
              </span>
              <button className="link-danger" disabled={remove.isPending} onClick={() => confirm(`Schließzeit „${c.name}“ löschen?`) && remove.mutate(c.id)}>
                Löschen
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <Empty>Keine Schließzeiten in {year}.</Empty>
      )}
      <form
        className="grid gap-2 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <div>
          <label className="label">Von</label>
          <input className="input" type="date" required value={startDate} onChange={(e) => { setStart(e.target.value); if (!endDate || endDate < e.target.value) setEnd(e.target.value); }} />
        </div>
        <div>
          <label className="label">Bis</label>
          <input className="input" type="date" required min={startDate} value={endDate} onChange={(e) => setEnd(e.target.value)} />
        </div>
        <div className="sm:col-span-2 flex gap-2">
          <input className="input" placeholder="Bezeichnung, z. B. Sommerschließzeit" required value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn-primary shrink-0" disabled={add.isPending}>Hinzufügen</button>
        </div>
      </form>
      <ErrorText error={add.error ?? remove.error} />
    </section>
  );
}

function Holidays({ year }: { year: number }) {
  const invalidate = useInvalidateVacation();
  const holidays = useHolidays(year);
  const settings = useKitaSettings();
  const user = useUser();
  const state = settings.data?.federalState ?? null;
  const qc = useQueryClient();
  // the federal state is a kita setting (settings.manage); it is edited here so that everything about public holidays is in one place
  const setState = useMutation({
    mutationFn: (federalState: FederalState | null) => call(api.settings.$patch({ json: { federalState } })),
    onSuccess: (data) => {
      qc.setQueryData(['settings'], data);
      invalidate();
    },
  });
  const [date, setDate] = useState('');
  const [name, setName] = useState('');
  const add = useMutation({
    mutationFn: () => call(api.vacation.holidays[':date'].$put({ param: { date }, json: { name } })),
    onSuccess: () => {
      setDate('');
      setName('');
      invalidate();
    },
  });
  const remove = useMutation({
    mutationFn: (d: string) => call(api.vacation.holidays[':date'].$delete({ param: { date: d } })),
    onSuccess: invalidate,
  });
  const restore = useMutation({
    mutationFn: () => call(api.vacation.holidays.restore.$post({ json: { year } })),
    onSuccess: invalidate,
  });

  return (
    <section className="card">
      <CardHeader title={`Feiertage ${year}`} description="Zählen nicht als Urlaubstag." />
      {can(user, 'settings.manage') && (
        <label className="mb-3 flex flex-wrap items-center gap-3 text-sm text-slate-700">
          Bundesland
          <select
            className="input w-auto"
            value={state ?? ''}
            disabled={setState.isPending || !settings.data}
            onChange={(e) => setState.mutate((e.target.value || null) as FederalState | null)}
          >
            <option value="">– keins (Feiertage nur von Hand) –</option>
            {FEDERAL_STATE_CODES.map((c) => <option key={c} value={c}>{FEDERAL_STATES[c]}</option>)}
          </select>
        </label>
      )}
      <p className="mb-3 text-sm text-slate-600">
        {state ? (
          <>
            Gesetzliche Feiertage für <strong className="font-medium text-slate-900">{FEDERAL_STATES[state]}</strong> werden automatisch eingetragen. Örtliche Feiertage (z. B. Mariä Himmelfahrt in Teilen Bayerns) bitte selbst ergänzen.
          </>
        ) : can(user, 'settings.manage') ? (
          'Kein Bundesland gewählt – Feiertage werden nur von Hand eingetragen.'
        ) : (
          'Kein Bundesland gewählt – Feiertage werden nur von Hand eingetragen. Das Bundesland legt der Vorstand hier fest.'
        )}
      </p>
      {holidays.data?.length ? (
        <ul className="mb-4 divide-y divide-slate-100 text-sm">
          {holidays.data.map((h) => (
            <li key={h.date} className="flex items-center justify-between gap-2 py-2">
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="inline-block w-24 shrink-0 text-slate-500">{fmtDate(h.date)}</span>
                <span className="min-w-0">
                  {h.name}
                  {h.source === 'manual' && <Pill className="tone-muted ml-2">eigener</Pill>}
                </span>
              </span>
              <button className="link-danger" disabled={remove.isPending} onClick={() => remove.mutate(h.date)}>
                Löschen
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <Empty>Keine Feiertage in {year}.</Empty>
      )}
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <input className="input w-40" type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        <input className="input min-w-40 flex-1" placeholder="Name, z. B. Mariä Himmelfahrt" required value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn-primary" disabled={add.isPending}>Hinzufügen</button>
      </form>
      {state && (
        <p className="mt-3 text-sm text-slate-500">
          Gelöschte gesetzliche Feiertage bleiben weg.{' '}
          <button className="text-left font-medium text-brand-700 hover:underline disabled:opacity-50" disabled={restore.isPending} onClick={() => restore.mutate()}>
            Gesetzliche Feiertage {year} wiederherstellen
          </button>
        </p>
      )}
      <ErrorText error={add.error ?? remove.error ?? restore.error ?? setState.error} />
    </section>
  );
}

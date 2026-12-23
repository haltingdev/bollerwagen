import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { api, call, type CalendarEntry } from '../../api';
import { Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { isWeekend, MONTHS, monthRange, todayIso, WEEKDAYS_SHORT, weekday } from '../../lib/dates';
import { EntryPanel, SelectionPanel, type Selection } from './CalendarPanels';
import { cellLook, NON_WORKING_BG, PENDING_BG, type Row } from './calendarCells';
import { YearView } from './YearView';
import { useNonRequestDays, useSchedules, useStaff } from './queries';

export function CalendarPage() {
  return (
    <RequirePermission perm={'vacation.calendar'}>
      <TeamCalendar />
    </RequirePermission>
  );
}

interface Drag {
  userId: number;
  userName: string;
  anchor: string;
  current: string;
}

const VIEW_KEY = 'kita.vacationCalendar.view';

function TeamCalendar() {
  const me = useUser();
  const isStaff = can(me, 'vacation.request');
  const mayDecide = can(me, 'vacation.decide');
  const canEdit = isStaff || mayDecide;

  const now = new Date();
  const [ym, setYm] = useState({ year: now.getFullYear(), month: now.getMonth() + 1 });
  const [view, setViewState] = useState<'month' | 'year'>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === 'year' ? 'year' : 'month';
    } catch {
      return 'month';
    }
  });
  const yearView = view === 'year';
  const { from: mFrom, to: mTo, days } = monthRange(ym.year, ym.month);
  const [from, to] = yearView ? [`${ym.year}-01-01`, `${ym.year}-12-31`] : [mFrom, mTo];
  const { holidays, closures, holidaySet, closureSet } = useNonRequestDays();
  const entries = useQuery({
    queryKey: ['vacation', 'calendar', from, to],
    queryFn: () => call(api.vacation.calendar.$get({ query: { from, to } })),
  });
  const staff = useStaff(can(me, 'vacation.viewAll'));
  const mySchedules = useSchedules(isStaff ? me.id : undefined);

  const [edit, setEdit] = useState(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [sel, setSel] = useState<Selection | null>(null);
  const [openEntry, setOpenEntry] = useState<CalendarEntry | null>(null);

  // rows: all staff (if known), the user (if staff) and everyone with entries
  const rows = useMemo(() => {
    const map = new Map<number, Row>();
    for (const s of staff.data ?? []) map.set(s.id, { userId: s.id, name: s.name, entries: [], schedules: s.schedules });
    if (isStaff && !map.has(me.id)) map.set(me.id, { userId: me.id, name: me.name, entries: [], schedules: mySchedules.data });
    for (const e of entries.data ?? []) {
      if (!map.has(e.userId)) map.set(e.userId, { userId: e.userId, name: e.userName, entries: [] });
      map.get(e.userId)!.entries.push(e);
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [staff.data, entries.data, mySchedules.data, isStaff, me.id, me.name]);

  // same rules as on the server: staff only their own row, the board all others
  const canSeeSickness = can(me, 'vacation.viewAll', 'roster.edit');
  const editable = (userId: number) => edit && (userId === me.id ? isStaff : mayDecide);

  // end dragging wherever the mouse is released
  useEffect(() => {
    if (!drag) return;
    const up = () => {
      const [startDate, endDate] = [drag.anchor, drag.current].sort() as [string, string];
      setSel({ userId: drag.userId, userName: drag.userName, startDate, endDate });
      setOpenEntry(null);
      setDrag(null);
    };
    window.addEventListener('pointerup', up);
    return () => window.removeEventListener('pointerup', up);
  }, [drag]);

  const toggleEdit = () => {
    setEdit((v) => !v);
    setSel(null);
    setOpenEntry(null);
    setDrag(null);
  };

  const setView = (v: 'month' | 'year') => {
    setViewState(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* without storage the view only lasts until the reload */
    }
    setEdit(false);
    setSel(null);
    setOpenEntry(null);
    setDrag(null);
  };
  const shift = (delta: number) => {
    if (yearView) return setYm({ ...ym, year: ym.year + delta });
    const d = new Date(ym.year, ym.month - 1 + delta, 1);
    setYm({ year: d.getFullYear(), month: d.getMonth() + 1 });
  };
  const today = todayIso();
  const holidayName = (d: string) => holidays.find((h) => h.date === d)?.name;
  const closureName = (d: string) => closures.find((c) => c.startDate <= d && c.endDate >= d)?.name;
  const dayClass = (d: string) =>
    closureSet.has(d) ? 'bg-brand-100' : holidaySet.has(d) ? 'bg-sky-100' : isWeekend(d) ? 'bg-slate-100' : '';

  const inRange = (d: string, a: string, b: string) => (a <= b ? a <= d && d <= b : b <= d && d <= a);
  const isSelected = (userId: number, d: string) =>
    drag
      ? drag.userId === userId && inRange(d, drag.anchor, drag.current)
      : !!sel && sel.userId === userId && inRange(d, sel.startDate, sel.endDate);

  const selRow = sel ? rows.find((r) => r.userId === sel.userId) : undefined;

  return (
    <>
      <PageHeader title="Teamkalender" description="Wer ist wann nicht da – inklusive Schließzeiten und Feiertagen.">
        {canEdit && !yearView && (
          <button className={edit ? 'btn-primary' : 'btn-secondary'} onClick={toggleEdit} aria-pressed={edit}>
            {edit ? 'Bearbeiten beenden' : 'Bearbeiten'}
          </button>
        )}
        <div className="inline-flex rounded-lg bg-slate-100 p-1 text-sm">
          {(['month', 'year'] as const).map((v) => (
            <button
              key={v}
              onClick={() => setView(v)}
              aria-pressed={view === v}
              className={`rounded-md px-3 py-1 font-medium ${view === v ? 'bg-white shadow-sm' : 'text-slate-500'}`}
            >
              {v === 'month' ? 'Monat' : 'Jahr'}
            </button>
          ))}
        </div>
        <button className="btn-secondary" onClick={() => shift(-1)} aria-label={yearView ? 'Voriges Jahr' : 'Voriger Monat'}>←</button>
        <span className={`${yearView ? 'w-16' : 'w-36'} text-center font-medium`}>{yearView ? ym.year : `${MONTHS[ym.month - 1]} ${ym.year}`}</span>
        <button className="btn-secondary" onClick={() => shift(1)} aria-label={yearView ? 'Nächstes Jahr' : 'Nächster Monat'}>→</button>
      </PageHeader>

      {yearView && (
        <>
          <YearView
            year={ym.year}
            rows={rows}
            isClosure={(d) => closureSet.has(d)}
            isHoliday={(d) => holidaySet.has(d)}
            dayTitle={(d) => holidayName(d) ?? closureName(d)}
            closures={closures}
            onOpenEntry={setOpenEntry}
            onOpenMonth={(month) => {
              setYm({ year: ym.year, month });
              setView('month');
            }}
          />
          {entries.isPending && <Loading />}
          <ErrorText error={entries.error} />
          {openEntry && <EntryPanel key={openEntry.id} entry={openEntry} onClose={() => setOpenEntry(null)} />}
        </>
      )}

      {!yearView && edit && (
        <p className="mb-3 rounded-md bg-brand-50 px-3 py-2 text-sm text-brand-900">
          {mayDecide
            ? 'Ziehe in einer Zeile über die Tage, um Urlaub für diese Person einzutragen.'
            : 'Ziehe in deiner Zeile über die Tage, um Urlaub zu beantragen.'}{' '}
          Auf dem Handy: Tag antippen und das Enddatum unten anpassen. Ein Klick auf einen Eintrag öffnet ihn.
        </p>
      )}

      {!yearView && (
      <div className="card overflow-x-auto p-0">
        <table className={`w-full border-collapse text-xs ${edit ? 'select-none' : ''}`}>
          <thead>
            <tr>
              <th className="sticky left-0 z-10 min-w-32 bg-white px-3 py-2 text-left font-medium text-slate-500">Mitarbeiter</th>
              {days.map((d) => (
                <th
                  key={d}
                  title={holidayName(d) ?? closureName(d)}
                  className={`min-w-7 px-0.5 py-1 text-center font-normal ${dayClass(d)} ${d === today ? 'font-semibold text-brand-700' : 'text-slate-500'}`}
                >
                  <div>{WEEKDAYS_SHORT[weekday(d)]}</div>
                  <div>{Number(d.slice(8))}</div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const canEditRow = editable(row.userId);
              return (
                <tr key={row.userId} className="border-t border-slate-100">
                  <td
                    className={`sticky left-0 z-10 px-3 py-1.5 font-medium whitespace-nowrap ${canEditRow ? 'bg-brand-50 text-brand-900' : 'bg-white'}`}
                  >
                    {row.name}
                  </td>
                  {days.map((d) => (
                    <DayCell
                      key={d}
                      d={d}
                      row={row}
                      baseClass={dayClass(d)}
                      off={isWeekend(d) || holidaySet.has(d) || closureSet.has(d)}
                      editable={canEditRow}
                      selected={isSelected(row.userId, d)}
                      onDown={(entry) => {
                        // absent (sick report, details only for lead/board): nothing to open
                        if (entry?.kind === 'absent') return;
                        if (entry) {
                          setOpenEntry(entry);
                          setSel(null);
                        } else {
                          setDrag({ userId: row.userId, userName: row.name, anchor: d, current: d });
                        }
                      }}
                      onEnter={() => drag?.userId === row.userId && setDrag({ ...drag, current: d })}
                    />
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
        {entries.isPending && <Loading />}
        {!entries.isPending && rows.length === 0 && <Empty>In diesem Monat ist kein Urlaub eingetragen.</Empty>}
        <ErrorText error={entries.error} />
      </div>
      )}

      {!yearView && edit && sel && (
        <SelectionPanel
          key={`${sel.userId}`}
          sel={sel}
          schedules={selRow?.schedules ?? (sel.userId === me.id ? mySchedules.data : undefined)}
          onChange={setSel}
          onClose={() => setSel(null)}
        />
      )}
      {!yearView && edit && openEntry && <EntryPanel key={openEntry.id} entry={openEntry} onClose={() => setOpenEntry(null)} />}

      <div className="mt-3 flex flex-wrap gap-4 text-xs text-slate-600">
        <Legend cls="bg-emerald-400" label="Urlaub genehmigt" />
        <Legend cls={PENDING_BG} label="Urlaub beantragt" />
        <Legend cls="bg-[linear-gradient(to_right,#34d399_50%,transparent_50%)]" label="halber Tag" />
        {canSeeSickness ? <Legend cls="bg-rose-300" label="krank" /> : <Legend cls="bg-slate-300" label="abwesend" />}
        <Legend cls="bg-brand-100" label="Schließzeit" />
        <Legend cls="bg-sky-100" label="Feiertag" />
        <Legend cls="bg-slate-100" label="Wochenende" />
        <Legend cls={NON_WORKING_BG} label="kein Arbeitstag (Teilzeit)" />
      </div>
    </>
  );
}

function DayCell({
  d,
  row,
  baseClass,
  off,
  editable,
  selected,
  onDown,
  onEnter,
}: {
  d: string;
  row: Row;
  baseClass: string;
  off: boolean;
  editable: boolean;
  selected: boolean;
  onDown: (entry: CalendarEntry | undefined) => void;
  onEnter: () => void;
}) {
  const look = cellLook(d, row, baseClass, off);
  const e = look.entry;
  const cls = selected ? 'bg-brand-300 outline-2 -outline-offset-2 outline-brand-600' : look.cls;
  const style = selected ? undefined : look.style;
  const title = look.title;

  return (
    <td
      className={`h-7 border-l border-slate-100 ${cls} ${editable ? 'cursor-cell hover:outline-2 hover:-outline-offset-2 hover:outline-brand-500' : ''}`}
      style={style}
      title={title}
      onPointerDown={
        editable
          ? (ev) => {
              if (ev.button !== 0) return;
              ev.preventDefault();
              // release the pointer capture, so that neighbouring cells get pointerenter while dragging
              (ev.target as Element).releasePointerCapture?.(ev.pointerId);
              onDown(e);
            }
          : undefined
      }
      onPointerEnter={editable ? onEnter : undefined}
    />
  );
}

function Legend({ cls, label }: { cls: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={`inline-block h-3 w-3 rounded-sm border border-slate-200 ${cls}`} />
      {label}
    </span>
  );
}

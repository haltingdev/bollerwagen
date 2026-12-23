import type { CalendarEntry, Closure } from '../../api';
import { eachDay, fmtDays, fmtSpan, isWeekend, MONTHS, todayIso } from '../../lib/dates';
import { cellLook, type Row } from './calendarCells';

/**
 * Year view of the team calendar: a narrow strip per person across all 365 days, so that closures, vacation and
 * shortages are visible at a glance. A click on an entry opens it, a click on a free day or month goes to the month.
 */
export function YearView({
  year,
  rows,
  isClosure,
  isHoliday,
  dayTitle,
  closures,
  onOpenEntry,
  onOpenMonth,
}: {
  year: number;
  rows: Row[];
  isClosure: (d: string) => boolean;
  isHoliday: (d: string) => boolean;
  dayTitle: (d: string) => string | undefined;
  closures: Closure[];
  onOpenEntry: (e: CalendarEntry) => void;
  onOpenMonth: (month: number) => void;
}) {
  const days = [...eachDay(`${year}-01-01`, `${year}-12-31`)];
  const today = todayIso();
  const cols = { gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` };
  const monthOf = (d: string) => Number(d.slice(5, 7));
  const isOff = (d: string) => isWeekend(d) || isHoliday(d) || isClosure(d);
  // stronger than in the month, so that closures stand out in narrow columns, too
  const dayClass = (d: string) => (isClosure(d) ? 'bg-brand-200' : isHoliday(d) ? 'bg-sky-200' : isWeekend(d) ? 'bg-slate-100' : '');
  const kitaClass = (d: string) => (isClosure(d) ? 'bg-brand-500' : isHoliday(d) ? 'bg-sky-400' : '');

  // how many are away on a working day (vacation, time off in lieu, sick), to spot shortages
  const away = days.map((d) => {
    const names: string[] = [];
    for (const row of rows) if (cellLook(d, row, '', isOff(d)).counts) names.push(row.name);
    return names;
  });
  const maxAway = Math.max(1, ...away.map((n) => n.length));
  const yearClosures = closures.filter((c) => c.startDate <= `${year}-12-31` && c.endDate >= `${year}-01-01`);

  return (
    <>
      <div className="card overflow-x-auto p-0">
        <div className="min-w-[900px] text-xs">
          {/* Month headers */}
          <div className="flex border-b border-slate-200">
            <div className="sticky left-0 z-10 w-36 shrink-0 bg-white px-3 py-2 font-medium text-slate-500">Mitarbeiter</div>
            <div className="grid flex-1" style={cols}>
              {MONTHS.map((name, i) => {
                const len = days.filter((d) => monthOf(d) === i + 1).length;
                return (
                  <button
                    key={name}
                    className="border-l border-slate-200 px-1 py-2 text-left font-medium text-slate-600 hover:bg-slate-50 hover:text-brand-700"
                    style={{ gridColumn: `span ${len}` }}
                    onClick={() => onOpenMonth(i + 1)}
                    title={`${name} ${year} öffnen`}
                  >
                    {name.slice(0, 3)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Closures and public holidays as a row of their own */}
          <div className="flex border-b border-slate-100">
            <div className="sticky left-0 z-10 w-36 shrink-0 bg-white px-3 py-1.5 text-slate-500">Kita</div>
            <div className="grid flex-1" style={cols}>
              {days.map((d) => (
                <div
                  key={d}
                  title={dayTitle(d)}
                  className={`h-6 ${monthStart(d)} ${kitaClass(d)} ${d === today ? 'outline-1 -outline-offset-1 outline-brand-600' : ''}`}
                />
              ))}
            </div>
          </div>

          {rows.map((row) => (
            <div key={row.userId} className="flex border-b border-slate-100">
              <div className="sticky left-0 z-10 w-36 shrink-0 truncate bg-white px-3 py-1.5 font-medium">{row.name}</div>
              <div className="grid flex-1" style={cols}>
                {days.map((d) => {
                  const look = cellLook(d, row, dayClass(d), isOff(d));
                  const e = look.entry;
                  return (
                    <div
                      key={d}
                      className={`h-6 cursor-pointer ${monthStart(d)} ${look.cls}`}
                      style={look.style}
                      title={look.title ?? dayTitle(d)}
                      onClick={() => (e && e.kind !== 'absent' ? onOpenEntry(e) : onOpenMonth(monthOf(d)))}
                    />
                  );
                })}
              </div>
            </div>
          ))}

          {/* Shortages: number of people away per day */}
          {rows.length > 1 && (
            <div className="flex">
              <div className="sticky left-0 z-10 w-36 shrink-0 bg-white px-3 py-1.5 text-slate-500">Abwesend</div>
              <div className="grid flex-1" style={cols}>
                {away.map((names, i) => (
                  <div
                    key={days[i]}
                    className={`h-6 ${monthStart(days[i]!)} ${names.length ? 'bg-rose-500' : ''}`}
                    style={names.length ? { opacity: 0.15 + (0.85 * names.length) / maxAway } : undefined}
                    title={names.length ? `${names.length} weg: ${names.join(', ')}` : undefined}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <section className="card mt-4">
        <h2 className="mb-2 font-semibold text-slate-900">Schließzeiten {year}</h2>
        {yearClosures.length ? (
          <ul className="divide-y divide-slate-100 text-sm">
            {yearClosures.map((c) => (
              <li key={c.id} className="flex flex-wrap justify-between gap-2 py-2">
                <span className="font-medium text-slate-800">{c.name}</span>
                <span className="text-slate-600">
                  {fmtSpan(c)} · {fmtDays(c.days)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-slate-500">Keine Schließzeiten in {year} eingetragen.</p>
        )}
      </section>
    </>
  );
}

/** thin line at the start of a month */
const monthStart = (d: string) => (d.endsWith('-01') ? 'border-l border-slate-300' : '');

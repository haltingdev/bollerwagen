import type { CalendarItem } from '../../api';
import { addDays, eachDay, mondayOf, MONTHS, todayIso } from '../../lib/dates';
import { KIND, KIND_ORDER } from './kinds';

/**
 * Year view: twelve small months. Closures and public holidays colour the day, other entries appear as dots.
 * A click on a day or month opens the month.
 */
export function YearGrid({ year, items, onOpenMonth }: { year: number; items: CalendarItem[]; onOpenMonth: (month: number) => void }) {
  const today = todayIso();
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
      {MONTHS.map((name, i) => {
        const m = i + 1;
        const first = `${year}-${String(m).padStart(2, '0')}-01`;
        const last = new Date(Date.UTC(year, m, 0)).toISOString().slice(0, 10);
        const days = [...eachDay(mondayOf(first), addDays(mondayOf(last), 6))];
        return (
          <section key={name} className="card p-3">
            <button className="font-display mb-2 text-sm font-semibold text-slate-900 hover:text-brand-700" onClick={() => onOpenMonth(m)}>
              {name}
            </button>
            <div className="grid grid-cols-7 text-center text-[11px]">
              {['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map((d) => (
                <div key={d} className="pb-1 font-medium text-slate-500">
                  {d}
                </div>
              ))}
              {days.map((d, idx) => {
                if (d.slice(0, 7) !== first.slice(0, 7)) return <div key={d} />;
                const dayItems = items.filter((it) => it.startDate <= d && it.endDate >= d);
                const closed = dayItems.some((it) => it.kind === 'schliesszeit');
                const holiday = dayItems.some((it) => it.kind === 'feiertag');
                const dots = KIND_ORDER.filter((k) => k !== 'schliesszeit' && k !== 'feiertag' && dayItems.some((it) => it.kind === k));
                const weekend = idx % 7 >= 5;
                return (
                  <button
                    key={d}
                    onClick={() => onOpenMonth(m)}
                    title={dayItems.length ? dayItems.map((it) => it.title).join('\n') : undefined}
                    className={`flex h-9 flex-col items-center justify-start rounded pt-1 hover:ring-1 hover:ring-brand-300 ${
                      closed ? 'bg-sky-100 text-sky-900' : holiday ? 'bg-violet-100 text-violet-900' : weekend ? 'text-slate-400' : 'text-slate-700'
                    }`}
                  >
                    <span className={`inline-flex size-5 items-center justify-center rounded-full leading-none ${d === today ? 'tone-strong font-semibold' : ''}`}>
                      {Number(d.slice(8))}
                    </span>
                    {dots.length > 0 && (
                      <span className="mt-0.5 flex gap-0.5">
                        {dots.slice(0, 3).map((k) => (
                          <span key={k} className={`size-1 rounded-full ${KIND[k].dot}`} />
                        ))}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

import { Link } from '@tanstack/react-router';
import { AlertTriangle, BellOff, BellRing, CalendarHeart, Check, ChevronLeft, ChevronRight, Eye, EyeOff, Pencil, RotateCcw, CalendarPlus } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { Group, RosterAbsence, RosterShift, RosterWeek } from '../../api';
import { Avatar, Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { fmtDate, isValidIsoDate, todayIso } from '../../lib/dates';
import { GROUP_COLOR, GroupSelect, useGroups } from '../../lib/groups';
import { ShiftEditor } from './ShiftEditor';
import {
  addDays,
  fmtHours,
  fmtTime,
  isoWeekNumber,
  mondayOf,
  shiftMinutes,
  useTemplate,
  useWeek,
  useWeekActions,
  WEEKDAY_NAMES,
} from './queries';

export function WeekPage() {
  return (
    <RequirePermission perm="roster.view">
      <Week />
    </RequirePermission>
  );
}

/** Week from ?woche=YYYY-MM-DD (link in emails), otherwise the current week */
function initialWeek() {
  const q = new URLSearchParams(window.location.search).get('woche');
  return q && isValidIsoDate(q) ? mondayOf(q) : mondayOf(todayIso());
}

const STATUS = {
  vorlage: { label: 'Noch nicht angelegt', cls: 'tone-neutral', hint: 'Vorschau aus der Vorlage – nur für Leitung und Vorstand sichtbar.' },
  entwurf: { label: 'Entwurf', cls: 'tone-warning', hint: 'Nur für Leitung und Vorstand sichtbar. Veröffentlichen benachrichtigt alle Mitarbeiter.' },
  veroeffentlicht: { label: 'Veröffentlicht', cls: 'tone-success', hint: 'Für alle sichtbar. Bei Änderungen werden die Betroffenen benachrichtigt.' },
} as const;

export const ABSENCE: Record<RosterAbsence['kind'], { label: string; cls: string }> = {
  krank: { label: 'krank', cls: 'tone-danger' },
  urlaub: { label: 'Urlaub', cls: 'tone-success' },
  urlaub_halb: { label: '½ Urlaub', cls: 'tone-success ring-1 ring-inset ring-success-line' },
  beantragt: { label: 'Urlaub beantragt', cls: 'tone-warning' },
  schliesszeit: { label: 'Schließzeit', cls: 'tone-info' },
  feiertag: { label: 'Feiertag', cls: 'tone-accent' },
  frei: { label: 'frei', cls: 'tone-muted' },
  abwesend: { label: 'nicht da', cls: 'tone-muted' },
};

/** Absences that conflict with a shift */
const BLOCKING = new Set<RosterAbsence['kind']>(['urlaub', 'schliesszeit', 'feiertag', 'frei', 'abwesend']);

function Week() {
  const [weekStart, setWeekStart] = useState(initialWeek);
  const week = useWeek(weekStart);
  const canEdit = !!week.data?.canEdit;
  const template = useTemplate(canEdit);
  const actions = useWeekActions(weekStart);
  const [sel, setSel] = useState<{ userId: number; date: string } | null>(null);
  const [groupFilter, setGroupFilter] = useState<number | null>(null);
  const hasGroups = !!useGroups().data?.length;

  const go = (ws: string) => {
    setWeekStart(ws);
    setSel(null);
    window.history.replaceState(null, '', `?woche=${ws}`);
  };
  const kw = isoWeekNumber(weekStart);
  const range = `${fmtDate(weekStart).slice(0, 6)} – ${fmtDate(addDays(weekStart, 4))}`;

  return (
    <>
      <PageHeader
        title="Dienstplan"
        description={canEdit ? 'Woche aus der Vorlage anlegen, Tage anpassen (auf eine Zelle klicken) und veröffentlichen.' : 'Wer arbeitet wann in dieser Woche.'}
      >
        <button className="btn-secondary size-9 px-0" onClick={() => go(addDays(weekStart, -7))} aria-label="Vorige Woche">
          <ChevronLeft className="size-4" />
        </button>
        <div className="min-w-44 text-center">
          <div className="font-display text-base font-semibold text-slate-900">KW {kw}</div>
          <div className="text-xs text-slate-500">{range}</div>
        </div>
        <button className="btn-secondary size-9 px-0" onClick={() => go(addDays(weekStart, 7))} aria-label="Nächste Woche">
          <ChevronRight className="size-4" />
        </button>
        {weekStart !== mondayOf(todayIso()) && (
          <button className="btn-ghost" onClick={() => go(mondayOf(todayIso()))}>
            Heute
          </button>
        )}
        {hasGroups && <GroupSelect value={groupFilter} onChange={setGroupFilter} emptyLabel="Alle Gruppen" className="input w-auto" />}
      </PageHeader>

      {week.isPending ? (
        <Loading />
      ) : week.error ? (
        <ErrorText error={week.error} />
      ) : week.data ? (
        <>
          <StatusBar data={week.data} actions={actions} />
          {!canEdit && week.data.status !== 'veroeffentlicht' ? (
            <div className="card">
              <Empty>Der Dienstplan für KW {kw} ist noch nicht veröffentlicht.</Empty>
            </div>
          ) : (
            <Grid
              data={week.data}
              groupFilter={groupFilter}
              selected={sel}
              onSelect={canEdit ? setSel : undefined}
              onToggleHelper={canEdit ? (slotId, needed) => actions.helperNeeded.mutate({ slotId, needed }) : undefined}
            />
          )}
          {sel && canEdit && (
            <DayEditor
              key={`${sel.userId}-${sel.date}`}
              data={week.data}
              sel={sel}
              templateShifts={(template.data?.shifts ?? []).filter(
                (t) => t.userId === sel.userId && t.weekday === week.data!.days.indexOf(sel.date) + 1,
              )}
              actions={actions}
              onClose={() => setSel(null)}
            />
          )}
          {canEdit && <HoursSection data={week.data} />}
        </>
      ) : null}
    </>
  );
}

function StatusBar({ data, actions }: { data: RosterWeek; actions: ReturnType<typeof useWeekActions> }) {
  const s = STATUS[data.status];
  const busy = actions.create.isPending || actions.publish.isPending || actions.reset.isPending;
  if (!data.canEdit && data.status !== 'veroeffentlicht') return null;
  return (
    <div className="card mb-4 flex flex-wrap items-center gap-3 py-3">
      <span className={`badge ${s.cls}`}>{s.label}</span>
      {data.canEdit && <span className="min-w-0 flex-1 text-sm text-slate-500">{s.hint}</span>}
      {data.canEdit && (
        <div className="flex flex-wrap gap-2">
          {data.status === 'vorlage' && (
            <button className="btn-primary" disabled={busy} onClick={() => actions.create.mutate()}>
              <CalendarPlus className="size-4" />
              Woche aus Vorlage anlegen
            </button>
          )}
          {data.status !== 'vorlage' && (
            <button
              className="btn-ghost"
              disabled={busy}
              onClick={() => confirm('Alle Änderungen dieser Woche verwerfen und neu aus der Vorlage anlegen?') && actions.reset.mutate()}
            >
              <RotateCcw className="size-4" />
              Neu aus Vorlage
            </button>
          )}
          {data.status === 'entwurf' && (
            <button className="btn-primary" disabled={busy} onClick={() => actions.publish.mutate(true)}>
              <Eye className="size-4" />
              Veröffentlichen
            </button>
          )}
          {data.status === 'veroeffentlicht' && (
            <button className="btn-secondary" disabled={busy} onClick={() => actions.publish.mutate(false)}>
              <EyeOff className="size-4" />
              Zurückziehen
            </button>
          )}
        </div>
      )}
      <ErrorText error={actions.create.error ?? actions.publish.error ?? actions.reset.error ?? actions.helperNeeded.error} />
    </div>
  );
}

/** Coloured dot of the group a shift counts for (the group set, otherwise the home group) */
export function ShiftGroupDot({
  shift,
  person,
  groupsById,
}: {
  shift: { groupId: number | null };
  person: { groups: { groupId: number; kind: string }[] };
  groupsById: Map<number, Group>;
}) {
  const id = effectiveGroup(shift, person);
  const g = id ? groupsById.get(id) : undefined;
  if (!g) return null;
  const deviating = shift.groupId != null && !person.groups.some((x) => x.kind === 'stamm' && x.groupId === shift.groupId);
  return (
    <span
      className={`size-2 shrink-0 rounded-full ring-1 ring-white ${GROUP_COLOR[g.color].dot}`}
      title={deviating ? `Gruppe ${g.name} (abweichend von der Stammgruppe)` : `Gruppe ${g.name}`}
      aria-label={`Gruppe ${g.name}`}
    />
  );
}

/** Group of a shift: set explicitly, otherwise the person's home group */
export function effectiveGroup(s: { groupId: number | null }, person: { groups: { groupId: number; kind: string }[] }) {
  return s.groupId ?? person.groups.find((g) => g.kind === 'stamm')?.groupId ?? null;
}

function Grid({
  data,
  groupFilter,
  selected,
  onSelect,
  onToggleHelper,
}: {
  data: RosterWeek;
  groupFilter: number | null;
  selected: { userId: number; date: string } | null;
  onSelect?: (s: { userId: number; date: string }) => void;
  onToggleHelper?: (slotId: number, needed: boolean) => void;
}) {
  const today = todayIso();
  const byCell = useMemo(() => {
    const m = new Map<string, RosterShift[]>();
    for (const s of data.shifts) {
      const k = `${s.userId}|${s.date}`;
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(s);
    }
    return m;
  }, [data.shifts]);
  const absence = (userId: number, date: string) => data.absences.find((a) => a.userId === userId && a.date === date);
  const minutes = (list: RosterShift[]) => list.reduce((sum, s) => sum + shiftMinutes(s), 0);
  const groupsById = new Map((useGroups(true).data ?? []).map((g) => [g.id, g]));
  const [eventsHidden, setEventsHidden] = useState(loadEventsHidden);
  const toggleEvents = () => {
    setEventsHidden(!eventsHidden);
    try {
      localStorage.setItem(EVENTS_KEY, eventsHidden ? '0' : '1');
    } catch {
      /* without storage the choice only lasts until the reload */
    }
  };
  // events: with a group filter only those for the whole kita and for the group
  const events = data.events.filter((e) => !groupFilter || e.groupIds.length === 0 || e.groupIds.includes(groupFilter));

  // group filter: the group's team plus everyone with a shift there this week
  const staff = groupFilter
    ? data.staff.filter(
        (p) =>
          p.groups.some((g) => g.groupId === groupFilter) ||
          data.shifts.some((s) => s.userId === p.id && effectiveGroup(s, p) === groupFilter),
      )
    : data.staff;
  // with a filter only shifts in this group count
  const cellShifts = (p: (typeof data.staff)[number], d: string) =>
    (byCell.get(`${p.id}|${d}`) ?? []).filter((s) => !groupFilter || effectiveGroup(s, p) === groupFilter);

  if (data.staff.length === 0) return <div className="card"><Empty>Keine Mitarbeiter angelegt.</Empty></div>;
  if (staff.length === 0) return <div className="card"><Empty>Niemand aus dieser Gruppe hat in dieser Woche Dienst.</Empty></div>;

  return (
    <div className="card overflow-x-auto p-0">
      <table className="w-full min-w-[640px] border-collapse text-sm">
        <thead>
          <tr className="border-b border-slate-200">
            <th className="px-4 py-3 text-left text-xs font-medium text-slate-500">Mitarbeiter</th>
            {data.days.map((d, i) => (
              <th key={d} className={`px-2 py-3 text-left font-normal ${d === today ? 'bg-brand-50/60' : ''}`}>
                <div className={`text-xs font-medium ${d === today ? 'text-brand-700' : 'text-slate-500'}`}>
                  {WEEKDAY_NAMES[i + 1]!.slice(0, 2)}
                </div>
                <div className={`text-sm font-semibold ${d === today ? 'text-brand-700' : 'text-slate-700'}`}>{fmtDate(d).slice(0, 6)}</div>
              </th>
            ))}
            <th className="w-14 px-3 py-3 text-right text-xs font-medium text-slate-500">Std.</th>
          </tr>
        </thead>
        <tbody>
          {events.length > 0 && (
            <EventsRow days={data.days} events={events} hidden={eventsHidden} onToggle={toggleEvents} groupsById={groupsById} />
          )}
          {staff.map((p) => {
            const week = data.days.flatMap((d) => cellShifts(p, d));
            const homeGroups = p.groups.filter((g) => g.kind === 'stamm').map((g) => groupsById.get(g.groupId)).filter(Boolean);
            return (
              <tr key={p.id} className="border-b border-slate-100 last:border-b-0">
                <td className="px-4 py-2">
                  <span className="flex items-center gap-2.5 leading-tight font-medium text-slate-800">
                    <span className="hidden xl:inline-flex">
                    <Avatar name={p.name} size="sm" />
                  </span>
                    <span>
                      {p.name}
                      {homeGroups.length > 0 && (
                        <span className="mt-0.5 flex flex-wrap gap-1">
                          {homeGroups.map((g) => (
                            <span key={g!.id} className={`inline-flex items-center gap-1 text-[11px] font-normal text-slate-500`}>
                              <span className={`size-1.5 rounded-full ${GROUP_COLOR[g!.color].dot}`} />
                              {g!.name}
                            </span>
                          ))}
                        </span>
                      )}
                    </span>
                  </span>
                </td>
                {data.days.map((d) => {
                  const shifts = cellShifts(p, d);
                  const abs = absence(p.id, d);
                  const conflict = shifts.length > 0 && !!abs && BLOCKING.has(abs.kind);
                  const isSel = selected?.userId === p.id && selected.date === d;
                  const content = (
                    <div className="flex min-h-12 flex-col items-start justify-center gap-1">
                      {shifts.map((s, i) => (
                        <span
                          key={s.id ?? i}
                          title={s.note ?? undefined}
                          className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${
                            conflict ? 'tone-danger ring-1 ring-danger-line ring-inset' : 'tone-brand'
                          }`}
                        >
                          {conflict && <AlertTriangle className="size-3" />}
                          {fmtTime(s.start)}–{fmtTime(s.end)}
                          <ShiftGroupDot shift={s} person={p} groupsById={groupsById} />
                          {s.note && <span className="size-1.5 rounded-full bg-current opacity-60" />}
                        </span>
                      ))}
                      {abs && (
                        <span
                          title={'label' in abs ? abs.label : undefined}
                          className={`inline-flex rounded-md px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${ABSENCE[abs.kind].cls}`}
                        >
                          {ABSENCE[abs.kind].label}
                        </span>
                      )}
                    </div>
                  );
                  return (
                    <td key={d} className={`px-1 py-1 align-top ${d === today ? 'bg-brand-50/40' : ''}`}>
                      {onSelect ? (
                        <button
                          type="button"
                          onClick={() => onSelect({ userId: p.id, date: d })}
                          className={`group relative w-full cursor-pointer rounded-xl px-1 py-1 text-left ring-brand-200 transition hover:bg-brand-50/50 hover:ring-1 ${isSel ? 'bg-brand-50 ring-2 ring-brand-400' : ''}`}
                          aria-label={`${p.name}, ${WEEKDAY_NAMES[data.days.indexOf(d) + 1]} bearbeiten`}
                        >
                          <Pencil className="absolute top-1.5 right-1.5 size-3 text-brand-500 opacity-0 transition group-hover:opacity-100" />
                          {content}
                          {shifts.length === 0 && !abs && (
                            <span className="absolute inset-0 hidden items-center justify-center text-xs font-medium text-brand-700 group-hover:flex">+ Dienst</span>
                          )}
                        </button>
                      ) : (
                        <div className="px-1.5 py-1">{content}</div>
                      )}
                    </td>
                  );
                })}
                <td className="px-3 py-2 text-right font-semibold whitespace-nowrap text-slate-700">{fmtHours(minutes(week))}</td>
              </tr>
            );
          })}
          {data.helpers.some((h) => !groupFilter || !h.groupId || h.groupId === groupFilter) && (
            <tr className="border-t border-dashed border-slate-300 bg-slate-50/50">
              <td className="px-4 py-2 align-top">
                <span className="text-xs font-semibold text-slate-700">Aushilfe Familien</span>
                <span className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[11px] text-slate-500" aria-label="Legende">
                  <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-slate-300" />eingetragen</span>
                  <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-warning" />angefragt</span>
                  <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-brand-500" />bestätigt</span>
                </span>
              </td>
              {data.days.map((d) => (
                <td key={d} className="px-1.5 py-1.5 align-top">
                  <div className="flex flex-col gap-1">
                    {data.helpers
                      .filter((h) => h.date === d && (!groupFilter || !h.groupId || h.groupId === groupFilter))
                      .map((h) => (
                        <HelperChip
                          key={h.slotId}
                          h={h}
                          group={h.groupId ? groupsById.get(h.groupId) : undefined}
                          past={d < today}
                          onToggle={onToggleHelper}
                        />
                      ))}
                  </div>
                </td>
              ))}
              <td />
            </tr>
          )}
        </tbody>
        <tfoot>
          <tr className="border-t border-slate-200 bg-slate-50/60">
            <td className="px-4 py-2.5 text-xs font-semibold text-slate-500">Besetzung <span className="font-normal">(Pers. · Std.)</span></td>
            {data.days.map((d) => {
              const people = staff.filter((p) => cellShifts(p, d).length > 0);
              const total = people.reduce((sum, p) => sum + minutes(cellShifts(p, d)), 0);
              return (
                <td key={d} className="px-2 py-2.5 text-xs whitespace-nowrap text-slate-500" title={`${people.length} Personen, ${fmtHours(total)} Stunden`}>
                  <span className="font-semibold text-slate-700">{people.length}</span> · {fmtHours(total)} h
                </td>
              );
            })}
            <td className="px-3 py-2.5 text-right text-xs font-semibold whitespace-nowrap text-slate-700">
              {fmtHours(staff.reduce((sum, p) => sum + minutes(data.days.flatMap((d) => cellShifts(p, d))), 0))}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

const EVENTS_KEY = 'kita.dienstplan.termine-ausgeblendet';
function loadEventsHidden() {
  try {
    return localStorage.getItem(EVENTS_KEY) === '1';
  } catch {
    return false;
  }
}

type RosterEvent = RosterWeek['events'][number];

/** Row above the team: events and visits from the calendar, can be hidden (remembered per device) */
function EventsRow({
  days,
  events,
  hidden,
  onToggle,
  groupsById,
}: {
  days: string[];
  events: RosterEvent[];
  hidden: boolean;
  onToggle: () => void;
  groupsById: Map<number, Group>;
}) {
  if (hidden)
    return (
      <tr className="border-b border-slate-100">
        <td colSpan={days.length + 2} className="px-4 py-1.5">
          <button className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-slate-800" onClick={onToggle}>
            <Eye className="size-3.5" />
            {events.length === 1 ? '1 Termin' : `${events.length} Termine`} ausgeblendet – einblenden
          </button>
        </td>
      </tr>
    );
  return (
    <tr className="border-b border-slate-200 bg-slate-50/50">
      <td className="px-4 py-2 align-top">
        <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-600">
          <CalendarHeart className="size-3.5" />
          Termine
        </span>
        <button className="mt-1 inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-800" onClick={onToggle}>
          <EyeOff className="size-3" />
          ausblenden
        </button>
      </td>
      {days.map((d) => (
        <td key={d} className="px-1.5 py-1.5 align-top">
          <div className="flex flex-col gap-1">
            {events
              .filter((e) => e.startDate <= d && e.endDate >= d)
              .map((e) => {
                const time = !e.allDay && e.startDate === d && e.startTime ? `${fmtTime(e.startTime)}${e.endTime ? `–${fmtTime(e.endTime)}` : ''} ` : '';
                const groups = e.groupIds.map((id) => groupsById.get(id)).filter(Boolean);
                const body = (
                  <>
                    <span className="min-w-0">
                      {time && <span className="font-semibold">{time}</span>}
                      {e.title}
                    </span>
                    {groups.map((g) => (
                      <span key={g!.id} className={`size-1.5 shrink-0 rounded-full ${GROUP_COLOR[g!.color].dot}`} title={`Gruppe ${g!.name}`} />
                    ))}
                  </>
                );
                const cls = `flex items-center gap-1 rounded-lg px-2 py-0.5 text-xs leading-snug [overflow-wrap:anywhere] ${
                  e.kind === 'hospitation' ? 'bg-rose-50 text-rose-900' : 'tone-brand'
                }`;
                const title = [e.title, e.location].filter(Boolean).join(' · ');
                return e.ref?.type === 'event' ? (
                  <Link key={e.id} to={`/kalender?termin=${e.ref.id}`} className={`${cls} hover:underline`} title={title}>
                    {body}
                  </Link>
                ) : (
                  <span key={e.id} className={cls} title={title}>
                    {body}
                  </span>
                );
              })}
          </div>
        </td>
      ))}
      <td />
    </tr>
  );
}

/** Deviation from which the plan counts as too high/too low (minutes) */
const HOURS_TOLERANCE = 30;

/** "+1:30" / "−0:45" */
const fmtDiff = (m: number) => `${m > 0 ? '+' : m < 0 ? '−' : '±'}${fmtHours(Math.abs(m))}`;

/** Reasons why the target time is below the weekly working time (or soon could be) */
function absenceSummary(absences: RosterAbsence[]) {
  const count = new Map<string, number>();
  const add = (label: string, n = 1) => count.set(label, (count.get(label) ?? 0) + n);
  for (const a of absences) {
    if (a.kind === 'urlaub') add(a.label === 'Überstundenabbau' ? 'Überstundenabbau' : 'Urlaub');
    else if (a.kind === 'urlaub_halb') add(a.label === 'Überstundenabbau' ? 'Überstundenabbau' : 'Urlaub', 0.5);
    else if (a.kind === 'krank') add('krank');
    else if (a.kind === 'feiertag') add('Feiertag');
    else if (a.kind === 'schliesszeit') add('Schließzeit');
    else if (a.kind === 'beantragt') add('Urlaub beantragt');
  }
  return [...count].map(([label, n]) => `${String(n).replace('.', ',')} ${n === 1 ? 'Tag' : 'Tage'} ${label}`);
}

/**
 * Hours of the week per person: target time (weekly working time less vacation, sickness, public holidays …)
 * against the hours planned in the roster, with time tracking also the logged time.
 */
function HoursSection({ data }: { data: RosterWeek }) {
  const rows = data.staff.map((p) => {
    const h = data.hours.find((x) => x.userId === p.id);
    const planned = data.shifts.filter((s) => s.userId === p.id).reduce((sum, s) => sum + shiftMinutes(s), 0);
    const target = h?.targetMinutes ?? null;
    const diff = target === null ? null : planned - target;
    const reasons = absenceSummary(data.absences.filter((a) => a.userId === p.id));
    const pending = data.absences.some((a) => a.userId === p.id && a.kind === 'beantragt');
    const state: 'missing' | 'over' | 'under' | 'ok' =
      target === null ? 'missing' : diff! > HOURS_TOLERANCE ? 'over' : diff! < -HOURS_TOLERANCE ? 'under' : 'ok';
    return { p, h, planned, target, diff, reasons, pending, state };
  });
  const logging = data.hours.some((h) => h.workedMinutes !== null);
  const warnings = rows.filter((r) => r.state === 'over' || r.state === 'under').length;
  const missing = rows.filter((r) => r.state === 'missing').length;
  if (rows.length === 0) return null;

  return (
    <section className="mt-6">
      <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="font-display text-base font-semibold text-slate-900">Stunden der Woche</h2>
        <span className="text-sm text-slate-500">
          {warnings > 0 ? (
            <span className="font-medium text-warning-strong">
              {warnings === 1 ? '1 Person weicht' : `${warnings} Personen weichen`} mehr als {HOURS_TOLERANCE} Min. vom Soll ab
            </span>
          ) : missing < rows.length ? (
            'Planung passt zum Soll'
          ) : null}
          {missing > 0 && <> · {missing === 1 ? '1 Person' : `${missing} Personen`} ohne Wochenstunden</>}
        </span>
      </div>
      <div className="card overflow-x-auto p-0">
        <table className="w-full min-w-[640px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
              <th className="px-4 py-2.5 text-left font-medium">Mitarbeiter</th>
              <th className="px-3 py-2.5 text-right font-medium" title="Vertragliche Wochenarbeitszeit">Vertrag</th>
              <th className="px-3 py-2.5 text-right font-medium" title="Wochenarbeitszeit abzüglich Urlaub, Krankheit, Feiertagen und Schließzeit">Soll</th>
              <th className="px-3 py-2.5 text-right font-medium">Geplant</th>
              <th className="px-3 py-2.5 text-right font-medium">Differenz</th>
              {logging && <th className="px-3 py-2.5 text-right font-medium" title="Protokollierte Arbeitszeit dieser Woche">Erfasst</th>}
              <th className="px-4 py-2.5 text-left font-medium">Berücksichtigt</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ p, h, planned, target, diff, reasons, pending, state }) => (
              <tr key={p.id} className="border-b border-slate-100 last:border-b-0">
                <td className="px-4 py-2 font-medium text-slate-800">{p.name}</td>
                <td className="px-3 py-2 text-right whitespace-nowrap text-slate-500 tabular-nums">
                  {h?.weeklyMinutes != null ? fmtHours(h.weeklyMinutes) : '–'}
                </td>
                <td className="px-3 py-2 text-right whitespace-nowrap text-slate-700 tabular-nums">{target !== null ? fmtHours(target) : '–'}</td>
                <td className="px-3 py-2 text-right font-semibold whitespace-nowrap text-slate-800 tabular-nums">{fmtHours(planned)}</td>
                <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">
                  {state === 'missing' ? (
                    <span className="text-xs text-slate-500">Wochenstunden fehlen</span>
                  ) : state === 'ok' ? (
                    <span className="text-slate-500">{fmtDiff(diff!)}</span>
                  ) : (
                    <span
                      className="inline-flex items-center gap-1 rounded-lg tone-warning px-2 py-0.5 text-xs font-semibold"
                      title={state === 'over' ? 'Mehr Stunden geplant als Soll' : 'Weniger Stunden geplant als Soll'}
                    >
                      <AlertTriangle className="size-3" />
                      {fmtDiff(diff!)} {state === 'over' ? 'zu viel' : 'zu wenig'}
                    </span>
                  )}
                </td>
                {logging && (
                  <td className="px-3 py-2 text-right whitespace-nowrap text-slate-500 tabular-nums">
                    {h?.workedMinutes ? fmtHours(h.workedMinutes) : '–'}
                  </td>
                )}
                <td className="px-4 py-2 text-xs text-slate-500">
                  {reasons.length ? reasons.join(', ') : '–'}
                  {pending && <span className="block text-warning-strong">Beantragter Urlaub ist im Soll noch nicht abgezogen.</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {missing > 0 && (
        <p className="mt-2 text-xs text-slate-500">
          Ohne hinterlegte Wochenstunden lässt sich kein Soll berechnen. Eintragen unter{' '}
          <Link to="/urlaub/verwaltung" className="font-medium text-brand-700 hover:underline">Urlaub &amp; Schließzeiten</Link> → Arbeitstage und Wochenstunden.
        </p>
      )}
    </section>
  );
}

type Helper = RosterWeek['helpers'][number];

const HELPER_STATE: Record<Helper['state'], { cls: string; hint: string }> = {
  eingetragen: { cls: 'bg-slate-100 text-slate-600', hint: 'Eingetragen, aber nicht ausdrücklich benötigt' },
  angefragt: { cls: 'tone-warning', hint: 'Wird benötigt – Bestätigung der Familie steht aus' },
  bestaetigt: { cls: 'tone-brand', hint: 'Wird benötigt und ist von der Familie bestätigt' },
};

/** A helper from a family: grey = signed up, yellow = requested, green = confirmed; the lead toggles whether they are needed */
function HelperChip({ h, group, past, onToggle }: { h: Helper; group?: Group; past: boolean; onToggle?: (slotId: number, needed: boolean) => void }) {
  const st = HELPER_STATE[h.state];
  const time = h.startTime ? `${fmtTime(h.startTime)}${h.endTime ? `–${fmtTime(h.endTime)}` : ''}` : '';
  return (
    <div className={`rounded-lg px-2 py-1 text-xs font-medium ${st.cls}`} title={`${h.typeName} · ${st.hint}`}>
      <div className="flex flex-wrap items-center gap-1">
        {time && <span className="font-semibold">{time}</span>}
        {group && <span className={`size-1.5 rounded-full ${GROUP_COLOR[group.color].dot}`} />}
      </div>
      <div className="leading-snug">
        {h.people.length ? (
          h.people.map((p, i) => (
            <span key={i} className="inline-flex items-center gap-0.5">
              {i > 0 && ', '}
              {p.name}
              {h.needed && p.confirmed && <Check className="size-3" aria-label="bestätigt" />}
            </span>
          ))
        ) : (
          <span className="text-warning-strong">noch niemand</span>
        )}
        {h.needed && h.people.length < h.capacity && h.people.length > 0 && <span className="block text-[11px] font-normal">{h.capacity - h.people.length} frei</span>}
      </div>
      {onToggle && !past && (
        <button
          type="button"
          className="mt-1 inline-flex items-center gap-1 text-[11px] font-normal underline-offset-2 hover:underline"
          onClick={() =>
            h.needed
              ? confirm('Aushilfe nicht mehr benötigt? Die eingetragenen Familien werden informiert.') && onToggle(h.slotId, false)
              : confirm('Aushilfe als benötigt markieren? Die eingetragenen Familien werden um Bestätigung gebeten, bei freien Plätzen alle Familien um Hilfe.') && onToggle(h.slotId, true)
          }
        >
          {h.needed ? <BellOff className="size-3" /> : <BellRing className="size-3" />}
          {h.needed ? 'nicht mehr benötigt' : 'wird benötigt'}
        </button>
      )}
    </div>
  );
}

function DayEditor({
  data,
  sel,
  templateShifts,
  actions,
  onClose,
}: {
  data: RosterWeek;
  sel: { userId: number; date: string };
  templateShifts: { start: string; end: string; groupId: number | null }[];
  actions: ReturnType<typeof useWeekActions>;
  onClose: () => void;
}) {
  const person = data.staff.find((s) => s.id === sel.userId);
  const dayName = WEEKDAY_NAMES[data.days.indexOf(sel.date) + 1];
  const title = `${person?.name ?? ''} · ${dayName}, ${fmtDate(sel.date)}`;
  const abs = data.absences.find((a) => a.userId === sel.userId && a.date === sel.date);

  if (data.status === 'vorlage') {
    return (
      <div className="card mt-4 flex flex-wrap items-center gap-3 border-brand-200">
        <span className="flex-1 text-sm text-slate-600">
          <strong className="text-slate-800">{title}</strong> – lege die Woche zuerst aus der Vorlage an, dann kannst du einzelne Tage anpassen.
        </span>
        <button className="btn-primary" disabled={actions.create.isPending} onClick={() => actions.create.mutate()}>
          <CalendarPlus className="size-4" />
          Woche anlegen
        </button>
        <button className="btn-secondary" onClick={onClose}>Schließen</button>
      </div>
    );
  }

  return (
    <ShiftEditor
      title={title}
      description={abs ? `Achtung: ${ABSENCE[abs.kind].label}${'label' in abs && abs.label ? ` (${abs.label})` : ''}` : undefined}
      initial={data.shifts.filter((s) => s.userId === sel.userId && s.date === sel.date).map((s) => ({ start: s.start, end: s.end, note: s.note ?? '', groupId: s.groupId }))}
      withNotes
      presets={templateShifts.length ? [{ label: 'Wie Vorlage', shifts: templateShifts }] : undefined}
      saving={actions.saveDay.isPending}
      error={actions.saveDay.error}
      onSave={(shifts) => actions.saveDay.mutate({ userId: sel.userId, date: sel.date, shifts }, { onSuccess: onClose })}
      onClose={onClose}
    />
  );
}

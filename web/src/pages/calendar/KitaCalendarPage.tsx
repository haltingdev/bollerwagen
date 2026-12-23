import { Calendar, CalendarDays, CalendarPlus, CalendarRange, ChevronLeft, ChevronRight, Eye, EyeOff, List, MapPin, Pencil, Plus, Tag, Trash2, X } from 'lucide-react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AudienceRule, CalendarItem, EventDetail } from '../../api';
import { Comments } from '../../components/Comments';
import { Attachments } from '../../components/Attachments';
import { CalendarFeedCard } from '../../components/CalendarFeedCard';
import { audienceLabel } from '../../components/AudiencePicker';
import { CardHeader, DownloadLink, Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { addDays, eachDay, fmtDate, mondayOf, MONTHS, todayIso } from '../../lib/dates';
import { GROUP_COLOR, GroupSelect, useGroups } from '../../lib/groups';
import { EventForm } from './EventForm';
import { YearGrid } from './YearGrid';
import { KIND, KIND_ORDER } from './kinds';
import { useCalendar, useEvent, useEventActions } from './queries';
import { fmtTime } from '@bollerwagen/shared/time';

export function KitaCalendarPage() {
  return (
    <RequirePermission perm="calendar.view">
      <KitaCalendar />
    </RequirePermission>
  );
}

const PREFS_KEY = 'kita.kalender.filter';
type View = 'month' | 'week' | 'year' | 'list';
type Prefs = { hidden: CalendarItem['kind'][]; groupId: number | null; view: View; tags: string[] };
function loadPrefs(): Prefs {
  try {
    const p: Prefs = { hidden: [], groupId: null, view: 'month', tags: [], ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') };
    // drop remembered filters for kinds that no longer exist
    return { ...p, hidden: p.hidden.filter((k) => k in KIND) };
  } catch {
    return { hidden: [], groupId: null, view: 'month', tags: [] };
  }
}

const pad = (n: number) => String(n).padStart(2, '0');
const timeRange = (i: CalendarItem) => (i.allDay ? '' : `${i.startTime ? fmtTime(i.startTime) : ''}${i.endTime ? `–${fmtTime(i.endTime)}` : ''}`);

function KitaCalendar() {
  const me = useUser();
  const canCreate = can(me, 'events.create', 'events.manage');
  // reference day: the month or week currently shown
  const [cursor, setCursor] = useState(todayIso);
  const ym = { y: Number(cursor.slice(0, 4)), m: Number(cursor.slice(5, 7)) };
  const [prefs, setPrefsState] = useState<Prefs>(loadPrefs);
  const setPrefs = (p: Partial<Prefs>) => {
    const next = { ...prefs, ...p };
    setPrefsState(next);
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };
  const [selected, setSelectedState] = useState<CalendarItem | null>(null);
  const [creating, setCreating] = useState<string | null>(null);
  const [subscribing, setSubscribing] = useState(false);

  // direct link to an event (e.g. from a notification): /kalender?termin=12
  const search = useSearch({ strict: false }) as { termin?: number | string };
  const navigate = useNavigate();
  const linked = useEvent(search.termin ? Number(search.termin) : null);
  useEffect(() => {
    if (!linked.data) return;
    const e = linked.data;
    setCursor(e.startDate);
    setSelectedState(itemFromEvent(e));
  }, [linked.data]);
  const setSelected = (i: CalendarItem | null) => {
    setSelectedState(i);
    if (search.termin) void navigate({ to: '/kalender', search: {}, replace: true });
  };

  // visible range: week Mon–Sun, or whole weeks around the month
  const week = prefs.view === 'week';
  const yearView = prefs.view === 'year';
  const first = `${ym.y}-${pad(ym.m)}-01`;
  const last = new Date(Date.UTC(ym.y, ym.m, 0)).toISOString().slice(0, 10);
  const from = yearView ? `${ym.y}-01-01` : week ? mondayOf(cursor) : mondayOf(first);
  const to = yearView ? `${ym.y}-12-31` : week ? addDays(from, 6) : addDays(mondayOf(last), 6);
  const cal = useCalendar(from, to);

  const items = useMemo(
    () =>
      (cal.data ?? []).filter(
        (i) =>
          !prefs.hidden.includes(i.kind) &&
          (!prefs.groupId || i.groupIds.length === 0 || i.groupIds.includes(prefs.groupId)) &&
          // the tag filter only affects events
          (prefs.tags.length === 0 || i.kind !== 'termin' || i.tags.some((t) => prefs.tags.includes(t))),
      ),
    [cal.data, prefs.hidden, prefs.groupId, prefs.tags],
  );
  const shift = (d: number) => {
    if (week) setCursor(addDays(cursor, 7 * d));
    else if (yearView) setCursor(`${ym.y + d}-${pad(ym.m)}-01`);
    else {
      const t = new Date(ym.y, ym.m - 1 + d, 1);
      setCursor(`${t.getFullYear()}-${pad(t.getMonth() + 1)}-01`);
    }
    setSelectedState(null);
  };
  const unit = week ? 'Woche' : yearView ? 'Jahr' : 'Monat';
  const presentKinds = new Set((cal.data ?? []).map((i) => i.kind));
  const presentTags = [...new Set([...(cal.data ?? []).flatMap((i) => i.tags), ...prefs.tags])].sort((a, b) => a.localeCompare(b, 'de'));

  return (
    <>
      <PageHeader title="Kalender" description="Termine, Schließzeiten und Feiertage, je nach Rolle auch Urlaub und eigene Dienste.">
        <button className="btn-secondary" onClick={() => setSubscribing((v) => !v)} aria-expanded={subscribing}>
          <CalendarPlus className="size-4" />
          Abonnieren
        </button>
        {canCreate && (
          <button className="btn-primary" onClick={() => setCreating(todayIso())}>
            <Plus className="size-4" />
            Termin
          </button>
        )}
      </PageHeader>

      {subscribing && <div className="mb-4"><CalendarFeedCard /></div>}
      {creating && <NewEvent date={creating} onDone={() => setCreating(null)} />}

      <div className="card mb-4 flex flex-wrap items-center gap-3 py-3">
        <div className="flex items-center gap-2">
          <button className="btn-secondary size-9 px-0" onClick={() => shift(-1)} aria-label={week ? 'Vorige Woche' : yearView ? 'Voriges Jahr' : 'Voriger Monat'}>
            <ChevronLeft className="size-4" />
          </button>
          <span className="font-display min-w-36 text-center text-base font-semibold text-slate-900">
            {week ? weekLabel(from, to) : yearView ? ym.y : `${MONTHS[ym.m - 1]} ${ym.y}`}
          </span>
          <button className="btn-secondary size-9 px-0" onClick={() => shift(1)} aria-label={`Nächste${week ? '' : yearView ? 's' : 'r'} ${unit}`}>
            <ChevronRight className="size-4" />
          </button>
          <button className="btn-ghost h-9 px-2.5 text-sm" onClick={() => (setCursor(todayIso()), setSelectedState(null))}>
            Heute
          </button>
        </div>
        <div className="inline-flex max-w-full overflow-x-auto rounded-lg bg-slate-100 p-1 text-sm">
          {VIEWS.map(({ v, label, icon: Icon }) => (
            <button
              key={v}
              onClick={() => setPrefs({ view: v })}
              aria-pressed={prefs.view === v}
              className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-medium sm:px-3 ${prefs.view === v ? 'bg-white shadow-sm' : 'text-slate-500'}`}
            >
              <Icon className="hidden size-4 sm:block" />
              {label}
            </button>
          ))}
        </div>
        <GroupSelect value={prefs.groupId} onChange={(g) => setPrefs({ groupId: g })} emptyLabel="Alle Gruppen" className="input w-auto" />
        <DownloadLink
          className="btn-ghost"
          href={`/api/calendar/export.ics?${new URLSearchParams({ from, to, ...(prefs.groupId ? { groupId: String(prefs.groupId) } : {}) })}`}
          title={`${unit} als Kalenderdatei (.ics) zum Importieren – ${prefs.groupId ? 'Einträge dieser Gruppe und für alle' : 'alle Gruppen'}`}
        >
          ICS
        </DownloadLink>
        <div className="flex flex-wrap gap-1.5 lg:ml-auto">
          {KIND_ORDER.filter((k) => presentKinds.has(k) || prefs.hidden.includes(k)).map((k) => {
            const on = !prefs.hidden.includes(k);
            return (
              <button
                key={k}
                onClick={() => setPrefs({ hidden: on ? [...prefs.hidden, k] : prefs.hidden.filter((x) => x !== k) })}
                aria-pressed={on}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition ${
                  on ? 'border-slate-200 bg-white text-slate-700' : 'border-dashed border-slate-300 text-slate-500 line-through'
                }`}
              >
                <span className={`size-2 rounded-full ${on ? KIND[k].dot : 'bg-slate-300'}`} />
                {KIND[k].label}
              </button>
            );
          })}
        </div>
      </div>

      {presentTags.length > 0 && (
        <div className="-mt-1 mb-4 flex flex-wrap items-center gap-1.5 px-1">
          <span className="mr-1 inline-flex items-center gap-1 text-xs text-slate-500">
            <Tag className="size-3.5" />
            Schlagworte:
          </span>
          {presentTags.map((t) => {
            const on = prefs.tags.includes(t);
            return (
              <button
                key={t}
                aria-pressed={on}
                onClick={() => setPrefs({ tags: on ? prefs.tags.filter((x) => x !== t) : [...prefs.tags, t] })}
                className={`badge transition ${on ? 'tone-strong' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:ring-slate-300'}`}
              >
                {t}
              </button>
            );
          })}
          {prefs.tags.length > 0 && (
            <button className="text-xs text-slate-500 underline" onClick={() => setPrefs({ tags: [] })}>
              alle Termine
            </button>
          )}
        </div>
      )}

      {cal.isPending ? (
        <Loading />
      ) : yearView ? (
        <YearGrid
          year={ym.y}
          items={items}
          onOpenMonth={(m) => {
            setCursor(`${ym.y}-${pad(m)}-01`);
            setPrefs({ view: 'month' });
          }}
        />
      ) : week ? (
        <WeekGrid from={from} items={items} onSelect={setSelected} onAdd={canCreate ? setCreating : undefined} />
      ) : prefs.view === 'month' ? (
        <MonthGrid from={from} to={to} month={ym.m} items={items} onSelect={setSelected} onAdd={canCreate ? setCreating : undefined} />
      ) : (
        <ListView items={items.filter((i) => i.endDate >= first && i.startDate <= last)} onSelect={setSelected} />
      )}
      <ErrorText error={cal.error ?? linked.error} />

      {selected && <ItemPanel key={selected.id} item={selected} onClose={() => setSelected(null)} />}
    </>
  );
}

const VIEWS = [
  { v: 'month', label: 'Monat', icon: CalendarDays },
  { v: 'week', label: 'Woche', icon: CalendarRange },
  { v: 'year', label: 'Jahr', icon: Calendar },
  { v: 'list', label: 'Liste', icon: List },
] as const;

/** ISO week number of a Monday */
function isoWeek(monday: string) {
  const thu = new Date(`${addDays(monday, 3)}T00:00:00Z`);
  return Math.ceil(((thu.getTime() - Date.UTC(thu.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
}

/** "KW 46 · 9.–15. November 2026", across months "KW 1 · 29. Dez. – 4. Jan. 2027" */
function weekLabel(from: string, to: string) {
  const d = (iso: string, opts: Intl.DateTimeFormatOptions) => new Date(`${iso}T00:00:00`).toLocaleDateString('de-DE', opts);
  const span =
    from.slice(0, 7) === to.slice(0, 7)
      ? `${Number(from.slice(8))}.–${d(to, { day: 'numeric', month: 'long', year: 'numeric' })}`
      : `${d(from, { day: 'numeric', month: 'short' })} – ${d(to, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  return `KW ${isoWeek(from)} · ${span}`;
}

/** Week: a column per day, all-day entries at the top, then by time; stacked on narrow screens */
function WeekGrid({ from, items, onSelect, onAdd }: { from: string; items: CalendarItem[]; onSelect: (i: CalendarItem) => void; onAdd?: (date: string) => void }) {
  const days = [...eachDay(from, addDays(from, 6))];
  const today = todayIso();
  const order = (a: CalendarItem, b: CalendarItem) => Number(!a.allDay) - Number(!b.allDay) || (a.startTime ?? '').localeCompare(b.startTime ?? '') || a.title.localeCompare(b.title, 'de');
  return (
    <div className="card grid grid-cols-1 p-0 md:grid-cols-7">
      {days.map((d, i) => {
        const dayItems = items.filter((it) => it.startDate <= d && it.endDate >= d).sort(order);
        const weekend = i >= 5;
        return (
          <div key={d} className={`group flex flex-col border-slate-100 max-md:border-b md:min-h-72 ${i ? 'md:border-l' : ''} ${weekend ? 'bg-slate-50/70' : ''}`}>
            <div className="flex items-center justify-between border-b border-slate-100 px-2 py-2">
              <span className="flex items-baseline gap-1.5">
                <span className="text-xs font-medium text-slate-500">{new Date(`${d}T00:00:00`).toLocaleDateString('de-DE', { weekday: 'short' })}</span>
                <span className={`inline-flex size-7 items-center justify-center rounded-full text-sm font-semibold ${d === today ? 'tone-strong' : 'text-slate-800'}`}>{Number(d.slice(8))}</span>
              </span>
              {onAdd && (
                <button
                  className="inline-flex size-6 items-center justify-center rounded-md text-slate-500 hover:bg-brand-50 hover:text-brand-700 md:hidden md:group-hover:inline-flex"
                  onClick={() => onAdd(d)}
                  aria-label={`Termin am ${fmtDate(d)} anlegen`}
                >
                  <Plus className="size-3.5" />
                </button>
              )}
            </div>
            <div className="space-y-1 p-1.5">
              {dayItems.length === 0 && <p className="px-1 py-1 text-xs text-slate-500 md:hidden">frei</p>}
              {dayItems.map((it) => (
                <button
                  key={it.id}
                  onClick={() => onSelect(it)}
                  className={`block w-full rounded border-l-2 px-1.5 py-1 text-left text-xs hyphens-auto [overflow-wrap:anywhere] ${KIND[it.kind].bar} ${it.status === 'beantragt' ? 'border-dashed opacity-70' : ''}`}
                >
                  <span className="block font-medium">
                    {it.private && <EyeOff className="mr-1 inline size-3 opacity-70" aria-label="nur für Beteiligte" />}
                    {it.title}
                  </span>
                  {((!it.allDay && it.startDate === d) || it.location) && (
                    <span className="block opacity-75">{[!it.allDay && it.startDate === d ? timeRange(it) : null, it.location].filter(Boolean).join(' · ')}</span>
                  )}
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function MonthGrid({
  from,
  to,
  month,
  items,
  onSelect,
  onAdd,
}: {
  from: string;
  to: string;
  month: number;
  items: CalendarItem[];
  onSelect: (i: CalendarItem) => void;
  onAdd?: (date: string) => void;
}) {
  const days = [...eachDay(from, to)];
  const today = todayIso();
  return (
    <div className="card overflow-x-auto p-0">
      <div className="grid min-w-[720px] grid-cols-7">
        {['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map((d) => (
          <div key={d} className="border-b border-slate-200 px-2 py-2 text-xs font-medium text-slate-500">
            {d}
          </div>
        ))}
        {days.map((d, i) => {
          const dayItems = items.filter((it) => it.startDate <= d && it.endDate >= d);
          const inMonth = Number(d.slice(5, 7)) === month;
          const weekend = i % 7 >= 5;
          return (
            <div
              key={d}
              className={`group relative min-h-28 border-b border-slate-100 p-1.5 ${i % 7 ? 'border-l' : ''} ${weekend ? 'bg-slate-50/70' : ''} ${inMonth ? '' : 'opacity-50'}`}
            >
              <div className="mb-1 flex items-center justify-between">
                <span
                  className={`inline-flex size-6 items-center justify-center rounded-full text-xs font-semibold ${
                    d === today ? 'tone-strong' : 'text-slate-600'
                  }`}
                >
                  {Number(d.slice(8))}
                </span>
                {onAdd && (
                  <button
                    className="hidden size-6 items-center justify-center rounded-md text-slate-500 hover:bg-brand-50 hover:text-brand-700 group-hover:inline-flex"
                    onClick={() => onAdd(d)}
                    aria-label={`Termin am ${fmtDate(d)} anlegen`}
                  >
                    <Plus className="size-3.5" />
                  </button>
                )}
              </div>
              <div className="space-y-0.5">
                {dayItems.slice(0, 4).map((it) => (
                  <button
                    key={it.id}
                    onClick={() => onSelect(it)}
                    title={`${it.title}${timeRange(it) ? ` · ${timeRange(it)}` : ''}`}
                    className={`block w-full truncate rounded border-l-2 px-1.5 py-0.5 text-left text-[11px] font-medium ${KIND[it.kind].bar} ${
                      it.status === 'beantragt' ? 'border-dashed opacity-70' : ''
                    }`}
                  >
                    {it.private && <EyeOff className="mr-1 inline size-3 opacity-70" aria-label="nur für Beteiligte" />}
                    {!it.allDay && it.startDate === d && <span className="mr-1 opacity-70">{it.startTime && fmtTime(it.startTime)}</span>}
                    {it.title}
                  </button>
                ))}
                {dayItems.length > 4 && <div className="px-1 text-[11px] text-slate-500">+{dayItems.length - 4} weitere</div>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ListView({ items, onSelect }: { items: CalendarItem[]; onSelect: (i: CalendarItem) => void }) {
  const groups = useGroups(true);
  if (items.length === 0)
    return (
      <div className="card">
        <Empty>Keine Einträge in diesem Monat.</Empty>
      </div>
    );
  const byDate = new Map<string, CalendarItem[]>();
  for (const i of items) byDate.set(i.startDate, [...(byDate.get(i.startDate) ?? []), i]);
  return (
    <div className="card divide-y divide-slate-100 py-1">
      {[...byDate.entries()].map(([date, list]) => (
        <div key={date} className="flex gap-4 py-3">
          <div className="w-16 shrink-0 text-center">
            <div className="text-xs font-medium text-slate-500">
              {new Date(`${date}T00:00:00`).toLocaleDateString('de-DE', { weekday: 'short' })}
            </div>
            <div className="font-display text-xl font-semibold text-slate-900">{Number(date.slice(8))}.</div>
          </div>
          <ul className="flex-1 space-y-1.5">
            {list.map((i) => {
              const K = KIND[i.kind];
              return (
                <li key={i.id}>
                  <button onClick={() => onSelect(i)} className="flex w-full items-start gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-slate-50">
                    <span className={`icon-chip size-8 ${K.bar}`}>
                      <K.icon className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-slate-900">
                        {i.title}
                        {i.private && <EyeOff className="ml-1.5 inline size-3.5 text-slate-500" aria-label="nur für Beteiligte" />}
                        {i.status === 'beantragt' && <span className="ml-1.5 text-xs font-normal text-warning">(beantragt)</span>}
                      </span>
                      <span className="text-xs text-slate-500">
                        {[i.endDate !== i.startDate ? `bis ${fmtDate(i.endDate)}` : null, timeRange(i) || null, i.location].filter(Boolean).join(' · ')}
                      </span>
                      {i.tags.length > 0 && (
                        <span className="mt-1 flex flex-wrap gap-1">
                          {i.tags.map((t) => (
                            <span key={t} className="badge tone-neutral">
                              {t}
                            </span>
                          ))}
                        </span>
                      )}
                    </span>
                    <span className="flex gap-1">
                      {i.groupIds.map((g) => {
                        const gr = groups.data?.find((x) => x.id === g);
                        return gr ? <span key={g} className={`size-2 rounded-full ${GROUP_COLOR[gr.color].dot}`} title={gr.name} /> : null;
                      })}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

function NewEvent({ date, onDone }: { date: string; onDone: () => void }) {
  const { create } = useEventActions();
  return (
    <div className="mb-4">
      <EventForm key={date} defaultDate={date} saving={create.isPending} error={create.error} onSave={(e) => create.mutate(e, { onSuccess: onDone })} onCancel={onDone} />
    </div>
  );
}

function itemFromEvent(e: EventDetail): CalendarItem {
  return {
    id: `event:${e.id}:${e.startDate}`,
    kind: 'termin',
    title: e.title,
    private: e.isPrivate,
    startDate: e.startDate,
    endDate: e.endDate,
    allDay: e.allDay,
    startTime: e.startTime,
    endTime: e.endTime,
    location: e.location,
    groupIds: e.groupIds,
    tags: e.tags,
    ref: { type: 'event', id: e.id },
  } as CalendarItem;
}

/** Details of an entry; events with description and editing */
function ItemPanel({ item, onClose }: { item: CalendarItem; onClose: () => void }) {
  const eventId = item.ref?.type === 'event' ? item.ref.id : null;
  const ev = useEvent(eventId);
  const me = useUser();
  const groups = useGroups(true);
  const { update, remove } = useEventActions();
  const [editing, setEditing] = useState(false);
  const K = KIND[item.kind];
  const ref = useRef<HTMLElement>(null);
  // block body: scrollIntoView returns a promise in newer browsers, and an effect must not return that
  useEffect(() => {
    ref.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, []);

  if (editing && ev.data)
    return (
      <div className="mt-4">
        <EventForm
          initial={ev.data}
          defaultDate={item.startDate}
          saving={update.isPending}
          error={update.error}
          onSave={(json) => update.mutate({ id: ev.data!.id, json }, { onSuccess: () => setEditing(false) })}
          onCancel={() => setEditing(false)}
        />
      </div>
    );

  const range = item.startDate === item.endDate ? fmtDate(item.startDate) : `${fmtDate(item.startDate)} – ${fmtDate(item.endDate)}`;
  return (
    <section ref={ref} className="card mt-4 scroll-mt-20 border-brand-200">
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            <span className={`icon-chip size-8 ${K.bar}`}>
              <K.icon className="size-4" />
            </span>
            {item.title}
          </span>
        }
        description={[range, timeRange(item), item.status === 'beantragt' ? 'beantragt' : null].filter(Boolean).join(' · ')}
      >
        {ev.data?.canEdit && (
          <>
            <button className="btn-secondary" onClick={() => setEditing(true)}>
              <Pencil className="size-4" />
              Bearbeiten
            </button>
            <button
              className="btn-danger"
              disabled={remove.isPending}
              onClick={() =>
                confirm(`„${item.title}“ löschen?${ev.data!.repeat !== 'none' ? ' Alle Wiederholungen werden gelöscht.' : ''}`) &&
                remove.mutate(ev.data!.id, { onSuccess: onClose })
              }
            >
              <Trash2 className="size-4" />
            </button>
          </>
        )}
        <button className="btn-ghost size-8 px-0" onClick={onClose} aria-label="Schließen">
          <X className="size-4" />
        </button>
      </CardHeader>
      <div className="space-y-2 text-sm text-slate-700">
        {item.private && (
          <p className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
            <EyeOff className="size-3.5" />
            Nur sichtbar für Beteiligte
          </p>
        )}
        {item.location && (
          <p className="flex items-center gap-1.5">
            <MapPin className="size-4 text-slate-500" />
            {item.location}
          </p>
        )}
        {ev.data?.description && <p className="whitespace-pre-line">{ev.data.description}</p>}
        {item.ref?.type === 'application' && (
          <p>
            <Link to="/akquise" search={{ bewerbung: item.ref.id }} className="font-medium text-brand-700 hover:text-brand-900">
              Zur Bewerbung →
            </Link>
          </p>
        )}
        {item.ref?.type === 'job_application' && (
          <p>
            <Link to="/personal/bewerbungen" search={{ bewerbung: item.ref.id }} className="font-medium text-brand-700 hover:text-brand-900">
              Zur Bewerbung →
            </Link>
          </p>
        )}
        {item.ref?.type === 'review' && (
          <p>
            {can(me, 'reviews.manage') ? (
              <Link to="/gespraeche" search={{ gespraech: item.ref.id }} className="font-medium text-brand-700 hover:text-brand-900">
                Zum Gespräch →
              </Link>
            ) : (
              <Link to="/mein-feedback" className="font-medium text-brand-700 hover:text-brand-900">
                Zu meinem Feedback →
              </Link>
            )}
          </p>
        )}
        {item.ref?.type === 'task' && (
          <p>
            <Link to="/aufgaben" search={{ aufgabe: item.ref.id }} className="font-medium text-brand-700 hover:text-brand-900">
              Zur Aufgabe →
            </Link>
          </p>
        )}
        {item.ref?.type === 'duty_slot' && (
          <p>
            <Link to="/dienste" search={{ dienst: item.ref.id }} className="font-medium text-brand-700 hover:text-brand-900">
              Zum Dienst – eintragen, tauschen, kommentieren →
            </Link>
          </p>
        )}
        {item.groupIds.length > 0 && (
          <p className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            Gruppen:
            {item.groupIds.map((g) => {
              const gr = groups.data?.find((x) => x.id === g);
              return gr ? (
                <span key={g} className={`badge ${GROUP_COLOR[gr.color].badge}`}>
                  {gr.name}
                </span>
              ) : null;
            })}
          </p>
        )}
        {item.tags.length > 0 && (
          <p className="flex flex-wrap items-center gap-1.5">
            <Tag className="size-3.5 text-slate-500" />
            {item.tags.map((t) => (
              <span key={t} className="badge tone-brand">
                {t}
              </span>
            ))}
          </p>
        )}
        {ev.data && !ev.data.isPrivate && (
          <p className="flex items-center gap-1.5 text-xs text-slate-500">
            <Eye className="size-3.5" />
            Sichtbar für {audienceLabel(ev.data.audience, (id) => groups.data?.find((g) => g.id === id)?.name ?? '?')}
          </p>
        )}
        {ev.data && ev.data.repeat !== 'none' && (
          <p className="text-xs text-slate-500">
            Wiederholt sich {ev.data.repeat === 'weekly' ? 'wöchentlich' : 'monatlich'}
            {ev.data.repeatUntil ? ` bis ${fmtDate(ev.data.repeatUntil)}` : ''}
          </p>
        )}
      </div>
      {ev.data?.subjectId && <Attachments subjectId={ev.data.subjectId} />}
      {ev.data?.subjectId && <Comments subjectId={ev.data.subjectId} />}
      <ErrorText error={ev.error ?? remove.error} />
    </section>
  );
}

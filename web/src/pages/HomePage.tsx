import { useKitaSettings } from '../lib/kita';
/**
 * Overview as a dashboard: what is due today and in the next days, depending on roles.
 * Tiles can be moved (drag or arrows), shown and hidden; the browser remembers the layout per account
 * (see dashboard/layout.ts).
 * Default: figures at the top, below them events as the main column with announcements, tasks and duties beside
 * it, at the bottom the areas as link lists, similar lengths side by side.
 * Every tile needs the matching permission and uses the queries of its page.
 */
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowDown, ArrowLeftRight, ArrowUp, Eye, EyeOff, GripVertical, LayoutGrid, RotateCcw } from 'lucide-react';
import { createContext, useContext, useState, type DragEvent, type ReactNode } from 'react';
import { api, call, type CalendarItem } from '../api';
import { AttentionBanner } from '../components/AttentionBanner';
import { GettingStarted } from '../components/Onboarding';
import { Empty, PageHeader, Stats, todayLabel } from '../components/ui';
import { can, useUser } from '../lib/auth';
import { addDays, currentYear, fmtDate, fmtNum, todayIso, weekday, WEEKDAYS_SHORT } from '../lib/dates';
import { navFor, type NavArea } from '../nav';
import { useAnnouncements } from './announcements';
import { QuickReportCard } from './attendance';
import { SickQuickCard, SickTeamCard } from './vacation';
import { KIND } from './calendar';
import { emptyLayout, locate, moveTo, step, swapColumn, useDashboardLayout, type DashboardLayout, type Zone } from './dashboard';
import { MyOnboardingList, useMyOnboarding } from './hiring';

const HORIZON = 14;

/** While editing, tiles without content show a placeholder, so that they can be arranged */
const Editing = createContext(false);

interface Widget {
  id: string;
  title: string;
  /** across both columns in the wide zones */
  wide?: boolean;
  render: () => ReactNode;
}

/**
 * Sorts areas so that similar lengths are side by side (two-column grid): pair them by length, descending,
 * and keep the order of the navigation within a pair.
 */
function pairAreas(areas: NavArea[]): NavArea[] {
  const pos = new Map(areas.map((a, i) => [a.label, i]));
  const byLength = [...areas].sort((a, b) => b.items.length - a.items.length || pos.get(a.label)! - pos.get(b.label)!);
  const out: NavArea[] = [];
  for (let i = 0; i < byLength.length; i += 2) out.push(...byLength.slice(i, i + 2).sort((a, b) => pos.get(a.label)! - pos.get(b.label)!));
  return out;
}

export function HomePage() {
  const user = useUser();
  const settings = useKitaSettings();
  const areas = navFor(user, settings.data);
  const [editing, setEditing] = useState(false);

  const widgets: Widget[] = [
    { id: 'stats', title: 'Kennzahlen', wide: true, render: () => <TodayStats /> },
    ...(can(user, 'vacation.request') ? [{ id: 'sick', title: 'Krank melden', render: () => <Card title="Krank melden" to="/urlaub/krank" linkLabel="Verlauf"><SickQuickCard /></Card> }] : []),
    ...(can(user, 'vacation.viewAll', 'roster.edit') ? [{ id: 'sick-team', title: 'Krank im Team', render: () => <Card title="Krank im Team" to="/urlaub/krankmeldungen" linkLabel="Alle"><SickTeamCard /></Card> }] : []),
    ...(can(user, 'attendance.report') ? [{ id: 'reports', title: 'Kind melden', render: () => <ReportsCard /> }] : []),
    ...(can(user, 'calendar.view') ? [{ id: 'upcoming', title: 'Nächste zwei Wochen', render: () => <Upcoming /> }] : []),
    { id: 'questionnaires', title: 'Fragebögen', render: () => <QuestionnairesCard /> },
    { id: 'onboarding', title: 'Deine Einarbeitung', render: () => <MyOnboardingCard /> },
    ...(can(user, 'announcements.view') ? [{ id: 'announcements', title: 'Mitteilungen', render: () => <AnnouncementsCard /> }] : []),
    ...(can(user, 'tasks.create', 'tasks.manage') ? [{ id: 'tasks', title: 'Meine Aufgaben', render: () => <MyTasksCard /> }] : []),
    ...(can(user, 'duties.view') ? [{ id: 'duties', title: 'Dienste der Familie', render: () => <DutiesCard /> }] : []),
    { id: 'contact', title: 'Kontakt zur Kita', render: () => <ContactCard /> },
    ...pairAreas(areas).map((a) => ({ id: `area:${a.label}`, title: a.label, render: () => <AreaCard area={a} /> })),
  ];
  const byId = new Map(widgets.map((w) => [w.id, w]));

  const defaults = emptyLayout();
  // The figures lead for the team. Someone who only has a family sees one figure there, so reporting a
  // child comes first and the figure moves to the side.
  const teamFigures = can(user, 'attendance.view', 'vacation.decide', 'vacation.request', 'admissions.manage');
  const statsOnTop = teamFigures || !byId.has('reports');
  defaults.zones.top = statsOnTop ? ['stats'] : [];
  // own sick report and who is sick in the team first: what matters most to the team in the morning
  const cards = widgets.filter((w) => [...(statsOnTop ? [] : ['stats']), 'sick', 'sick-team', 'onboarding', 'questionnaires', 'announcements', 'tasks', 'duties', 'contact'].includes(w.id)).map((w) => w.id);
  // guardians report mostly in the morning, so this comes first in the main column
  const first = byId.has('reports') ? ['reports'] : [];
  if (byId.has('upcoming')) {
    defaults.zones.main = [...first, 'upcoming'];
    defaults.zones.side = cards;
  } else {
    // without a calendar: spread the cards over both columns
    defaults.zones.main = [...first, ...cards.filter((_, i) => i % 2 === 0)];
    defaults.zones.side = cards.filter((_, i) => i % 2 === 1);
  }
  defaults.zones.bottom = widgets.filter((w) => w.id.startsWith('area:')).map((w) => w.id);

  const { layout, update, reset, customized } = useDashboardLayout(user.id, defaults);
  const hidden = widgets.filter((w) => layout.hidden.includes(w.id));

  return (
    <Editing.Provider value={editing}>
      <PageHeader title="Übersicht" meta={todayLabel()}>
        {editing ? (
          <>
            {customized && (
              <button className="btn-ghost" onClick={reset}>
                <RotateCcw className="size-4" /> Zurücksetzen
              </button>
            )}
            <button className="btn-primary" onClick={() => setEditing(false)}>
              Fertig
            </button>
          </>
        ) : (
          <button className="btn-secondary" onClick={() => setEditing(true)}>
            <LayoutGrid className="size-4" /> Anpassen
          </button>
        )}
      </PageHeader>

      {!editing && <GettingStarted />}
      {!editing && <AttentionBanner />}

      {editing && (
        <div className="card mb-8 text-sm">
          <p className="text-slate-600">Kacheln mit der Maus an eine andere Stelle ziehen oder mit den Pfeilen verschieben. Die Anordnung gilt für dieses Gerät.</p>
          {hidden.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-slate-500">Ausgeblendet:</span>
              {hidden.map((w) => (
                <button key={w.id} className="btn-secondary h-8" onClick={() => update((l) => ({ ...l, hidden: l.hidden.filter((x) => x !== w.id) }))}>
                  <Eye className="size-4" /> {w.title}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <Board layout={layout} update={update} widgets={byId} editing={editing} />

      {areas.length === 0 && <div className="card mt-10 text-sm text-slate-500">Für deine Rollen gibt es noch keine Bereiche.</div>}
    </Editing.Provider>
  );
}

type Drop = { zone: Zone; index: number; before: boolean; horizontal: boolean; target: string | null };

function Board({
  layout,
  update,
  widgets,
  editing,
}: {
  layout: DashboardLayout;
  update: (fn: (l: DashboardLayout) => DashboardLayout) => void;
  widgets: Map<string, Widget>;
  editing: boolean;
}) {
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const visible = (id: string) => widgets.has(id) && !layout.hidden.includes(id);
  const shown = (z: Zone) => layout.zones[z].filter(visible);

  const commit = () => {
    if (dragged && drop) {
      let index = drop.index;
      const from = locate(layout, dragged);
      if (from && from.zone === drop.zone && from.index < index) index -= 1;
      update((l) => moveTo(l, dragged, drop.zone, index));
    }
    setDragged(null);
    setDrop(null);
  };

  const slot = (zone: Zone, id: string) => {
    const w = widgets.get(id)!;
    if (!editing) return <div key={id} className={`min-w-0 empty:hidden ${w.wide && (zone === 'top' || zone === 'bottom') ? 'lg:col-span-2' : ''}`}>{w.render()}</div>;
    const index = layout.zones[zone].indexOf(id);
    const up = step(layout, id, -1, visible);
    const down = step(layout, id, 1, visible);
    const marker = drop?.target === id ? drop : null;
    return (
      <div
        key={id}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', id);
          setDragged(id);
        }}
        onDragEnd={() => {
          setDragged(null);
          setDrop(null);
        }}
        onDragOver={(e: DragEvent<HTMLDivElement>) => {
          if (!dragged) return;
          e.preventDefault();
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          // insert left/right in the two-column grid, otherwise above/below
          const parent = e.currentTarget.parentElement;
          const horizontal = !!parent && getComputedStyle(parent).gridTemplateColumns.split(' ').length > 1;
          const before = horizontal ? e.clientX < r.left + r.width / 2 : e.clientY < r.top + r.height / 2;
          if (marker?.before !== before || marker.horizontal !== horizontal) setDrop({ zone, index: before ? index : index + 1, before, horizontal, target: id });
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          commit();
        }}
        className={`relative min-w-0 cursor-grab rounded-2xl outline-2 outline-offset-4 outline-slate-300 outline-dashed active:cursor-grabbing ${dragged === id ? 'opacity-40' : ''} ${
          w.wide && (zone === 'top' || zone === 'bottom') ? 'lg:col-span-2' : ''
        }`}
      >
        {marker && (
          <span
            aria-hidden
            className={`absolute z-20 rounded-full bg-brand-600 ${
              marker.horizontal ? `top-0 bottom-0 w-1 ${marker.before ? '-left-[14px]' : '-right-[14px]'}` : `right-0 left-0 h-1 ${marker.before ? '-top-[14px]' : '-bottom-[14px]'}`
            }`}
          />
        )}
        <div className="absolute -top-4 right-3 z-10 flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white p-0.5 text-slate-600 shadow-sm">
          <GripVertical className="mx-1 size-4 text-slate-400" aria-hidden />
          <span className="sr-only">{w.title}</span>
          <ToolButton label={`${w.title} nach oben`} disabled={up === layout} onClick={() => update((l) => step(l, id, -1, visible))}>
            <ArrowUp className="size-4" />
          </ToolButton>
          <ToolButton label={`${w.title} nach unten`} disabled={down === layout} onClick={() => update((l) => step(l, id, 1, visible))}>
            <ArrowDown className="size-4" />
          </ToolButton>
          {(zone === 'main' || zone === 'side') && (
            <ToolButton label={`${w.title} in die andere Spalte`} onClick={() => update((l) => swapColumn(l, id))}>
              <ArrowLeftRight className="size-4" />
            </ToolButton>
          )}
          <ToolButton label={`${w.title} ausblenden`} onClick={() => update((l) => ({ ...l, hidden: [...l.hidden, id] }))}>
            <EyeOff className="size-4" />
          </ToolButton>
        </div>
        <div className="pointer-events-none select-none">{w.render()}</div>
      </div>
    );
  };

  const zone = (z: Zone, className: string) => {
    const ids = shown(z);
    if (!editing) return ids.length ? <div className={className}>{ids.map((id) => slot(z, id))}</div> : null;
    const empty = drop?.zone === z && drop.target === null;
    return (
      <div
        className={`${className} min-h-24 rounded-2xl ${ids.length === 0 ? `border-2 border-dashed p-4 ${empty ? 'border-brand-500 bg-brand-50/50' : 'border-slate-200'}` : ''}`}
        onDragOver={(e) => {
          if (!dragged) return;
          e.preventDefault();
          if (!(drop?.zone === z && drop.target === null)) setDrop({ zone: z, index: layout.zones[z].length, before: false, horizontal: false, target: null });
        }}
        onDrop={(e) => {
          e.preventDefault();
          commit();
        }}
      >
        {ids.map((id) => slot(z, id))}
        {ids.length === 0 && <p className="self-center text-center text-sm text-slate-500 lg:col-span-2">Kachel hierher ziehen</p>}
      </div>
    );
  };

  const grid = 'grid items-start gap-6 lg:grid-cols-2';
  const main = shown('main').length > 0;
  const side = shown('side').length > 0;
  return (
    <div className={`flex flex-col ${editing ? 'gap-10' : 'gap-8'}`}>
      {zone('top', grid)}
      {editing || (main && side) ? (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          {zone('main', `grid min-w-0 content-start ${editing ? 'gap-10' : 'gap-6'}`)}
          {zone('side', `grid min-w-0 content-start ${editing ? 'gap-10' : 'gap-6'}`)}
        </div>
      ) : (
        // only one column in use: its tiles in the wide grid
        zone(main ? 'main' : 'side', grid)
      )}
      <div className={editing ? '' : 'mt-4'}>{zone('bottom', grid)}</div>
    </div>
  );
}

function ToolButton({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="grid size-7 place-items-center rounded-md transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:pointer-events-none disabled:opacity-30"
    >
      {children}
    </button>
  );
}

/** Placeholder for tiles that show nothing right now; only while customizing */
function Placeholder({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card min-w-0">
      <h2 className="text-base font-semibold text-slate-900">{title}</h2>
      <p className="mt-2 text-sm text-slate-500">{children}</p>
    </section>
  );
}

/** An area of the navigation as a link list */
function AreaCard({ area }: { area: NavArea }) {
  return (
    <section className="min-w-0 border-t border-slate-200 pt-4">
      <h3 className="text-base font-semibold text-slate-900">{area.label}</h3>
      {area.hint && <p className="mt-0.5 text-sm text-slate-500">{area.hint}</p>}
      <ul className="-mx-2 mt-2 grid grid-cols-2 gap-x-2">
        {area.items.map((i) => (
          <li key={i.to} className="min-w-0">
            <Link to={i.to} title={i.description} className="group flex min-h-9 items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm font-medium text-slate-700 transition-colors hover:bg-white hover:text-brand-700">
              <i.icon className="size-4 shrink-0 text-slate-500 group-hover:text-brand-700" />
              <span className="min-w-0 hyphens-auto break-words">{i.label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Figures of the day, only those the person has permissions for */
function TodayStats() {
  const user = useUser();
  const editing = useContext(Editing);
  const today = todayIso();
  const day = useQuery({
    queryKey: ['attendance', 'day', today, null],
    queryFn: () => call(api.attendance.day.$get({ query: { date: today } })),
    enabled: can(user, 'attendance.view'),
  });
  const requests = useQuery({
    queryKey: ['vacation', 'requests', 'open'],
    queryFn: () => call(api.vacation.requests.$get({ query: { status: 'beantragt' } })),
    enabled: can(user, 'vacation.decide'),
  });
  const year = currentYear();
  const balance = useQuery({
    queryKey: ['vacation', 'balance', year, 'me'],
    queryFn: () => call(api.vacation.balance.$get({ query: { year: String(year) } })),
    enabled: can(user, 'vacation.request'),
  });
  const applications = useQuery({ queryKey: ['admissions', 'list'], queryFn: () => call(api.admissions.$get()), enabled: can(user, 'admissions.manage') });
  const duties = useQuery({ queryKey: ['duties', 'overview'], queryFn: () => call(api.duties.overview.$get()), enabled: can(user, 'duties.view') });

  const items: Parameters<typeof Stats>[0]['items'] = [];
  const s = day.data?.summary;
  if (s && !day.data?.closed)
    items.push({ key: 'da', label: 'Heute da', value: `${s.present} / ${s.total}`, hint: [s.sick ? `${s.sick} abwesend` : null, s.open ? `${s.open} offen` : null].filter(Boolean).join(' · ') || 'alle erfasst', to: '/anwesenheit', emphasis: s.open > 0 });
  if (requests.data) items.push({ key: 'antraege', label: 'Urlaubsanträge', value: requests.data.length, hint: requests.data.length ? 'warten auf Entscheidung' : 'alles entschieden', to: '/urlaub/antraege', emphasis: requests.data.length > 0 });
  if (balance.data) items.push({ key: 'urlaub', label: `Urlaub ${year}`, value: fmtNum(balance.data.available), hint: 'Tage verfügbar', to: '/urlaub' });
  if (applications.data) {
    const open = applications.data.filter((a) => ['eingegangen', 'gesichtet', 'hospitation', 'gespraech', 'angebot'].includes(a.status));
    items.push({ key: 'bewerbungen', label: 'Bewerbungen', value: open.length, hint: `${open.filter((a) => a.status === 'eingegangen').length} neu`, to: '/akquise' });
  }
  const fam = duties.data?.families[0];
  if (fam) items.push({ key: 'pflicht', label: 'Pflichtstunden', value: fmtNum(fam.account.open / 60), hint: 'Std. noch offen', to: '/dienste' });

  if (items.length) return <Stats items={items} className="" />;
  return editing ? <Placeholder title="Kennzahlen">Hier erscheinen Kennzahlen des Tages, sobald es für deine Rollen welche gibt.</Placeholder> : null;
}

function Card({ title, to, linkLabel, children }: { title: string; to?: string; linkLabel?: string; children: ReactNode }) {
  return (
    <section className="card min-w-0">
      <div className="mb-4 flex items-baseline justify-between gap-3">
        <h2 className="text-base font-semibold text-slate-900">{title}</h2>
        {to && <Link to={to} className="shrink-0 text-sm font-medium text-brand-700 hover:underline">{linkLabel}</Link>}
      </div>
      {children}
    </section>
  );
}

/** Where a calendar entry leads */
function itemLink(i: CalendarItem): string | null {
  if (i.ref?.type === 'event') return `/kalender?termin=${i.ref.id}`;
  if (i.ref?.type === 'duty_slot') return `/dienste?dienst=${i.ref.id}`;
  if (i.ref?.type === 'task') return `/aufgaben?aufgabe=${i.ref.id}`;
  if (i.ref?.type === 'application') return `/akquise?bewerbung=${i.ref.id}`;
  if (i.ref?.type === 'job_application') return `/personal/bewerbungen?bewerbung=${i.ref.id}`;
  return null;
}

const dayLabel = (iso: string, today: string) =>
  iso === today ? 'Heute' : iso === addDays(today, 1) ? 'Morgen' : `${WEEKDAYS_SHORT[weekday(iso)]}, ${fmtDate(iso).slice(0, 6)}`;

/** The next 14 days of the calendar: events, duties, due dates, closures, grouped by day */
function Upcoming() {
  const today = todayIso();
  const to = addDays(today, HORIZON - 1);
  const cal = useQuery({ queryKey: ['calendar', today, to], queryFn: () => call(api.calendar.$get({ query: { from: today, to } })) });
  // show entries over several days (vacation, closure) on the first visible day
  const byDay = new Map<string, CalendarItem[]>();
  for (const i of cal.data ?? []) {
    const d = i.startDate < today ? today : i.startDate;
    byDay.set(d, [...(byDay.get(d) ?? []), i]);
  }
  const days = [...byDay.keys()].sort();
  return (
    <Card title="Nächste zwei Wochen" to="/kalender" linkLabel="Kalender">
      {cal.isPending ? (
        <p className="text-sm text-slate-500">Lädt …</p>
      ) : days.length === 0 ? (
        <Empty>In den nächsten zwei Wochen steht nichts an.</Empty>
      ) : (
        <ol className="space-y-5">
          {days.map((d) => (
            <li key={d} className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-3">
              <span className={`pt-0.5 text-sm ${d === today ? 'font-semibold text-brand-700' : 'text-slate-500'}`}>{dayLabel(d, today)}</span>
              <ul className="space-y-2">
                {byDay.get(d)!.map((i) => {
                  const K = KIND[i.kind];
                  const link = itemLink(i);
                  const body = (
                    <>
                      <span className={`mt-1.5 size-2 shrink-0 rounded-full ${K.dot}`} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-slate-900">{i.title}</span>
                        <span className="block truncate text-xs text-slate-500">
                          {[i.allDay ? (i.endDate !== i.startDate ? `bis ${fmtDate(i.endDate).slice(0, 6)}` : K.label) : `${i.startTime}${i.endTime ? `–${i.endTime}` : ''} Uhr`, i.location].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                    </>
                  );
                  return (
                    <li key={i.id}>
                      {link ? (
                        <Link to={link} className="-mx-2 flex gap-2.5 rounded-lg px-2 py-1 transition-colors hover:bg-slate-50">{body}</Link>
                      ) : (
                        <div className="flex gap-2.5 py-1">{body}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

/** Announcements that are unread or need to be acknowledged, otherwise the latest */
function AnnouncementsCard() {
  const user = useUser();
  const list = useAnnouncements();
  if (!can(user, 'announcements.view') || !list.data) return null;
  const published = list.data.filter((a) => a.publishedAt);
  const open = published.filter((a) => !a.mine && (!a.readAt || (a.requiresAck && !a.acknowledgedAt)));
  const shown = (open.length ? open : published).slice(0, 3);
  return (
    <Card title={open.length ? `Mitteilungen · ${open.length} neu` : 'Mitteilungen'} to="/mitteilungen" linkLabel="Alle">
      {shown.length === 0 ? (
        <Empty>Noch keine Mitteilungen.</Empty>
      ) : (
        <ul className="-mx-2 space-y-1">
          {shown.map((a) => (
            <li key={a.id}>
              <Link to="/mitteilungen/$id" params={{ id: String(a.id) }} className="block rounded-lg px-2 py-2 transition-colors hover:bg-slate-50">
                <span className="flex items-center gap-2">
                  <span className={`truncate text-sm ${!a.readAt && !a.mine ? 'font-semibold text-slate-900' : 'text-slate-800'}`}>{a.title}</span>
                  {a.requiresAck && !a.acknowledgedAt && !a.mine && <span className="badge tone-warning shrink-0">bestätigen</span>}
                  {a.pollOpen && <span className="badge tone-accent shrink-0">Umfrage</span>}
                </span>
                <span className="mt-0.5 line-clamp-1 text-xs text-slate-500">{a.body}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Own open tasks (assigned), by due date, and where help is wanted */
function MyTasksCard() {
  const user = useUser();
  const tasks = useQuery({ queryKey: ['tasks', 'list'], queryFn: () => call(api.tasks.$get()), enabled: can(user, 'tasks.create', 'tasks.manage') });
  if (!tasks.data) return null;
  const open = tasks.data.filter((t) => t.status !== 'erledigt');
  const mine = open.filter((t) => t.assignees.some((a) => a.id === user.id)).sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999'));
  const help = open.filter((t) => t.helpWanted && !t.assignees.some((a) => a.id === user.id)).length;
  return (
    <Card title="Meine Aufgaben" to="/aufgaben" linkLabel="Board">
      {mine.length === 0 ? (
        <p className="text-sm text-slate-500">Dir ist gerade nichts zugewiesen.</p>
      ) : (
        <ul className="-mx-2 space-y-1">
          {mine.slice(0, 5).map((t) => (
            <li key={t.id}>
              <Link to="/aufgaben" search={{ aufgabe: t.id }} className="flex items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-slate-50">
                <span className="min-w-0 flex-1 truncate text-sm text-slate-900">{t.title}</span>
                {t.dueDate && <span className={`shrink-0 text-xs ${t.overdue ? 'font-medium text-danger-strong' : 'text-slate-500'}`}>{t.overdue ? 'überfällig' : `bis ${fmtDate(t.dueDate).slice(0, 6)}`}</span>}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {help > 0 && (
        <Link to="/aufgaben" className="mt-3 block text-sm text-brand-700 hover:underline">
          {help === 1 ? 'Bei einer Aufgabe wird Hilfe gesucht' : `Bei ${help} Aufgaben wird Hilfe gesucht`}
        </Link>
      )}
    </Card>
  );
}

/** The family's next duties and offered swaps */
function DutiesCard() {
  const user = useUser();
  const overview = useQuery({ queryKey: ['duties', 'overview'], queryFn: () => call(api.duties.overview.$get()), enabled: can(user, 'duties.view') });
  const editing = useContext(Editing);
  const d = overview.data;
  if (d && d.families.length === 0 && editing) return <Placeholder title="Dienste der Familie">Erscheint, wenn du einer Familie zugeordnet bist.</Placeholder>;
  if (!d || d.families.length === 0) return null;
  return (
    <Card title="Dienste der Familie" to="/dienste" linkLabel="Eintragen">
      {d.upcoming.length === 0 ? (
        <p className="text-sm text-slate-500">Ihr seid für keinen Dienst eingetragen.</p>
      ) : (
        <ul className="-mx-2 space-y-1">
          {d.upcoming.slice(0, 3).map((s) => (
            <li key={s.id}>
              <Link to="/dienste" search={{ dienst: s.id }} className="flex items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-slate-50">
                <span className="w-16 shrink-0 text-xs text-slate-500">{dayLabel(s.date, todayIso())}</span>
                <span className="min-w-0 flex-1 truncate text-sm text-slate-900">{s.type.name}</span>
                {s.startTime && <span className="shrink-0 text-xs text-slate-500">{s.startTime}</span>}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {d.offered.length > 0 && (
        <Link to="/dienste" className="mt-3 block text-sm text-brand-700 hover:underline">
          {d.offered.length === 1 ? 'Ein Dienst wird zum Tausch angeboten' : `${d.offered.length} Dienste werden zum Tausch angeboten`}
        </Link>
      )}
    </Card>
  );
}

/** Quick reports for the own children; only if children are linked to the person */
function ReportsCard() {
  const editing = useContext(Editing);
  return <QuickReportCard placeholder={editing ? <Placeholder title="Kind melden">Erscheint, wenn dir Kinder zugeordnet sind.</Placeholder> : null} />;
}

/** Open questionnaires (staff reviews), only if there are any */
function QuestionnairesCard() {
  const q = useQuery({ queryKey: ['reviews', 'questionnaires'], queryFn: () => call(api.reviews.questionnaires.$get()), retry: false });
  const editing = useContext(Editing);
  const open = (q.data ?? []).filter((x) => x.open && !x.submittedAt);
  if (open.length === 0) return editing ? <Placeholder title="Fragebögen">Erscheint, sobald ein Fragebogen für dich offen ist.</Placeholder> : null;
  return (
    <Card title="Fragebögen" to={`/fragebogen/${open[0]!.id}`} linkLabel="Ausfüllen">
      <ul className="-mx-2 space-y-1">
        {open.map((x) => (
          <li key={x.id}>
            <Link to="/fragebogen/$id" params={{ id: String(x.id) }} className="flex items-center justify-between gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-slate-50">
              <span className="truncate text-sm text-slate-900">{x.isSelf ? 'Deine Selbsteinschätzung' : `Rückmeldung zu ${x.employeeName.split(' ')[0]}`}</span>
              {x.dueDate && <span className="shrink-0 text-xs text-slate-500">bis {fmtDate(x.dueDate).slice(0, 6)}</span>}
            </Link>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-slate-500">Deine Antworten sieht nur der Vorstand.</p>
    </Card>
  );
}

/** Own onboarding items (hiring), while something is open */
function MyOnboardingCard() {
  const q = useMyOnboarding();
  const editing = useContext(Editing);
  const items = q.data?.items ?? [];
  const open = items.filter((i) => !i.doneAt).length;
  if (!open) return editing ? <Placeholder title="Deine Einarbeitung">Erscheint, wenn du neu im Team bist und Punkte für dich offen sind.</Placeholder> : null;
  return (
    <Card title="Deine Einarbeitung">
      <MyOnboardingList items={items} />
      <p className="mt-3 text-xs text-slate-500">Willkommen im Team! Die übrigen Schritte erledigen Leitung und Vorstand.</p>
    </Card>
  );
}

/** Address, phone, email, website and opening hours from the kita profile, for everyone signed in */
function ContactCard() {
  const user = useUser();
  const editing = useContext(Editing);
  const q = useQuery({ queryKey: ['kita', 'profile'], queryFn: () => call(api.kita.$get()), staleTime: 5 * 60_000 });
  const p = q.data;
  const address = p ? [p.street, [p.postalCode, p.city].filter(Boolean).join(' ')].filter(Boolean) : [];
  const has = !!p && (address.length > 0 || !!p.phone || !!p.email || !!p.website || !!p.openingHours);
  const manage = can(user, 'settings.manage');
  if (!has) {
    if (editing) return <Placeholder title="Kontakt zur Kita">Erscheint, sobald im Kita-Profil Anschrift, Telefon, E-Mail oder Öffnungszeiten stehen.</Placeholder>;
    // board: hint that the profile is still empty; everyone else sees nothing
    return manage && q.isSuccess ? (
      <Card title="Kontakt zur Kita" to="/einstellungen/kita" linkLabel="Ausfüllen">
        <p className="text-sm text-slate-500">Noch keine Kontaktdaten. Trag sie im Kita-Profil ein, dann sehen alle hier, wie sie die Kita erreichen.</p>
      </Card>
    ) : null;
  }
  const site = p!.website ? (/^https?:\/\//.test(p!.website) ? p!.website : `https://${p!.website}`) : null;
  return (
    <Card title="Kontakt zur Kita" {...(manage ? { to: '/einstellungen/kita', linkLabel: 'Bearbeiten' } : {})}>
      <dl className="space-y-2 text-sm">
        {address.length > 0 && (
          <div>
            <dt className="sr-only">Anschrift</dt>
            <dd className="text-slate-900">{address.map((l) => <span key={l} className="block">{l}</span>)}</dd>
          </div>
        )}
        {p!.openingHours && (
          <div className="flex gap-2">
            <dt className="w-24 shrink-0 text-slate-500">Geöffnet</dt>
            <dd className="text-slate-900">{p!.openingHours}</dd>
          </div>
        )}
        {p!.phone && (
          <div className="flex gap-2">
            <dt className="w-24 shrink-0 text-slate-500">Telefon</dt>
            <dd><a className="text-brand-700 hover:underline" href={`tel:${p!.phone.replace(/[^+\d]/g, '')}`}>{p!.phone}</a></dd>
          </div>
        )}
        {p!.email && (
          <div className="flex gap-2">
            <dt className="w-24 shrink-0 text-slate-500">E-Mail</dt>
            <dd className="min-w-0 wrap-anywhere"><a className="text-brand-700 hover:underline" href={`mailto:${p!.email}`}>{p!.email}</a></dd>
          </div>
        )}
        {site && (
          <div className="flex gap-2">
            <dt className="w-24 shrink-0 text-slate-500">Website</dt>
            <dd className="min-w-0 wrap-anywhere"><a className="text-brand-700 hover:underline" href={site} target="_blank" rel="noreferrer">{p!.website!.replace(/^https?:\/\//, '')}</a></dd>
          </div>
        )}
      </dl>
    </Card>
  );
}

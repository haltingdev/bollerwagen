import { useNavigate, useSearch } from '@tanstack/react-router';
import { CalendarDays, Columns3, HandHeart, List, Plus, ShoppingCart } from 'lucide-react';
import { useMemo, useState, type DragEvent } from 'react';
import type { TaskItem } from '../../api';
import { Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { matches, SearchInput } from '../../components/people';
import { useUser } from '../../lib/auth';
import { fmtDate } from '../../lib/dates';
import { CATEGORY, STATUS, useProjects, useTaskActions, useTasks } from './queries';
import { TaskForm } from './TaskForm';
import { TaskPanel } from './TaskPanel';

export function TasksPage() {
  return (
    <RequirePermission perm={['tasks.create', 'tasks.manage']}>
      <Tasks />
    </RequirePermission>
  );
}

const PREFS_KEY = 'kita.aufgaben.ansicht';
type Prefs = { view: 'board' | 'list'; mine: boolean; help: boolean; category: string };
const loadPrefs = (): Prefs => {
  try {
    return { view: 'board', mine: false, help: false, category: '', ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') };
  } catch {
    return { view: 'board', mine: false, help: false, category: '' };
  }
};

const STATUSES = Object.keys(STATUS) as TaskItem['status'][];

function Tasks() {
  const me = useUser();
  const list = useTasks();
  const projects = useProjects();
  const a = useTaskActions();
  const search = useSearch({ strict: false }) as { aufgabe?: number | string; projekt?: number | string };
  const navigate = useNavigate();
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
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const projectId = search.projekt ? Number(search.projekt) : null;
  const selectedId = search.aufgabe ? Number(search.aufgabe) : null;
  const setSearch = (s: { aufgabe?: number; projekt?: number }) => void navigate({ to: '/aufgaben', search: s, replace: true });

  const rows = useMemo(
    () =>
      (list.data ?? []).filter(
        (t) =>
          (!projectId || t.projectId === projectId) &&
          (!prefs.mine || t.assignees.some((x) => x.id === me.id) || t.createdBy === me.id) &&
          (!prefs.help || (t.helpWanted && t.status !== 'erledigt')) &&
          (!prefs.category || t.category === prefs.category) &&
          matches(q, t.title, t.description, t.room, ...t.assignees.map((x) => x.name)),
      ),
    [list.data, projectId, prefs, q, me.id],
  );
  const selected = list.data?.find((t) => t.id === selectedId);
  const project = projects.data?.find((p) => p.id === projectId);

  return (
    <>
      <PageHeader title={project ? project.title : 'Aufgaben'} description={project?.description ?? 'Was ansteht – von „Lampe tauschen“ bis „Toaster kaufen“. Jede und jeder kann Aufgaben anlegen und mithelfen.'}>
        <button className="btn-primary" onClick={() => setCreating(true)}>
          <Plus className="size-4" />
          Aufgabe
        </button>
      </PageHeader>

      {creating && (
        <div className="mb-4">
          <TaskForm
            projects={projects.data ?? []}
            defaultProjectId={projectId}
            saving={a.create.isPending}
            error={a.create.error}
            onSave={(json) => a.create.mutate(json, { onSuccess: (t) => { setCreating(false); setSearch({ ...(projectId ? { projekt: projectId } : {}), aufgabe: t.id }); } })}
            onCancel={() => setCreating(false)}
          />
        </div>
      )}

      <div className="card mb-4 flex flex-wrap items-center gap-3 py-3">
        <SearchInput value={q} onChange={setQ} placeholder="Aufgabe, Raum, Person …" />
        <select className="input w-auto" value={projectId ?? ''} onChange={(e) => setSearch(e.target.value ? { projekt: Number(e.target.value) } : {})} aria-label="Projekt">
          <option value="">Alle Projekte</option>
          {projects.data?.map((p) => <option key={p.id} value={p.id}>{p.title}{p.status !== 'aktiv' ? ` (${p.status})` : ''}</option>)}
        </select>
        <select className="input w-auto" value={prefs.category} onChange={(e) => setPrefs({ category: e.target.value })} aria-label="Kategorie">
          <option value="">Alle Kategorien</option>
          {Object.entries(CATEGORY).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <Toggle on={prefs.mine} onClick={() => setPrefs({ mine: !prefs.mine })}>Meine</Toggle>
        <Toggle on={prefs.help} onClick={() => setPrefs({ help: !prefs.help })}><HandHeart className="size-3.5" />Hilfe gesucht</Toggle>
        <div className="ml-auto inline-flex rounded-lg bg-slate-100 p-1 text-sm">
          {(['board', 'list'] as const).map((v) => (
            <button key={v} aria-pressed={prefs.view === v} onClick={() => setPrefs({ view: v })} className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium ${prefs.view === v ? 'bg-white shadow-sm' : 'text-slate-500'}`}>
              {v === 'board' ? <Columns3 className="size-4" /> : <List className="size-4" />}
              {v === 'board' ? 'Board' : 'Liste'}
            </button>
          ))}
        </div>
      </div>

      {selected && (
        <div className="mb-4">
          <TaskPanel key={selected.id} task={selected} projects={projects.data ?? []} onClose={() => setSearch(projectId ? { projekt: projectId } : {})} />
        </div>
      )}

      {list.isPending ? (
        <Loading />
      ) : prefs.view === 'board' ? (
        <Board tasks={rows} onOpen={(id) => setSearch({ ...(projectId ? { projekt: projectId } : {}), aufgabe: id })} />
      ) : (
        <ListView tasks={rows} onOpen={(id) => setSearch({ ...(projectId ? { projekt: projectId } : {}), aufgabe: id })} />
      )}
      <ErrorText error={list.error ?? a.patch.error} />
    </>
  );
}

function Toggle({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button aria-pressed={on} onClick={onClick} className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-sm font-medium transition ${on ? 'tone-strong' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:ring-slate-300'}`}>
      {children}
    </button>
  );
}

const COLUMN_TONE: Record<TaskItem['status'], string> = { offen: 'bg-slate-400', in_arbeit: 'bg-amber-400', erledigt: 'bg-emerald-500' };

/** Board with fixed columns; move cards by dragging (status and order) */
function Board({ tasks, onOpen }: { tasks: TaskItem[]; onOpen: (id: number) => void }) {
  const { patch } = useTaskActions();
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<{ status: TaskItem['status']; before: number | null } | null>(null);

  const drop = (status: TaskItem['status'], beforeId: number | null) => {
    const t = tasks.find((x) => x.id === drag);
    setDrag(null);
    setOver(null);
    if (!t || !t.canEdit) return;
    const col = tasks.filter((x) => x.status === status && x.id !== t.id);
    const idx = beforeId === null ? col.length : col.findIndex((x) => x.id === beforeId);
    const prev = col[idx - 1]?.sortOrder;
    const next = col[idx]?.sortOrder;
    // sort in between the neighbours
    const sortOrder = prev === undefined && next === undefined ? 1 : prev === undefined ? next! - 1 : next === undefined ? prev + 1 : (prev + next) / 2;
    if (t.status === status && t.sortOrder === sortOrder) return;
    patch.mutate({ id: t.id, ...(t.status !== status ? { status } : {}), sortOrder });
  };

  return (
    <div className="grid gap-4 md:grid-cols-3">
      {STATUSES.map((status) => {
        const col = tasks.filter((t) => t.status === status);
        return (
          <section
            key={status}
            className={`flex min-h-48 flex-col rounded-2xl bg-slate-200/50 p-2 transition ${over?.status === status && drag ? 'ring-2 ring-brand-300' : ''}`}
            onDragOver={(e) => {
              if (drag === null) return;
              e.preventDefault();
              if (over?.status !== status) setOver({ status, before: null });
            }}
            onDrop={(e) => {
              e.preventDefault();
              drop(status, over?.status === status ? over.before : null);
            }}
          >
            <h2 className="mb-2 flex items-center gap-2 px-2 pt-1 text-sm font-semibold text-slate-700">
              <span className={`size-2 rounded-full ${COLUMN_TONE[status]}`} />
              {STATUS[status]}
              <span className="font-normal text-slate-500">{col.length}</span>
            </h2>
            <ul className="flex-1 space-y-2">
              {col.map((t) => (
                <li
                  key={t.id}
                  draggable={t.canEdit}
                  onDragStart={(e: DragEvent) => {
                    setDrag(t.id);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  onDragEnd={() => {
                    setDrag(null);
                    setOver(null);
                  }}
                  onDragOver={(e) => {
                    if (drag === null) return;
                    e.preventDefault();
                    e.stopPropagation();
                    if (over?.before !== t.id) setOver({ status, before: t.id });
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    drop(status, t.id);
                  }}
                  className={`${drag === t.id ? 'opacity-40' : ''} ${over?.before === t.id && drag !== t.id ? 'border-t-2 border-brand-500 pt-1' : ''}`}
                >
                  <Card t={t} onOpen={() => onOpen(t.id)} />
                </li>
              ))}
              {col.length === 0 && <li className="px-2 py-6 text-center text-xs text-slate-500">{drag ? 'Hierher ziehen' : 'Keine Aufgaben'}</li>}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function Card({ t, onOpen }: { t: TaskItem; onOpen: () => void }) {
  return (
    <button onClick={onOpen} className={`block w-full rounded-xl border bg-white p-3 text-left shadow-sm transition hover:border-brand-300 hover:shadow border-slate-200 ${t.canEdit ? 'cursor-grab active:cursor-grabbing' : ''}`}>
      <span className={`block text-sm font-semibold ${t.status === 'erledigt' ? 'text-slate-500 line-through' : 'text-slate-900'}`}>{t.title}</span>
      <span className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
        {t.priority === 'hoch' && <span className="badge tone-danger">hohe Priorität</span>}
        <span className="badge tone-neutral">{CATEGORY[t.category]}</span>
        {t.project && <span className="badge tone-info">{t.project.title}</span>}
        {t.helpWanted && t.status !== 'erledigt' && <span className="badge tone-warning"><HandHeart className="size-3" />Hilfe gesucht</span>}
        {t.purchase && <span className={`badge ${t.purchase.approval === 'offen' ? 'tone-warning' : t.purchase.approval === 'freigegeben' ? 'tone-success' : 'tone-danger'}`}><ShoppingCart className="size-3" />{t.purchase.approval}</span>}
        {t.dueDate && <span className={`inline-flex items-center gap-0.5 ${t.overdue ? 'font-semibold text-danger' : 'text-slate-500'}`}><CalendarDays className="size-3" />{fmtDate(t.dueDate).slice(0, 6)}</span>}
      </span>
      {t.assignees.length > 0 && (
        <span className="mt-2 flex -space-x-1.5">
          {t.assignees.slice(0, 4).map((x) => (
            <span key={x.id} title={x.name} className="inline-flex size-6 items-center justify-center rounded-full bg-brand-100 text-[11px] font-semibold text-brand-800 ring-2 ring-white">
              {x.name.split(' ').map((p) => p[0]).join('').slice(0, 2).toUpperCase()}
            </span>
          ))}
        </span>
      )}
    </button>
  );
}

function ListView({ tasks, onOpen }: { tasks: TaskItem[]; onOpen: (id: number) => void }) {
  const { patch } = useTaskActions();
  if (tasks.length === 0) return <div className="card"><Empty hint="Hier sammelt ihr, was in der Kita zu tun ist – Reparaturen, Anschaffungen, Feste. Neue Aufgaben legst du oben mit „Aufgabe“ an.">Keine Aufgaben.</Empty></div>;
  const sorted = [...tasks].sort((x, y) => STATUSES.indexOf(x.status) - STATUSES.indexOf(y.status) || (x.dueDate ?? '9999').localeCompare(y.dueDate ?? '9999'));
  return (
    <ul className="card divide-y divide-slate-100 p-0">
      {sorted.map((t) => (
        <li key={t.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
          <input
            type="checkbox"
            className="size-4 accent-brand-600"
            checked={t.status === 'erledigt'}
            disabled={!t.canEdit || patch.isPending}
            onChange={(e) => patch.mutate({ id: t.id, status: e.target.checked ? 'erledigt' : 'offen' })}
            aria-label={`${t.title} erledigt`}
          />
          <button className="min-w-48 flex-1 text-left" onClick={() => onOpen(t.id)}>
            <span className={`block text-sm font-medium ${t.status === 'erledigt' ? 'text-slate-500 line-through' : 'text-slate-900'}`}>{t.title}</span>
            <span className="text-xs text-slate-500">
              {[STATUS[t.status], CATEGORY[t.category], t.project?.title, t.assignees.map((x) => x.name).join(', ') || null].filter(Boolean).join(' · ')}
            </span>
          </button>
          {t.helpWanted && t.status !== 'erledigt' && <span className="badge tone-warning">Hilfe gesucht</span>}
          {t.dueDate && <span className={`text-xs ${t.overdue ? 'font-semibold text-danger' : 'text-slate-500'}`}>{fmtDate(t.dueDate)}</span>}
        </li>
      ))}
    </ul>
  );
}

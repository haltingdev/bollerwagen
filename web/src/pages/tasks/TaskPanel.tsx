import { CalendarDays, Hand, HandHeart, MapPin, Pencil, ShoppingCart, Trash2, UserMinus, Users, X } from 'lucide-react';
import { useState } from 'react';
import type { Project, TaskItem } from '../../api';
import { Comments } from '../../components/Comments';
import { Attachments } from '../../components/Attachments';
import { CardHeader, ErrorText } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { fmtDate } from '../../lib/dates';
import { GroupBadge } from '../../lib/groups';
import { CATEGORY, STATUS, useTaskActions, useTaskCredits, useTaskPeople } from './queries';
import { TaskForm } from './TaskForm';

const euro = (n: number | null | undefined) => (n == null ? '–' : n.toLocaleString('de-DE', { style: 'currency', currency: 'EUR' }));

/** Detail view of a task with all actions */
export function TaskPanel({ task, projects, onClose }: { task: TaskItem; projects: Project[]; onClose: () => void }) {
  const me = useUser();
  const manage = can(me, 'tasks.manage');
  const a = useTaskActions();
  const [editing, setEditing] = useState(false);
  const mine = task.assignees.some((x) => x.id === me.id);

  if (editing)
    return (
      <TaskForm
        initial={task}
        projects={projects}
        saving={a.patch.isPending}
        error={a.patch.error}
        onSave={(json) => a.patch.mutate({ id: task.id, ...json }, { onSuccess: () => setEditing(false) })}
        onCancel={() => setEditing(false)}
      />
    );

  return (
    <section className="card border-brand-200">
      <CardHeader
        title={task.title}
        description={[CATEGORY[task.category], task.project?.title, task.createdByName ? `von ${task.createdByName}` : null].filter(Boolean).join(' · ')}
      >
        {task.canEdit && (
          <button className="btn-secondary" onClick={() => setEditing(true)}>
            <Pencil className="size-4" />
            Bearbeiten
          </button>
        )}
        {(manage || task.createdBy === me.id) && (
          <button className="btn-danger" aria-label="Löschen" disabled={a.remove.isPending} onClick={() => confirm(`„${task.title}“ löschen?`) && a.remove.mutate(task.id, { onSuccess: onClose })}>
            <Trash2 className="size-4" />
          </button>
        )}
        <button className="btn-ghost size-8 px-0" onClick={onClose} aria-label="Schließen"><X className="size-4" /></button>
      </CardHeader>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-4">
          {task.description && <p className="text-sm whitespace-pre-line text-slate-700">{task.description}</p>}
          <dl className="flex flex-wrap gap-x-5 gap-y-1.5 text-sm text-slate-600">
            {task.dueDate && <span className={`inline-flex items-center gap-1 ${task.overdue ? 'font-semibold text-danger' : ''}`}><CalendarDays className="size-4" />fällig {fmtDate(task.dueDate)}</span>}
            {task.room && <span className="inline-flex items-center gap-1"><MapPin className="size-4" />{task.room}</span>}
            {task.group && <GroupBadge group={task.group} />}
            {task.priority === 'hoch' && <span className="badge tone-danger">hohe Priorität</span>}
            {task.completedAt && <span className="text-success">erledigt am {fmtDate(task.completedAt.slice(0, 10))}</span>}
          </dl>
          {task.canEdit && (
            <div className="inline-flex rounded-lg bg-slate-100 p-1 text-sm" role="group" aria-label="Status">
              {(Object.keys(STATUS) as (keyof typeof STATUS)[]).map((s) => (
                <button key={s} aria-pressed={task.status === s} disabled={a.patch.isPending} onClick={() => task.status !== s && a.patch.mutate({ id: task.id, status: s })} className={`rounded-md px-3 py-1 font-medium ${task.status === s ? 'bg-white shadow-sm' : 'text-slate-500'}`}>
                  {STATUS[s]}
                </button>
              ))}
            </div>
          )}
          {task.subjectId && <Attachments subjectId={task.subjectId} />}
          {task.subjectId && <Comments subjectId={task.subjectId} />}
        </div>
        <div className="space-y-5">
          <Assignees task={task} manage={manage} mine={mine} />
          {task.purchase && <Purchase task={task} />}
          {can(me, 'duties.manage') && task.assignees.length > 0 && <Credit task={task} />}
        </div>
      </div>
      <ErrorText error={a.patch.error ?? a.remove.error} />
    </section>
  );
}

function Assignees({ task, manage, mine }: { task: TaskItem; manage: boolean; mine: boolean }) {
  const a = useTaskActions();
  const people = useTaskPeople(manage);
  const ids = task.assignees.map((x) => x.id);
  return (
    <div>
      <h3 className="eyebrow mb-2 flex items-center gap-1.5"><Users className="size-3.5" />Zuständig</h3>
      {task.helpWanted && task.status !== 'erledigt' && (
        <p className="badge tone-warning mb-2"><HandHeart className="size-3.5" />Hilfe gesucht</p>
      )}
      <ul className="space-y-1 text-sm">
        {task.assignees.map((x) => (
          <li key={x.id} className="flex items-center gap-2">
            <span className="text-slate-800">{x.name}</span>
            {x.self && <span className="text-xs text-slate-500">hilft mit</span>}
            {manage && (
              <button className="ml-auto text-slate-300 hover:text-danger" aria-label={`${x.name} entfernen`} onClick={() => a.assignees.mutate({ id: task.id, userIds: ids.filter((i) => i !== x.id) })}>
                <X className="size-3.5" />
              </button>
            )}
          </li>
        ))}
        {task.assignees.length === 0 && <li className="text-slate-500">noch niemand</li>}
      </ul>
      <div className="mt-2 flex flex-wrap gap-2">
        {task.helpWanted && !mine && task.status !== 'erledigt' && (
          <button className="btn-primary h-8" disabled={a.take.isPending} onClick={() => a.take.mutate(task.id)}><Hand className="size-4" />Ich helfe mit</button>
        )}
        {mine && !manage && (
          <button className="btn-ghost h-8 text-xs" onClick={() => confirm('Von der Aufgabe abmelden?') && a.leave.mutate(task.id)}><UserMinus className="size-3.5" />Abmelden</button>
        )}
        {manage && people.data && (
          <select className="input h-8 w-auto py-0 text-xs" value="" aria-label="Person zuweisen" onChange={(e) => e.target.value && a.assignees.mutate({ id: task.id, userIds: [...ids, Number(e.target.value)] })}>
            <option value="">Zuweisen …</option>
            {people.data.filter((p) => !ids.includes(p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
      </div>
      <ErrorText error={a.take.error ?? a.leave.error ?? a.assignees.error} />
    </div>
  );
}

function Purchase({ task }: { task: TaskItem }) {
  const me = useUser();
  const p = task.purchase!;
  const a = useTaskActions();
  const [note, setNote] = useState('');
  const tone = p.approval === 'freigegeben' ? 'tone-success' : p.approval === 'abgelehnt' ? 'tone-danger' : 'tone-warning';
  return (
    <div>
      <h3 className="eyebrow mb-2 flex items-center gap-1.5"><ShoppingCart className="size-3.5" />Anschaffung</h3>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
        <dt className="text-slate-500">geschätzt</dt><dd>{euro(p.estimatedCost)}</dd>
        <dt className="text-slate-500">tatsächlich</dt><dd>{euro(p.actualCost)}</dd>
        <dt className="text-slate-500">Freigabe</dt><dd><span className={`badge ${tone}`}>{p.approval}</span></dd>
        <dt className="text-slate-500">Status</dt><dd>{p.purchaseStatus}</dd>
      </dl>
      {p.approvalNote && <p className="mt-1 text-xs text-slate-500">„{p.approvalNote}“</p>}
      {can(me, 'purchases.approve') && p.approval === 'offen' && (
        <div className="mt-2 flex flex-wrap gap-2">
          <input className="input h-8 min-w-32 flex-1 text-xs" placeholder="Hinweis (optional)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Hinweis zur Freigabe" />
          <button className="btn-primary h-8" onClick={() => a.decide.mutate({ id: task.id, approval: 'freigegeben', note })}>Freigeben</button>
          <button className="btn-ghost h-8" onClick={() => a.decide.mutate({ id: task.id, approval: 'abgelehnt', note })}>Ablehnen</button>
        </div>
      )}
      {task.canEdit && p.approval === 'freigegeben' && p.purchaseStatus !== 'gekauft' && (
        <div className="mt-2 flex flex-wrap gap-2">
          {p.purchaseStatus === 'offen' && <button className="btn-secondary h-8" onClick={() => a.purchase.mutate({ id: task.id, purchaseStatus: 'bestellt' })}>bestellt</button>}
          <button
            className="btn-secondary h-8"
            onClick={() => {
              const v = prompt('Tatsächliche Kosten in € (optional)', p.estimatedCost ? String(p.estimatedCost).replace('.', ',') : '');
              if (v === null) return;
              a.purchase.mutate({ id: task.id, purchaseStatus: 'gekauft', actualCost: v.trim() ? Number(v.replace(',', '.')) : null });
            }}
          >
            gekauft
          </button>
        </div>
      )}
      <ErrorText error={a.decide.error ?? a.purchase.error} />
    </div>
  );
}

/** Credit help as a duty (duty coordination, lead, board) */
function Credit({ task }: { task: TaskItem }) {
  const a = useTaskActions();
  const credits = useTaskCredits(task.id, true);
  const [userId, setUserId] = useState(task.assignees[0]?.id ?? 0);
  const [hours, setHours] = useState('2');
  return (
    <div>
      <h3 className="eyebrow mb-2 flex items-center gap-1.5"><HandHeart className="size-3.5" />Als Familiendienst anrechnen</h3>
      {credits.data?.length ? (
        <ul className="mb-2 space-y-0.5 text-xs text-slate-600">
          {credits.data.map((c) => <li key={c.id}>{c.note}: {(c.minutes / 60).toLocaleString('de-DE')} Std.</li>)}
        </ul>
      ) : null}
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          a.credit.mutate({ id: task.id, userId, minutes: Math.round(Number(hours.replace(',', '.')) * 60) }, { onSuccess: () => void credits.refetch() });
        }}
      >
        <select className="input h-8 w-auto py-0 text-xs" value={userId} onChange={(e) => setUserId(Number(e.target.value))} aria-label="Person">
          {task.assignees.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        <input className="input h-8 w-16 text-xs" inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} aria-label="Stunden" />
        <span className="text-xs text-slate-500">Std.</span>
        <button className="btn-secondary h-8" disabled={a.credit.isPending}>Anrechnen</button>
      </form>
      <ErrorText error={a.credit.error} />
    </div>
  );
}

import { X } from 'lucide-react';
import { useState } from 'react';
import type { AudienceRule, Me, Project, TaskItem } from '../../api';
import { AudiencePicker } from '../../components/AudiencePicker';
import { CardHeader, ErrorText } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { GroupSelect } from '../../lib/groups';
import { CATEGORY, PRIORITY, useTaskActions, useTaskPeople, type TaskInput } from './queries';

/** Default visibility by the role of the person creating the task */
function defaultAudience(me: Me): AudienceRule[] {
  if (me.roles.includes('mitarbeiter') || me.roles.includes('leitung')) return [{ kind: 'rolle', roleKey: 'mitarbeiter' }, { kind: 'rolle', roleKey: 'leitung' }, { kind: 'rolle', roleKey: 'vorstand' }];
  if (me.roles.includes('vorstand') && !me.roles.includes('erziehungsberechtigt')) return [{ kind: 'rolle', roleKey: 'vorstand' }];
  return [];
}

/** Create a task or edit its content */
export function TaskForm({
  initial,
  projects,
  defaultProjectId,
  saving,
  error,
  onSave,
  onCancel,
}: {
  initial?: TaskItem;
  projects: Project[];
  defaultProjectId?: number | null;
  saving?: boolean;
  error?: unknown;
  onSave: (v: TaskInput) => void;
  onCancel: () => void;
}) {
  const me = useUser();
  const manage = can(me, 'tasks.manage');
  const people = useTaskPeople(manage && !initial);
  const { createProject } = useTaskActions();
  /** title of a new project created on saving (null = existing/no project) */
  const [newProject, setNewProject] = useState<string | null>(null);
  const [v, setV] = useState({
    title: initial?.title ?? '',
    description: initial?.description ?? '',
    category: initial?.category ?? ('sonstiges' as TaskInput['category'] & string),
    priority: initial?.priority ?? ('normal' as const),
    dueDate: initial?.dueDate ?? '',
    groupId: initial?.groupId ?? null,
    room: initial?.room ?? '',
    helpWanted: initial?.helpWanted ?? false,
    projectId: initial?.projectId ?? defaultProjectId ?? null,
    audience: (initial ? (initial.audienceFromProject ? [] : (initial.audience ?? [])) : defaultAudience(me)) as AudienceRule[],
    assigneeIds: [] as number[],
    estimatedCost: '',
  });
  const inherits = (v.projectId !== null || newProject !== null) && v.audience.length === 0;
  return (
    <form
      className="card space-y-4 border-brand-200"
      onSubmit={async (e) => {
        e.preventDefault();
        const cost = v.estimatedCost ? Number(v.estimatedCost.replace(',', '.')) : null;
        // create the new project first; it gets the visibility of the task
        let projectId = v.projectId;
        if (newProject !== null) {
          const p = await createProject.mutateAsync({ title: newProject.trim(), description: null, audience: v.audience }).catch(() => null);
          if (!p) return;
          projectId = p.id;
          setNewProject(null);
          setV({ ...v, projectId });
        }
        onSave({
          title: v.title,
          description: v.description || null,
          category: v.category,
          priority: v.priority,
          dueDate: v.dueDate || null,
          groupId: v.groupId,
          room: v.room || null,
          helpWanted: v.helpWanted,
          projectId,
          audience: v.audience,
          ...(initial ? {} : { assigneeIds: v.assigneeIds, ...(v.category === 'anschaffung' ? { purchase: { estimatedCost: cost } } : {}) }),
        });
      }}
    >
      <CardHeader title={initial ? 'Aufgabe bearbeiten' : 'Neue Aufgabe'}>
        <button type="button" className="btn-ghost size-8 px-0" onClick={onCancel} aria-label="Schließen"><X className="size-4" /></button>
      </CardHeader>
      <div className="grid gap-3 sm:grid-cols-6">
        <div className="sm:col-span-6">
          <label className="label" htmlFor="t-title">Was ist zu tun?</label>
          <input id="t-title" className="input" required autoFocus value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} placeholder="z. B. Lampe im Flur tauschen" />
        </div>
        <div className="sm:col-span-6">
          <label className="label" htmlFor="t-desc">Beschreibung</label>
          <textarea id="t-desc" className="input h-auto min-h-20 py-2" value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="t-cat">Kategorie</label>
          <select id="t-cat" className="input" value={v.category} onChange={(e) => setV({ ...v, category: e.target.value as typeof v.category })}>
            {Object.entries(CATEGORY).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="t-prio">Priorität</label>
          <select id="t-prio" className="input" value={v.priority} onChange={(e) => setV({ ...v, priority: e.target.value as typeof v.priority })}>
            {Object.entries(PRIORITY).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="t-due">Fällig am</label>
          <input id="t-due" type="date" className="input" value={v.dueDate} onChange={(e) => setV({ ...v, dueDate: e.target.value })} />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="t-proj">Projekt</label>
          {newProject === null ? (
            <select
              id="t-proj"
              className="input"
              value={v.projectId ?? ''}
              onChange={(e) => {
                if (e.target.value === 'new') {
                  setNewProject('');
                  setV({ ...v, projectId: null });
                } else setV({ ...v, projectId: e.target.value ? Number(e.target.value) : null });
              }}
            >
              <option value="">– kein Projekt –</option>
              {projects.filter((p) => p.status === 'aktiv' || p.id === v.projectId).map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
              {manage && <option value="new">+ Neues Projekt …</option>}
            </select>
          ) : (
            <div className="flex gap-1">
              <input id="t-proj" className="input" required autoFocus maxLength={200} value={newProject} onChange={(e) => setNewProject(e.target.value)} placeholder="Name des neuen Projekts" />
              <button type="button" className="btn-ghost size-9 shrink-0 px-0" aria-label="Kein neues Projekt" onClick={() => setNewProject(null)}><X className="size-4" /></button>
            </div>
          )}
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="t-group">Gruppe</label>
          <GroupSelect value={v.groupId} onChange={(g) => setV({ ...v, groupId: g })} emptyLabel="–" className="input" />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="t-room">Raum / Ort</label>
          <input id="t-room" className="input" value={v.room} onChange={(e) => setV({ ...v, room: e.target.value })} placeholder="z. B. Flur, Garten" />
        </div>
        {v.category === 'anschaffung' && !initial && (
          <div className="sm:col-span-2">
            <label className="label" htmlFor="t-cost">Geschätzte Kosten (€)</label>
            <input id="t-cost" className="input" inputMode="decimal" value={v.estimatedCost} onChange={(e) => setV({ ...v, estimatedCost: e.target.value })} />
          </div>
        )}
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" className="accent-brand-600" checked={v.helpWanted} onChange={(e) => setV({ ...v, helpWanted: e.target.checked })} />
        <span><span className="font-medium">Hilfe gesucht</span> – andere können sich melden und mitmachen</span>
      </label>
      {manage && !initial && people.data && (
        <div>
          <label className="label" htmlFor="t-ass">Zuständig</label>
          <select id="t-ass" className="input" value="" onChange={(e) => e.target.value && setV({ ...v, assigneeIds: [...new Set([...v.assigneeIds, Number(e.target.value)])] })}>
            <option value="">Person hinzufügen …</option>
            {people.data.filter((p) => !v.assigneeIds.includes(p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {v.assigneeIds.map((id) => (
              <span key={id} className="inline-flex items-center gap-1 rounded-full bg-brand-100 px-2.5 py-1 text-xs font-medium text-brand-800">
                {people.data?.find((p) => p.id === id)?.name}
                <button type="button" aria-label="entfernen" onClick={() => setV({ ...v, assigneeIds: v.assigneeIds.filter((x) => x !== id) })}><X className="size-3" /></button>
              </span>
            ))}
          </div>
        </div>
      )}
      <div className="border-t border-slate-100 pt-4">
        <AudiencePicker value={v.audience} onChange={(audience) => setV({ ...v, audience })} />
        {inherits && <p className="mt-1 text-xs text-slate-500">Leer = sichtbar wie das Projekt.</p>}
      </div>
      <div className="flex gap-2">
        <button className="btn-primary" disabled={saving || createProject.isPending}>{initial ? 'Speichern' : 'Anlegen'}</button>
        <button type="button" className="btn-secondary" onClick={onCancel}>Abbrechen</button>
      </div>
      <ErrorText error={createProject.error ?? error} />
    </form>
  );
}

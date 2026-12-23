/**
 * Onboarding of new team members: overview (/personal/einarbeitung), checklist per person (also on the page of
 * the person) and the template in the settings. Only hiring.manage.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { ArrowDown, ArrowUp, Check, ListChecks, Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { api, call } from '../../api';
import { CardHeader, Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { fmtDate, todayIso } from '../../lib/dates';

type Responsible = 'leitung' | 'vorstand' | 'team' | 'person';
export const RESPONSIBLE_LABEL: Record<Responsible, string> = { leitung: 'Leitung', vorstand: 'Vorstand', team: 'Team', person: 'neue Person' };
type Checklist = Awaited<ReturnType<typeof fetchChecklist>>;
type Item = Checklist['items'][number];
type TemplateItem = { title: string; hint: string; responsible: Responsible; offsetDays: number };

const fetchChecklist = (userId: number) => call(api.hiring.onboarding[':userId'].$get({ param: { userId: String(userId) } }));

function useOnboardingActions(userId: number) {
  const qc = useQueryClient();
  const done = () => void qc.invalidateQueries({ queryKey: ['hiring', 'onboarding'] });
  const param = { userId: String(userId) };
  return {
    start: useMutation({ mutationFn: (startDate: string) => call(api.hiring.onboarding[':userId'].$post({ param, json: { startDate } })), onSuccess: done }),
    remove: useMutation({ mutationFn: () => call(api.hiring.onboarding[':userId'].$delete({ param })), onSuccess: done }),
    add: useMutation({
      mutationFn: (json: { title: string; responsible: Responsible; dueDate: string | null }) => call(api.hiring.onboarding[':userId'].items.$post({ param, json })),
      onSuccess: done,
    }),
    update: useMutation({
      mutationFn: ({ id, ...json }: { id: number; done?: boolean; note?: string | null; dueDate?: string | null }) => call(api.hiring.onboarding.items[':id'].$patch({ param: { id: String(id) }, json })),
      onSuccess: done,
    }),
    removeItem: useMutation({ mutationFn: (id: number) => call(api.hiring.onboarding.items[':id'].$delete({ param: { id: String(id) } })), onSuccess: done }),
  };
}

/** Overview: who is being onboarded, with progress and next due date */
export function OnboardingPage() {
  return (
    <RequirePermission perm="hiring.manage">
      <OnboardingOverview />
    </RequirePermission>
  );
}

function OnboardingOverview() {
  const q = useQuery({ queryKey: ['hiring', 'onboarding', 'overview'], queryFn: () => call(api.hiring.onboarding.$get()) });
  const search = useSearch({ strict: false }) as { person?: number | string };
  const navigate = useNavigate();
  const selected = search.person ? Number(search.person) : null;
  const today = todayIso();
  return (
    <>
      <PageHeader
        title="Einarbeitung"
        description="Checklisten für neue Teammitglieder – von Führungszeugnis und Masernschutz bis zum Gespräch vor Ende der Probezeit. Startet beim Übernehmen aus einer Bewerbung oder von Hand auf der Seite der Person."
      >
        <Link to="/einstellungen/personalgewinnung" className="btn-ghost">
          Vorlage bearbeiten
        </Link>
      </PageHeader>
      {selected && (
        <div className="mb-4">
          <ChecklistCard key={selected} userId={selected} onClose={() => void navigate({ to: '/personal/einarbeitung', search: {} })} />
        </div>
      )}
      <section className="card p-0">
        {q.isPending ? (
          <Loading />
        ) : q.data?.length ? (
          <ul className="divide-y divide-slate-100">
            {q.data.map((r) => {
              const complete = r.done === r.total;
              return (
                <li key={r.userId}>
                  <button
                    onClick={() => void navigate({ to: '/personal/einarbeitung', search: { person: r.userId } })}
                    className={`flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left hover:bg-slate-50 ${r.userId === selected ? 'bg-brand-50/60' : ''}`}
                  >
                    <span className="min-w-48 flex-1">
                      <span className="block font-medium text-slate-900">{r.name}</span>
                      <span className="text-xs text-slate-500">
                        {complete ? 'alles erledigt' : r.nextDue ? `nächster Punkt fällig ${fmtDate(r.nextDue)}` : 'offen'}
                        {r.overdue > 0 && <span className="text-danger"> · {r.overdue} überfällig</span>}
                      </span>
                    </span>
                    <Progress done={r.done} total={r.total} />
                    <span className={`badge ${complete ? 'tone-success' : r.nextDue && r.nextDue < today ? 'tone-danger' : 'tone-neutral'}`}>
                      {r.done} / {r.total}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <Empty hint="Beim Übernehmen einer Bewerbung ins Team entsteht die Checkliste automatisch; für andere Personen auf ihrer Seite starten.">Gerade wird niemand eingearbeitet.</Empty>
        )}
        <ErrorText error={q.error} />
      </section>
    </>
  );
}

const Progress = ({ done, total }: { done: number; total: number }) => (
  <span className="hidden h-1.5 w-28 overflow-hidden rounded-full bg-slate-100 sm:block" aria-hidden>
    <span className="block h-full rounded-full bg-brand-500" style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }} />
  </span>
);

/** Checklist of a person; without one: start with the first working day */
export function ChecklistCard({ userId, onClose }: { userId: number; onClose?: () => void }) {
  const q = useQuery({ queryKey: ['hiring', 'onboarding', userId], queryFn: () => fetchChecklist(userId) });
  const a = useOnboardingActions(userId);
  const [startDate, setStartDate] = useState(todayIso());
  const [adding, setAdding] = useState(false);
  if (!q.data) return <section className="card">{q.isPending ? <Loading /> : <ErrorText error={q.error} />}</section>;
  const items = q.data.items;
  const doneCount = items.filter((i) => i.doneAt).length;
  return (
    <section className="card">
      <CardHeader
        title={onClose ? `Einarbeitung: ${q.data.name}` : 'Einarbeitung'}
        description={items.length ? `${doneCount} von ${items.length} erledigt` : 'Checkliste für den Start im Team aus der Vorlage (Einstellungen → Personalgewinnung).'}
      >
        {onClose && (
          <button className="btn-ghost size-8 px-0" onClick={onClose} aria-label="Schließen">
            <X className="size-4" />
          </button>
        )}
      </CardHeader>
      {!items.length ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            a.start.mutate(startDate);
          }}
        >
          <label className="block">
            <span className="label">Erster Arbeitstag</span>
            <input type="date" className="input w-auto" required value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </label>
          <button className="btn-secondary" disabled={a.start.isPending}>
            <ListChecks className="size-4" />
            Einarbeitung starten
          </button>
          <ErrorText error={a.start.error} />
        </form>
      ) : (
        <>
          <ul className="divide-y divide-slate-100">
            {items.map((i) => (
              <ItemRow key={i.id} item={i} actions={a} />
            ))}
          </ul>
          {adding ? (
            <AddItem onDone={() => setAdding(false)} add={a.add} />
          ) : (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
              <button className="btn-ghost h-8" onClick={() => setAdding(true)}>
                <Plus className="size-4" />
                Punkt ergänzen
              </button>
              <button
                className="btn-ghost ml-auto h-8 text-xs text-slate-500 hover:text-danger"
                onClick={() => confirm(`Checkliste von ${q.data.name} mit allen Punkten entfernen?`) && a.remove.mutate()}
              >
                <Trash2 className="size-3.5" />
                Checkliste entfernen
              </button>
            </div>
          )}
        </>
      )}
      <ErrorText error={a.update.error ?? a.removeItem.error ?? a.remove.error} />
    </section>
  );
}

function ItemRow({ item: i, actions: a }: { item: Item; actions: ReturnType<typeof useOnboardingActions> }) {
  const [note, setNote] = useState<string | null>(null);
  const overdue = !i.doneAt && i.dueDate && i.dueDate < todayIso();
  return (
    <li className="flex items-start gap-3 py-2.5">
      <input
        type="checkbox"
        className="mt-1 size-4 accent-brand-600"
        checked={!!i.doneAt}
        onChange={(e) => a.update.mutate({ id: i.id, done: e.target.checked })}
        aria-label={`${i.title} erledigt`}
      />
      <div className="min-w-0 flex-1">
        <div className={`text-sm ${i.doneAt ? 'text-slate-500 line-through' : 'text-slate-900'}`}>{i.title}</div>
        <div className="text-xs text-slate-500">
          {RESPONSIBLE_LABEL[i.responsible]}
          {i.dueDate && <span className={overdue ? 'text-danger' : ''}> · bis {fmtDate(i.dueDate)}</span>}
          {i.doneAt && (
            <>
              {' '}
              · erledigt {fmtDate(i.doneAt.slice(0, 10))}
              {i.doneByName ? ` von ${i.doneByName}` : ''}
            </>
          )}
        </div>
        {i.hint && <div className="mt-0.5 text-xs text-slate-500">{i.hint}</div>}
        {note === null ? (
          i.note ? (
            <button className="mt-1 text-left text-xs text-slate-700 hover:underline" onClick={() => setNote(i.note ?? '')}>
              „{i.note}“
            </button>
          ) : null
        ) : (
          <form
            className="mt-1 flex gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              a.update.mutate({ id: i.id, note: note.trim() || null }, { onSuccess: () => setNote(null) });
            }}
          >
            <input className="input h-8 text-xs" autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder="Notiz, z. B. „Führungszeugnis vom 02.12. eingesehen“" aria-label="Notiz" />
            <button className="btn-secondary h-8 px-2" aria-label="Notiz speichern">
              <Check className="size-3.5" />
            </button>
          </form>
        )}
      </div>
      <div className="flex shrink-0 gap-0.5">
        {note === null && !i.note && (
          <button className="btn-ghost h-7 px-1.5 text-xs" onClick={() => setNote('')}>
            Notiz
          </button>
        )}
        <button className="btn-ghost h-7 px-1.5 hover:text-danger" aria-label={`${i.title} entfernen`} onClick={() => confirm(`„${i.title}“ entfernen?`) && a.removeItem.mutate(i.id)}>
          <X className="size-3.5" />
        </button>
      </div>
    </li>
  );
}

function AddItem({ add, onDone }: { add: ReturnType<typeof useOnboardingActions>['add']; onDone: () => void }) {
  const [v, setV] = useState({ title: '', responsible: 'leitung' as Responsible, dueDate: '' });
  return (
    <form
      className="mt-3 flex flex-wrap items-end gap-2 border-t border-slate-100 pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate({ title: v.title, responsible: v.responsible, dueDate: v.dueDate || null }, { onSuccess: onDone });
      }}
    >
      <label className="block min-w-56 flex-1">
        <span className="label">Punkt</span>
        <input className="input" required autoFocus value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />
      </label>
      <ResponsibleSelect value={v.responsible} onChange={(responsible) => setV({ ...v, responsible })} />
      <label className="block">
        <span className="label">bis</span>
        <input type="date" className="input w-auto" value={v.dueDate} onChange={(e) => setV({ ...v, dueDate: e.target.value })} />
      </label>
      <button className="btn-primary" disabled={add.isPending}>
        Hinzufügen
      </button>
      <button type="button" className="btn-ghost" onClick={onDone}>
        Abbrechen
      </button>
      <ErrorText error={add.error} />
    </form>
  );
}

function ResponsibleSelect({ value, onChange }: { value: Responsible; onChange: (v: Responsible) => void }) {
  return (
    <label className="block">
      <span className="label">Wer</span>
      <select className="input w-auto" value={value} onChange={(e) => onChange(e.target.value as Responsible)}>
        {Object.entries(RESPONSIBLE_LABEL).map(([k, l]) => (
          <option key={k} value={k}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

const offsetLabel = (d: number) => (d === 0 ? 'am ersten Tag' : d < 0 ? `${-d} Tage vorher` : `${d} Tage danach`);

/** Edit the template (settings, hiring) */
export function OnboardingTemplateEditor() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['hiring', 'onboarding', 'template'], queryFn: () => call(api.hiring.onboarding.template.$get()) });
  const [draft, setDraft] = useState<TemplateItem[] | null>(null);
  const save = useMutation({
    mutationFn: (items: TemplateItem[]) => call(api.hiring.onboarding.template.$put({ json: { items } })),
    onSuccess: () => {
      setDraft(null);
      void qc.invalidateQueries({ queryKey: ['hiring', 'onboarding', 'template'] });
    },
  });
  if (!q.data) return q.isPending ? <Loading /> : <ErrorText error={q.error} />;
  const items = draft ?? (q.data as TemplateItem[]);
  const set = (i: number, patch: Partial<TemplateItem>) => setDraft(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...items];
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    setDraft(next);
  };
  return (
    <div className="card">
      <CardHeader title="Vorlage für die Einarbeitung" description="Diese Punkte bekommt jede neue Person im Team. Fällig relativ zum ersten Arbeitstag; Änderungen gelten für neue Checklisten." />
      <ul className="divide-y divide-slate-100">
        {items.map((t, i) => (
          <li key={i} className="space-y-1.5 py-2.5">
            <div className="flex items-center gap-2">
              <input className="input min-w-0 flex-1" value={t.title} onChange={(e) => set(i, { title: e.target.value })} aria-label="Punkt" placeholder="Punkt" />
              <span className="flex shrink-0">
                <button type="button" className="btn-ghost h-7 px-1" disabled={i === 0} onClick={() => move(i, -1)} aria-label="nach oben">
                  <ArrowUp className="size-3.5" />
                </button>
                <button type="button" className="btn-ghost h-7 px-1" disabled={i === items.length - 1} onClick={() => move(i, 1)} aria-label="nach unten">
                  <ArrowDown className="size-3.5" />
                </button>
                <button type="button" className="btn-ghost h-7 px-1 hover:text-danger" onClick={() => setDraft(items.filter((_, j) => j !== i))} aria-label={`${t.title} entfernen`}>
                  <X className="size-3.5" />
                </button>
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select className="input h-8 w-auto text-sm" value={t.responsible} onChange={(e) => set(i, { responsible: e.target.value as Responsible })} aria-label="Wer">
                {Object.entries(RESPONSIBLE_LABEL).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
              <input type="number" className="input h-8 w-20 text-sm" min={-90} max={365} value={t.offsetDays} onChange={(e) => set(i, { offsetDays: Number(e.target.value) })} aria-label="Tage relativ zum ersten Arbeitstag" />
              <span className="w-28 text-xs text-slate-500">{offsetLabel(t.offsetDays)}</span>
              <input className="input h-8 min-w-48 flex-1 text-xs" value={t.hint} onChange={(e) => set(i, { hint: e.target.value })} aria-label="Hinweis" placeholder="Hinweis (optional)" />
            </div>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className="btn-ghost" onClick={() => setDraft([...items, { title: '', hint: '', responsible: 'leitung', offsetDays: 0 }])}>
          <Plus className="size-4" />
          Punkt
        </button>
        {draft && (
          <>
            <button type="button" className="btn-primary ml-auto" disabled={save.isPending || draft.some((t) => !t.title.trim())} onClick={() => save.mutate(draft)}>
              Vorlage speichern
            </button>
            <button type="button" className="btn-ghost" onClick={() => setDraft(null)}>
              Verwerfen
            </button>
          </>
        )}
      </div>
      <ErrorText error={save.error} />
    </div>
  );
}

/** The new person's own items; 404 if the area is off */
export function useMyOnboarding() {
  return useQuery({ queryKey: ['hiring', 'onboarding', 'mine'], queryFn: () => call(api.hiring.onboarding.mine.$get()), retry: false });
}

/** List to tick off on the start page */
export function MyOnboardingList({ items }: { items: NonNullable<ReturnType<typeof useMyOnboarding>['data']>['items'] }) {
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: ({ id, done }: { id: number; done: boolean }) => call(api.hiring.onboarding.mine[':id'].$patch({ param: { id: String(id) }, json: { done } })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['hiring', 'onboarding'] }),
  });
  const today = todayIso();
  return (
    <>
      <ul className="space-y-2.5">
        {items.map((i) => (
          <li key={i.id} className="flex items-start gap-2.5">
            <input type="checkbox" className="mt-0.5 size-4 accent-brand-600" checked={!!i.doneAt} disabled={toggle.isPending} onChange={(e) => toggle.mutate({ id: i.id, done: e.target.checked })} aria-label={`${i.title} erledigt`} />
            <span className="min-w-0 text-sm">
              <span className={i.doneAt ? 'text-slate-500 line-through' : 'text-slate-900'}>{i.title}</span>
              {!i.doneAt && i.dueDate && <span className={`block text-xs ${i.dueDate < today ? 'text-danger' : 'text-slate-500'}`}>bis {fmtDate(i.dueDate)}</span>}
              {!i.doneAt && i.hint && <span className="block text-xs text-slate-500">{i.hint}</span>}
            </span>
          </li>
        ))}
      </ul>
      <ErrorText error={toggle.error} />
    </>
  );
}

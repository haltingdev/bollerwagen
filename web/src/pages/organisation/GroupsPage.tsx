import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Baby, ChevronDown, Pencil, Plus, UserPlus, Users, X } from 'lucide-react';
import { useState } from 'react';
import { api, call, type Group, type StaffMember } from '../../api';
import { Avatar, CardHeader, Empty, ErrorText, Loading, PageHeader, Pill, RequirePermission } from '../../components/ui';
import { AGE_RANGE_LABEL, GROUP_COLOR, useGroups } from '../../lib/groups';
import { isCurrent, useChildren } from '../families';

export function GroupsPage() {
  return (
    <RequirePermission perm="groups.manage">
      <Groups />
    </RequirePermission>
  );
}

const useStaffWithGroups = () => useQuery({ queryKey: ['vacation', 'staff'], queryFn: () => call(api.vacation.staff.$get()) });

function useInvalidateGroups() {
  const qc = useQueryClient();
  return () => {
    for (const k of ['groups', 'vacation', 'families', 'roster']) qc.invalidateQueries({ queryKey: [k] });
  };
}

type GroupInput = Parameters<typeof api.groups.$post>[0]['json'];

export function Groups() {
  const groups = useGroups(true);
  const children = useChildren();
  const staff = useStaffWithGroups();
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  const active = (groups.data ?? []).filter((g) => !g.archivedAt);
  const archived = (groups.data ?? []).filter((g) => g.archivedAt);
  const currentKids = (children.data ?? []).filter(isCurrent);

  return (
    <>
      <PageHeader
        title="Gruppen"
        description="Gruppen der Kita mit Kindern, Plätzen und Team. Sie gelten bei Kindern, in der Anwesenheit, im Dienstplan und für Termine im Kalender."
      >
        <button className="btn-primary" onClick={() => setCreating(true)} disabled={creating}>
          <Plus className="size-4" />
          Neue Gruppe
        </button>
      </PageHeader>

      {creating && <GroupForm onDone={() => setCreating(false)} />}

      {groups.isPending ? (
        <Loading />
      ) : active.length === 0 ? (
        <div className="card">
          <Empty
            hint="Gruppen bilden ab, wie eure Kita aufgeteilt ist, z. B. Krippe und Elementar. Danach richten sich Anwesenheitsliste, Dienstplan und Termine nur für eine Gruppe."
            action={!creating && <button className="btn-primary" onClick={() => setCreating(true)}>Erste Gruppe anlegen</button>}
          >
            Noch keine Gruppen angelegt.
          </Empty>
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          {active.map((g) => (
            <GroupCard key={g.id} group={g} kids={currentKids.filter((c) => c.group?.id === g.id).length} staff={staff.data ?? []} />
          ))}
        </div>
      )}
      <ErrorText error={groups.error ?? staff.error} />

      {archived.length > 0 && (
        <section className="mt-8">
          <button className="eyebrow mb-3 flex items-center gap-1 hover:text-slate-600" onClick={() => setShowArchived((v) => !v)} aria-expanded={showArchived}>
            Archiviert ({archived.length})
            <ChevronDown className={`size-3.5 transition-transform ${showArchived ? '' : '-rotate-90'}`} />
          </button>
          {showArchived && (
            <div className="card divide-y divide-slate-100 py-1">
              {archived.map((g) => (
                <ArchivedRow key={g.id} group={g} />
              ))}
            </div>
          )}
        </section>
      )}
    </>
  );
}

function GroupCard({ group: g, kids, staff }: { group: Group; kids: number; staff: StaffMember[] }) {
  const invalidate = useInvalidateGroups();
  const [editing, setEditing] = useState(false);
  const c = GROUP_COLOR[g.color];
  const team = staff
    .flatMap((s) => s.groups.filter((x) => x.groupId === g.id).map((x) => ({ ...s, kind: x.kind })))
    .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'stamm' ? -1 : 1));
  const remove = useMutation({
    mutationFn: (userId: number) => call(api.vacation.staff[':userId'].groups[':groupId'].$delete({ param: { userId: String(userId), groupId: String(g.id) } })),
    onSuccess: invalidate,
  });
  const archive = useMutation({
    mutationFn: () => call(api.groups[':id'].archive.$post({ param: { id: String(g.id) }, json: { archived: true } })),
    onSuccess: invalidate,
  });

  if (editing) return <GroupForm group={g} onDone={() => setEditing(false)} />;

  const fill = g.capacity ? Math.min(100, (kids / g.capacity) * 100) : 0;
  return (
    <section className="card overflow-hidden p-0">
      <div className={`flex items-start justify-between gap-3 px-5 pt-5 pb-4 ${c.soft}`}>
        <div className="flex items-center gap-3">
          <span className={`icon-chip ${c.badge}`}>
            <Users className="size-[18px]" />
          </span>
          <div>
            <h2 className="text-lg font-semibold">{g.name}</h2>
            <div className="text-xs text-slate-500">{[g.ageRange && AGE_RANGE_LABEL[g.ageRange], g.description].filter(Boolean).join(' · ') || ' '}</div>
          </div>
        </div>
        <button className="btn-ghost size-8 px-0" onClick={() => setEditing(true)} aria-label={`${g.name} bearbeiten`}>
          <Pencil className="size-4" />
        </button>
      </div>

      <div className="space-y-5 px-5 py-4">
        <div>
          <div className="mb-1.5 flex items-baseline justify-between text-sm">
            <span className="flex items-center gap-1.5 font-medium text-slate-700">
              <Baby className="size-4 text-slate-500" />
              Kinder
            </span>
            <span className="font-display text-lg font-semibold text-slate-900">
              {kids}
              {g.capacity != null && <span className="text-sm font-medium text-slate-500"> / {g.capacity}</span>}
            </span>
          </div>
          {g.capacity ? (
            <div className="h-2 overflow-hidden rounded-full bg-slate-100">
              <div className={`h-full rounded-full ${kids > g.capacity ? 'bg-red-500' : c.dot}`} style={{ width: `${fill}%` }} />
            </div>
          ) : (
            <p className="text-xs text-slate-500">Keine Platzzahl hinterlegt</p>
          )}
        </div>

        <div>
          <div className="mb-2 flex items-center gap-1.5 text-sm font-medium text-slate-700">
            <Users className="size-4 text-slate-500" />
            Team
          </div>
          {team.length ? (
            <ul className="space-y-1.5">
              {team.map((m) => (
                <li key={m.id} className="flex items-center gap-2.5">
                  <Avatar name={m.name} size="sm" />
                  <span className="flex-1 text-sm font-medium text-slate-800">{m.name}</span>
                  <Pill className={m.kind === 'stamm' ? 'bg-brand-50 text-brand-700' : 'tone-neutral'}>
                    {m.kind === 'stamm' ? 'Stammgruppe' : 'Springer'}
                  </Pill>
                  <button
                    className="btn-ghost size-7 px-0 text-slate-500 hover:text-danger"
                    aria-label={`${m.name} aus ${g.name} entfernen`}
                    onClick={() => remove.mutate(m.id)}
                  >
                    <X className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">Noch niemand zugeordnet.</p>
          )}
          <AddStaff group={g} staff={staff.filter((s) => !team.some((t) => t.id === s.id))} />
        </div>

        <div className="flex justify-end border-t border-slate-100 pt-3">
          <button
            className="btn-ghost text-slate-500"
            disabled={archive.isPending}
            onClick={() => confirm(`Gruppe „${g.name}“ archivieren? Sie verschwindet aus den Auswahllisten, die Historie bleibt erhalten.`) && archive.mutate()}
          >
            <Archive className="size-4" />
            Archivieren
          </button>
        </div>
        <ErrorText error={remove.error ?? archive.error} />
      </div>
    </section>
  );
}

function AddStaff({ group, staff }: { group: Group; staff: StaffMember[] }) {
  const invalidate = useInvalidateGroups();
  const [userId, setUserId] = useState('');
  const [kind, setKind] = useState<'stamm' | 'springer'>('stamm');
  const add = useMutation({
    mutationFn: () =>
      call(api.vacation.staff[':userId'].groups[':groupId'].$put({ param: { userId, groupId: String(group.id) }, json: { kind } })),
    onSuccess: () => {
      setUserId('');
      invalidate();
    },
  });
  if (staff.length === 0) return null;
  return (
    <form
      className="mt-3 flex flex-wrap gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate();
      }}
    >
      <select className="input min-w-36 flex-1" value={userId} onChange={(e) => setUserId(e.target.value)} aria-label="Mitarbeiter" required>
        <option value="">Mitarbeiter zuordnen …</option>
        {staff.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
      <select className="input w-auto" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} aria-label="Art">
        <option value="stamm">Stammgruppe</option>
        <option value="springer">Springer</option>
      </select>
      <button className="btn-secondary" disabled={!userId || add.isPending}>
        <UserPlus className="size-4" />
        Zuordnen
      </button>
      <ErrorText error={add.error} />
    </form>
  );
}

function GroupForm({ group, onDone }: { group?: Group; onDone: () => void }) {
  const invalidate = useInvalidateGroups();
  const [v, setV] = useState({
    name: group?.name ?? '',
    color: group?.color ?? ('brand' as Group['color']),
    ageRange: group?.ageRange ?? null,
    capacity: group?.capacity != null ? String(group.capacity) : '',
    description: group?.description ?? '',
  });
  const save = useMutation({
    mutationFn: () => {
      const json: GroupInput = { ...v, capacity: v.capacity === '' ? null : Number(v.capacity) };
      return group ? call(api.groups[':id'].$patch({ param: { id: String(group.id) }, json })) : call(api.groups.$post({ json }));
    },
    onSuccess: () => {
      invalidate();
      onDone();
    },
  });
  return (
    <form
      className="card mb-5 space-y-4 border-brand-200"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <CardHeader title={group ? `Gruppe „${group.name}“ bearbeiten` : 'Neue Gruppe'}>
        <button type="button" className="btn-ghost size-8 px-0" onClick={onDone} aria-label="Schließen">
          <X className="size-4" />
        </button>
      </CardHeader>
      <div className="grid gap-3 sm:grid-cols-6">
        <div className="sm:col-span-3">
          <label className="label" htmlFor="g-name">Name</label>
          <input id="g-name" className="input" required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="z. B. Sonnen" />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="g-age">Alter</label>
          <select id="g-age" className="input" value={v.ageRange ?? ''} onChange={(e) => setV({ ...v, ageRange: (e.target.value || null) as typeof v.ageRange })}>
            <option value="">–</option>
            {Object.entries(AGE_RANGE_LABEL).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-1">
          <label className="label" htmlFor="g-cap">Plätze</label>
          <input id="g-cap" className="input" inputMode="numeric" value={v.capacity} onChange={(e) => setV({ ...v, capacity: e.target.value.replace(/\D/g, '') })} />
        </div>
        <div className="sm:col-span-6">
          <label className="label" htmlFor="g-desc">Beschreibung</label>
          <input id="g-desc" className="input" value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} placeholder="optional" />
        </div>
        <div className="sm:col-span-6">
          <span className="label">Farbe</span>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(GROUP_COLOR) as Group['color'][]).map((col) => (
              <button
                key={col}
                type="button"
                title={GROUP_COLOR[col].label}
                aria-label={`Farbe ${GROUP_COLOR[col].label}`}
                aria-pressed={v.color === col}
                onClick={() => setV({ ...v, color: col })}
                className={`size-8 rounded-full ring-offset-2 transition-shadow ${GROUP_COLOR[col].dot} ${v.color === col ? 'ring-2 ring-slate-800' : 'hover:ring-2 hover:ring-slate-300'}`}
              />
            ))}
          </div>
        </div>
      </div>
      <div className="flex gap-2">
        <button className="btn-primary" disabled={save.isPending}>Speichern</button>
        <button type="button" className="btn-secondary" onClick={onDone}>Abbrechen</button>
      </div>
      <ErrorText error={save.error} />
    </form>
  );
}

function ArchivedRow({ group: g }: { group: Group }) {
  const invalidate = useInvalidateGroups();
  const restore = useMutation({
    mutationFn: () => call(api.groups[':id'].archive.$post({ param: { id: String(g.id) }, json: { archived: false } })),
    onSuccess: invalidate,
  });
  return (
    <div className="flex items-center gap-3 py-2.5">
      <span className={`size-2.5 rounded-full ${GROUP_COLOR[g.color].dot}`} />
      <span className="flex-1 text-sm text-slate-600">{g.name}</span>
      <button className="btn-ghost" disabled={restore.isPending} onClick={() => restore.mutate()}>
        <ArchiveRestore className="size-4" />
        Wiederherstellen
      </button>
    </div>
  );
}

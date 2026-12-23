import { Link, useSearch } from '@tanstack/react-router';
import { Baby, Home, KeyRound, LayoutGrid, List, Pencil, Plus, Trash2, UserPlus, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Household } from '../../api';
import { ContactLinks, matches, SearchInput } from '../../components/people';
import { DownloadLink, Empty, ErrorText, exportUrl, Loading, PageHeader, Pill, RequirePermission, Stats } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { ageLabel, todayIso } from '../../lib/dates';
import { GROUP_COLOR, GroupBadge, GroupSelect, useGroups } from '../../lib/groups';
import { AddChild, AddGuardian } from './AddForms';
import { OpenChangeRequests } from './ChildExtras';
import { isCurrent, useChildren, useGuardians, useHouseholdActions, useHouseholds } from './queries';

export function FamiliesPage() {
  return (
    <RequirePermission perm="families.view">
      <Families />
    </RequirePermission>
  );
}

type Child = NonNullable<ReturnType<typeof useChildren>['data']>[number];
type Guardian = NonNullable<ReturnType<typeof useGuardians>['data']>[number];
type Kid = Household['children'][number] & Partial<Child>;
type Adult = Household['members'][number] & Partial<Guardian> & { relations: string[] };
/** Family with details from the lists of children and guardians (group, age, phone, membership) */
type Family = Household & { kids: Kid[]; adults: Adult[] };

type View = 'list' | 'cards';
type Status = 'active' | 'former' | 'all';
type Flag = '' | 'member' | 'noLogin' | 'incomplete';

const VIEW_KEY = 'families.view';
const FLAGS: { v: Flag; label: string }[] = [
  { v: '', label: 'Alle Merkmale' },
  { v: 'member', label: 'mit Vereinsmitglied' },
  { v: 'noLogin', label: 'ohne Login-Zugang' },
  { v: 'incomplete', label: 'unvollständig' },
];

function Families() {
  const me = useUser();
  const manage = can(me, 'families.manage');
  const households = useHouseholds();
  const children = useChildren();
  const guardians = useGuardians();
  const groups = useGroups();
  const { create } = useHouseholdActions();

  const [q, setQ] = useState('');
  const [status, setStatus] = useState<Status>('active');
  const [group, setGroup] = useState<number | null>(null);
  const [flag, setFlag] = useState<Flag>('');
  const [view, setViewState] = useState<View>(() => (localStorage.getItem(VIEW_KEY) === 'cards' ? 'cards' : 'list'));
  const setView = (v: View) => {
    setViewState(v);
    localStorage.setItem(VIEW_KEY, v);
  };
  const [adding, setAdding] = useState<'child' | 'guardian' | null>(null);

  // from the search: /familien?familie=ID opens the page at this family
  const search = useSearch({ strict: false }) as { familie?: number | string };
  const linkedId = search.familie ? Number(search.familie) : null;
  const linkedInactive = !!households.data?.some((f) => f.id === linkedId && !f.active);
  useEffect(() => {
    if (linkedInactive) setStatus('all');
  }, [linkedInactive]);

  const allKids = children.data ?? [];
  const allGuardians = guardians.data ?? [];
  const currentKids = allKids.filter(isCurrent);

  const families = useMemo<Family[]>(() => {
    const kidById = new Map((children.data ?? []).map((c) => [c.id, c]));
    const guardianById = new Map((guardians.data ?? []).map((g) => [g.id, g]));
    return (households.data ?? []).map((f) => {
      const kidIds = new Set(f.children.map((k) => k.id));
      return {
        ...f,
        kids: f.children.map((k) => ({ ...kidById.get(k.id), ...k })),
        adults: f.members.map((m) => {
          const g = guardianById.get(m.id);
          const relations = [...new Set((g?.children ?? []).filter((c) => kidIds.has(c.id) && c.relation).map((c) => c.relation as string))];
          return { ...g, ...m, relations };
        }),
      };
    });
  }, [households.data, children.data, guardians.data]);

  const familyKidIds = new Set(families.flatMap((f) => f.children.map((k) => k.id)));
  const familyAdultIds = new Set(families.flatMap((f) => f.members.map((m) => m.id)));

  const filtering = !!q || !!group || !!flag || status !== 'active';
  const rows = families.filter(
    (f) =>
      (status === 'all' || (status === 'active' ? f.active : !f.active)) &&
      (!group || f.kids.some((k) => k.group?.id === group)) &&
      (flag === '' ||
        (flag === 'member' && f.adults.some((a) => a.isMember)) ||
        (flag === 'noLogin' && f.adults.some((a) => !a.hasLogin)) ||
        (flag === 'incomplete' && (f.adults.length === 0 || f.kids.length === 0))) &&
      matches(
        q,
        f.name,
        f.note,
        ...f.adults.flatMap((a) => [a.name, a.email, a.phone, a.city, ...a.relations]),
        ...f.kids.flatMap((k) => [k.firstName, k.lastName, `${k.firstName} ${k.lastName}`, k.group?.name]),
      ),
  );

  // children and guardians that belong to no family (yet); otherwise they would not show up on this page
  const looseKids = currentKids.filter((c) => !familyKidIds.has(c.id) && (!group || c.group?.id === group) && matches(q, c.firstName, c.lastName, `${c.firstName} ${c.lastName}`));
  const looseGuardians = group ? [] : allGuardians.filter((g) => !familyAdultIds.has(g.id) && matches(q, g.name, g.email, g.phone, g.city));

  const pending = households.isPending || children.isPending || guardians.isPending;

  return (
    <>
      <PageHeader
        title="Familien"
        description="Kinder, Erziehungsberechtigte und Familien an einem Ort. Eine Familie fasst Erziehungsberechtigte und Kinder zusammen, z. B. für Dienste und Pflichtstunden."
      >
        <DownloadLink
          href={exportUrl('list_children', 'csv', {}, `Kinderliste ${todayIso()}`)}
          title="Kinder in Betreuung mit Gruppe und Erziehungsberechtigten, ohne Gesundheitsangaben"
        >
          Kinderliste (CSV)
        </DownloadLink>
        {manage && (
          <>
            <button className="btn-secondary" onClick={() => setAdding('guardian')} disabled={adding === 'guardian'}>
              <UserPlus className="size-4" />
              Erziehungsberechtigte
            </button>
            <button
              className="btn-secondary"
              disabled={create.isPending}
              onClick={() => {
                const name = prompt('Name der Familie', 'Familie ');
                if (name?.trim()) create.mutate({ name: name.trim() });
              }}
            >
              <Home className="size-4" />
              Familie
            </button>
            <button className="btn-primary" onClick={() => setAdding('child')} disabled={adding === 'child'}>
              <Plus className="size-4" />
              Kind hinzufügen
            </button>
          </>
        )}
      </PageHeader>
      <OpenChangeRequests />

      <div className="mb-6 grid gap-4 2xl:grid-cols-[3fr_2fr]">
        <Stats
          className=""
          items={[
            {
              key: 'alle',
              label: 'Kinder in Betreuung',
              value: currentKids.length,
            },
            ...(groups.data ?? []).slice(0, 3).map((g) => {
              const n = currentKids.filter((c) => c.group?.id === g.id).length;
              return {
                key: g.id,
                label: (
                  <span className="inline-flex items-center gap-1.5">
                    <span className={`size-2 rounded-full ${GROUP_COLOR[g.color].dot}`} />
                    {g.name}
                  </span>
                ),
                value: n,
                hint: g.capacity ? `${g.capacity - n} von ${g.capacity} frei` : undefined,
              };
            }),
          ]}
        />
        <Stats
          className=""
          items={[
            { label: 'Erziehungsberechtigte', value: allGuardians.length },
            {
              label: 'davon Vereinsmitglied',
              value: allGuardians.filter((g) => g.isMember).length,
            },
            {
              label: 'ohne zugeordnetes Kind',
              value: allGuardians.filter((g) => g.children.length === 0).length,
            },
          ]}
        />
      </div>

      {adding === 'child' && <AddChild onDone={() => setAdding(null)} />}
      {adding === 'guardian' && <AddGuardian onDone={() => setAdding(null)} />}

      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput value={q} onChange={setQ} placeholder="Familie, Kind, Person, Telefon, Ort …" />
          <select className="input w-auto" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value as Status)}>
            <option value="active">Aktuelle Familien</option>
            <option value="former">Ehemalige</option>
            <option value="all">Alle</option>
          </select>
          {!!groups.data?.length && <GroupSelect value={group} onChange={setGroup} emptyLabel="Alle Gruppen" className="input w-auto" />}
          <select className="input w-auto" aria-label="Merkmal" value={flag} onChange={(e) => setFlag(e.target.value as Flag)}>
            {FLAGS.map((f) => (
              <option key={f.v} value={f.v}>
                {f.label}
              </option>
            ))}
          </select>
          {filtering && (
            <button
              className="btn-ghost h-9 px-2.5 text-sm"
              onClick={() => {
                setQ('');
                setStatus('active');
                setGroup(null);
                setFlag('');
              }}
            >
              <X className="size-4" />
              Zurücksetzen
            </button>
          )}
        </div>
        <div className="ml-auto flex items-center gap-3">
          <span className="text-sm whitespace-nowrap text-slate-500 tabular-nums">
            {rows.length} {rows.length === 1 ? 'Familie' : 'Familien'}
          </span>
          <div className="inline-flex rounded-lg bg-slate-100 p-1 text-sm">
            {(
              [
                { v: 'list', label: 'Liste', icon: List },
                { v: 'cards', label: 'Karten', icon: LayoutGrid },
              ] as const
            ).map(({ v, label, icon: Icon }) => (
              <button
                key={v}
                onClick={() => setView(v)}
                aria-pressed={view === v}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium ${view === v ? 'bg-white shadow-sm' : 'text-slate-500'}`}
              >
                <Icon className="size-4" />
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {pending ? (
        <Loading />
      ) : rows.length ? (
        view === 'list' ? (
          <FamilyTable rows={rows} manage={manage} linkedId={linkedId} />
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {rows.map((f) => (
              <FamilyCard key={f.id} f={f} manage={manage} linked={f.id === linkedId} />
            ))}
          </div>
        )
      ) : (
        <div className="card">
          <Empty
            hint={
              families.length
                ? undefined
                : 'Mit „Kind hinzufügen“ legst du ein Kind an und ordnest beim Kind die Erziehungsberechtigten zu – die Familie entsteht dabei automatisch.'
            }
          >
            {families.length ? 'Keine Familien zu diesen Filtern.' : 'Noch keine Familien.'}
          </Empty>
        </div>
      )}

      {!pending && (looseKids.length > 0 || looseGuardians.length > 0) && status !== 'former' && flag === '' && (
        <section className="card mt-6">
          <h2 className="text-base font-semibold">Ohne Familie</h2>
          <p className="mb-3 text-sm text-slate-500">Ordne beim Kind Erziehungsberechtigte zu oder füge sie einer Familie hinzu.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            {looseKids.length > 0 && (
              <div>
                <h3 className="eyebrow mb-1.5">Kinder in Betreuung</h3>
                <ul className="space-y-1">
                  {looseKids.map((c) => (
                    <li key={c.id} className="flex items-center gap-2 text-sm">
                      <KidLink k={c} />
                      <GroupBadge group={c.group} />
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {looseGuardians.length > 0 && (
              <div>
                <h3 className="eyebrow mb-1.5">Erziehungsberechtigte</h3>
                <ul className="space-y-1">
                  {looseGuardians.map((g) => (
                    <li key={g.id} className="text-sm">
                      <Link to="/personen/$id" params={{ id: String(g.id) }} className="text-slate-800 hover:text-brand-700">
                        {g.name}
                      </Link>
                      {g.children.length > 0 && <span className="text-slate-500"> · {g.children.map((c) => c.firstName).join(', ')}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </section>
      )}
      <ErrorText error={households.error ?? children.error ?? guardians.error ?? create.error} />
    </>
  );
}

/** scrolls the family linked by ?familie=ID into view */
function useScrollToLinked<T extends HTMLElement>(linked: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (linked) ref.current?.scrollIntoView({ block: 'center' });
  }, [linked]);
  return ref;
}

function FamilyTable({ rows, manage, linkedId }: { rows: Family[]; manage: boolean; linkedId: number | null }) {
  return (
    <section className="card p-0">
      <div className="overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>Familie</th>
              <th>Kinder</th>
              <th>Erziehungsberechtigte</th>
              <th>Telefon</th>
              {manage && <th className="w-0" />}
            </tr>
          </thead>
          <tbody>
            {rows.map((f) => (
              <FamilyRow key={f.id} f={f} manage={manage} linked={f.id === linkedId} />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function FamilyRow({ f, manage, linked }: { f: Family; manage: boolean; linked: boolean }) {
  const [adding, setAdding] = useState(false);
  const ref = useScrollToLinked<HTMLTableRowElement>(linked);
  const cols = manage ? 5 : 4;
  return (
    <>
      <tr ref={ref} className={`align-top ${f.active ? '' : 'opacity-60'} ${linked ? 'bg-brand-50' : ''}`}>
        <td>
          <span className="font-medium text-slate-800">{f.name}</span>
          {!f.active && <span className="block text-xs text-slate-500">ehemalig</span>}
          {f.note && <span className="block text-xs text-slate-500">{f.note}</span>}
        </td>
        <td>
          <ul className="space-y-1">
            {f.kids.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                <KidLink k={k} />
                {k.birthDate && <span className="text-xs text-slate-500">{ageLabel(k.birthDate)}</span>}
                {k.group && <GroupBadge group={k.group} />}
              </li>
            ))}
            {f.kids.length === 0 && <li className="text-sm text-warning">kein Kind</li>}
          </ul>
        </td>
        <td>
          <ul className="space-y-1">
            {f.adults.map((a) => (
              <li key={a.id} className="text-sm">
                <AdultLink a={a} />
              </li>
            ))}
            {f.adults.length === 0 && <li className="text-sm text-warning">niemand</li>}
          </ul>
        </td>
        <td>
          <ul className="space-y-1">
            {f.adults.map((a) => (
              <li key={a.id}>{a.phone ? <ContactLinks phone={a.phone} /> : <span className="text-sm text-slate-400">–</span>}</li>
            ))}
          </ul>
        </td>
        {manage && (
          <td className="whitespace-nowrap">
            <FamilyActions f={f} onAdd={() => setAdding((v) => !v)} />
          </td>
        )}
      </tr>
      {adding && (
        <tr>
          <td colSpan={cols} className="pt-0">
            <FamilyEditor f={f} onDone={() => setAdding(false)} />
          </td>
        </tr>
      )}
    </>
  );
}

function FamilyCard({ f, manage, linked }: { f: Family; manage: boolean; linked: boolean }) {
  const [adding, setAdding] = useState(false);
  const ref = useScrollToLinked<HTMLElement>(linked);
  return (
    <section ref={ref} className={`card ${f.active ? '' : 'opacity-70'} ${linked ? 'border-brand-400 ring-2 ring-brand-100' : ''}`}>
      <div className="mb-3 flex items-start gap-3">
        <span className="icon-chip size-10 tone-neutral">
          <Home className="size-5" />
        </span>
        <div className="flex-1">
          <h2 className="text-base font-semibold">{f.name}</h2>
          {!f.active && <p className="text-xs text-slate-500">ehemalig – kein Kind mehr in Betreuung</p>}
          {f.note && <p className="text-xs text-slate-500">{f.note}</p>}
        </div>
        {manage && <FamilyActions f={f} onAdd={() => setAdding((v) => !v)} />}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <h3 className="eyebrow mb-1.5">Kinder</h3>
          <ul className="space-y-1.5">
            {f.kids.map((k) => (
              <li key={k.id} className="text-sm">
                <KidLink k={k} />
                <span className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  {k.group && <GroupBadge group={k.group} />}
                  {k.birthDate && ageLabel(k.birthDate)}
                </span>
              </li>
            ))}
            {f.kids.length === 0 && <li className="text-sm text-warning">kein Kind</li>}
          </ul>
        </div>
        <div>
          <h3 className="eyebrow mb-1.5">Erziehungsberechtigte</h3>
          <ul className="space-y-1.5">
            {f.adults.map((a) => (
              <li key={a.id} className="text-sm">
                <AdultLink a={a} />
                {a.phone && <ContactLinks phone={a.phone} />}
              </li>
            ))}
            {f.adults.length === 0 && <li className="text-sm text-warning">niemand</li>}
          </ul>
        </div>
      </div>
      {adding && <FamilyEditor f={f} onDone={() => setAdding(false)} />}
    </section>
  );
}

function KidLink({
  k,
}: {
  k: {
    id: number;
    firstName: string;
    lastName: string;
    endDate?: string | null;
  };
}) {
  const former = k.endDate !== undefined && !isCurrent({ endDate: k.endDate ?? null });
  return (
    <Link
      to="/kinder/$id"
      params={{ id: String(k.id) }}
      className={`inline-flex items-center gap-1.5 font-medium hover:text-brand-700 ${former ? 'text-slate-500' : 'text-slate-800'}`}
    >
      <Baby className="size-3.5 text-slate-400" />
      {k.firstName} {k.lastName}
      {former && <span className="text-xs font-normal">(ehemalig)</span>}
    </Link>
  );
}

function AdultLink({ a }: { a: Adult }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5">
      <Link to="/personen/$id" params={{ id: String(a.id) }} className="text-slate-800 hover:text-brand-700">
        {a.name}
      </Link>
      {a.hasLogin && <KeyRound className="size-3 text-slate-500" aria-label="hat Login-Zugang" />}
      {a.relations.length > 0 && <span className="text-slate-500">· {a.relations.join(', ')}</span>}
      {a.isMember && <Pill className="bg-brand-50 text-brand-700">Mitglied</Pill>}
    </span>
  );
}

function FamilyActions({ f, onAdd }: { f: Family; onAdd: () => void }) {
  const a = useHouseholdActions();
  return (
    <div className="flex gap-1">
      <button className="btn-ghost size-8 px-0 text-slate-500" aria-label={`${f.name} bearbeiten`} title="Personen und Kinder bearbeiten" onClick={onAdd}>
        <Pencil className="size-4" />
      </button>
      <button
        className="btn-ghost size-8 px-0 text-slate-500 hover:text-danger"
        aria-label={`${f.name} löschen`}
        title="Familie löschen"
        onClick={() => confirm(`${f.name} löschen? Dienste und Stundenkonto der Familie werden mit gelöscht.`) && a.remove.mutate(f.id)}
      >
        <Trash2 className="size-4" />
      </button>
      <ErrorText error={a.remove.error} />
    </div>
  );
}

/** Edit a family: rename it, add or remove people and children */
function FamilyEditor({ f, onDone }: { f: Family; onDone: () => void }) {
  const guardians = useGuardians();
  const kids = useChildren();
  const a = useHouseholdActions();
  const remove = (label: string, run: () => void) => confirm(`${label}?`) && run();
  return (
    <div className="mt-3 space-y-3 rounded-xl bg-slate-50 p-3">
      <div className="flex flex-wrap gap-1.5">
        {f.adults.map((m) => (
          <Chip key={`a${m.id}`} label={m.name} onRemove={() => remove(`${m.name} aus ${f.name} entfernen`, () => a.removeMember.mutate({ id: f.id, userId: m.id }))} />
        ))}
        {f.kids.map((k) => (
          <Chip
            key={`k${k.id}`}
            label={`${k.firstName} ${k.lastName}`}
            onRemove={() => remove(`${k.firstName} aus ${f.name} entfernen`, () => a.removeChild.mutate({ id: f.id, childId: k.id }))}
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select
          className="input w-auto"
          value=""
          aria-label="Erziehungsberechtigte hinzufügen"
          onChange={(e) => e.target.value && a.addMember.mutate({ id: f.id, userId: Number(e.target.value) })}
        >
          <option value="">+ Erziehungsberechtigte …</option>
          {guardians.data
            ?.filter((g) => !f.members.some((m) => m.id === g.id))
            .map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
        </select>
        <select className="input w-auto" value="" aria-label="Kind hinzufügen" onChange={(e) => e.target.value && a.addChild.mutate({ id: f.id, childId: Number(e.target.value) })}>
          <option value="">+ Kind …</option>
          {kids.data
            ?.filter((k) => !f.children.some((c) => c.id === k.id))
            .map((k) => (
              <option key={k.id} value={k.id}>
                {k.firstName} {k.lastName}
              </option>
            ))}
        </select>
        <button
          className="btn-ghost h-9 text-sm"
          onClick={() => {
            const name = prompt('Name der Familie', f.name);
            if (name?.trim() && name !== f.name) a.update.mutate({ id: f.id, name: name.trim() });
          }}
        >
          Umbenennen
        </button>
        <button className="btn-secondary h-9 sm:ml-auto" onClick={onDone}>
          Fertig
        </button>
      </div>
      <ErrorText error={a.update.error ?? a.addMember.error ?? a.addChild.error ?? a.removeMember.error ?? a.removeChild.error} />
    </div>
  );
}

function Chip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-white py-0.5 pr-1 pl-2.5 text-xs font-medium text-slate-700 ring-1 ring-slate-200">
      {label}
      <button className="rounded-full p-0.5 text-slate-400 hover:text-danger" aria-label={`${label} entfernen`} title={`${label} entfernen`} onClick={onRemove}>
        <X className="size-3" />
      </button>
    </span>
  );
}

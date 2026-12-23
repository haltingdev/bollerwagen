import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useRouter } from '@tanstack/react-router';
import { ArrowLeft, KeyRound, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, call, type Person } from '../api';
import { ContactLinks, PersonFields, RolePills } from '../components/people';
import { Avatar, CardHeader, Def, ErrorText, Loading, PageHeader, Pill } from '../components/ui';
import { TargetDocumentsCard } from '../components/TargetDocuments';
import { can, useUser } from '../lib/auth';
import { ageLabel, fmtDate } from '../lib/dates';
import { OnboardingChecklist } from './hiring';
import { MEMBERSHIP_TYPE_LABEL } from './members';

export function PersonPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const router = useRouter();
  const person = useQuery({ queryKey: ['people', 'detail', Number(id)], queryFn: () => call(api.people[':id'].$get({ param: { id } })) });
  return (
    <>
      <button onClick={() => router.history.back()} className="mb-4 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="size-4" />
        Zurück
      </button>
      {person.isPending ? <Loading /> : person.data ? <Detail p={person.data} /> : <ErrorText error={person.error} />}
    </>
  );
}

function useInvalidatePeople() {
  const qc = useQueryClient();
  return () => {
    for (const key of ['people', 'members', 'families', 'users', 'me']) qc.invalidateQueries({ queryKey: [key] });
  };
}

function Detail({ p }: { p: Person }) {
  const me = useUser();
  return (
    <>
      <PageHeader
        title={
          <span className="flex items-center gap-4">
            <Avatar name={p.name} />
            {p.name}
          </span>
        }
      >
        <RolePills roles={p.roles} />
      </PageHeader>

      {!p.hasLogin && (
        <p className="mb-4 flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600">
          <KeyRound className="size-4 text-slate-500" />
          Kein Login-Zugang – die Person wird nur als Kontakt geführt.
          {can(me, 'users.manage') && (
            <Link to="/nutzer" className="ml-auto font-medium text-brand-700 hover:underline">
              Zugang vergeben
            </Link>
          )}
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <MasterData p={p} />
        <div className="space-y-6">
          {p.isMember && p.membership && <Membership p={p} editable={can(me, 'members.manage')} />}
          {p.isGuardian && <Kids p={p} />}
          {can(me, 'hiring.manage') && p.roles.some((r) => ['mitarbeiter', 'leitung'].includes(r)) && <OnboardingChecklist userId={p.id} />}
          {can(me, 'documents.personnel') && (
            <TargetDocumentsCard target={{ personId: p.id }} canUpload description="Personalunterlagen (z. B. Arbeitsvertrag). Sichtbar für die Person selbst und für alle, die Personalunterlagen verwalten (standardmäßig der Vorstand); verschlüsselt gespeichert." />
          )}
        </div>
      </div>
    </>
  );
}

function MasterData({ p }: { p: Person }) {
  const invalidate = useInvalidatePeople();
  const [editing, setEditing] = useState(false);
  const initial = { name: p.name, email: p.email, phone: p.phone ?? '', street: p.street ?? '', postalCode: p.postalCode ?? '', city: p.city ?? '' };
  const [value, setValue] = useState(initial);
  const [notes, setNotes] = useState(p.notes ?? '');
  const save = useMutation({
    mutationFn: () => call(api.people[':id'].$patch({ param: { id: String(p.id) }, json: { ...value, notes } })),
    onSuccess: () => {
      invalidate();
      setEditing(false);
    },
  });

  return (
    <section className="card">
      <CardHeader title="Stammdaten">
        {p.canEdit && !editing && (
          <button className="btn-secondary" onClick={() => setEditing(true)}>
            Bearbeiten
          </button>
        )}
      </CardHeader>
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <PersonFields value={value} onChange={(v) => setValue({ ...value, ...v } as typeof value)} />
          <div className="mt-3">
            <label className="label" htmlFor="p-notes">Notizen</label>
            <textarea id="p-notes" className="input h-auto min-h-20 py-2" aria-describedby="p-notes-hint" value={notes} onChange={(e) => setNotes(e.target.value)} />
            <p id="p-notes-hint" className="mt-1 text-xs text-slate-500">Die Person kann diese Notizen in ihrem eigenen Profil abrufen. Vertrauliches gehört in die Personalunterlagen.</p>
          </div>
          <div className="mt-5 flex gap-2">
            <button className="btn-primary" disabled={save.isPending}>Speichern</button>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setValue(initial);
                setNotes(p.notes ?? '');
                setEditing(false);
              }}
            >
              Abbrechen
            </button>
          </div>
          <ErrorText error={save.error} />
        </form>
      ) : (
        <dl className="grid gap-x-6 gap-y-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="eyebrow mb-1">Kontakt</dt>
            <dd>
              <ContactLinks email={p.email} phone={p.phone} />
            </dd>
          </div>
          <div>
            <dt className="eyebrow mb-1">Adresse</dt>
            <dd className="text-slate-800">
              {p.street || p.city ? (
                <>
                  {p.street}
                  <br />
                  {[p.postalCode, p.city].filter(Boolean).join(' ')}
                </>
              ) : (
                <span className="text-slate-500">–</span>
              )}
            </dd>
          </div>
          {p.notes && (
            <div className="sm:col-span-2">
              <dt className="eyebrow mb-1">Notizen</dt>
              <dd className="whitespace-pre-line text-slate-800">{p.notes}</dd>
            </div>
          )}
        </dl>
      )}
    </section>
  );
}

function Membership({ p, editable }: { p: Person; editable: boolean }) {
  const invalidate = useInvalidatePeople();
  const m = p.membership!;
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState({ memberNumber: m.memberNumber ?? '', type: m.type, joinedAt: m.joinedAt ?? '', leftAt: m.leftAt ?? '', notes: m.notes ?? '' });
  const save = useMutation({
    mutationFn: () => call(api.members[':userId'].$patch({ param: { userId: String(p.id) }, json: v })),
    onSuccess: () => {
      invalidate();
      setEditing(false);
    },
  });
  const remove = useMutation({
    mutationFn: () => call(api.members[':userId'].$delete({ param: { userId: String(p.id) } })),
    onSuccess: invalidate,
  });
  const left = !!m.leftAt && m.leftAt <= new Date().toISOString().slice(0, 10);

  return (
    <section className="card">
      <CardHeader title="Mitgliedschaft">
        {left ? <Pill className="tone-muted">ausgetreten</Pill> : <Pill className="tone-success">aktiv</Pill>}
        {editable && !editing && (
          <button className="btn-secondary" onClick={() => setEditing(true)}>
            Bearbeiten
          </button>
        )}
      </CardHeader>
      {editing ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="ms-nr">Mitgliedsnummer</label>
              <input id="ms-nr" className="input" value={v.memberNumber} onChange={(e) => setV({ ...v, memberNumber: e.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor="ms-type">Art</label>
              <select id="ms-type" className="input" value={v.type} onChange={(e) => setV({ ...v, type: e.target.value as typeof v.type })}>
                <option value="ordentlich">ordentlich</option>
                <option value="foerdernd">fördernd</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="ms-joined">Eintritt</label>
              <input id="ms-joined" className="input" type="date" value={v.joinedAt} onChange={(e) => setV({ ...v, joinedAt: e.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor="ms-left">Austritt</label>
              <input id="ms-left" className="input" type="date" value={v.leftAt} onChange={(e) => setV({ ...v, leftAt: e.target.value })} />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="ms-notes">Notizen</label>
            <textarea id="ms-notes" className="input h-auto min-h-16 py-2" value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary" disabled={save.isPending}>Speichern</button>
            <button type="button" className="btn-secondary" onClick={() => setEditing(false)}>Abbrechen</button>
            <button
              type="button"
              className="btn-danger ml-auto"
              disabled={remove.isPending}
              onClick={() => confirm(`Mitgliedschaft von ${p.name} entfernen? Für Austritte besser ein Austrittsdatum setzen.`) && remove.mutate()}
            >
              <Trash2 className="size-4" />
              Entfernen
            </button>
          </div>
          <ErrorText error={save.error ?? remove.error} />
        </form>
      ) : (
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 text-sm">
          <Def label="Nummer" value={m.memberNumber} />
          <Def label="Art" value={MEMBERSHIP_TYPE_LABEL[m.type]} />
          <Def label="Eintritt" value={m.joinedAt && fmtDate(m.joinedAt)} />
          <Def label="Austritt" value={m.leftAt && fmtDate(m.leftAt)} />
          {m.notes && (
            <div className="col-span-2">
              <Def label="Notizen" value={m.notes} />
            </div>
          )}
        </dl>
      )}
    </section>
  );
}

function Kids({ p }: { p: Person }) {
  return (
    <section className="card">
      <CardHeader title="Kinder" />
      {p.children.length ? (
        <ul className="space-y-2">
          {p.children.map((c) => (
            <li key={c.id}>
              <Link to="/kinder/$id" params={{ id: String(c.id) }} className="flex items-center gap-3 rounded-xl bg-slate-50 px-3 py-2.5 hover:bg-danger-soft">
                <span className="icon-chip size-8 bg-slate-100 text-sm font-semibold text-slate-600">{c.firstName[0]}</span>
                <span className="flex-1">
                  <span className="block font-medium text-slate-800">
                    {c.firstName} {c.lastName}
                  </span>
                  <span className="text-xs text-slate-500">{ageLabel(c.birthDate)}</span>
                </span>
                {c.relation && <Pill className="bg-white text-slate-600">{c.relation}</Pill>}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-slate-500">Noch keinem Kind zugeordnet. Die Zuordnung erfolgt auf der Seite des Kindes.</p>
      )}
    </section>
  );
}

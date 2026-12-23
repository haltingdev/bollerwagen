import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserPlus, X } from 'lucide-react';
import { useState } from 'react';
import { api, call, type Member } from '../../api';
import { choicePayload, PersonCell, PersonChooser, SearchInput, matches, type PersonChoice, emptyPerson, ContactLinks } from '../../components/people';
import { CardHeader, Empty, ErrorText, Loading, PageHeader, Pill, RequirePermission, Stats } from '../../components/ui';
import { fmtDate, todayIso } from '../../lib/dates';
import { MEMBERSHIP_TYPE_LABEL } from './labels';

export function MembersPage() {
  return (
    <RequirePermission perm="members.manage">
      <Members />
    </RequirePermission>
  );
}

const useMembers = () => useQuery({ queryKey: ['members'], queryFn: () => call(api.members.$get()) });

function Members() {
  const members = useMembers();
  const [q, setQ] = useState('');
  const [showLeft, setShowLeft] = useState(false);
  const [adding, setAdding] = useState(false);

  const all = members.data ?? [];
  const active = all.filter((m) => m.status === 'aktiv');
  const rows = all.filter((m) => (showLeft || m.status === 'aktiv') && matches(q, m.name, m.email, m.city, m.membership?.memberNumber));

  return (
    <>
      <PageHeader title="Vereinsmitglieder" description="Alle Mitglieder des Trägervereins mit Kontakt- und Mitgliedschaftsdaten.">
        <button className="btn-primary" onClick={() => setAdding(true)} disabled={adding}>
          <UserPlus className="size-4" />
          Mitglied hinzufügen
        </button>
      </PageHeader>

      <Stats
        items={[
          { label: 'Aktive Mitglieder', value: active.length },
          { label: 'davon fördernd', value: active.filter((m) => m.membership?.type === 'foerdernd').length },
          { label: 'Ausgetreten', value: all.length - active.length },
        ]}
      />

      {adding && <AddMember onDone={() => setAdding(false)} />}

      <section className="card">
        <CardHeader title="Übersicht">
          <label className="flex items-center gap-1.5 text-sm text-slate-600">
            <input type="checkbox" className="accent-brand-600" checked={showLeft} onChange={(e) => setShowLeft(e.target.checked)} />
            Ausgetretene anzeigen
          </label>
          <SearchInput value={q} onChange={setQ} placeholder="Name, Ort, Nr. suchen …" />
        </CardHeader>
        {members.isPending ? (
          <Loading />
        ) : rows.length ? (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Nr.</th>
                  <th>Art</th>
                  <th>Mitglied seit</th>
                  <th>Kontakt</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => (
                  <MemberRow key={m.id} m={m} />
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>{all.length ? 'Keine Treffer.' : 'Noch keine Mitglieder eingetragen.'}</Empty>
        )}
        <ErrorText error={members.error} />
      </section>
    </>
  );
}

function MemberRow({ m }: { m: Member }) {
  return (
    <tr className={m.status === 'ausgetreten' ? 'opacity-60' : ''}>
      <td>
        <PersonCell id={m.id} name={m.name} email={m.email} hasLogin={m.hasLogin} />
      </td>
      <td className="whitespace-nowrap text-slate-600">{m.membership?.memberNumber ?? '–'}</td>
      <td>{m.membership ? MEMBERSHIP_TYPE_LABEL[m.membership.type] : '–'}</td>
      <td className="whitespace-nowrap text-slate-600">{m.membership?.joinedAt ? fmtDate(m.membership.joinedAt) : '–'}</td>
      <td>
        <ContactLinks phone={m.phone} />
        {m.city && <span className="text-xs text-slate-500">{[m.postalCode, m.city].filter(Boolean).join(' ')}</span>}
      </td>
      <td>
        <span className="flex flex-wrap gap-1">
          {m.status === 'aktiv' ? (
            <Pill className="tone-success">aktiv</Pill>
          ) : (
            <Pill className="tone-muted">ausgetreten {m.membership?.leftAt ? fmtDate(m.membership.leftAt) : ''}</Pill>
          )}
          {m.isGuardian && <Pill className="tone-warning">Erziehungsberechtigte</Pill>}
        </span>
      </td>
    </tr>
  );
}

function AddMember({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const [who, setWho] = useState<PersonChoice>({ person: emptyPerson() });
  const [memberNumber, setNumber] = useState('');
  const [type, setType] = useState<'ordentlich' | 'foerdernd'>('ordentlich');
  const [joinedAt, setJoined] = useState(todayIso());
  const payload = choicePayload(who);
  const add = useMutation({
    mutationFn: () => call(api.members.$post({ json: { ...payload!, membership: { memberNumber, type, joinedAt } } })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['members'] });
      qc.invalidateQueries({ queryKey: ['people'] });
      onDone();
    },
  });

  return (
    <form
      className="card mb-6 border-brand-200"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate();
      }}
    >
      <CardHeader title="Mitglied hinzufügen">
        <button type="button" className="btn-ghost size-8 px-0" onClick={onDone} aria-label="Schließen">
          <X className="size-4" />
        </button>
      </CardHeader>
      <PersonChooser value={who} onChange={setWho} />
      <div className="mt-5 grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-3">
        <div>
          <label className="label" htmlFor="m-nr">Mitgliedsnummer</label>
          <input id="m-nr" className="input" value={memberNumber} onChange={(e) => setNumber(e.target.value)} placeholder="optional" />
        </div>
        <div>
          <label className="label" htmlFor="m-type">Art</label>
          <select id="m-type" className="input" value={type} onChange={(e) => setType(e.target.value as typeof type)}>
            <option value="ordentlich">ordentlich</option>
            <option value="foerdernd">fördernd</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="m-joined">Mitglied seit</label>
          <input id="m-joined" className="input" type="date" value={joinedAt} onChange={(e) => setJoined(e.target.value)} />
        </div>
      </div>
      <div className="mt-5 flex gap-2">
        <button className="btn-primary" disabled={add.isPending || !payload}>Hinzufügen</button>
        <button type="button" className="btn-secondary" onClick={onDone}>Abbrechen</button>
      </div>
      <ErrorText error={add.error} />
    </form>
  );
}

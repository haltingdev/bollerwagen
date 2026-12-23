import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { ArrowLeft, ShieldAlert, Trash2, UserPlus, X } from 'lucide-react';
import { useState } from 'react';
import type { ChildDetail } from '../../api';
import { Avatar, CardHeader, Def, ErrorText, Loading, PageHeader, Pill, RequirePermission } from '../../components/ui';
import { choicePayload, ContactLinks, PersonChooser, type PersonChoice } from '../../components/people';
import { can, useUser } from '../../lib/auth';
import { ageLabel, fmtDate, fmtNum } from '../../lib/dates';
import { GroupBadge } from '../../lib/groups';
import { ChangeRequestsCard, ConsentsCard, ContactsCard } from './ChildExtras';
import { TargetDocumentsCard } from '../../components/TargetDocuments';
import { ChildFields, childFormFrom, childPayload } from './ChildForm';
import { RELATIONS, useAddGuardian, useChild, useChildActions } from './queries';

export function ChildDetailPage() {
  return (
    <RequirePermission perm="families.view">
      <ChildDetailView />
    </RequirePermission>
  );
}

function ChildDetailView() {
  const { id } = useParams({ strict: false }) as { id: string };
  const child = useChild(Number(id));
  return (
    <>
      <Link to="/familien" className="mb-4 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="size-4" />
        Alle Familien
      </Link>
      {child.isPending ? <Loading /> : child.data ? <Detail child={child.data} /> : <ErrorText error={child.error} />}
    </>
  );
}

function Detail({ child }: { child: ChildDetail }) {
  const me = useUser();
  const editable = can(me, 'families.manage');
  const seeHealth = can(me, 'health.view');
  const actions = useChildActions(child.id);
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(() => childFormFrom(child));
  const healthConsentGranted = child.consents?.find((c) => c.kind === 'gesundheit')?.granted === true;
  const manageHealth = seeHealth && can(me, 'health.manage');

  return (
    <>
      <PageHeader
        title={`${child.firstName} ${child.lastName}`}
        description={[child.birthDate && `${ageLabel(child.birthDate)} (geb. ${fmtDate(child.birthDate)})`, child.group && `Gruppe ${child.group.name}`]
          .filter(Boolean)
          .join(' · ')}
      >
        {editable && !editing && (
          <button
            className="btn-secondary"
            onClick={() => {
              setValue(childFormFrom(child)); // always start with the current state
              setEditing(true);
            }}
          >
            Bearbeiten
          </button>
        )}
      </PageHeader>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section className="card">
          <CardHeader title="Stammdaten" />
          {editing ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                actions.update.mutate(childPayload(value, healthConsentGranted && manageHealth), { onSuccess: () => setEditing(false) });
              }}
            >
              <ChildFields value={value} onChange={setValue} initialGroupId={child.group ? String(child.group.id) : ''} healthConsentGranted={healthConsentGranted} canManageHealth={manageHealth} />
              <div className="mt-5 flex flex-wrap gap-2">
                <button className="btn-primary" disabled={actions.update.isPending}>Speichern</button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setValue(childFormFrom(child));
                    setEditing(false);
                  }}
                >
                  Abbrechen
                </button>
                <button
                  type="button"
                  className="btn-danger ml-auto"
                  disabled={actions.remove.isPending}
                  onClick={() =>
                    confirm(`${child.firstName} ${child.lastName} wirklich löschen? Das lässt sich nicht rückgängig machen.`) &&
                    actions.remove.mutate(undefined, { onSuccess: () => navigate({ to: '/familien' }) })
                  }
                >
                  <Trash2 className="size-4" />
                  Kind löschen
                </button>
              </div>
              <ErrorText error={actions.update.error ?? actions.remove.error} />
            </form>
          ) : (
            <dl className="grid gap-x-6 gap-y-4 text-sm sm:grid-cols-2">
              <Def label="Geburtsdatum" value={child.birthDate ? fmtDate(child.birthDate) : null} />
              <div>
                <dt className="eyebrow mb-1">Gruppe</dt>
                <dd>
                  <GroupBadge group={child.group} />
                  {child.groupHistory.length > 1 && (
                    <ul className="mt-2 space-y-0.5 text-xs text-slate-500">
                      {[...child.groupHistory].reverse().map((h) => (
                        <li key={h.validFrom}>
                          {h.name}: {fmtDate(h.validFrom)} – {h.validTo ? fmtDate(h.validTo) : 'offen'}
                        </li>
                      ))}
                    </ul>
                  )}
                </dd>
              </div>
              <Def label="Betreuung ab" value={child.startDate ? fmtDate(child.startDate) : null} />
              <Def label="Betreuung bis" value={child.endDate ? fmtDate(child.endDate) : null} />
              <Def label="Betreuungsumfang" value={child.careHours != null ? `${fmtNum(child.careHours)} Std./Woche` : null} />
              <Def label="Kita-Gutschein" value={child.voucher} />
              <Def label="I-Status" value={child.integrationStatus ? 'liegt vor' : 'nein'} />
              {seeHealth ? (
                <>
                  <div className={`sm:col-span-2 ${child.allergies ? 'rounded-lg tone-warning px-3 py-2' : ''}`}>
                    <Def label="Allergien und Unverträglichkeiten" value={child.allergies} />
                    {child.consents?.find((c) => c.kind === 'gesundheit')?.granted !== true && (
                      <p className="mt-1 text-xs text-slate-500">Keine Einwilligung der Erziehungsberechtigten (Art. 9 Abs. 2 lit. a DSGVO) – Allergien/Hinweise trägt die Familie selbst unter „Meine Kinder“ ein.</p>
                    )}
                    {!healthConsentGranted && (child.allergies || child.careNotes) && manageHealth && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <p className="text-xs text-slate-600">Diese Angaben stammen aus der Zeit vor der Einwilligung. Ohne Einwilligung dürfen sie nicht gespeichert bleiben.</p>
                        <button
                          type="button"
                          className="btn-secondary h-8 text-xs"
                          disabled={actions.update.isPending}
                          onClick={() =>
                            confirm(`Allergien und Hinweise zu ${child.firstName} löschen? Das lässt sich nicht rückgängig machen.`) &&
                            actions.update.mutate({ allergies: null, careNotes: null })
                          }
                        >
                          Angaben löschen
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="sm:col-span-2">
                    <Def label="Hinweise der Familie" value={child.careNotes} />
                  </div>
                </>
              ) : (
                <div className="sm:col-span-2">
                  <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500">
                    Gesundheitsangaben (Allergien, Hinweise) sind nur mit dem Recht „Gesundheitsangaben sehen“ sichtbar (Art. 9 DSGVO).
                  </p>
                </div>
              )}
              <div className="sm:col-span-2">
                <Def label="Interne Notizen" value={child.notes} />
              </div>
            </dl>
          )}
        </section>

        <div className="space-y-6">
          <Guardians child={child} editable={editable} />
          <ContactsCard child={child} />
          <ConsentsCard child={child} />
          <TargetDocumentsCard
            target={{ childId: child.id }}
            canUpload={can(me, 'documents.manage') && can(me, 'families.view')}
            canRelease={can(me, 'documents.manage') && can(me, 'families.view')}
          />
        </div>
      </div>
      <div className="mt-6">
        <ChangeRequestsCard child={child} />
      </div>
    </>
  );
}

function Guardians({ child, editable }: { child: ChildDetail; editable: boolean }) {
  const actions = useChildActions(child.id);
  const [adding, setAdding] = useState(false);
  return (
    <section className="card">
      <CardHeader title="Erziehungsberechtigte">
        {editable && !adding && (
          <button className="btn-secondary" onClick={() => setAdding(true)}>
            <UserPlus className="size-4" />
            Zuordnen
          </button>
        )}
      </CardHeader>
      {child.guardians.length === 0 && !adding && <p className="notice-warning px-3 py-3 text-sm">Noch niemand zugeordnet.</p>}
      <ul className="divide-y divide-slate-100">
        {child.guardians.map((g) => (
          <li key={g.userId} className="py-3 first:pt-0 last:pb-0">
            <div className="flex items-start gap-3">
              <Avatar name={g.name} size="sm" />
              <div className="min-w-0 flex-1">
                <Link to="/personen/$id" params={{ id: String(g.userId) }} className="font-semibold text-slate-800 hover:text-brand-700">
                  {g.name}
                </Link>
                {editable ? (
                  <RelationSelect value={g.relation ?? ''} onChange={(relation) => actions.link.mutate({ userId: g.userId, relation })} />
                ) : (
                  g.relation && <Pill className="ml-2 tone-neutral">{g.relation}</Pill>
                )}
                <div className="mt-1.5">
                  <ContactLinks email={g.email} phone={g.phone} />
                </div>
                <SharingState g={g} editable={editable} childId={child.id} />
              </div>
              {editable && (
                <button
                  className="btn-ghost size-8 px-0 text-slate-500 hover:text-danger"
                  title="Zuordnung lösen"
                  aria-label={`Zuordnung von ${g.name} lösen`}
                  onClick={() => confirm(`${g.name} von ${child.firstName} lösen?`) && actions.unlink.mutate(g.userId)}
                >
                  <X className="size-4" />
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {adding && <AddGuardian child={child} onDone={() => setAdding(false)} />}
      <ErrorText error={actions.link.error ?? actions.unlink.error} />
    </section>
  );
}

/**
 * Sharing state for the team: does the person share their details with the other guardians?
 * With families.manage: set a block (e.g. protection from violence) or lift it.
 */
function SharingState({ g, editable, childId }: { g: ChildDetail['guardians'][number]; editable: boolean; childId: number }) {
  const { block, unblock } = useChildActions(childId);
  const [note, setNote] = useState<string | null>(null);
  const s = g.sharing;
  return (
    <div className="mt-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        {s.blocked ? (
          <span className="badge tone-danger" title="Kann Angaben nicht mit anderen Erziehungsberechtigten teilen und sieht deren Angaben nicht">
            <ShieldAlert className="size-3" />Sperrvermerk
          </span>
        ) : (
          <span className="text-slate-500">{s.shares ? 'Teilt Angaben mit anderen Erziehungsberechtigten' : 'Teilt keine Angaben mit anderen Erziehungsberechtigten'}</span>
        )}
        {editable && note === null && (
          s.blocked ? (
            <>
              <button className="text-brand-700 underline" onClick={() => setNote(s.blockNote ?? '')}>Begründung ändern</button>
              <button className="text-brand-700 underline" onClick={() => confirm(`Sperrvermerk für ${g.name} aufheben? Das Teilen bleibt aus, bis ${g.name} es selbst einschaltet.`) && unblock.mutate(g.userId)}>Aufheben</button>
            </>
          ) : (
            <button className="text-brand-700 underline" onClick={() => setNote('')}>Sperrvermerk setzen</button>
          )
        )}
      </div>
      {s.blocked && s.blockNote && note === null && <p className="mt-1 whitespace-pre-line text-slate-600">{s.blockNote}</p>}
      {note !== null && (
        <form
          className="mt-2 space-y-2 rounded-lg bg-slate-50 p-2"
          onSubmit={(e) => { e.preventDefault(); block.mutate({ userId: g.userId, note }, { onSuccess: () => setNote(null) }); }}
        >
          <p className="text-slate-600">
            {g.name} kann dann keine Angaben mit anderen Erziehungsberechtigten teilen und sieht auch keine von ihnen – z. B. bei Gewaltschutz oder gerichtlicher Regelung. Teilen wird sofort ausgeschaltet.
          </p>
          <textarea className="input h-auto min-h-16 py-1.5 text-xs" placeholder="Interne Begründung (nur fürs Team, optional)" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} aria-label="Begründung des Sperrvermerks" />
          <div className="flex gap-2">
            <button className="btn-primary h-8" disabled={block.isPending}>{s.blocked ? 'Speichern' : 'Sperrvermerk setzen'}</button>
            <button type="button" className="btn-ghost h-8" onClick={() => setNote(null)}>Abbrechen</button>
          </div>
        </form>
      )}
      <ErrorText error={block.error ?? unblock.error} />
    </div>
  );
}

function RelationSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const options = RELATIONS.includes(value) || !value ? RELATIONS : [value, ...RELATIONS];
  return (
    <select className="input mt-1 h-8 w-auto py-0 text-xs" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Beziehung">
      <option value="">Beziehung …</option>
      {options.map((r) => (
        <option key={r}>{r}</option>
      ))}
    </select>
  );
}

function AddGuardian({ child, onDone }: { child: ChildDetail; onDone: () => void }) {
  const add = useAddGuardian();
  const [who, setWho] = useState<PersonChoice>({ userId: 0, label: '' });
  const [relation, setRelation] = useState('');
  const payload = choicePayload(who);
  return (
    <form
      className="mt-4 space-y-4 rounded-xl bg-slate-50 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate({ ...payload!, childId: child.id, relation }, { onSuccess: onDone });
      }}
    >
      <PersonChooser value={who} onChange={setWho} exclude={child.guardians.map((g) => g.userId)} />
      <div>
        <label className="label" htmlFor="g-rel">Beziehung zu {child.firstName}</label>
        <input id="g-rel" className="input" list="relations" value={relation} onChange={(e) => setRelation(e.target.value)} placeholder="z. B. Mutter" />
        <datalist id="relations">
          {RELATIONS.map((r) => (
            <option key={r} value={r} />
          ))}
        </datalist>
      </div>
      <div className="flex gap-2">
        <button className="btn-primary" disabled={add.isPending || !payload}>Zuordnen</button>
        <button type="button" className="btn-secondary" onClick={onDone}>Abbrechen</button>
      </div>
      <ErrorText error={add.error} />
    </form>
  );
}


import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, call, type Role, type User } from '../api';
import { Check, Copy, Link2, Mail, Pencil, Trash2, UserPlus } from 'lucide-react';
import { Avatar, CardHeader, Empty, ErrorText, Loading, PageHeader, Pill, RequirePermission } from '../components/ui';
import { useUser } from '../lib/auth';
import { useRoles } from '../lib/roles';

export function UsersPage() {
  return (
    <RequirePermission perm={'users.manage'}>
      <Users />
    </RequirePermission>
  );
}


function useInvalidateUsers() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ['users'] });
    qc.invalidateQueries({ queryKey: ['roles'] });
    qc.invalidateQueries({ queryKey: ['me'] });
    qc.invalidateQueries({ queryKey: ['vacation'] }); // the staff list depends on roles
  };
}

function Users() {
  const users = useQuery({ queryKey: ['users'], queryFn: () => call(api.users.$get()) });
  const roles = useRoles();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const roleLabel = (k: string) => roles.data?.find((r) => r.key === k)?.label ?? k;

  return (
    <>
      <PageHeader title="Nutzer & Rollen" description="Konten anlegen, Rollen vergeben und Zugänge deaktivieren.">
        <button className="btn-primary" onClick={() => setCreating(true)} disabled={creating}>
          <UserPlus className="size-4" />
          Neuer Nutzer
        </button>
      </PageHeader>

      {creating && roles.data && <CreateUser roles={roles.data} onDone={() => setCreating(false)} />}

      <section className="card mb-6">
        {users.isPending ? (
          <Loading />
        ) : users.data?.length ? (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>E-Mail</th>
                  <th>Rollen</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {users.data.map((u) =>
                  editing === u.id && roles.data ? (
                    <tr key={u.id}>
                      <td colSpan={5} className="bg-slate-50">
                        <EditUser user={u} roles={roles.data} onDone={() => setEditing(null)} />
                      </td>
                    </tr>
                  ) : (
                    <tr key={u.id} className={u.active ? '' : 'text-slate-500'}>
                      <td>
                        <span className="flex items-center gap-2.5 font-medium text-slate-800">
                          <Avatar name={u.name} size="sm" />
                          {u.name}
                        </span>
                      </td>
                      <td>{u.email}</td>
                      <td>
                        <div className="flex flex-wrap gap-1">
                          {u.roles.map((r) => (
                            <Pill key={r} className="bg-brand-50 text-brand-700">{roleLabel(r)}</Pill>
                          ))}
                        </div>
                      </td>
                      <td>{u.active ? 'aktiv' : 'deaktiviert'}
                        {!u.hasLogin &&
                          (u.invitation && !u.invitation.expired ? (
                            <Pill className="ml-1.5 tone-muted">eingeladen bis {new Date(u.invitation.expiresAt).toLocaleDateString('de-DE')}</Pill>
                          ) : (
                            <Pill className="ml-1.5 tone-muted">{u.invitation ? 'Einladung abgelaufen' : 'kein Login'}</Pill>
                          ))}</td>
                      <td className="text-right">
                        <span className="inline-flex gap-2">
                          {!u.hasLogin && u.active && <InviteButton id={u.id} again={!!u.invitation} />}
                          <button className="btn-secondary" onClick={() => setEditing(u.id)}>Bearbeiten</button>
                        </span>
                      </td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>Noch keine Nutzer.</Empty>
        )}
        <ErrorText error={users.error} />
      </section>

      {roles.data && <InviteLinksSection roles={roles.data} />}

      {roles.data && <RolesSection roles={roles.data} />}
    </>
  );
}

function RoleCheckboxes({ roles, value, onChange }: { roles: Role[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1">
      {roles.map((r) => (
        <label key={r.key} className="flex items-center gap-1.5 text-sm">
          <input
            type="checkbox"
            className="accent-brand-700"
            checked={value.includes(r.key)}
            onChange={(e) => onChange(e.target.checked ? [...value, r.key] : value.filter((k) => k !== r.key))}
          />
          {r.label}
        </label>
      ))}
    </div>
  );
}

function CreateUser({ roles, onDone }: { roles: Role[]; onDone: () => void }) {
  const invalidate = useInvalidateUsers();
  const [form, setForm] = useState({ name: '', email: '', password: '', roles: [] as string[] });
  const create = useMutation({
    mutationFn: () => call(api.users.$post({ json: { name: form.name, email: form.email, roles: form.roles, ...(form.password ? { password: form.password } : {}) } })),
    onSuccess: () => {
      invalidate();
      onDone();
    },
  });
  return (
    <form
      className="card mb-6 space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate();
      }}
    >
      <CardHeader title="Neuer Nutzer" />
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="label">Name</label>
          <input className="input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </div>
        <div>
          <label className="label">E-Mail</label>
          <input className="input" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        </div>
        <div>
          <label className="label">Startpasswort (optional)</label>
          <input className="input" type="text" autoComplete="off" minLength={10} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          <p className="mt-1 text-xs text-slate-500">{form.password ? 'Mindestens 10 Zeichen. Keine Einladungsmail.' : 'Leer lassen: Die Person bekommt eine Einladung per Mail und legt ihr Passwort selbst fest.'}</p>
        </div>
      </div>
      <div>
        <label className="label">Rollen</label>
        <RoleCheckboxes roles={roles} value={form.roles} onChange={(r) => setForm({ ...form, roles: r })} />
      </div>
      <div className="flex gap-2">
        <button className="btn-primary" disabled={create.isPending}>Anlegen</button>
        <button type="button" className="btn-secondary" onClick={onDone}>Abbrechen</button>
      </div>
      <ErrorText error={create.error} />
    </form>
  );
}

function EditUser({ user, roles, onDone }: { user: User; roles: Role[]; onDone: () => void }) {
  const me = useUser();
  const invalidate = useInvalidateUsers();
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email);
  const [active, setActive] = useState(user.active);
  const [password, setPassword] = useState('');
  const [userRoles, setUserRoles] = useState(user.roles);
  const isMe = user.id === me.id;

  const save = useMutation({
    mutationFn: async () => {
      const param = { id: String(user.id) };
      await call(
        api.users[':id'].$patch({
          param,
          json: { name, email, ...(isMe ? {} : { active }), ...(password ? { password } : {}) },
        }),
      );
      await call(api.users[':id'].roles.$put({ param, json: { roles: userRoles } }));
    },
    onSuccess: () => {
      invalidate();
      onDone();
    },
  });
  const remove = useMutation({
    mutationFn: () => call(api.users[':id'].$delete({ param: { id: String(user.id) } })),
    onSuccess: () => {
      invalidate();
      onDone();
    },
  });

  return (
    <form
      className="space-y-3 py-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="label">Name</label>
          <input className="input" required value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label className="label">E-Mail</label>
          <input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div>
          <label className="label">Neues Passwort (leer = unverändert)</label>
          <input className="input" type="text" autoComplete="off" minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
      </div>
      <div>
        <label className="label">Rollen</label>
        <RoleCheckboxes roles={roles} value={userRoles} onChange={setUserRoles} />
      </div>
      {!isMe && (
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" className="accent-brand-700" checked={active} onChange={(e) => setActive(e.target.checked)} />
          Konto aktiv
        </label>
      )}
      <div className="flex gap-2">
        <button className="btn-primary" disabled={save.isPending}>Speichern</button>
        <button type="button" className="btn-secondary" onClick={onDone}>Abbrechen</button>
        {!isMe && (
          <button
            type="button"
            className="btn-ghost ml-auto text-slate-500 hover:text-danger"
            disabled={remove.isPending}
            onClick={() =>
              confirm(
                `${user.name} endgültig löschen?\n\nKonto, Rollen, Kontaktdaten und persönliche Einträge (z. B. Urlaub, Dienste, Benachrichtigungen) werden gelöscht. Termine, Aufgaben, Dokumente und Wiki-Seiten bleiben ohne Namen erhalten. Das lässt sich nicht rückgängig machen.\n\nWer nur keinen Zugang mehr haben soll: „Konto aktiv“ abwählen.`,
              ) && remove.mutate()
            }
          >
            <Trash2 className="size-4" />
            Löschen
          </button>
        )}
      </div>
      <ErrorText error={save.error ?? remove.error} />
    </form>
  );
}

function RolesSection({ roles }: { roles: Role[] }) {
  const invalidate = useInvalidateUsers();
  const qc = useQueryClient();
  const [key, setKey] = useState('');
  const [label, setLabel] = useState('');
  const done = () => {
    invalidate();
    void qc.invalidateQueries({ queryKey: ['roles'] });
    void qc.invalidateQueries({ queryKey: ['settings', 'permissions'] });
  };
  const add = useMutation({
    mutationFn: () => call(api.roles.$post({ json: { key, label } })),
    onSuccess: () => {
      setKey('');
      setLabel('');
      done();
    },
  });
  const rename = useMutation({ mutationFn: (v: { key: string; label: string }) => call(api.roles[':key'].$patch({ param: { key: v.key }, json: { label: v.label } })), onSuccess: done });
  const remove = useMutation({ mutationFn: (k: string) => call(api.roles[':key'].$delete({ param: { key: k } })), onSuccess: done });
  return (
    <section className="card">
      <CardHeader
        title="Rollen"
        description="Eingebaute Rollen kann man umbenennen, aber nicht löschen. Eigene Rollen (z. B. Kassenwart) bekommen ihre Rechte unter Bereiche & Rechte."
        help={{
          label: 'Wofür die Rollen da sind',
          text: (
            <>Eine Rolle bündelt, was eine Person in der App sehen und tun darf – so muss niemand einzeln eingestellt werden.<ul>
              <li><strong>Vorstand</strong>: Träger, verwaltet Konten, Rechte und Einstellungen, entscheidet über Urlaub.</li>
              <li><strong>Leitung</strong>: führt das Team, plant den Dienstplan, sieht Krankmeldungen. Urlaub entscheidet sie nur, wenn ihr das unter Bereiche &amp; Rechte freigebt.</li>
              <li><strong>Mitarbeiter</strong>: haken die Anwesenheit ab, beantragen Urlaub, tragen Arbeitszeit ein.</li>
              <li><strong>Erziehungsberechtigte</strong>: sehen ihre Kinder, melden sie abwesend, tragen sich für Familiendienste ein.</li>
              <li><strong>Dienstkoordination</strong>: plant die Familiendienste. <strong>Akquise</strong>: bearbeitet Bewerbungen. Beide Rollen vergibt der Vorstand zusätzlich.</li>
            </ul></>
          ),
        }}
      />
      <ul className="mb-6 divide-y divide-slate-100">
        {roles.map((r) => (
          <RoleRow key={`${r.key}-${r.label}`} role={r} onRename={(l) => rename.mutate({ key: r.key, label: l })} onDelete={() => confirm(`Rolle „${r.label}“ löschen?`) && remove.mutate(r.key)} busy={rename.isPending || remove.isPending} />
        ))}
      </ul>
      <ErrorText error={rename.error ?? remove.error} />
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <div>
          <label className="label" htmlFor="role-label">Neue Rolle</label>
          <input id="role-label" className="input w-56" placeholder="z. B. Kassenwart" required maxLength={60} value={label} onChange={(e) => { setLabel(e.target.value); if (!key || key === slug(label)) setKey(slug(e.target.value)); }} />
        </div>
        <div>
          <label className="label" htmlFor="role-key">Schlüssel (fest)</label>
          <input id="role-key" className="input w-40 font-mono" placeholder="kassenwart" pattern="[a-z][a-z0-9_]*" required maxLength={40} value={key} onChange={(e) => setKey(e.target.value)} />
        </div>
        <button className="btn-primary" disabled={add.isPending}>Rolle anlegen</button>
      </form>
      <ErrorText error={add.error} />
    </section>
  );
}

/** Label → suggested key: kassenwart, schulleitung_2 */
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+|_+$/g, '')
    .slice(0, 40);

function RoleRow({ role, onRename, onDelete, busy }: { role: Role; onRename: (label: string) => void; onDelete: () => void; busy: boolean }) {
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(role.label);
  return (
    <li className="flex flex-wrap items-center gap-3 py-3">
      {editing ? (
        <form
          className="flex flex-1 flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            onRename(label.trim());
            setEditing(false);
          }}
        >
          <input className="input w-56" autoFocus required maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} aria-label={`Neuer Name für ${role.label}`} />
          <button className="btn-secondary" disabled={busy}>Speichern</button>
          <button type="button" className="btn-ghost" onClick={() => { setLabel(role.label); setEditing(false); }}>Abbrechen</button>
        </form>
      ) : (
        <span className="flex min-w-48 flex-1 flex-wrap items-baseline gap-x-2">
          <span className="text-sm font-medium text-slate-900">{role.label}</span>
          <span className="font-mono text-xs text-slate-500">{role.key}</span>
          <span className="text-xs text-slate-500">
            {role.builtin ? 'eingebaut · ' : ''}
            {role.people === 1 ? '1 Person' : `${role.people} Personen`}
          </span>
        </span>
      )}
      {!editing && (
        <span className="flex gap-1">
          <button className="btn-ghost h-8 text-sm" onClick={() => setEditing(true)} aria-label={`${role.label} umbenennen`}>
            <Pencil className="size-4" />
            Umbenennen
          </button>
          {!role.builtin && (
            <button
              className="link-danger px-2"
              onClick={onDelete}
              disabled={busy || role.people > 0}
              title={role.people > 0 ? 'Erst bei allen Personen entfernen' : undefined}
              aria-label={`${role.label} löschen`}
            >
              <Trash2 className="size-4" />
              Löschen
            </button>
          )}
        </span>
      )}
    </li>
  );
}

function InviteButton({ id, again }: { id: number; again: boolean }) {
  const invalidate = useInvalidateUsers();
  const send = useMutation({ mutationFn: () => call(api.users[':id'].invite.$post({ param: { id: String(id) } })), onSuccess: invalidate });
  const label = send.isSuccess ? 'Einladung gesendet' : again ? 'Einladung erneut senden' : 'Einladung per E-Mail senden';
  return (
    <button
      className="btn-secondary px-2.5"
      onClick={() => send.mutate()}
      disabled={send.isPending || send.isSuccess}
      title={send.error instanceof Error ? send.error.message : label}
      aria-label={label}
    >
      {send.isSuccess ? <Check className="size-4" /> : <Mail className="size-4" />}
    </button>
  );
}

const LINK_STATUS: Record<string, string> = { open: 'offen', used: 'verwendet', revoked: 'widerrufen', expired: 'abgelaufen' };

/** Invitation links with a fixed role: single use, they expire; the link is shown only on creation */
function InviteLinksSection({ roles }: { roles: Role[] }) {
  const qc = useQueryClient();
  const links = useQuery({ queryKey: ['invite-links'], queryFn: () => call(api['invite-links'].$get()) });
  const allowed = roles.filter((r) => !links.data?.excludedRoles.includes(r.key));
  const [form, setForm] = useState({ roleKey: '', days: 14, note: '' });
  const [created, setCreated] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['invite-links'] });
  const create = useMutation({
    mutationFn: () => call(api['invite-links'].$post({ json: { roleKey: form.roleKey, days: form.days, ...(form.note ? { note: form.note } : {}) } })),
    onSuccess: (r) => {
      setCreated(r.url);
      setCopied(false);
      setForm({ ...form, note: '' });
      refresh();
    },
  });
  const revoke = useMutation({ mutationFn: (id: number) => call(api['invite-links'][':id'].$delete({ param: { id: String(id) } })), onSuccess: refresh });

  return (
    <section className="card mb-6 space-y-4">
      <CardHeader
        title={<span className="flex items-center gap-2"><Link2 className="size-4 text-slate-500" />Einladungslinks</span>}
        description="Schick den Link an eine Person: Sie trägt Name, E-Mail und Passwort selbst ein und bekommt die gewählte Rolle. Der Link gilt nur einmal. Die Rolle Vorstand vergibst du nur über „Neuer Nutzer“."
      />
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <div>
          <label className="label" htmlFor="link-role">Rolle</label>
          <select id="link-role" className="input" required value={form.roleKey} onChange={(e) => setForm({ ...form, roleKey: e.target.value })}>
            <option value="">Bitte wählen</option>
            {allowed.map((r) => (
              <option key={r.key} value={r.key}>{r.label}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="link-days">Gültig (Tage)</label>
          <input id="link-days" className="input w-24" type="number" min={1} max={90} required value={form.days} onChange={(e) => setForm({ ...form, days: Number(e.target.value) })} />
        </div>
        <div className="min-w-48 flex-1">
          <label className="label" htmlFor="link-note">Notiz (optional)</label>
          <input id="link-note" className="input" maxLength={120} placeholder="z. B. für Familie Weber" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
        </div>
        <button className="btn-primary" disabled={create.isPending}>Link erstellen</button>
      </form>
      <ErrorText error={create.error} />

      {created && (
        <div className="space-y-2 rounded-xl bg-brand-50 p-3 text-sm">
          <p className="font-medium text-brand-800">Link erstellt – er wird nur jetzt angezeigt:</p>
          <code className="block break-all rounded bg-white px-2 py-1 text-xs">{created}</code>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              void navigator.clipboard.writeText(created);
              setCopied(true);
            }}
          >
            <Copy className="size-4" />
            {copied ? 'Kopiert' : 'Link kopieren'}
          </button>
        </div>
      )}

      {links.data?.links.length ? (
        <div className="overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>Rolle</th>
                <th>Notiz</th>
                <th>Erstellt</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {links.data.links.map((l) => (
                <tr key={l.id} className={l.status === 'open' ? '' : 'text-slate-500'}>
                  <td>{l.roleLabel}</td>
                  <td>{l.note ?? '–'}</td>
                  <td>
                    {new Date(l.createdAt).toLocaleDateString('de-DE')}
                    {l.createdBy ? ` · ${l.createdBy}` : ''}
                  </td>
                  <td>
                    {LINK_STATUS[l.status] ?? l.status}
                    {l.status === 'open' && <span className="text-xs text-slate-500"> · bis {new Date(l.expiresAt).toLocaleDateString('de-DE')}</span>}
                    {l.status === 'used' && l.usedBy && <span className="text-xs text-slate-500"> · {l.usedBy}</span>}
                  </td>
                  <td className="text-right">
                    {l.status === 'open' && (
                      <button className="btn-ghost" onClick={() => revoke.mutate(l.id)} disabled={revoke.isPending}>
                        Widerrufen
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <ErrorText error={links.error ?? revoke.error} />
    </section>
  );
}

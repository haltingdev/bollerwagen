/** Shared parts for people (members, guardians). */
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { KeyRound, Mail, Phone, Search, UserPlus, UserSearch } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { api, call, type NewPerson, type PersonHit } from '../api';
import { useRoleLabel } from '../lib/roles';
import { Avatar, Pill } from './ui';

export const emptyPerson = (): NewPerson => ({ name: '', email: '', phone: '', street: '', postalCode: '', city: '' });

/** Fields for name, contact and address */
export function PersonFields({ value, onChange, idPrefix = 'p' }: { value: NewPerson; onChange: (v: NewPerson) => void; idPrefix?: string }) {
  const field = (key: keyof NewPerson, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}, className = '') => (
    <div className={className}>
      <label className="label" htmlFor={`${idPrefix}-${key}`}>{label}</label>
      <input
        id={`${idPrefix}-${key}`}
        className="input"
        value={(value[key] as string | null | undefined) ?? ''}
        onChange={(e) => onChange({ ...value, [key]: e.target.value })}
        {...props}
      />
    </div>
  );
  return (
    <div className="grid gap-3 sm:grid-cols-6">
      {field('name', 'Name', { required: true, autoComplete: 'off' }, 'sm:col-span-3')}
      {field('email', 'E-Mail', { type: 'email', required: true, autoComplete: 'off' }, 'sm:col-span-3')}
      {field('phone', 'Telefon', { type: 'tel' }, 'sm:col-span-2')}
      {field('street', 'Straße und Nr.', {}, 'sm:col-span-4')}
      {field('postalCode', 'PLZ', {}, 'sm:col-span-2')}
      {field('city', 'Ort', {}, 'sm:col-span-4')}
    </div>
  );
}

/** Search for existing people */
export function PersonPicker({ onPick, exclude = [] }: { onPick: (p: PersonHit) => void; exclude?: number[] }) {
  const [q, setQ] = useState('');
  const hits = useQuery({
    queryKey: ['people', 'search', q],
    queryFn: () => call(api.people.$get({ query: { q } })),
    enabled: q.trim().length >= 2,
  });
  const list = (hits.data ?? []).filter((h) => !exclude.includes(h.id));
  return (
    <div>
      <div className="relative">
        <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-500" />
        <input className="input pl-9" placeholder="Name oder E-Mail suchen …" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      </div>
      {q.trim().length >= 2 && (
        <ul className="mt-2 max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
          {list.map((h) => (
            <li key={h.id}>
              <button type="button" className="flex w-full items-start gap-3 px-3 py-2 text-left hover:bg-slate-50" onClick={() => onPick(h)}>
                <Avatar name={h.name} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-slate-800">{h.name}</span>
                  <span className="block truncate text-xs text-slate-500">{h.email}</span>
                  {h.roles.length > 0 && (
                    <span className="mt-1 block">
                      <RolePills roles={h.roles} />
                    </span>
                  )}
                </span>
              </button>
            </li>
          ))}
          {!hits.isPending && list.length === 0 && <li className="px-3 py-3 text-sm text-slate-500">Keine Treffer.</li>}
        </ul>
      )}
    </div>
  );
}

/** `invite`: a new person gets an invitation by email (default yes) */
export type PersonChoice = { userId: number; label: string } | { person: NewPerson; invite?: boolean };

/** Switch between new and existing person, with form or search */
export function PersonChooser({ value, onChange, exclude }: { value: PersonChoice; onChange: (v: PersonChoice) => void; exclude?: number[] }) {
  const mode = 'person' in value ? 'new' : 'existing';
  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-lg bg-slate-100 p-1 text-sm">
        <ModeButton active={mode === 'new'} onClick={() => onChange({ person: emptyPerson() })} icon={<UserPlus className="size-4" />}>
          Neue Person
        </ModeButton>
        <ModeButton active={mode === 'existing'} onClick={() => onChange({ userId: 0, label: '' })} icon={<UserSearch className="size-4" />}>
          Bestehende Person
        </ModeButton>
      </div>
      {'person' in value ? (
        <>
          <PersonFields value={value.person} onChange={(person) => onChange({ ...value, person })} />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 accent-brand-700" checked={value.invite !== false} onChange={(e) => onChange({ ...value, invite: e.target.checked })} />
            <span>
              Einladung per E-Mail senden
              <span className="block text-xs text-slate-500">
                {value.invite !== false
                  ? 'Die Person bekommt einen Link, mit dem sie ihr Passwort festlegt (7 Tage gültig).'
                  : 'Die Person wird ohne Login-Zugang angelegt; einladen lässt sie sich später unter Einstellungen → Nutzer & Rollen.'}
              </span>
            </span>
          </label>
        </>
      ) : value.userId ? (
        <div className="flex items-center gap-3 rounded-xl bg-brand-50 px-3 py-2">
          <span className="flex-1 text-sm font-medium text-brand-800">{value.label}</span>
          <button type="button" className="btn-ghost h-8" onClick={() => onChange({ userId: 0, label: '' })}>
            Ändern
          </button>
        </div>
      ) : (
        <PersonPicker exclude={exclude} onPick={(h) => onChange({ userId: h.id, label: `${h.name} (${h.email})` })} />
      )}
    </div>
  );
}

function ModeButton({ active, onClick, icon, children }: { active: boolean; onClick: () => void; icon: ReactNode; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition ${active ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
    >
      {icon}
      {children}
    </button>
  );
}

/** For API calls: {userId} or {person}; null while nothing is chosen */
export function choicePayload(c: PersonChoice): { userId: number } | { person: NewPerson; invite: boolean } | null {
  if ('person' in c) return { person: c.person, invite: c.invite !== false };
  return c.userId ? { userId: c.userId } : null;
}

export function RolePills({ roles, only }: { roles: string[]; only?: string[] }) {
  const label = useRoleLabel();
  const shown = only ? roles.filter((r) => only.includes(r)) : roles;
  return (
    <span className="flex flex-wrap gap-1">
      {shown.map((r) => (
        <Pill key={r} className="tone-neutral">
          {label(r)}
        </Pill>
      ))}
    </span>
  );
}

/** Name with avatar and email, linked to the person's page */
export function PersonCell({ id, name, email, hasLogin }: { id: number; name: string; email?: string; hasLogin?: boolean }) {
  return (
    <Link to="/personen/$id" params={{ id: String(id) }} className="group flex items-center gap-2.5">
      <span className="hidden xl:inline-flex">
        <Avatar name={name} size="sm" />
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 font-medium text-slate-800 group-hover:text-brand-700">
          {name}
          {hasLogin && <KeyRound className="size-3 text-slate-500" aria-label="hat Login-Zugang" />}
        </span>
        {email && <span className="block truncate text-xs text-slate-500">{email}</span>}
      </span>
    </Link>
  );
}

export function ContactLinks({ email, phone }: { email?: string | null; phone?: string | null }) {
  return (
    <span className="flex flex-col gap-0.5 text-sm">
      {phone && (
        <a href={`tel:${phone.replace(/\s/g, '')}`} className="inline-flex items-center gap-1.5 whitespace-nowrap text-slate-700 hover:text-brand-700">
          <Phone className="size-3.5 text-slate-500" />
          {phone}
        </a>
      )}
      {email && (
        <a href={`mailto:${email}`} className="inline-flex items-center gap-1.5 truncate text-slate-700 hover:text-brand-700">
          <Mail className="size-3.5 text-slate-500" />
          {email}
        </a>
      )}
    </span>
  );
}

/** Search field for tables */
export function SearchInput({ value, onChange, placeholder = 'Suchen …' }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div className="relative w-full sm:w-64">
      <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-500" />
      <input className="input pl-9" placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} aria-label={placeholder} />
    </div>
  );
}

/** simple text search over several fields */
export const matches = (q: string, ...fields: (string | null | undefined)[]) =>
  !q.trim() || fields.some((f) => f?.toLowerCase().includes(q.trim().toLowerCase()));

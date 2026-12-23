import { Phone, Plus, ShieldAlert, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import type { OwnChild } from '../../api';
import { ErrorText } from '../../components/ui';
import { fmtDate } from '../../lib/dates';
import { useOwnActions } from './queries';

type Contact = OwnChild['contacts'][number];

/** Contact persons of a child: may pick up and/or emergency contact */
export function ContactPersons({ childId, firstName, contacts }: { childId: number; firstName: string; contacts: Contact[] }) {
  const a = useOwnActions();
  const [adding, setAdding] = useState(false);
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="section-title">Kontaktpersonen</h3>
        {!adding && (
          <button className="btn-ghost h-8" onClick={() => setAdding(true)}>
            <Plus className="size-4" />
            Person
          </button>
        )}
      </div>
      <p className="mb-2 text-xs text-slate-500">Wer {firstName} dauerhaft abholen darf und wen das Team im Notfall anruft. Einmalige Abholungen bitte über „Meldungen“.</p>
      {contacts.length ? (
        <ul className="space-y-2">
          {contacts.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-4 py-3 text-sm">
              <span className="font-medium text-slate-800">{c.name}</span>
              {c.relation && <span className="text-slate-500">({c.relation})</span>}
              {c.phone && (
                <span className="inline-flex items-center gap-1 text-slate-500">
                  <Phone className="size-3" />
                  {c.phone}
                </span>
              )}
              <span className="flex flex-wrap gap-1">
                <Flag on={c.canPickUp} label="darf abholen" onToggle={() => a.updateContact.mutate({ childId, pid: c.id, canPickUp: !c.canPickUp })} />
                <Flag on={c.isEmergency} label="Notfallkontakt" onToggle={() => a.updateContact.mutate({ childId, pid: c.id, isEmergency: !c.isEmergency })} />
              </span>
              {c.validUntil && <span className="text-xs text-slate-500">bis {fmtDate(c.validUntil)}</span>}
              <button className="btn-ghost ml-auto size-7 px-0 text-slate-500 hover:text-danger" aria-label={`${c.name} entfernen`} onClick={() => confirm(`${c.name} entfernen?`) && a.removeContact.mutate({ childId, pid: c.id })}>
                <Trash2 className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        !adding && <p className="text-sm text-slate-500">Nur die Erziehungsberechtigten.</p>
      )}
      {adding && <AddContact childId={childId} onDone={() => setAdding(false)} />}
      <ErrorText error={a.updateContact.error ?? a.removeContact.error} />
    </div>
  );
}

function Flag({ on, label, onToggle }: { on: boolean; label: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onToggle}
      className={`badge transition ${on ? (label === 'Notfallkontakt' ? 'tone-danger' : 'tone-brand') : 'bg-white text-slate-500 ring-1 ring-slate-200 line-through'}`}
    >
      {label === 'Notfallkontakt' && <ShieldAlert className="size-3" />}
      {label}
    </button>
  );
}

function AddContact({ childId, onDone }: { childId: number; onDone: () => void }) {
  const { addContact } = useOwnActions();
  const [v, setV] = useState({ name: '', relation: '', phone: '', canPickUp: true, isEmergency: false, validUntil: '' });
  return (
    <form
      className="mt-2 space-y-2 rounded-xl bg-slate-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        addContact.mutate({ childId, ...v, validUntil: v.validUntil || null }, { onSuccess: onDone });
      }}
    >
      <div className="grid gap-2 sm:grid-cols-3">
        <input className="input" placeholder="Name" required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} aria-label="Name" />
        <input className="input" placeholder="z. B. Oma, Nachbarin" value={v.relation} onChange={(e) => setV({ ...v, relation: e.target.value })} aria-label="Beziehung" />
        <input className="input" placeholder="Telefon" type="tel" value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} aria-label="Telefon" />
      </div>
      <div className="flex flex-wrap items-center gap-4 text-sm text-slate-700">
        <label className="flex items-center gap-2"><input type="checkbox" className="accent-brand-600" checked={v.canPickUp} onChange={(e) => setV({ ...v, canPickUp: e.target.checked })} />darf abholen</label>
        <label className="flex items-center gap-2"><input type="checkbox" className="accent-brand-600" checked={v.isEmergency} onChange={(e) => setV({ ...v, isEmergency: e.target.checked })} />Notfallkontakt</label>
        <label className="flex items-center gap-2">befristet bis <input type="date" className="input h-8 w-auto" value={v.validUntil} onChange={(e) => setV({ ...v, validUntil: e.target.value })} /></label>
        <span className="ml-auto flex gap-1">
          <button className="btn-primary" disabled={addContact.isPending || (!v.canPickUp && !v.isEmergency)}>Speichern</button>
          <button type="button" className="btn-ghost size-9 px-0" onClick={onDone} aria-label="Abbrechen"><X className="size-4" /></button>
        </span>
      </div>
      <ErrorText error={addContact.error} />
    </form>
  );
}

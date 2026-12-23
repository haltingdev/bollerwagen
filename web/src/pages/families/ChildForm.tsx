import { GroupSelect } from '../../lib/groups';
import type { ChildInput } from './queries';

export type ChildFormValue = {
  firstName: string;
  lastName: string;
  birthDate: string;
  /** group ID as a string ('' = none) */
  groupId: string;
  /** date of the group change (only when editing) */
  groupFrom: string;
  startDate: string;
  endDate: string;
  careHours: string;
  voucher: string;
  integrationStatus: boolean;
  allergies: string;
  careNotes: string;
  notes: string;
};

export const emptyChild = (): ChildFormValue => ({
  firstName: '',
  lastName: '',
  birthDate: '',
  groupId: '',
  groupFrom: '',
  startDate: '',
  endDate: '',
  careHours: '',
  voucher: '',
  integrationStatus: false,
  allergies: '',
  careNotes: '',
  notes: '',
});

type ChildLike = {
  firstName: string;
  lastName: string;
  birthDate: string | null;
  startDate: string | null;
  endDate: string | null;
  careHours: number | null;
  voucher: string | null;
  integrationStatus: boolean;
  allergies: string | null;
  careNotes: string | null;
  notes: string | null;
  group: { id: number } | null;
};

export function childFormFrom(c: ChildLike): ChildFormValue {
  const s = (v: string | number | null) => (v == null ? '' : String(v));
  return {
    firstName: c.firstName,
    lastName: c.lastName,
    birthDate: s(c.birthDate),
    groupId: c.group ? String(c.group.id) : '',
    groupFrom: '',
    startDate: s(c.startDate),
    endDate: s(c.endDate),
    careHours: s(c.careHours),
    voucher: s(c.voucher),
    integrationStatus: c.integrationStatus,
    allergies: s(c.allergies),
    careNotes: s(c.careNotes),
    notes: s(c.notes),
  };
}

export function childPayload(v: ChildFormValue, healthConsentGranted = true): ChildInput {
  const { groupId, groupFrom, careHours, allergies, careNotes, ...rest } = v;
  return {
    ...rest,
    // send health information only if the guardians have consented (otherwise the server answers 409)
    ...(healthConsentGranted ? { allergies, careNotes } : {}),
    groupId: groupId ? Number(groupId) : null,
    ...(groupFrom ? { groupFrom } : {}),
    careHours: careHours === '' ? null : Number(careHours.replace(',', '.')),
  };
}

/** Master data of a child. `initialGroupId` set = editing → ask for the date when the group changes. */
export function ChildFields({
  value,
  onChange,
  initialGroupId,
  healthConsentGranted = true,
  canManageHealth = true,
}: {
  value: ChildFormValue;
  onChange: (v: ChildFormValue) => void;
  initialGroupId?: string;
  /** The guardians' consent to health information (Art. 9 GDPR); without it the fields are read-only */
  healthConsentGranted?: boolean;
  /** permission health.manage; without it the fields are read-only, too */
  canManageHealth?: boolean;
}) {
  const healthEditable = healthConsentGranted && canManageHealth;
  const set = (k: keyof ChildFormValue) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ ...value, [k]: e.target.value });
  const groupChanged = initialGroupId !== undefined && value.groupId !== initialGroupId;
  return (
    <div className="grid gap-3 sm:grid-cols-6">
      <div className="sm:col-span-3">
        <label className="label" htmlFor="c-first">Vorname</label>
        <input id="c-first" className="input" required value={value.firstName} onChange={set('firstName')} />
      </div>
      <div className="sm:col-span-3">
        <label className="label" htmlFor="c-last">Nachname</label>
        <input id="c-last" className="input" required value={value.lastName} onChange={set('lastName')} />
      </div>
      <div className="sm:col-span-2">
        <label className="label" htmlFor="c-birth">Geburtsdatum</label>
        <input id="c-birth" className="input" type="date" value={value.birthDate} onChange={set('birthDate')} />
      </div>
      <div className="sm:col-span-2">
        <label className="label" htmlFor="c-group">Gruppe</label>
        <GroupSelect id="c-group" value={value.groupId ? Number(value.groupId) : null} emptyLabel="– keine –" onChange={(id) => onChange({ ...value, groupId: id ? String(id) : '' })} />
      </div>
      <div className="sm:col-span-2">
        <label className="label" htmlFor="c-hours">Betreuung (Std./Woche)</label>
        <input id="c-hours" className="input" inputMode="decimal" value={value.careHours} onChange={set('careHours')} placeholder="z. B. 35" />
      </div>
      {groupChanged && (
        <div className="rounded-xl bg-brand-50 p-3 sm:col-span-6">
          <label className="label" htmlFor="c-group-from">Gruppenwechsel ab</label>
          <input id="c-group-from" className="input w-48" type="date" value={value.groupFrom} onChange={set('groupFrom')} />
          <p className="mt-1 text-xs text-slate-500">Leer = ab heute. Die bisherige Gruppe bleibt in der Historie erhalten.</p>
        </div>
      )}
      <div className="sm:col-span-3">
        <label className="label" htmlFor="c-start">Betreuung ab</label>
        <input id="c-start" className="input" type="date" value={value.startDate} onChange={set('startDate')} />
      </div>
      <div className="sm:col-span-3">
        <label className="label" htmlFor="c-end">Betreuung bis</label>
        <input id="c-end" className="input" type="date" value={value.endDate} onChange={set('endDate')} />
      </div>
      <div className="sm:col-span-3">
        <label className="label" htmlFor="c-voucher">Kita-Gutschein</label>
        <input id="c-voucher" className="input" list="c-voucher-options" maxLength={100} value={value.voucher} onChange={set('voucher')} placeholder="z. B. 8 Std. Elementar" />
        <datalist id="c-voucher-options">
          {['5 Std.', '6 Std.', '8 Std.', '10 Std.', '12 Std.'].map((o) => <option key={o} value={o} />)}
        </datalist>
      </div>
      <label className="flex items-center gap-2 self-end pb-2.5 text-sm text-slate-700 sm:col-span-3">
        <input type="checkbox" className="size-4" checked={value.integrationStatus} onChange={(e) => onChange({ ...value, integrationStatus: e.target.checked })} />
        I-Status (Integrationsstatus) liegt vor
      </label>
      <div className="sm:col-span-3">
        <label className="label" htmlFor="c-allergies">Allergien und Unverträglichkeiten</label>
        <textarea id="c-allergies" className="input h-auto min-h-16 py-2" maxLength={1000} value={value.allergies} onChange={set('allergies')} readOnly={!healthEditable} disabled={!healthEditable} />
      </div>
      <div className="sm:col-span-3">
        <label className="label" htmlFor="c-care-notes">Hinweise der Familie</label>
        <textarea id="c-care-notes" className="input h-auto min-h-16 py-2" maxLength={2000} value={value.careNotes} onChange={set('careNotes')} readOnly={!healthEditable} disabled={!healthEditable} />
      </div>
      <p className="-mt-1 text-xs text-slate-500 sm:col-span-6">
        {!canManageHealth
          ? 'Allergien und Hinweise ändern darf nur, wer das Recht „Gesundheitsangaben ändern und löschen“ hat.'
          : healthConsentGranted
          ? 'Allergien und Hinweise pflegen die Erziehungsberechtigten selbst unter „Meine Kinder“ (Einwilligung nach Art. 9 Abs. 2 lit. a DSGVO).'
          : 'Keine Einwilligung der Erziehungsberechtigten in Gesundheitsangaben (Art. 9 Abs. 2 lit. a DSGVO) – die Familie trägt Allergien/Hinweise selbst unter „Meine Kinder“ ein.'}
      </p>
      <div className="sm:col-span-6">
        <label className="label" htmlFor="c-notes">Interne Notizen <span className="font-normal text-slate-500">(sieht die Familie nicht)</span></label>
        <textarea id="c-notes" className="input h-auto min-h-20 py-2" value={value.notes} onChange={set('notes')} />
      </div>
    </div>
  );
}

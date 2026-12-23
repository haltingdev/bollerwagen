/** Fields of an application, shared by the public form and by the team entering one by hand */
import type { ReactNode } from 'react';
import { todayIso } from '../../lib/dates';

export const EMPTY_APPLICATION = {
  childFirstName: '', childLastName: '', childBirthDate: '', desiredStart: '', careHours: '', groupWishId: '',
  contactName: '', contactEmail: '', contactPhone: '', secondName: '', secondEmail: '', secondPhone: '',
  street: '', postalCode: '', city: '', siblingInKita: false, association: false, motivation: '', involvement: '', questions: '',
};
export type ApplicationValues = typeof EMPTY_APPLICATION;

/** Form values → API (empty fields as null) */
export function applicationPayload(v: ApplicationValues) {
  return {
    childFirstName: v.childFirstName,
    childLastName: v.childLastName,
    childBirthDate: v.childBirthDate || null,
    desiredStart: v.desiredStart,
    careHours: v.careHours ? Number(v.careHours) : null,
    groupWishId: v.groupWishId ? Number(v.groupWishId) : null,
    contactName: v.contactName,
    contactEmail: v.contactEmail,
    contactPhone: v.contactPhone || null,
    secondName: v.secondName || null,
    secondEmail: v.secondEmail || null,
    secondPhone: v.secondPhone || null,
    street: v.street || null,
    postalCode: v.postalCode || null,
    city: v.city || null,
    siblingInKita: v.siblingInKita,
    association: v.association,
    motivation: v.motivation || null,
    involvement: v.involvement || null,
    questions: v.questions || null,
  };
}

/**
 * `team`: view for the team: neutral headings, the start may be in the past
 * (e.g. to add an old application later).
 */
export function ApplicationFields({
  v,
  set,
  groups,
  team = false,
}: {
  v: ApplicationValues;
  set: (p: Partial<ApplicationValues>) => void;
  groups: { id: number; name: string }[];
  team?: boolean;
}) {
  const p = team ? 'm' : 'a';
  return (
    <>
      <Section title={team ? 'Kind' : 'Euer Kind'}>
        <Field label="Vorname" id={`${p}-cf`}><input id={`${p}-cf`} className="input" required value={v.childFirstName} onChange={(e) => set({ childFirstName: e.target.value })} /></Field>
        <Field label="Nachname" id={`${p}-cl`}><input id={`${p}-cl`} className="input" required value={v.childLastName} onChange={(e) => set({ childLastName: e.target.value })} /></Field>
        <Field label="Geburtsdatum (oder voraussichtlich)" id={`${p}-cb`}><input id={`${p}-cb`} type="date" className="input" value={v.childBirthDate} onChange={(e) => set({ childBirthDate: e.target.value })} /></Field>
        <Field label="Gewünschter Beginn" id={`${p}-ds`}><input id={`${p}-ds`} type="date" className="input" required min={team ? undefined : todayIso()} value={v.desiredStart} onChange={(e) => set({ desiredStart: e.target.value })} /></Field>
        <Field label="Betreuung (Stunden pro Woche, ca.)" id={`${p}-ch`}><input id={`${p}-ch`} type="number" min={5} max={60} className="input" value={v.careHours} onChange={(e) => set({ careHours: e.target.value })} /></Field>
        {groups.length > 0 && (
          <Field label="Wunschgruppe (optional)" id={`${p}-gw`}>
            <select id={`${p}-gw`} className="input" value={v.groupWishId} onChange={(e) => set({ groupWishId: e.target.value })}>
              <option value="">egal</option>
              {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </Field>
        )}
      </Section>

      <Section title="Ansprechperson">
        <Field label="Name" id={`${p}-n1`}><input id={`${p}-n1`} className="input" required autoComplete={team ? 'off' : 'name'} value={v.contactName} onChange={(e) => set({ contactName: e.target.value })} /></Field>
        <Field label={team ? 'E-Mail (für Status-Link und späteres Konto)' : 'E-Mail'} id={`${p}-e1`}><input id={`${p}-e1`} type="email" className="input" required autoComplete={team ? 'off' : 'email'} value={v.contactEmail} onChange={(e) => set({ contactEmail: e.target.value })} /></Field>
        <Field label="Telefon" id={`${p}-p1`}><input id={`${p}-p1`} type="tel" className="input" autoComplete={team ? 'off' : 'tel'} value={v.contactPhone} onChange={(e) => set({ contactPhone: e.target.value })} /></Field>
        <Field label="Straße" id={`${p}-st`}><input id={`${p}-st`} className="input" autoComplete={team ? 'off' : 'street-address'} value={v.street} onChange={(e) => set({ street: e.target.value })} /></Field>
        <Field label="PLZ" id={`${p}-pz`}><input id={`${p}-pz`} className="input" autoComplete={team ? 'off' : 'postal-code'} value={v.postalCode} onChange={(e) => set({ postalCode: e.target.value })} /></Field>
        <Field label="Ort" id={`${p}-ci`}><input id={`${p}-ci`} className="input" autoComplete={team ? 'off' : 'address-level2'} value={v.city} onChange={(e) => set({ city: e.target.value })} /></Field>
      </Section>

      <Section title="Zweite erziehungsberechtigte Person (optional)">
        <Field label="Name" id={`${p}-n2`}><input id={`${p}-n2`} className="input" value={v.secondName} onChange={(e) => set({ secondName: e.target.value })} /></Field>
        <Field label="E-Mail" id={`${p}-e2`}><input id={`${p}-e2`} type="email" className="input" value={v.secondEmail} onChange={(e) => set({ secondEmail: e.target.value })} /></Field>
        <Field label="Telefon" id={`${p}-p2`}><input id={`${p}-p2`} type="tel" className="input" value={v.secondPhone} onChange={(e) => set({ secondPhone: e.target.value })} /></Field>
      </Section>

      <Section title={team ? 'Über die Familie' : 'Über euch'} cols={1}>
        <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" className="accent-brand-600" checked={v.siblingInKita} onChange={(e) => set({ siblingInKita: e.target.checked })} />{team ? 'Geschwisterkind ist schon in der Kita' : 'Ein Geschwisterkind ist schon bei uns'}</label>
        <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" className="accent-brand-600" checked={v.association} onChange={(e) => set({ association: e.target.checked })} />{team ? 'Bereits Mitglied im Trägerverein' : 'Wir sind bereits Mitglied im Trägerverein'}</label>
        <Field label={team ? 'Warum zu uns?' : 'Warum möchtet ihr zu uns?'} id={`${p}-mo`}><textarea id={`${p}-mo`} className="input h-auto min-h-24 py-2" value={v.motivation} onChange={(e) => set({ motivation: e.target.value })} /></Field>
        <Field label={team ? 'Mitarbeit (z. B. Garten, Kochen, Reparaturen, Vorstand)' : 'Wie würdet ihr euch einbringen? (z. B. Garten, Kochen, Reparaturen, Vorstand)'} id={`${p}-in`}><textarea id={`${p}-in`} className="input h-auto min-h-20 py-2" value={v.involvement} onChange={(e) => set({ involvement: e.target.value })} /></Field>
        <Field label={team ? 'Fragen der Familie' : 'Fragen an uns'} id={`${p}-qu`}><textarea id={`${p}-qu`} className="input h-auto min-h-16 py-2" value={v.questions} onChange={(e) => set({ questions: e.target.value })} /></Field>
      </Section>
    </>
  );
}

export function Section({ title, children, cols = 2 }: { title: string; children: ReactNode; cols?: 1 | 2 }) {
  return (
    <fieldset className="card">
      <legend className="mb-3 px-1 text-base font-semibold text-slate-900">{title}</legend>
      <div className={`grid gap-3 ${cols === 2 ? 'sm:grid-cols-2' : ''}`}>{children}</div>
    </fieldset>
  );
}

export function Field({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return (
    <div>
      <label className="label" htmlFor={id}>{label}</label>
      {children}
    </div>
  );
}

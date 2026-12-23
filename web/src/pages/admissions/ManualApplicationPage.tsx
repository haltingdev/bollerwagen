/** Enter an application by hand (came by email, phone or in person): /akquise/neu */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { api, call } from '../../api';
import { ErrorText, PageHeader, RequirePermission } from '../../components/ui';
import { todayIso } from '../../lib/dates';
import { useGroups } from '../../lib/groups';
import { applicationPayload, ApplicationFields, EMPTY_APPLICATION, Field, Section } from './ApplicationFields';

type Input = Parameters<typeof api.admissions.$post>[0]['json'];
type Source = Input['source'];

const SOURCES: { value: Source; label: string }[] = [
  { value: 'mail', label: 'per Mail' },
  { value: 'telefon', label: 'per Telefon' },
  { value: 'persoenlich', label: 'persönlich' },
  { value: 'sonstiges', label: 'anderer Weg' },
];

export function ManualApplicationPage() {
  return (
    <RequirePermission perm="admissions.manage">
      <ManualApplication />
    </RequirePermission>
  );
}

function ManualApplication() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const groups = useGroups();
  const [v, setV] = useState({ ...EMPTY_APPLICATION, source: 'mail' as Source, receivedOn: todayIso(), informed: false, sendMail: false });
  const set = (p: Partial<typeof v>) => setV({ ...v, ...p });
  const create = useMutation({
    mutationFn: (json: Input) => call(api.admissions.$post({ json })),
    onSuccess: (a) => {
      void qc.invalidateQueries({ queryKey: ['admissions'] });
      void navigate({ to: '/akquise', search: { bewerbung: a.id } });
    },
  });

  return (
    <>
      <PageHeader title="Bewerbung eintragen" description="Für Familien, die sich per Mail, Telefon oder persönlich gemeldet haben. Danach läuft alles wie bei Bewerbungen über das Formular." />
      <form
        className="max-w-3xl space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate({ ...applicationPayload(v), source: v.source, receivedOn: v.receivedOn, informed: v.informed as true, sendMail: v.sendMail });
        }}
      >
        <Section title="Eingang">
          <Field label="Wie kam die Bewerbung?" id="m-src">
            <select id="m-src" className="input" value={v.source} onChange={(e) => set({ source: e.target.value as Source })}>
              {SOURCES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </Field>
          <Field label="Eingegangen am (zählt für die Reihenfolge)" id="m-rcv">
            <input id="m-rcv" type="date" className="input" required max={todayIso()} value={v.receivedOn} onChange={(e) => set({ receivedOn: e.target.value })} />
          </Field>
        </Section>

        <ApplicationFields v={v} set={set} groups={(groups.data ?? []).map((g) => ({ id: g.id, name: g.name }))} team />

        <div className="card space-y-3">
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" required className="mt-0.5 accent-brand-600" checked={v.informed} onChange={(e) => set({ informed: e.target.checked })} />
            <span>Die Familie weiß, dass die Kita ihre Angaben zur Bearbeitung der Bewerbung speichert, und ist einverstanden.</span>
          </label>
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" className="mt-0.5 accent-brand-600" checked={v.sendMail} onChange={(e) => set({ sendMail: e.target.checked })} />
            <span>
              Eingangsbestätigung mit persönlichem Link schicken
              <span className="block text-xs text-slate-500">Darüber sieht die Familie den Stand und kann Termine bestätigen. Der Link geht sonst erst mit der nächsten Status-Mail raus.</span>
            </span>
          </label>
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary" disabled={create.isPending}>{create.isPending ? 'Wird gespeichert …' : 'Bewerbung eintragen'}</button>
            <Link to="/akquise" className="btn-ghost">Abbrechen</Link>
          </div>
          <ErrorText error={create.error} />
        </div>
      </form>
    </>
  );
}

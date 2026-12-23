import { useMutation, useQuery } from '@tanstack/react-query';
import { CheckCircle2 } from 'lucide-react';
import { useState } from 'react';
import { api, call } from '../../api';
import { ErrorText, Loading } from '../../components/ui';
import { applicationPayload, ApplicationFields, EMPTY_APPLICATION } from './ApplicationFields';
import { PublicShell } from '../../components/PublicShell';

type Input = Parameters<typeof api.admissions.public.apply.$post>[0]['json'];

/** Public application form: /bewerbung */
export function ApplyPage() {
  const form = useQuery({ queryKey: ['admissions', 'form'], queryFn: () => call(api.admissions.public.form.$get()) });
  const apply = useMutation({ mutationFn: (json: Input) => call(api.admissions.public.apply.$post({ json })) });
  const [v, setV] = useState({ ...EMPTY_APPLICATION, consent: false, website: '' });
  const set = (p: Partial<typeof v>) => setV({ ...v, ...p });

  if (form.isPending) return <PublicShell title="Bewerbung"><Loading /></PublicShell>;
  if (!form.data?.open)
    return (
      <PublicShell title="Bewerbung">
        <div className="card text-slate-700">Zurzeit nehmen wir keine Bewerbungen an. Schaut gern später wieder vorbei.</div>
      </PublicShell>
    );
  if (apply.isSuccess)
    return (
      <PublicShell title="Danke für eure Bewerbung">
        <div className="card space-y-3 text-slate-700">
          <CheckCircle2 className="size-8 text-brand-700" />
          <p>Wir haben eure Bewerbung erhalten und euch eine Bestätigung per E-Mail geschickt. Darin steht ein persönlicher Link, unter dem ihr jederzeit den Stand seht.</p>
          <a className="btn-primary" href={apply.data.statusUrl}>Zum Stand eurer Bewerbung</a>
        </div>
      </PublicShell>
    );

  return (
    <PublicShell
      title={`Bewerbung um einen Platz bei ${form.data.kitaName}`}
      intro={<p>Schön, dass ihr euch für uns interessiert. Wir sind eine Elterninitiative – Familien bringen sich mit Diensten und Ideen ein. Erzählt uns ein wenig über euch.</p>}
    >
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          apply.mutate({ ...applicationPayload(v), consent: v.consent as true, ...(v.website ? { website: v.website } : {}) });
        }}
      >
        <ApplicationFields v={v} set={set} groups={form.data.groups} />

        {/* Honeypot against bots; people never see it */}
        <input type="text" name="website" tabIndex={-1} autoComplete="off" className="hidden" value={v.website} onChange={(e) => set({ website: e.target.value })} aria-hidden />

        <div className="card space-y-3">
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" required className="mt-0.5 accent-brand-600" checked={v.consent} onChange={(e) => set({ consent: e.target.checked })} />
            <span>Ich bin einverstanden, dass die Kita meine Angaben zur Bearbeitung der Bewerbung speichert. Bei Absage oder Rückzug werden sie nach einigen Monaten gelöscht; ich kann die Bewerbung jederzeit zurückziehen.</span>
          </label>
          <button className="btn-primary h-11 w-full" disabled={apply.isPending}>{apply.isPending ? 'Wird gesendet …' : 'Bewerbung absenden'}</button>
          <ErrorText error={apply.error} />
        </div>
      </form>
    </PublicShell>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Check, X } from 'lucide-react';
import { useState } from 'react';
import { api, call } from '../../api';
import { ErrorText, Loading } from '../../components/ui';
import { fmtDate } from '../../lib/dates';
import { PublicShell } from '../../components/PublicShell';

const STEPS = ['eingegangen', 'hospitation', 'gespraech', 'angebot', 'zugesagt'] as const;
const STEP_LABEL: Record<(typeof STEPS)[number], string> = { eingegangen: 'Eingegangen', hospitation: 'Hospitation', gespraech: 'Kennenlernen', angebot: 'Platzangebot', zugesagt: 'Zugesagt' };

/** The family's personal status link: /bewerbung/status?token=… (without login) */
export function StatusPage() {
  const qc = useQueryClient();
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token') ?? '');
  const key = ['admissions', 'status', token];
  const st = useQuery({ queryKey: key, queryFn: () => call(api.admissions.public.status[':token'].$get({ param: { token } })), retry: false, enabled: token !== '' });
  const done = (d: unknown) => qc.setQueryData(key, d);
  const withdraw = useMutation({ mutationFn: () => call(api.admissions.public.status[':token'].withdraw.$post({ param: { token } })), onSuccess: done });
  const offer = useMutation({ mutationFn: (accept: boolean) => call(api.admissions.public.status[':token'].offer.$post({ param: { token }, json: { accept } })), onSuccess: done });
  const respond = useMutation({
    mutationFn: ({ id, response }: { id: number; response: 'bestaetigt' | 'abgelehnt' }) => call(api.admissions.public.status[':token'].appointments[':id'].$post({ param: { token, id: String(id) }, json: { response } })),
    onSuccess: done,
  });

  if (!token) return <PublicShell title="Eure Bewerbung"><div className="card"><ErrorText error={new Error('Der Link ist unvollständig. Bitte öffnet den Link aus der E-Mail.')} /></div></PublicShell>;
  if (st.isPending) return <PublicShell title="Eure Bewerbung"><Loading /></PublicShell>;
  if (!st.data)
    return (
      <PublicShell title="Eure Bewerbung">
        <div className="card"><ErrorText error={st.error} /></div>
      </PublicShell>
    );
  const s = st.data;
  const step = STEPS.indexOf(s.status as (typeof STEPS)[number]);
  const closed = ['abgesagt', 'zurueckgezogen', 'warteliste'].includes(s.status);

  return (
    <PublicShell title={`Bewerbung für ${s.child}`} intro={<p>Gewünschter Beginn: {fmtDate(s.desiredStart)} · eingegangen am {fmtDate(s.createdAt.slice(0, 10))}</p>}>
      <div className="space-y-4">
        <section className="card">
          <h2 className="mb-3 text-base font-semibold">Stand</h2>
          {closed ? (
            <p className="text-slate-700">
              {s.status === 'warteliste' ? 'Ihr steht auf unserer Warteliste. Sobald ein Platz frei wird, melden wir uns.' : s.status === 'abgesagt' ? 'Leider können wir euch keinen Platz anbieten.' : 'Ihr habt die Bewerbung zurückgezogen.'}
            </p>
          ) : (
            <ol className="flex flex-wrap gap-2">
              {STEPS.map((k, i) => (
                <li key={k} className={`rounded-full px-3 py-1 text-sm font-medium ${i < step ? 'tone-brand' : i === step ? 'tone-strong' : 'tone-muted'}`}>
                  {STEP_LABEL[k]}
                </li>
              ))}
            </ol>
          )}
        </section>

        {s.offerPending && (
          <section className="card border-brand-300">
            <h2 className="mb-2 text-base font-semibold">Platzangebot</h2>
            <p className="mb-3 text-slate-700">Wir können euch ab {fmtDate(s.desiredStart)} einen Platz anbieten. Nehmt ihr ihn an?</p>
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary" disabled={offer.isPending} onClick={() => offer.mutate(true)}><Check className="size-4" />Ja, wir nehmen den Platz an</button>
              <button className="btn-secondary" disabled={offer.isPending} onClick={() => confirm('Platz wirklich ablehnen? Die Bewerbung wird damit beendet.') && offer.mutate(false)}>Nein, danke</button>
            </div>
            <ErrorText error={offer.error} />
          </section>
        )}

        {s.appointments.length > 0 && (
          <section className="card">
            <h2 className="mb-3 text-base font-semibold">Termine</h2>
            <ul className="space-y-3">
              {s.appointments.map((a) => (
                <li key={a.id} className="rounded-xl border border-slate-200 p-3">
                  <div className="flex items-start gap-2">
                    <CalendarDays className="mt-0.5 size-4 text-brand-700" />
                    <div className="flex-1">
                      <p className="font-medium text-slate-900">{a.text}</p>
                      {a.note && <p className="text-sm text-slate-600">{a.note}</p>}
                      <p className="text-xs text-slate-500">{a.status === 'vorgeschlagen' ? 'Vorschlag – bitte bestätigen' : a.status === 'bestaetigt' ? 'bestätigt' : a.status === 'abgelehnt' ? 'passt nicht – wir melden uns' : a.status}</p>
                    </div>
                  </div>
                  {a.canRespond && (
                    <div className="mt-2 flex flex-wrap gap-2 pl-6">
                      <button className="btn-primary h-8" disabled={respond.isPending} onClick={() => respond.mutate({ id: a.id, response: 'bestaetigt' })}><Check className="size-4" />Passt</button>
                      <button className="btn-secondary h-8" disabled={respond.isPending} onClick={() => respond.mutate({ id: a.id, response: 'abgelehnt' })}><X className="size-4" />Passt nicht</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
            <ErrorText error={respond.error} />
          </section>
        )}

        {s.canWithdraw && (
          <div className="text-right">
            <button className="btn-ghost text-sm text-slate-500" disabled={withdraw.isPending} onClick={() => confirm('Bewerbung wirklich zurückziehen?') && withdraw.mutate()}>Bewerbung zurückziehen</button>
            <ErrorText error={withdraw.error} />
          </div>
        )}
        <p className="text-center text-xs text-slate-500">Dieser Link ist persönlich – bitte nicht weitergeben. Mit jeder neuen E-Mail bekommt ihr einen neuen Link.</p>
      </div>
    </PublicShell>
  );
}

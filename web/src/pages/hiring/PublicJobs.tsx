/**
 * Public pages for hiring (without login): /stellen (open jobs), /stellen/<id> and /stellen/initiativ
 * (application with attachments), /stellen/status?token=… (personal status).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Check, CheckCircle2, Clock, Paperclip, X } from 'lucide-react';
import { useState } from 'react';
import { api, call } from '../../api';
import { ErrorText, Loading } from '../../components/ui';
import { fmtDate, todayIso } from '../../lib/dates';
import { fmtBytes } from '../../lib/files';
import { PublicShell } from '../../components/PublicShell';
import { submitJobApplication } from './queries';

const usePublicPostings = () => useQuery({ queryKey: ['hiring', 'public'], queryFn: () => call(api.hiring.public.postings.$get()), retry: false });
type PublicPosting = NonNullable<ReturnType<typeof usePublicPostings>['data']>['postings'][number];

function terms(p: PublicPosting) {
  return [p.kindLabel, p.hoursText, p.startDate ? `ab ${fmtDate(p.startDate)}` : 'ab sofort oder nach Absprache', p.fixedTermUntil ? `befristet bis ${fmtDate(p.fixedTermUntil)}` : null].filter(Boolean).join(' · ');
}

/** /stellen */
export function JobsPage() {
  const q = usePublicPostings();
  if (q.isPending) return <PublicShell title="Offene Stellen"><Loading /></PublicShell>;
  if (!q.data) return <PublicShell title="Offene Stellen"><div className="card text-slate-700">Diese Seite gibt es nicht.</div></PublicShell>;
  const { postings, unsolicited } = q.data;
  return (
    <PublicShell title="Offene Stellen" intro={<p>Arbeite mit uns! Hier findest du, wen wir gerade suchen.</p>}>
      <div className="space-y-3">
        {postings.map((p) => (
          <a key={p.id} href={`/stellen/${p.id}`} className="card block transition hover:border-brand-300">
            <h2 className="text-lg font-semibold text-slate-900">{p.title}</h2>
            <p className="mt-1 text-sm text-slate-600">{terms(p)}</p>
          </a>
        ))}
        {!postings.length && <div className="card text-slate-700">Gerade haben wir keine Stelle ausgeschrieben.</div>}
        {unsolicited && (
          <p className="pt-2 text-sm text-slate-600">
            Nichts Passendes dabei? <a className="font-medium text-brand-700 hover:underline" href="/stellen/initiativ">Bewirb dich initiativ →</a>
          </p>
        )}
      </div>
    </PublicShell>
  );
}

/** /stellen/<id> and /stellen/initiativ */
export function JobApplyPage({ id }: { id: number | null }) {
  const list = usePublicPostings();
  const posting = id ? list.data?.postings.find((p) => p.id === id) : null;
  const apply = useMutation({ mutationFn: submitJobApplication });
  const [files, setFiles] = useState<File[]>([]);

  if (list.isPending) return <PublicShell title="Bewerbung"><Loading /></PublicShell>;
  if (!list.data || (id && !posting) || (!id && !list.data.unsolicited))
    return (
      <PublicShell title="Bewerbung">
        <div className="card space-y-3 text-slate-700">
          <p>Diese Stelle ist nicht (mehr) ausgeschrieben.</p>
          <a className="font-medium text-brand-700 hover:underline" href="/stellen">Alle offenen Stellen</a>
        </div>
      </PublicShell>
    );
  if (apply.isSuccess)
    return (
      <PublicShell title="Danke für deine Bewerbung">
        <div className="card space-y-3 text-slate-700">
          <CheckCircle2 className="size-8 text-brand-700" />
          <p>Wir haben deine Bewerbung erhalten und dir eine Bestätigung per E-Mail geschickt. Darin steht ein persönlicher Link, unter dem du jederzeit den Stand siehst.</p>
          <a className="btn-primary" href={apply.data.statusUrl}>Zum Stand deiner Bewerbung</a>
        </div>
      </PublicShell>
    );

  const total = files.reduce((s, f) => s + f.size, 0);
  return (
    <PublicShell title={posting ? posting.title : 'Initiativbewerbung'} intro={posting ? <p>{terms(posting)}</p> : <p>Erzähl uns, was du mitbringst und was du suchst.</p>}>
      {posting?.description && <div className="card mb-6 whitespace-pre-line text-[15px] leading-relaxed text-slate-700">{posting.description}</div>}
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          form.delete('files');
          for (const f of files) form.append('files', f);
          if (posting) form.set('postingId', String(posting.id));
          apply.mutate(form);
        }}
      >
        <div className="card grid gap-4 sm:grid-cols-2">
          <Field label="Name" name="name" required autoComplete="name" className="sm:col-span-2" />
          <Field label="E-Mail" name="email" type="email" required autoComplete="email" />
          <Field label="Telefon (optional)" name="phone" type="tel" autoComplete="tel" />
          <Field label="Frühester Beginn (optional)" name="earliestStart" type="date" min={todayIso()} />
          <Field label="Gewünschte Wochenstunden (optional)" name="hoursWish" type="number" min={1} max={60} step={0.5} />
          <Field label="Abschluss / Qualifikation" name="qualification" placeholder="z. B. staatlich anerkannte Erzieherin, Kinderpfleger, Quereinstieg" className="sm:col-span-2" maxLength={300} />
          <div className="sm:col-span-2">
            <label className="label" htmlFor="job-msg">Nachricht</label>
            <textarea id="job-msg" name="message" className="input min-h-32" maxLength={5000} placeholder="Was dich ausmacht, was du suchst, Fragen an uns …" />
          </div>
          <div className="sm:col-span-2">
            <span className="label">Anlagen (optional)</span>
            <p className="mb-2 text-xs text-slate-500">Lebenslauf, Zeugnisse, Nachweise – PDF oder Bild, höchstens 5 Dateien und 20 MB zusammen.</p>
            <label className="btn-secondary cursor-pointer">
              <Paperclip className="size-4" />
              Dateien wählen
              <input
                type="file"
                multiple
                accept="application/pdf,image/jpeg,image/png,.doc,.docx,.odt"
                className="hidden"
                onChange={(e) => {
                  setFiles([...files, ...Array.from(e.target.files ?? [])].slice(0, 5));
                  e.target.value = '';
                }}
              />
            </label>
            {files.length > 0 && (
              <ul className="mt-2 space-y-1 text-sm">
                {files.map((f, i) => (
                  <li key={`${f.name}-${i}`} className="flex items-center gap-2 text-slate-700">
                    <Paperclip className="size-3.5 text-slate-400" />
                    <span className="min-w-0 truncate">{f.name}</span>
                    <span className="text-xs text-slate-500">{fmtBytes(f.size)}</span>
                    <button type="button" className="btn-ghost h-7 px-1.5" aria-label={`${f.name} entfernen`} onClick={() => setFiles(files.filter((_, j) => j !== i))}><X className="size-3.5" /></button>
                  </li>
                ))}
                {total > 20 * 1024 * 1024 && <li className="text-sm text-danger">Zusammen zu groß – bitte kleinere Dateien wählen.</li>}
              </ul>
            )}
          </div>
        </div>

        {/* Honeypot against bots; people never see it */}
        <input type="text" name="website" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden defaultValue="" />

        <div className="card space-y-3">
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" name="consent" value="true" required className="mt-0.5 accent-brand-600" />
            <span>Ich bin einverstanden, dass die Kita meine Angaben und Anlagen zur Bearbeitung der Bewerbung speichert. Nach einer Absage oder wenn ich die Bewerbung zurückziehe, werden sie nach sechs Monaten gelöscht.</span>
          </label>
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" name="poolConsent" value="true" className="mt-0.5 accent-brand-600" />
            <span>Optional: Bei einer Absage dürft ihr meine Bewerbung bis zu zwei Jahre aufheben und mich ansprechen, wenn etwas Passendes frei wird.</span>
          </label>
          <button className="btn-primary h-11 w-full" disabled={apply.isPending || total > 20 * 1024 * 1024}>{apply.isPending ? 'Wird gesendet …' : 'Bewerbung absenden'}</button>
          <ErrorText error={apply.error} />
        </div>
      </form>
    </PublicShell>
  );
}

function Field({ label, name, className, ...rest }: { label: string; name: string; className?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div className={className}>
      <label className="label" htmlFor={`job-${name}`}>{label}</label>
      <input id={`job-${name}`} name={name} className="input" {...rest} />
    </div>
  );
}

const STEPS = ['eingegangen', 'pruefung', 'gespraech', 'angebot', 'eingestellt'] as const;
const STEP_LABEL: Record<(typeof STEPS)[number], string> = { eingegangen: 'Eingegangen', pruefung: 'In Prüfung', gespraech: 'Kennenlernen', angebot: 'Angebot', eingestellt: 'Willkommen' };

/** /stellen/status?token=… */
export function JobStatusPage() {
  const qc = useQueryClient();
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token') ?? '');
  const key = ['hiring', 'status', token];
  const st = useQuery({ queryKey: key, queryFn: () => call(api.hiring.public.status[':token'].$get({ param: { token } })), retry: false, enabled: token !== '' });
  const done = (d: unknown) => qc.setQueryData(key, d);
  const withdraw = useMutation({ mutationFn: () => call(api.hiring.public.status[':token'].withdraw.$post({ param: { token } })), onSuccess: done });
  const offer = useMutation({ mutationFn: (accept: boolean) => call(api.hiring.public.status[':token'].offer.$post({ param: { token }, json: { accept } })), onSuccess: done });
  const respond = useMutation({
    mutationFn: ({ id, response }: { id: number; response: 'bestaetigt' | 'abgelehnt' }) =>
      call(api.hiring.public.status[':token'].appointments[':id'].$post({ param: { token, id: String(id) }, json: { response } })),
    onSuccess: done,
  });

  if (!token) return <PublicShell title="Deine Bewerbung"><div className="card"><ErrorText error={new Error('Der Link ist unvollständig. Bitte öffne den Link aus der E-Mail.')} /></div></PublicShell>;
  if (st.isPending) return <PublicShell title="Deine Bewerbung"><Loading /></PublicShell>;
  if (!st.data) return <PublicShell title="Deine Bewerbung"><div className="card"><ErrorText error={st.error} /></div></PublicShell>;
  const s = st.data;
  const stepOf = s.status === 'probetag' ? 'gespraech' : s.status;
  const step = STEPS.indexOf(stepOf as (typeof STEPS)[number]);
  const closed = ['absage', 'zurueckgezogen'].includes(s.status);

  return (
    <PublicShell title={s.posting} intro={<p>Bewerbung von {s.name} · eingegangen am {fmtDate(s.createdAt.slice(0, 10))}</p>}>
      <div className="space-y-4">
        <section className="card">
          <h2 className="mb-3 text-base font-semibold">Stand</h2>
          {closed ? (
            <p className="text-slate-700">{s.status === 'absage' ? 'Leider können wir dir keine Stelle anbieten. Danke für dein Interesse!' : 'Du hast die Bewerbung zurückgezogen.'}</p>
          ) : (
            <ol className="flex flex-wrap gap-2">
              {STEPS.map((k, i) => (
                <li key={k} className={`rounded-full px-3 py-1 text-sm font-medium ${i < step ? 'tone-brand' : i === step ? 'tone-strong' : 'tone-muted'}`}>{STEP_LABEL[k]}</li>
              ))}
            </ol>
          )}
        </section>

        {s.offerPending && !s.accepted && (
          <section className="card border-brand-300">
            <h2 className="mb-2 text-base font-semibold">Unser Angebot</h2>
            <p className="mb-3 text-slate-700">Wir möchten dich gern einstellen. Nimmst du das Angebot an? Die Einzelheiten besprechen wir dann mit dir.</p>
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary" disabled={offer.isPending} onClick={() => offer.mutate(true)}><Check className="size-4" />Ja, gern</button>
              <button className="btn-secondary" disabled={offer.isPending} onClick={() => confirm('Angebot wirklich ablehnen? Die Bewerbung wird damit beendet.') && offer.mutate(false)}>Nein, danke</button>
            </div>
            <ErrorText error={offer.error} />
          </section>
        )}
        {s.accepted && <section className="card notice-success">Schön! Wir melden uns mit allem Weiteren bei dir.</section>}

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
                      {a.note && <p className="text-sm whitespace-pre-line text-slate-600">{a.note}</p>}
                      <p className="text-xs text-slate-500">{a.status === 'vorgeschlagen' ? 'Vorschlag – bitte bestätigen' : a.status === 'bestaetigt' ? 'bestätigt' : a.status === 'abgelehnt' ? 'passt nicht – wir melden uns' : a.status}</p>
                    </div>
                  </div>
                  {a.canRespond && (
                    <div className="mt-2 flex flex-wrap gap-2 pl-6">
                      <button className="btn-primary h-8" disabled={respond.isPending} onClick={() => respond.mutate({ id: a.id, response: 'bestaetigt' })}><Check className="size-4" />Passt</button>
                      <button className="btn-secondary h-8" disabled={respond.isPending} onClick={() => respond.mutate({ id: a.id, response: 'abgelehnt' })}><Clock className="size-4" />Passt nicht</button>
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
        <p className="text-center text-xs text-slate-500">Dieser Link ist persönlich – bitte nicht weitergeben. Mit jeder neuen E-Mail bekommst du einen neuen Link.</p>
      </div>
    </PublicShell>
  );
}

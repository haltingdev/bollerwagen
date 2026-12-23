/**
 * Job applications: /personal/bewerbungen. hiring.manage sees all of them; someone invited to an interview or a
 * trial day sees only that application (read-only), e.g. through the notification or the calendar.
 */
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { CalendarDays, CalendarPlus, Check, Copy, ExternalLink, FileText, Mail, Paperclip, Phone, Plus, Trash2, UserCheck, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Comments } from '../../components/Comments';
import { CardHeader, Empty, ErrorText, Loading, PageHeader } from '../../components/ui';
import { matches, SearchInput } from '../../components/people';
import { fmtDate, fmtNum, ISO_WEEKDAYS, todayIso } from '../../lib/dates';
import { fmtBytes, uploadFile } from '../../lib/files';
import {
  MAIL_STATUS,
  STATUS,
  useHiringActions,
  useHiringTeam,
  useJobApplication,
  useJobApplications,
  usePostings,
  type JobApplicationDetail,
  type JobApplicationItem,
  type JobStatus,
  type ManualInput,
} from './queries';

const FILTERS = {
  offen: ['eingegangen', 'pruefung', 'gespraech', 'probetag', 'angebot'],
  eingestellt: ['eingestellt'],
  beendet: ['absage', 'zurueckgezogen'],
} satisfies Record<string, JobStatus[]>;
type Filter = keyof typeof FILTERS;
const FILTER_LABEL: Record<Filter, string> = { offen: 'In Bearbeitung', eingestellt: 'Eingestellt', beendet: 'Beendet' };

export function JobApplicationsPage() {
  const list = useJobApplications();
  const search = useSearch({ strict: false }) as { bewerbung?: number | string };
  const navigate = useNavigate();
  const selectedId = search.bewerbung ? Number(search.bewerbung) : null;
  const [filter, setFilter] = useState<Filter>('offen');
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const apps = list.data?.applications ?? [];
  const manage = !!list.data?.canManage;
  const counts = useMemo(() => Object.fromEntries(Object.entries(FILTERS).map(([k, st]) => [k, apps.filter((a) => (st as string[]).includes(a.status)).length])), [apps]);
  const rows = apps.filter((a) => (!manage || (FILTERS[filter] as string[]).includes(a.status)) && matches(q, a.name, a.email, a.postingTitle));
  const publicUrl = `${window.location.origin}/stellen`;

  return (
    <>
      <PageHeader
        title={manage ? 'Bewerbungen auf Stellen' : 'Bewerbungen, zu denen du eingeladen bist'}
        description={manage ? 'Von der Bewerbung über Gespräch und Probetag bis zur Einstellung. Anlagen und Notizen sehen nur Vorstand, Leitung und wer zu einem Termin eingeladen ist.' : 'Du siehst Bewerbungen, solange du zu einem Gespräch oder Probetag eingeladen bist.'}
      >
        {manage && (
          <>
            <button className="btn-primary" onClick={() => setAdding(true)}><Plus className="size-4" />Bewerbung eintragen</button>
            <button className="btn-secondary" onClick={() => void navigator.clipboard?.writeText(publicUrl)} title={publicUrl}><Copy className="size-4" />Link zu den Stellen</button>
            <a className="btn-ghost" href="/stellen" target="_blank" rel="noreferrer"><ExternalLink className="size-4" />Ansehen</a>
          </>
        )}
      </PageHeader>

      {manage && (
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-lg bg-slate-100 p-1 text-sm">
            {(Object.keys(FILTERS) as Filter[]).map((f) => (
              <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)} className={`rounded-md px-3 py-1 font-medium ${filter === f ? 'bg-white shadow-sm' : 'text-slate-500'}`}>
                {FILTER_LABEL[f]} <span className="text-slate-500">{counts[f]}</span>
              </button>
            ))}
          </div>
          <div className="ml-auto"><SearchInput value={q} onChange={setQ} placeholder="Name, E-Mail, Stelle …" /></div>
        </div>
      )}

      {adding && <ManualForm onDone={(id) => { setAdding(false); if (id) void navigate({ to: '/personal/bewerbungen', search: { bewerbung: id } }); }} />}
      {selectedId && <Detail key={selectedId} id={selectedId} onClose={() => void navigate({ to: '/personal/bewerbungen', search: {} })} />}

      <section className="card p-0">
        {list.isPending ? <Loading /> : rows.length ? (
          <ul className="divide-y divide-slate-100">{rows.map((a) => <Row key={a.id} a={a} active={a.id === selectedId} onOpen={() => void navigate({ to: '/personal/bewerbungen', search: { bewerbung: a.id } })} />)}</ul>
        ) : (
          <Empty hint={manage ? 'Veröffentliche eine Stelle unter „Stellen“ – Bewerbungen kommen dann hier an.' : undefined}>Keine Bewerbungen in dieser Ansicht.</Empty>
        )}
        <ErrorText error={list.error} />
      </section>
    </>
  );
}

function Row({ a, active, onOpen }: { a: JobApplicationItem; active: boolean; onOpen: () => void }) {
  return (
    <li>
      <button onClick={onOpen} className={`flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left hover:bg-slate-50 ${active ? 'bg-brand-50/60' : ''}`}>
        <span className="min-w-48 flex-1">
          <span className="block font-medium text-slate-900">{a.name}</span>
          <span className="text-xs text-slate-500">
            {a.postingTitle} · eingegangen {fmtDate(a.createdAt.slice(0, 10))}
            {a.hoursWish ? ` · ${fmtNum(a.hoursWish)} Std.` : ''}
          </span>
        </span>
        {a.files > 0 && <span className="inline-flex items-center gap-1 text-xs text-slate-500"><Paperclip className="size-3.5" />{a.files}</span>}
        {a.nextAppointment && (
          <span className="inline-flex items-center gap-1 text-xs text-slate-500"><CalendarDays className="size-3.5" />{fmtDate(a.nextAppointment.date).slice(0, 6)} {a.nextAppointment.startTime}{a.nextAppointment.status === 'vorgeschlagen' ? ' ?' : ''}</span>
        )}
        <span className={`badge ${STATUS[a.status].tone}`}>{STATUS[a.status].label}</span>
      </button>
    </li>
  );
}

function Detail({ id, onClose }: { id: number; onClose: () => void }) {
  const q = useJobApplication(id);
  if (!q.data) return <div className="card mb-4">{q.isPending ? <Loading /> : <ErrorText error={q.error} />}</div>;
  const a = q.data;
  return (
    <section className="card mb-4 border-brand-200 sm:p-7">
      <CardHeader
        title={<span className="flex flex-wrap items-center gap-2">{a.name}<span className={`badge ${STATUS[a.status].tone}`}>{STATUS[a.status].label}</span></span>}
        description={`${a.posting?.title ?? 'Initiativbewerbung'} · eingegangen ${fmtDate(a.createdAt.slice(0, 10))} (${a.sourceLabel})`}
      >
        <button className="btn-ghost size-8 px-0" onClick={onClose} aria-label="Schließen"><X className="size-4" /></button>
      </CardHeader>
      <div className="mt-2 grid gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-10">
          <Facts a={a} />
          {a.canManage && <StatusActions a={a} />}
          <Appointments a={a} />
          {a.subjectId && (
            <div>
              <h3 className="section-title mb-1">Notizen und Eindrücke</h3>
              <p className="mb-3 text-xs text-slate-500">Sehen Vorstand, Leitung und wer zu einem Termin eingeladen ist – nie die Bewerberin bzw. der Bewerber.</p>
              <Comments subjectId={a.subjectId} />
            </div>
          )}
        </div>
        <div className="space-y-10">
          <Contact a={a} />
          <Files a={a} />
          <History a={a} />
          {a.canManage && <DeleteButton a={a} onDone={onClose} />}
        </div>
      </div>
    </section>
  );
}

function Facts({ a }: { a: JobApplicationDetail }) {
  const rows: [string, string][] = [
    ['Stelle', a.posting?.title ?? 'Initiativbewerbung'],
    ['Qualifikation', a.qualification ?? '–'],
    ['Frühester Beginn', a.earliestStart ? fmtDate(a.earliestStart) : '–'],
    ['Wochenstunden', a.hoursWish ? `${fmtNum(a.hoursWish)} Std.` : '–'],
    ['Bewerberpool', a.poolConsent ? 'ja, bis zu zwei Jahre nach Absage' : 'nein'],
  ];
  return (
    <div>
      <h3 className="section-title mb-3">Eckdaten</h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5 text-sm">
        {rows.map(([l, v]) => (
          <div key={l} className="contents"><dt className="text-slate-500">{l}</dt><dd className="text-slate-800">{v}</dd></div>
        ))}
      </dl>
      {a.message && (
        <div className="mt-6">
          <h3 className="section-title mb-1.5">Nachricht</h3>
          <p className="max-w-prose text-sm leading-relaxed whitespace-pre-line text-slate-700">{a.message}</p>
        </div>
      )}
    </div>
  );
}

function Contact({ a }: { a: JobApplicationDetail }) {
  return (
    <div>
      <h3 className="section-title mb-3">Kontakt</h3>
      <span className="mt-1 flex flex-col gap-1 text-sm">
        <a className="inline-flex items-center gap-1.5 text-brand-700" href={`mailto:${a.email}`}><Mail className="size-3.5" />{a.email}</a>
        {a.phone && <a className="inline-flex items-center gap-1.5 text-brand-700" href={`tel:${a.phone.replace(/\s/g, '')}`}><Phone className="size-3.5" />{a.phone}</a>}
      </span>
    </div>
  );
}

function Files({ a }: { a: JobApplicationDetail }) {
  const { addFile, removeFile } = useHiringActions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <div>
      <h3 className="section-title mb-3">Anlagen</h3>
      {a.files.length ? (
        <ul className="space-y-2 text-sm">
          {a.files.map((f) => (
            <li key={f.id} className="flex items-center gap-2">
              <FileText className="size-4 shrink-0 text-slate-400" />
              <a className="min-w-0 truncate text-brand-700 hover:underline" href={`${f.url}?inline=1`} target="_blank" rel="noreferrer">{f.name}</a>
              <span className="text-xs text-slate-500">{fmtBytes(f.size)}</span>
              {a.canManage && (
                <button className="btn-ghost ml-auto h-7 px-1.5 hover:text-danger" aria-label={`${f.name} entfernen`} onClick={() => confirm(`Anlage „${f.name}“ entfernen?`) && removeFile.mutate({ id: a.id, fileId: f.id })}>
                  <X className="size-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-slate-500">Keine Anlagen.</p>}
      {a.canManage && (
        <label className={`btn-ghost mt-2 h-8 cursor-pointer ${busy ? 'pointer-events-none opacity-50' : ''}`}>
          <Paperclip className="size-4" />
          {busy ? 'Lädt …' : 'Anlage hinzufügen'}
          <input
            type="file"
            className="hidden"
            accept="application/pdf,image/jpeg,image/png,.doc,.docx,.odt"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              setBusy(true);
              setError(null);
              try {
                const up = await uploadFile(file, { sensitive: true });
                await addFile.mutateAsync({ id: a.id, fileId: up.id });
              } catch (err) {
                setError(err);
              } finally {
                setBusy(false);
              }
            }}
          />
        </label>
      )}
      <ErrorText error={error ?? removeFile.error} />
    </div>
  );
}

function StatusActions({ a }: { a: JobApplicationDetail }) {
  const { setStatus } = useHiringActions();
  const [to, setTo] = useState<JobStatus>(a.status);
  const [note, setNote] = useState('');
  const [mail, setMail] = useState(true);
  if (a.staffUserId)
    return (
      <div className="flex items-center gap-2 notice-success p-3 text-sm">
        <UserCheck className="size-4" />
        Ins Team übernommen –
        <Link to="/personen/$id" params={{ id: String(a.staffUserId) }} className="font-medium underline">zur Person</Link>
      </div>
    );
  const mails = MAIL_STATUS.includes(to);
  const options = (Object.keys(STATUS) as JobStatus[]).filter((s) => s !== 'eingestellt');
  return (
    <div className="space-y-3 rounded-xl bg-slate-50 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-sm text-slate-600" htmlFor="job-st">Status</label>
        <select id="job-st" className="input w-auto" value={to} onChange={(e) => setTo(e.target.value as JobStatus)}>
          {options.map((s) => <option key={s} value={s}>{STATUS[s].label}</option>)}
        </select>
        {mails && to !== a.status && (
          <label className="flex items-center gap-1.5 text-sm text-slate-700"><input type="checkbox" className="accent-brand-600" checked={mail} onChange={(e) => setMail(e.target.checked)} />per E-Mail informieren</label>
        )}
      </div>
      {to !== a.status && to !== 'eingestellt' && (
        <>
          <textarea className="input h-auto min-h-16 py-2" placeholder={mails && mail ? 'Persönlicher Zusatz für die E-Mail (optional)' : 'Notiz zum Statuswechsel (optional)'} value={note} onChange={(e) => setNote(e.target.value)} aria-label="Notiz" />
          <button className="btn-primary" disabled={setStatus.isPending} onClick={() => setStatus.mutate({ id: a.id, status: to, note: note || null, mail: mails && mail }, { onSuccess: () => setNote('') })}>
            Status setzen{mails && mail ? ' und E-Mail senden' : ''}
          </button>
        </>
      )}
      {!['absage', 'zurueckgezogen'].includes(a.status) && <Hire a={a} />}
      <ErrorText error={setStatus.error} />
    </div>
  );
}

/** Take on: create the person, working days and hours from the start date, invitation to the account */
function Hire({ a }: { a: JobApplicationDetail }) {
  const { hire } = useHiringActions();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ startDate: a.earliestStart ?? '', weeklyHours: a.hoursWish ? String(a.hoursWish) : '', weekdays: [1, 2, 3, 4, 5], invite: true, mail: true, onboarding: true });
  if (!open)
    return (
      <div className="border-t border-slate-200 pt-3">
        <button className="btn-secondary" onClick={() => setOpen(true)}><UserCheck className="size-4" />Ins Team übernehmen …</button>
      </div>
    );
  return (
    <form
      className="space-y-3 border-t border-slate-200 pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        hire.mutate({ id: a.id, startDate: v.startDate, weeklyHours: v.weeklyHours ? Number(v.weeklyHours) : null, weekdays: v.weekdays, invite: v.invite, mail: v.mail, onboarding: v.onboarding });
      }}
    >
      <p className="text-sm text-slate-700">Legt {a.name} als Person mit der Rolle Mitarbeiter*in an – mit Arbeitstagen und Wochenstunden ab Beginn. Die Bewerbung ist danach abgeschlossen.</p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="label">Beginn</span>
          <input type="date" className="input w-auto" required value={v.startDate} onChange={(e) => setV({ ...v, startDate: e.target.value })} />
        </label>
        <label className="block">
          <span className="label">Wochenstunden</span>
          <input type="number" className="input w-28" min={0.5} max={60} step={0.5} value={v.weeklyHours} onChange={(e) => setV({ ...v, weeklyHours: e.target.value })} />
        </label>
        <fieldset>
          <legend className="label">Arbeitstage</legend>
          <div className="flex gap-1">
            {ISO_WEEKDAYS.slice(0, 6).map((d) => (
              <label key={d.iso} className={`flex h-9 w-10 cursor-pointer items-center justify-center rounded-lg border text-sm ${v.weekdays.includes(d.iso) ? 'border-brand-500 bg-brand-50 font-medium text-brand-800' : 'border-slate-200 text-slate-500'}`}>
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={v.weekdays.includes(d.iso)}
                  onChange={(e) => setV({ ...v, weekdays: e.target.checked ? [...v.weekdays, d.iso].sort() : v.weekdays.filter((x) => x !== d.iso) })}
                />
                {d.short}
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" className="accent-brand-600" checked={v.invite} onChange={(e) => setV({ ...v, invite: e.target.checked })} />Zum Konto einladen (E-Mail mit Link)</label>
      <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" className="accent-brand-600" checked={v.mail} onChange={(e) => setV({ ...v, mail: e.target.checked })} />Willkommens-Mail schicken</label>
      <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" className="accent-brand-600" checked={v.onboarding} onChange={(e) => setV({ ...v, onboarding: e.target.checked })} />Einarbeitungs-Checkliste anlegen (Vorlage aus den Einstellungen)</label>
      <div className="flex gap-2">
        <button className="btn-primary" disabled={hire.isPending || !v.weekdays.length}><UserCheck className="size-4" />Übernehmen</button>
        <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>Abbrechen</button>
      </div>
      <p className="text-xs text-slate-500">Urlaubsanspruch, Stammgruppe und Anrechnung im Personalschlüssel stellst du danach wie bei allen im Team ein.</p>
      <ErrorText error={hire.error} />
    </form>
  );
}

const AP_KIND = { gespraech: 'Vorstellungsgespräch', probetag: 'Probetag' } as const;
const AP_STATUS: Record<string, string> = { vorgeschlagen: 'vorgeschlagen', bestaetigt: 'bestätigt', abgelehnt: 'passt nicht', abgesagt: 'abgesagt', stattgefunden: 'stattgefunden' };

function Appointments({ a }: { a: JobApplicationDetail }) {
  const { propose, appointment } = useHiringActions();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ kind: 'gespraech' as keyof typeof AP_KIND, date: '', startTime: '16:00', endTime: '17:00', location: '', note: '', participantIds: [] as number[] });
  const closed = ['eingestellt', 'absage', 'zurueckgezogen'].includes(a.status);
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="section-title">Gespräche und Probetage</h3>
        {a.canManage && !closed && !open && <button className="btn-ghost h-8" onClick={() => setOpen(true)}><CalendarPlus className="size-4" />Termin vorschlagen</button>}
      </div>
      {open && (
        <form
          className="mb-3 space-y-2 rounded-xl bg-slate-50 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            propose.mutate({ id: a.id, kind: v.kind, date: v.date, startTime: v.startTime, endTime: v.endTime || null, location: v.location || null, note: v.note || null, participantIds: v.participantIds }, { onSuccess: () => setOpen(false) });
          }}
        >
          <div className="flex flex-wrap gap-2">
            <select className="input w-auto" value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value as typeof v.kind })} aria-label="Art">
              {Object.entries(AP_KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
            <input type="date" className="input w-auto" required min={todayIso()} value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} aria-label="Datum" />
            <input type="time" className="input w-auto" required value={v.startTime} onChange={(e) => setV({ ...v, startTime: e.target.value })} aria-label="Beginn" />
            <input type="time" className="input w-auto" value={v.endTime} onChange={(e) => setV({ ...v, endTime: e.target.value })} aria-label="Ende" />
          </div>
          <input className="input" placeholder="Ort (optional)" value={v.location} onChange={(e) => setV({ ...v, location: e.target.value })} aria-label="Ort" />
          <textarea className="input h-auto min-h-14 py-2" placeholder="Hinweis für die Bewerberin bzw. den Bewerber, z. B. bequeme Kleidung für den Probetag" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} aria-label="Hinweis" />
          <Participants value={v.participantIds} onChange={(participantIds) => setV({ ...v, participantIds })} />
          <div className="flex gap-2">
            <button className="btn-primary" disabled={propose.isPending}>Vorschlagen und einladen</button>
            <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>Abbrechen</button>
          </div>
          <p className="text-xs text-slate-500">Die Bewerberin bzw. der Bewerber bekommt eine E-Mail mit Link zum Bestätigen. Eingeladene aus dem Team sehen den Termin im Kalender und die Bewerbung, bis der Termin abgesagt wird.</p>
        </form>
      )}
      {a.appointments.length ? (
        <ul className="space-y-3 text-sm">
          {a.appointments.map((ap) => (
            <li key={ap.id}>
              <div className="flex flex-wrap items-center gap-2">
                <CalendarDays className="size-4 text-slate-500" />
                <span className={ap.status === 'abgesagt' ? 'text-slate-500 line-through' : 'text-slate-800'}>{ap.text}</span>
                <span className={`badge ${ap.status === 'bestaetigt' ? 'tone-success' : ap.status === 'abgelehnt' ? 'tone-danger' : 'tone-neutral'}`}>{AP_STATUS[ap.status]}</span>
                {a.canManage && ['vorgeschlagen', 'bestaetigt'].includes(ap.status) && (
                  <span className="ml-auto flex gap-1">
                    {ap.date <= todayIso() && <button className="btn-ghost h-7 text-xs" onClick={() => appointment.mutate({ id: ap.id, status: 'stattgefunden' })}><Check className="size-3.5" />stattgefunden</button>}
                    <button className="btn-ghost h-7 text-xs hover:text-danger" onClick={() => confirm('Termin absagen? Die Bewerberin bzw. der Bewerber wird informiert.') && appointment.mutate({ id: ap.id, status: 'abgesagt' })}>absagen</button>
                  </span>
                )}
              </div>
              {(ap.participants.length > 0 || ap.applicantNote) && (
                <p className="mt-0.5 pl-6 text-xs text-slate-500">
                  {ap.participants.length > 0 && <>Dabei: {ap.participants.map((p) => p.name).join(', ')}</>}
                  {ap.applicantNote && <> · „{ap.applicantNote}“</>}
                </p>
              )}
            </li>
          ))}
        </ul>
      ) : !open && <p className="text-sm text-slate-500">Noch keine Termine.</p>}
      <ErrorText error={propose.error ?? appointment.error} />
    </div>
  );
}

function Participants({ value, onChange }: { value: number[]; onChange: (ids: number[]) => void }) {
  const team = useHiringTeam();
  if (!team.data?.length) return null;
  return (
    <fieldset>
      <legend className="label">Aus dem Team dabei (optional)</legend>
      <div className="flex flex-wrap gap-1.5">
        {team.data.map((u) => {
          const on = value.includes(u.id);
          return (
            <label key={u.id} className={`cursor-pointer rounded-full border px-3 py-1 text-sm ${on ? 'border-brand-500 bg-brand-50 text-brand-800' : 'border-slate-200 text-slate-600'}`}>
              <input type="checkbox" className="sr-only" checked={on} onChange={(e) => onChange(e.target.checked ? [...value, u.id] : value.filter((x) => x !== u.id))} />
              {u.name}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function History({ a }: { a: JobApplicationDetail }) {
  return (
    <div>
      <h3 className="section-title mb-3">Verlauf</h3>
      <ol className="space-y-3 border-l-2 border-slate-100 pl-4 text-xs">
        {a.events.map((e) => (
          <li key={e.id}>
            <span className="text-slate-500">{new Date(e.at).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })} · {e.byName ?? (e.kind === 'bewerber' ? 'Bewerber*in' : 'Formular')}</span>
            <span className="block text-slate-700">
              {[
                e.kind === 'mail' ? 'E-Mail' : null,
                e.toStatus ? `${e.fromStatus ? `${STATUS[e.fromStatus as JobStatus]?.label ?? e.fromStatus} → ` : ''}${STATUS[e.toStatus as JobStatus]?.label ?? e.toStatus}` : null,
                e.note,
              ]
                .filter(Boolean)
                .join(' – ')}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function DeleteButton({ a, onDone }: { a: JobApplicationDetail; onDone: () => void }) {
  const { remove } = useHiringActions();
  return (
    <div className="border-t border-slate-100 pt-3 text-right">
      <button className="btn-ghost text-xs text-slate-500 hover:text-danger" onClick={() => confirm(`Bewerbung von ${a.name} mit allen Anlagen endgültig löschen?`) && remove.mutate(a.id, { onSuccess: onDone })}>
        <Trash2 className="size-3.5" />
        Endgültig löschen
      </button>
      <ErrorText error={remove.error} />
    </div>
  );
}

const SOURCES = { mail: 'per Mail', telefon: 'per Telefon', persoenlich: 'persönlich', sonstiges: 'anderer Weg' } as const;

/** Enter an application by hand (came by email, phone or in person) */
function ManualForm({ onDone }: { onDone: (id?: number) => void }) {
  const { create } = useHiringActions();
  const postings = usePostings();
  const [v, setV] = useState({ name: '', email: '', phone: '', postingId: '' as string, source: 'mail' as keyof typeof SOURCES, receivedOn: todayIso(), qualification: '', message: '', informed: false, sendMail: false });
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <form
      className="card mb-4 space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const fileIds = [];
          for (const f of files) fileIds.push((await uploadFile(f, { sensitive: true })).id);
          const json: ManualInput = {
            name: v.name,
            email: v.email,
            phone: v.phone || null,
            postingId: v.postingId ? Number(v.postingId) : null,
            source: v.source,
            receivedOn: v.receivedOn,
            qualification: v.qualification || null,
            message: v.message || null,
            informed: v.informed as true,
            sendMail: v.sendMail,
            fileIds,
          };
          const res = await create.mutateAsync(json);
          onDone(res.id);
        } catch (err) {
          setError(err);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2 className="text-base font-semibold">Bewerbung eintragen</h2>
      <div className="grid gap-3 sm:grid-cols-6">
        <label className="block sm:col-span-3"><span className="label">Name</span><input className="input" required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></label>
        <label className="block sm:col-span-3"><span className="label">E-Mail</span><input className="input" type="email" required value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} /></label>
        <label className="block sm:col-span-2"><span className="label">Telefon</span><input className="input" type="tel" value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} /></label>
        <label className="block sm:col-span-2">
          <span className="label">Stelle</span>
          <select className="input" value={v.postingId} onChange={(e) => setV({ ...v, postingId: e.target.value })}>
            <option value="">Initiativbewerbung</option>
            {postings.data?.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </select>
        </label>
        <label className="block sm:col-span-1">
          <span className="label">Eingang</span>
          <select className="input" value={v.source} onChange={(e) => setV({ ...v, source: e.target.value as typeof v.source })}>
            {Object.entries(SOURCES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        <label className="block sm:col-span-1"><span className="label">am</span><input className="input" type="date" max={todayIso()} value={v.receivedOn} onChange={(e) => setV({ ...v, receivedOn: e.target.value })} /></label>
        <label className="block sm:col-span-6"><span className="label">Qualifikation</span><input className="input" maxLength={300} value={v.qualification} onChange={(e) => setV({ ...v, qualification: e.target.value })} /></label>
        <label className="block sm:col-span-6"><span className="label">Notiz / Anschreiben</span><textarea className="input min-h-20" maxLength={5000} value={v.message} onChange={(e) => setV({ ...v, message: e.target.value })} /></label>
      </div>
      <div>
        <label className="btn-ghost h-8 cursor-pointer">
          <Paperclip className="size-4" />Anlagen wählen
          <input type="file" multiple className="hidden" accept="application/pdf,image/jpeg,image/png,.doc,.docx,.odt" onChange={(e) => { setFiles([...files, ...Array.from(e.target.files ?? [])].slice(0, 5)); e.target.value = ''; }} />
        </label>
        {files.length > 0 && <p className="mt-1 text-xs text-slate-500">{files.map((f) => f.name).join(', ')}</p>}
      </div>
      <label className="flex items-start gap-2 text-sm text-slate-700"><input type="checkbox" required className="mt-0.5 accent-brand-600" checked={v.informed} onChange={(e) => setV({ ...v, informed: e.target.checked })} />Die Person weiß, dass wir ihre Bewerbung hier speichern (Löschung sechs Monate nach Absage).</label>
      <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" className="accent-brand-600" checked={v.sendMail} onChange={(e) => setV({ ...v, sendMail: e.target.checked })} />Eingangsbestätigung mit persönlichem Link schicken</label>
      <div className="flex gap-2">
        <button className="btn-primary" disabled={busy}>{busy ? 'Speichert …' : 'Eintragen'}</button>
        <button type="button" className="btn-ghost" onClick={() => onDone()}>Abbrechen</button>
      </div>
      <ErrorText error={error} />
    </form>
  );
}

import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { CalendarDays, CalendarPlus, Check, Copy, ExternalLink, Mail, Phone, Plus, Trash2, UserCheck, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ApplicationDetail, ApplicationItem } from '../../api';
import { Comments } from '../../components/Comments';
import { CardHeader, Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { matches, SearchInput } from '../../components/people';
import { ageLabel, fmtDate, todayIso } from '../../lib/dates';
import { GroupBadge, GroupSelect } from '../../lib/groups';
import { MAIL_STATUS, STATUS, useAdmissionActions, useApplication, useApplications, type ApplicationStatus } from './queries';

export function AdmissionsPage() {
  return (
    <RequirePermission perm="admissions.manage">
      <Admissions />
    </RequirePermission>
  );
}

const FILTERS = {
  offen: ['eingegangen', 'gesichtet', 'hospitation', 'gespraech', 'angebot'],
  warteliste: ['warteliste'],
  zugesagt: ['zugesagt'],
  beendet: ['abgesagt', 'zurueckgezogen'],
} satisfies Record<string, ApplicationStatus[]>;
type Filter = keyof typeof FILTERS;
const FILTER_LABEL: Record<Filter, string> = { offen: 'In Bearbeitung', warteliste: 'Warteliste', zugesagt: 'Zugesagt', beendet: 'Beendet' };

function Admissions() {
  const list = useApplications();
  const search = useSearch({ strict: false }) as { bewerbung?: number | string };
  const navigate = useNavigate();
  const selectedId = search.bewerbung ? Number(search.bewerbung) : null;
  const [filter, setFilter] = useState<Filter>('offen');
  const [q, setQ] = useState('');
  const counts = useMemo(() => Object.fromEntries(Object.entries(FILTERS).map(([k, st]) => [k, (list.data ?? []).filter((a) => (st as string[]).includes(a.status)).length])), [list.data]);
  const rows = (list.data ?? []).filter((a) => (FILTERS[filter] as string[]).includes(a.status) && matches(q, a.childFirstName, a.childLastName, a.contactName, a.contactEmail));
  const publicUrl = `${window.location.origin}/bewerbung`;

  return (
    <>
      <PageHeader title="Bewerbungen" description="Von der Bewerbung über Hospitation und Kennenlernen bis zur Zusage. Interne Notizen sieht nur, wer Bewerbungen bearbeitet.">
        <Link to="/akquise/neu" className="btn-primary"><Plus className="size-4" />Bewerbung eintragen</Link>
        <button className="btn-secondary" onClick={() => void navigator.clipboard?.writeText(publicUrl)} title={publicUrl}>
          <Copy className="size-4" />
          Link zum Formular
        </button>
        <a className="btn-ghost" href="/bewerbung" target="_blank" rel="noreferrer"><ExternalLink className="size-4" />Formular ansehen</a>
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="inline-flex max-w-full overflow-x-auto rounded-lg bg-slate-100 p-1 text-sm">
          {(Object.keys(FILTERS) as Filter[]).map((f) => (
            <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)} className={`rounded-md px-2 py-1 font-medium whitespace-nowrap sm:px-3 ${filter === f ? 'bg-white shadow-sm' : 'text-slate-500'}`}>
              {FILTER_LABEL[f]} <span className="text-slate-500">{counts[f]}</span>
            </button>
          ))}
        </div>
        <div className="ml-auto"><SearchInput value={q} onChange={setQ} placeholder="Kind, Familie, E-Mail …" /></div>
      </div>

      {selectedId && <Detail key={selectedId} id={selectedId} onClose={() => void navigate({ to: '/akquise', search: {} })} />}

      <section className="card p-0">
        {list.isPending ? <Loading /> : rows.length ? (
          <ul className="divide-y divide-slate-100">{rows.map((a) => <Row key={a.id} a={a} active={a.id === selectedId} onOpen={() => void navigate({ to: '/akquise', search: { bewerbung: a.id } })} />)}</ul>
        ) : <Empty>Keine Bewerbungen in dieser Ansicht.</Empty>}
        <ErrorText error={list.error} />
      </section>
    </>
  );
}

function Row({ a, active, onOpen }: { a: ApplicationItem; active: boolean; onOpen: () => void }) {
  return (
    <li>
      <button onClick={onOpen} className={`flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left hover:bg-slate-50 ${active ? 'bg-brand-50/60' : ''}`}>
        <span className="min-w-48 flex-1">
          <span className="block font-medium text-slate-900">{a.childFirstName} {a.childLastName}{a.childBirthDate && <span className="ml-2 text-xs font-normal text-slate-500">{ageLabel(a.childBirthDate, a.desiredStart)} zum Start</span>}</span>
          <span className="text-xs text-slate-500">{a.contactName} · ab {fmtDate(a.desiredStart)}{a.careHours ? ` · ${a.careHours} Std.` : ''}</span>
        </span>
        <span className="flex flex-wrap gap-1">
          {a.siblingInKita && <span className="badge tone-info">Geschwister</span>}
          {a.association && <span className="badge tone-info">Mitglied</span>}
        </span>
        {a.nextAppointment && (
          <span className="inline-flex items-center gap-1 text-xs text-slate-500"><CalendarDays className="size-3.5" />{fmtDate(a.nextAppointment.date).slice(0, 6)} {a.nextAppointment.startTime}{a.nextAppointment.status === 'vorgeschlagen' ? ' ?' : ''}</span>
        )}
        <span className={`badge ${STATUS[a.status].tone}`}>{STATUS[a.status].label}</span>
      </button>
    </li>
  );
}

function Detail({ id, onClose }: { id: number; onClose: () => void }) {
  const q = useApplication(id);
  if (!q.data) return <div className="card mb-4">{q.isPending ? <Loading /> : <ErrorText error={q.error} />}</div>;
  const a = q.data;
  return (
    <section className="card mb-4 border-brand-200 sm:p-7">
      <CardHeader
        title={<span className="flex flex-wrap items-center gap-2">{a.childFirstName} {a.childLastName}<span className={`badge ${STATUS[a.status].tone}`}>{STATUS[a.status].label}</span></span>}
        description={`eingegangen ${fmtDate(a.createdAt.slice(0, 10))}${a.childBirthDate ? ` · geb. ${fmtDate(a.childBirthDate)} (${ageLabel(a.childBirthDate, a.desiredStart)} zum Start)` : ''}`}
      >
        <button className="btn-ghost size-8 px-0" onClick={onClose} aria-label="Schließen"><X className="size-4" /></button>
      </CardHeader>
      <div className="mt-2 grid gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-10">
          <Facts a={a} />
          <StatusActions a={a} />
          <Appointments a={a} />
          {a.subjectId && <div><h3 className="section-title mb-1">Interne Notizen</h3><p className="mb-3 text-xs text-slate-500">Sieht nur, wer Bewerbungen bearbeitet – nicht die Familie.</p><Comments subjectId={a.subjectId} /></div>}
        </div>
        <div className="space-y-10">
          <Family a={a} />
          <History a={a} />
          <DeleteButton a={a} onDone={onClose} />
        </div>
      </div>
    </section>
  );
}

function Facts({ a }: { a: ApplicationDetail }) {
  const { update } = useAdmissionActions();
  const rows: [string, React.ReactNode][] = [
    ['Eingang', a.sourceLabel],
    ['Beginn', fmtDate(a.desiredStart)],
    ['Betreuung', a.careHours ? `${a.careHours} Std./Woche` : '–'],
    ['Wunschgruppe', a.groupWish ? <GroupBadge group={a.groupWish} /> : 'egal'],
    ['Geschwister in der Kita', a.siblingInKita ? 'ja' : 'nein'],
    ['Mitglied im Verein', a.association ? 'ja' : 'nein'],
  ];
  return (
    <div>
      <h3 className="section-title mb-3">Eckdaten</h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5 text-sm">
        {rows.map(([l, v]) => (
          <div key={l} className="contents"><dt className="text-slate-500">{l}</dt><dd className="text-slate-800">{v}</dd></div>
        ))}
      </dl>
      <div className="mt-5 flex flex-wrap items-end gap-4 rounded-xl bg-slate-50 px-4 py-3">
        <label className="block">
          <span className="label">Beginn ändern</span>
          <input type="date" className="input w-auto" defaultValue={a.desiredStart} onBlur={(e) => e.target.value && e.target.value !== a.desiredStart && update.mutate({ id: a.id, desiredStart: e.target.value })} />
        </label>
        <label className="block">
          <span className="label">Wunschgruppe</span>
          <GroupSelect value={a.groupWishId} onChange={(g) => update.mutate({ id: a.id, groupWishId: g })} emptyLabel="egal" className="input w-auto" />
        </label>
      </div>
      {[['Warum zu uns?', a.motivation], ['Mitarbeit', a.involvement], ['Fragen', a.questions]].map(([l, t]) =>
        t ? (
          <div key={l} className="mt-6">
            <h3 className="section-title mb-1.5">{l}</h3>
            <p className="max-w-prose text-sm leading-relaxed whitespace-pre-line text-slate-700">{t}</p>
          </div>
        ) : null,
      )}
      <ErrorText error={update.error} />
    </div>
  );
}

function Family({ a }: { a: ApplicationDetail }) {
  const people = [
    { name: a.contactName, email: a.contactEmail, phone: a.contactPhone },
    ...(a.secondName ? [{ name: a.secondName, email: a.secondEmail, phone: a.secondPhone }] : []),
  ];
  return (
    <div>
      <h3 className="section-title mb-3">Familie</h3>
      <ul className="space-y-4 text-sm">
        {people.map((p) => (
          <li key={p.name}>
            <span className="font-medium text-slate-800">{p.name}</span>
            <span className="mt-1 flex flex-col gap-1 text-xs">
              {p.email && <a className="inline-flex items-center gap-1 text-brand-700" href={`mailto:${p.email}`}><Mail className="size-3" />{p.email}</a>}
              {p.phone && <a className="inline-flex items-center gap-1 text-brand-700" href={`tel:${p.phone.replace(/\s/g, '')}`}><Phone className="size-3" />{p.phone}</a>}
            </span>
          </li>
        ))}
      </ul>
      {(a.street || a.city) && <p className="mt-4 text-xs text-slate-500">{[a.street, [a.postalCode, a.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')}</p>}
    </div>
  );
}

function StatusActions({ a }: { a: ApplicationDetail }) {
  const { setStatus, convert } = useAdmissionActions();
  const [to, setTo] = useState<ApplicationStatus>(a.status);
  const [note, setNote] = useState('');
  const [mail, setMail] = useState(true);
  const [group, setGroup] = useState<number | null>(a.groupWishId);
  if (a.childId)
    return (
      <div className="flex items-center gap-2 notice-success p-3 text-sm">
        <UserCheck className="size-4" />
        Als Kind übernommen –
        <Link to="/kinder/$id" params={{ id: String(a.childId) }} className="font-medium underline">zum Kind</Link>
      </div>
    );
  const mails = MAIL_STATUS.includes(to);
  return (
    <div className="space-y-3 rounded-xl bg-slate-50 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-sm text-slate-600" htmlFor="ad-st">Status</label>
        <select id="ad-st" className="input w-auto" value={to} onChange={(e) => setTo(e.target.value as ApplicationStatus)}>
          {(Object.keys(STATUS) as ApplicationStatus[]).map((s) => <option key={s} value={s}>{STATUS[s].label}</option>)}
        </select>
        {mails && to !== a.status && (
          <label className="flex items-center gap-1.5 text-sm text-slate-700"><input type="checkbox" className="accent-brand-600" checked={mail} onChange={(e) => setMail(e.target.checked)} />Familie per E-Mail informieren</label>
        )}
      </div>
      {to !== a.status && (
        <>
          <textarea className="input h-auto min-h-16 py-2" placeholder={mails && mail ? 'Persönlicher Zusatz für die E-Mail (optional)' : 'Notiz zum Statuswechsel (optional)'} value={note} onChange={(e) => setNote(e.target.value)} aria-label="Notiz" />
          <button className="btn-primary" disabled={setStatus.isPending} onClick={() => setStatus.mutate({ id: a.id, status: to, note: note || null, mail: mails && mail }, { onSuccess: () => setNote('') })}>
            Status setzen{mails && mail ? ' und E-Mail senden' : ''}
          </button>
        </>
      )}
      {a.status === 'zugesagt' && (
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3">
          <span className="text-sm text-slate-700">Als Kind übernehmen in</span>
          <GroupSelect value={group} onChange={setGroup} emptyLabel="– ohne Gruppe –" className="input w-auto" />
          <button
            className="btn-primary"
            disabled={convert.isPending}
            onClick={() => confirm(`${a.childFirstName} mit ${a.secondName ? 'beiden Erziehungsberechtigten' : a.contactName} anlegen? Vorhandene Personen werden verknüpft.`) && convert.mutate({ id: a.id, groupId: group })}
          >
            <UserCheck className="size-4" />
            Übernehmen
          </button>
        </div>
      )}
      <ErrorText error={setStatus.error ?? convert.error} />
    </div>
  );
}

const KIND_LABEL = { hospitation: 'Hospitation', kennenlernen: 'Kennenlernen', gespraech: 'Gespräch' } as const;
const AP_STATUS: Record<string, string> = { vorgeschlagen: 'vorgeschlagen', bestaetigt: 'bestätigt', abgelehnt: 'passt nicht', abgesagt: 'abgesagt', stattgefunden: 'stattgefunden' };

function Appointments({ a }: { a: ApplicationDetail }) {
  const { propose, appointment } = useAdmissionActions();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ kind: 'hospitation' as keyof typeof KIND_LABEL, date: '', startTime: '09:00', endTime: '11:00', groupId: a.groupWishId, location: '', note: '' });
  const closed = ['zugesagt', 'abgesagt', 'zurueckgezogen'].includes(a.status);
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="section-title">Termine</h3>
        {!closed && !open && <button className="btn-ghost h-8" onClick={() => setOpen(true)}><CalendarPlus className="size-4" />Termin vorschlagen</button>}
      </div>
      {open && (
        <form
          className="mb-3 space-y-2 rounded-xl bg-slate-50 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            propose.mutate({ id: a.id, kind: v.kind, date: v.date, startTime: v.startTime, endTime: v.endTime || null, groupId: v.groupId, location: v.location || null, note: v.note || null }, { onSuccess: () => setOpen(false) });
          }}
        >
          <div className="flex flex-wrap gap-2">
            <select className="input w-auto" value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value as typeof v.kind })} aria-label="Art">
              {Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
            <input type="date" className="input w-auto" required min={todayIso()} value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} aria-label="Datum" />
            <input type="time" className="input w-auto" required value={v.startTime} onChange={(e) => setV({ ...v, startTime: e.target.value })} aria-label="Beginn" />
            <input type="time" className="input w-auto" value={v.endTime} onChange={(e) => setV({ ...v, endTime: e.target.value })} aria-label="Ende" />
            {v.kind === 'hospitation' && <GroupSelect value={v.groupId} onChange={(g) => setV({ ...v, groupId: g })} emptyLabel="Gruppe …" className="input w-auto" />}
          </div>
          <input className="input" placeholder="Ort (optional)" value={v.location} onChange={(e) => setV({ ...v, location: e.target.value })} aria-label="Ort" />
          <textarea className="input h-auto min-h-14 py-2" placeholder="Hinweis für die Familie, z. B. Hausschuhe mitbringen" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} aria-label="Hinweis" />
          <div className="flex gap-2">
            <button className="btn-primary" disabled={propose.isPending}>Vorschlagen und Familie einladen</button>
            <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>Abbrechen</button>
          </div>
          <p className="text-xs text-slate-500">Die Familie bekommt eine E-Mail mit Link zum Bestätigen. Hospitationen sieht das Team der Gruppe im Kalender.</p>
        </form>
      )}
      {a.appointments.length ? (
        <ul className="space-y-2.5 text-sm">
          {a.appointments.map((ap) => (
            <li key={ap.id} className="flex flex-wrap items-center gap-2">
              <CalendarDays className="size-4 text-slate-500" />
              <span className={ap.status === 'abgesagt' ? 'text-slate-500 line-through' : 'text-slate-800'}>{ap.text}</span>
              <span className={`badge ${ap.status === 'bestaetigt' ? 'tone-success' : ap.status === 'abgelehnt' ? 'tone-danger' : 'tone-neutral'}`}>{AP_STATUS[ap.status]}</span>
              {ap.familyNote && <span className="text-xs text-slate-500">„{ap.familyNote}“</span>}
              {['vorgeschlagen', 'bestaetigt'].includes(ap.status) && (
                <span className="ml-auto flex gap-1">
                  {ap.date <= todayIso() && <button className="btn-ghost h-7 text-xs" onClick={() => appointment.mutate({ id: ap.id, status: 'stattgefunden' })}><Check className="size-3.5" />stattgefunden</button>}
                  <button className="btn-ghost h-7 text-xs hover:text-danger" onClick={() => confirm('Termin absagen? Die Familie wird informiert.') && appointment.mutate({ id: ap.id, status: 'abgesagt' })}>absagen</button>
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : !open && <p className="text-sm text-slate-500">Noch keine Termine.</p>}
      <ErrorText error={propose.error ?? appointment.error} />
    </div>
  );
}

function History({ a }: { a: ApplicationDetail }) {
  return (
    <div>
      <h3 className="section-title mb-3">Verlauf</h3>
      <ol className="space-y-3 border-l-2 border-slate-100 pl-4 text-xs">
        {a.events.map((e) => (
          <li key={e.id}>
            <span className="text-slate-500">{new Date(e.at).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })} · {e.byName ?? (e.kind === 'familie' ? 'Familie' : 'Formular')}</span>
            <span className="block text-slate-700">
              {[
                e.kind === 'mail' ? 'E-Mail' : null,
                e.toStatus ? `${e.fromStatus ? `${STATUS[e.fromStatus as ApplicationStatus]?.label ?? e.fromStatus} → ` : ''}${STATUS[e.toStatus as ApplicationStatus]?.label ?? e.toStatus}` : null,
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

function DeleteButton({ a, onDone }: { a: ApplicationDetail; onDone: () => void }) {
  const { remove } = useAdmissionActions();
  return (
    <div className="border-t border-slate-100 pt-3 text-right">
      <button className="btn-ghost text-xs text-slate-500 hover:text-danger" onClick={() => confirm(`Bewerbung von ${a.contactName} endgültig löschen (z. B. auf Wunsch der Familie)?`) && remove.mutate(a.id, { onSuccess: onDone })}>
        <Trash2 className="size-3.5" />
        Endgültig löschen
      </button>
      <ErrorText error={remove.error} />
    </div>
  );
}

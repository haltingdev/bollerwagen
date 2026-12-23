import { Link } from '@tanstack/react-router';
import { CalendarRange, Check, Mail, MessageSquarePlus, Pencil, Phone, X } from 'lucide-react';
import { useState } from 'react';
import type { OwnChild } from '../../api';
import { CardHeader, Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { ageLabel, fmtDate } from '../../lib/dates';
import { GROUP_COLOR, GroupBadge } from '../../lib/groups';
import { KIND } from '../calendar';
import { ContactPersons } from './ContactPersons';
import { TargetDocumentsCard } from '../../components/TargetDocuments';
import { useOwnActions, useOwnChildren, useOwnSharing } from './queries';

export function MyChildrenPage() {
  return (
    <RequirePermission perm="children.own">
      <MyChildren />
    </RequirePermission>
  );
}

function MyChildren() {
  const kids = useOwnChildren();
  return (
    <>
      <PageHeader title="Meine Kinder" description="Alles zu deinen Kindern an einem Ort: Gruppe, Team, Kontaktpersonen, Einverständniserklärungen und die nächsten Termine." />
      {kids.isPending ? <Loading /> : kids.data?.length ? (
        <div className="space-y-8">
          {kids.data.some((k) => k.guardians.length > 1) && <Sharing />}
          {kids.data.map((k) => <ChildOverview key={k.id} k={k} />)}
        </div>
      ) : (
        <div className="card"><Empty>Dir sind noch keine Kinder zugeordnet. Bitte wende dich an die Kita.</Empty></div>
      )}
      <ErrorText error={kids.error} />
    </>
  );
}

/**
 * Sharing with the other guardians: off by default and mutual, you see the others' details only if both share.
 * A block set by the kita prevents turning it on.
 */
function Sharing() {
  const state = useOwnSharing();
  const { sharing } = useOwnActions();
  if (!state.data) return null;
  const { shares, blocked } = state.data;
  return (
    <section className="card">
      <label className={`flex items-start gap-3 ${blocked ? '' : 'cursor-pointer'}`}>
        <input
          type="checkbox"
          role="switch"
          className="mt-1 size-4 accent-brand-600"
          checked={shares}
          disabled={blocked || sharing.isPending}
          onChange={(e) => sharing.mutate(e.target.checked)}
        />
        <span className="flex-1">
          <span className="font-medium text-slate-800">Meine Angaben mit den anderen Erziehungsberechtigten teilen</span>
          <span className="mt-1 block text-sm text-slate-600">
            Telefon und E-Mail, deine Meldungen (z. B. Abholzeit und wer abholt), von dir eingetragene Kontaktpersonen, Änderungswünsche und Dokumente.
            Das gilt nur gegenseitig: Du siehst diese Angaben der anderen, wenn sie ebenfalls teilen. Das Team der Kita sieht immer alles.
          </span>
          {blocked && <span className="mt-2 block text-sm text-warning">Die Kita hat das Teilen für dich gesperrt. Fragen dazu beantwortet die Leitung.</span>}
        </span>
      </label>
      <ErrorText error={state.error ?? sharing.error} />
    </section>
  );
}

function ChildOverview({ k }: { k: OwnChild }) {
  const color = k.group ? GROUP_COLOR[k.group.color] : GROUP_COLOR.slate;
  return (
    <section className="card overflow-hidden p-0">
      <div className={`flex flex-wrap items-center gap-4 px-6 py-5 ${color.soft}`}>
        <span className={`inline-flex size-12 items-center justify-center rounded-full text-lg font-semibold ${color.badge}`}>{k.firstName[0]}</span>
        <div className="flex-1">
          <h2 className="text-xl font-semibold">{k.firstName} {k.lastName}</h2>
          <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
            <GroupBadge group={k.group} />
            {k.birthDate && <span>{ageLabel(k.birthDate)}</span>}
          </div>
        </div>
      </div>
      <div className="grid gap-x-12 gap-y-10 px-6 py-7 lg:grid-cols-2">
        <div className="space-y-10">
          <Facts k={k} />
          <CareInfo k={k} />
          <Guardians k={k} />
          <ContactPersons childId={k.id} firstName={k.firstName} contacts={k.contacts} />
        </div>
        <div className="space-y-10">
          <Upcoming k={k} />
          <Consents k={k} />
          <ChangeRequests k={k} />
        </div>
      </div>
      <div className="border-t border-slate-100 px-6 py-6 [&>.card]:border-0 [&>.card]:p-0 [&>.card]:shadow-none">
        <TargetDocumentsCard
          target={{ childId: k.id }}
          canUpload
          description={`Was die Kita zu ${k.firstName} für euch freigegeben hat, und was ihr selbst hochladet (z. B. Impfnachweis). Verschlüsselt gespeichert.`}
        />
      </div>
    </section>
  );
}

function Facts({ k }: { k: OwnChild }) {
  const rows: [string, string | null][] = [
    ['Geburtsdatum', k.birthDate ? fmtDate(k.birthDate) : null],
    ['In Betreuung seit', k.startDate ? fmtDate(k.startDate) : null],
    ['Betreuung bis', k.endDate ? fmtDate(k.endDate) : null],
    ['Betreuungsumfang', k.careHours ? `${String(k.careHours).replace('.', ',')} Std./Woche` : null],
    ['Bezugspersonen', k.team.length ? k.team.map((t) => t.name).join(', ') : null],
  ];
  return (
    <div>
      <h3 className="section-title mb-3">Stammdaten</h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5 text-sm">
        {rows.filter(([, v]) => v).map(([l, v]) => (
          <div key={l} className="contents">
            <dt className="text-slate-500">{l}</dt>
            <dd className="text-slate-800">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs text-slate-500">Stimmt etwas nicht? Schick unten einen Änderungswunsch an die Leitung.</p>
    </div>
  );
}

/**
 * Allergies and notes (health data, Art. 9 GDPR): only with explicit consent (Art. 9(2)(a)).
 * It can be withdrawn at any time (Art. 7(3)), which deletes the information at once. The team sees it with the child.
 */
function CareInfo({ k }: { k: OwnChild }) {
  const { careInfo, healthConsent } = useOwnActions();
  const [editing, setEditing] = useState(false);
  const [allergies, setAllergies] = useState(k.allergies ?? '');
  const [careNotes, setCareNotes] = useState(k.careNotes ?? '');
  const consent = k.consents.find((c) => c.kind === 'gesundheit');
  const granted = consent?.granted === true;
  const start = () => {
    setAllergies(k.allergies ?? '');
    setCareNotes(k.careNotes ?? '');
    careInfo.reset();
    setEditing(true);
  };
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="section-title">Allergien & Hinweise</h3>
        {!editing && granted && (
          <button className="btn-ghost h-8" onClick={start}>
            <Pencil className="size-4" />
            Bearbeiten
          </button>
        )}
      </div>

      {/* No consent yet → consent dialog with the legal notice */}
      {consent && consent.granted === null && (
        <div className="rounded-xl border border-brand-200 bg-brand-50 p-4">
          <p className="text-sm font-medium text-slate-800">Einwilligung in Gesundheitsangaben</p>
          <p className="mt-1 text-xs text-slate-600">
            Damit das Team im Notfall richtig handeln kann, speichert die Kita Allergien und wichtige Hinweise zu {k.firstName}.
            Das sind <strong>besondere Kategorien personenbezogener Daten</strong> (Art. 9 Abs. 1 DSGVO). Rechtsgrundlage ist deine
            ausdrückliche Einwilligung (Art. 9 Abs. 2 lit. a DSGVO).
          </p>
          <p className="mt-2 text-xs text-slate-600">
            Du kannst die Einwilligung jederzeit mit Wirkung für die Zukunft widerrufen (Art. 7 Abs. 3 DSGVO) – die Angaben werden dann
            sofort gelöscht. Die Kita und das Team werden über Änderungen informiert.
          </p>
          <div className="mt-3 flex gap-2">
            <button
              className="btn-primary h-8 text-xs"
              disabled={healthConsent.isPending}
              onClick={() => healthConsent.mutate({ childId: k.id, granted: true })}
            >
              Einwilligen – Allergien & Hinweise pflegen
            </button>
            <button
              className="btn-secondary h-8 text-xs"
              disabled={healthConsent.isPending}
              onClick={() => healthConsent.mutate({ childId: k.id, granted: false })}
            >
              Nicht einwilligen
            </button>
          </div>
          <ErrorText error={healthConsent.error} />
        </div>
      )}

      {/* Consent refused */}
      {consent && consent.granted === false && !editing && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
          <p className="text-sm text-slate-600">
            Du hast nicht in die Speicherung von Gesundheitsangaben eingewilligt. Allergien und Hinweise zu {k.firstName} können
            deshalb nicht in der App hinterlegt werden.
          </p>
          <button
            className="btn-secondary mt-2 h-8 text-xs"
            disabled={healthConsent.isPending}
            onClick={() => healthConsent.mutate({ childId: k.id, granted: true })}
          >
            Jetzt einwilligen
          </button>
        </div>
      )}

      {/* Consent given → edit or withdraw */}
      {granted && editing ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            careInfo.mutate({ childId: k.id, allergies: allergies.trim() || null, careNotes: careNotes.trim() || null }, { onSuccess: () => setEditing(false) });
          }}
        >
          <label className="block">
            <span className="label">Allergien und Unverträglichkeiten</span>
            <textarea className="input min-h-16" maxLength={1000} value={allergies} onChange={(e) => setAllergies(e.target.value)} placeholder="z. B. Erdnüsse (Notfallset im Rucksack), Laktose" />
          </label>
          <label className="block">
            <span className="label">Weitere Hinweise</span>
            <textarea className="input min-h-20" maxLength={2000} value={careNotes} onChange={(e) => setCareNotes(e.target.value)} placeholder="z. B. Medikamente, Ernährung, Mittagsschlaf, Ängste" />
          </label>
          <ErrorText error={careInfo.error} />
          <div className="flex gap-2">
            <button className="btn-primary" disabled={careInfo.isPending}>Speichern</button>
            <button type="button" className="btn-secondary" onClick={() => setEditing(false)}>Abbrechen</button>
          </div>
        </form>
      ) : granted && !editing ? (
        <>
          {k.allergies || k.careNotes ? (
            <dl className="space-y-3 text-sm">
              {k.allergies && (
                <div>
                  <dt className="text-slate-500">Allergien und Unverträglichkeiten</dt>
                  <dd className="whitespace-pre-line text-slate-800">{k.allergies}</dd>
                </div>
              )}
              {k.careNotes && (
                <div>
                  <dt className="text-slate-500">Weitere Hinweise</dt>
                  <dd className="whitespace-pre-line text-slate-800">{k.careNotes}</dd>
                </div>
              )}
            </dl>
          ) : (
            <p className="text-sm text-slate-500">Keine Allergien oder Hinweise eingetragen.</p>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <p className="flex-1 text-xs text-slate-500">Das Team sieht diese Angaben und wird bei Änderungen benachrichtigt.</p>
            <button
              className="btn-ghost h-7 text-xs text-slate-500 hover:text-danger"
              disabled={healthConsent.isPending}
              onClick={() =>
                confirm(
                  `Einwilligung für ${k.firstName} widerrufen?\n\nDie gespeicherten Allergien und Hinweise werden sofort gelöscht (Art. 17 DSGVO). Das Team wird informiert.`,
                ) && healthConsent.mutate({ childId: k.id, granted: false })
              }
            >
              Einwilligung widerrufen
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

function Guardians({ k }: { k: OwnChild }) {
  return (
    <div>
      <h3 className="section-title mb-3">Erziehungsberechtigte</h3>
      <ul className="space-y-3 text-sm">
        {k.guardians.map((g) => (
          <li key={g.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
            <span className="font-medium text-slate-800">{g.name}{g.me && <span className="ml-1 text-xs font-normal text-slate-500">(du)</span>}</span>
            {g.relation && <span className="text-slate-500">{g.relation}</span>}
            {g.phone && <a href={`tel:${g.phone.replace(/\s/g, '')}`} className="inline-flex items-center gap-1 text-brand-700"><Phone className="size-3" />{g.phone}</a>}
            {g.email && !g.me && <a href={`mailto:${g.email}`} className="inline-flex items-center gap-1 text-brand-700"><Mail className="size-3" />{g.email}</a>}
          </li>
        ))}
      </ul>
      {k.guardians.some((g) => !g.me && !g.phone && !g.email) && (
        <p className="mt-3 text-xs text-slate-500">Kontaktdaten der anderen erscheinen, wenn ihr beide eure Angaben teilt (Schalter oben).</p>
      )}
      <p className="mt-3 text-xs text-slate-500">
        Deine eigenen Kontaktdaten änderst du unter <Link to="/konto" className="text-brand-700 underline">Mein Konto</Link>.
      </p>
    </div>
  );
}

function Upcoming({ k }: { k: OwnChild }) {
  return (
    <div>
      <h3 className="section-title mb-3">Nächste Termine</h3>
      {k.upcoming.length ? (
        <ul className="space-y-2.5">
          {k.upcoming.map((i) => {
            const K = KIND[i.kind];
            return (
              <li key={i.id} className="flex items-center gap-2 text-sm">
                <span className={`size-2 shrink-0 rounded-full ${K.dot}`} />
                <span className="w-24 shrink-0 text-xs text-slate-500">{fmtDate(i.startDate)}{i.endDate !== i.startDate ? ` – ${fmtDate(i.endDate).slice(0, 6)}` : ''}</span>
                <span className="text-slate-800">{i.title}</span>
                {i.startTime && <span className="text-xs text-slate-500">{i.startTime}</span>}
              </li>
            );
          })}
        </ul>
      ) : <p className="text-sm text-slate-500">Keine Termine in den nächsten Wochen.</p>}
      <Link to="/kalender" className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-brand-700"><CalendarRange className="size-3.5" />Zum Kalender</Link>
    </div>
  );
}

/**
 * Consents: answer open kinds and save them together; after that they are fixed.
 * Withdrawing (yes → no) takes effect at once; giving it later (no → yes) goes to the lead as a request.
 */
function Consents({ k }: { k: OwnChild }) {
  const { saveConsents, revokeConsent, requestConsent } = useOwnActions();
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  // `gesundheit` is handled separately in CareInfo (Art. 9 GDPR)
  const listed = k.consents.filter((c) => c.kind !== 'gesundheit');
  const open = listed.filter((c) => c.granted === null);
  const pending = (kind: string) => k.changeRequests.some((r) => r.consentKind === kind && r.status === 'offen');
  const chosen = Object.keys(draft).length;
  return (
    <div>
      <h3 className="section-title mb-3">Einverständniserklärungen</h3>
      <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
        {listed.map((c) => (
          <li key={c.kind} className="flex flex-wrap items-center gap-3 px-4 py-3.5">
            <span className="min-w-40 flex-1">
              <span className="block text-sm font-medium text-slate-800">{c.label}</span>
              <span className="mt-0.5 block text-xs text-slate-500">{c.archived ? 'Fragt die Kita nicht mehr ab – Widerruf bleibt möglich.' : c.hint}</span>
              {c.changedAt && <span className="mt-1 block text-[11px] text-slate-500">{c.granted ? 'erteilt' : 'nicht erteilt'} am {fmtDate(c.changedAt.slice(0, 10))}{c.changedBy ? ` von ${c.changedBy}` : ''}</span>}
            </span>
            {c.granted === null ? (
              <span className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs font-semibold" role="group" aria-label={c.label}>
                {([true, false] as const).map((v) => (
                  <button
                    key={String(v)}
                    type="button"
                    aria-pressed={draft[c.kind] === v}
                    onClick={() => setDraft({ ...draft, [c.kind]: v })}
                    className={`rounded-md px-3 py-1 transition ${draft[c.kind] === v ? (v ? 'bg-emerald-500 text-white' : 'bg-slate-600 text-white') : 'text-slate-500 hover:text-slate-800'}`}
                  >
                    {v ? 'Ja' : 'Nein'}
                  </button>
                ))}
              </span>
            ) : (
              <span className="flex items-center gap-2">
                <span className={`badge ${c.granted ? 'tone-success' : 'tone-neutral'}`}>
                  {c.granted ? <Check className="size-3" /> : <X className="size-3" />}
                  {c.granted ? 'Ja' : 'Nein'}
                </span>
                {c.granted ? (
                  <button
                    className="btn-ghost h-7 text-xs text-slate-500 hover:text-danger"
                    disabled={revokeConsent.isPending}
                    onClick={() => confirm(`„${c.label}“ für ${k.firstName} widerrufen? Das gilt sofort; die Kita wird informiert. Erneut erteilen geht danach nur per Anfrage.`) && revokeConsent.mutate({ childId: k.id, kind: c.kind })}
                  >
                    Widerrufen
                  </button>
                ) : c.archived ? null : pending(c.kind) ? (
                  <span className="text-xs text-warning">Erteilen angefragt</span>
                ) : (
                  <button className="btn-ghost h-7 text-xs" disabled={requestConsent.isPending} onClick={() => confirm(`„${c.label}“ für ${k.firstName} nachträglich erteilen? Die Leitung bestätigt die Änderung.`) && requestConsent.mutate({ childId: k.id, kind: c.kind })}>
                    Erteilen anfragen
                  </button>
                )}
              </span>
            )}
          </li>
        ))}
      </ul>
      {open.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            className="btn-primary"
            disabled={chosen === 0 || saveConsents.isPending}
            onClick={() => {
              const list = Object.entries(draft).map(([kind, v]) => `${listed.find((c) => c.kind === kind)!.label}: ${v ? 'Ja' : 'Nein'}`).join('\n');
              if (confirm(`Für ${k.firstName} verbindlich speichern?\n\n${list}\n\nDanach geht ein Widerruf jederzeit, nachträgliches Erteilen nur per Anfrage.`))
                saveConsents.mutate({ childId: k.id, answers: draft }, { onSuccess: () => setDraft({}) });
            }}
          >
            {chosen ? `${chosen} ${chosen === 1 ? 'Antwort' : 'Antworten'} speichern` : 'Speichern'}
          </button>
          <span className="text-xs text-warning">{open.length - chosen > 0 ? `${open.length - chosen} noch offen – ohne Antwort gilt „Nein“.` : 'Alles ausgewählt.'}</span>
        </div>
      )}
      <ErrorText error={saveConsents.error ?? revokeConsent.error ?? requestConsent.error} />
    </div>
  );
}

const STATUS_STYLE = { offen: 'tone-warning', erledigt: 'tone-success', abgelehnt: 'tone-neutral' } as const;

function ChangeRequests({ k }: { k: OwnChild }) {
  const { request } = useOwnActions();
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState('');
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="section-title">Änderungswünsche</h3>
        {!open && <button className="btn-ghost h-8" onClick={() => setOpen(true)}><MessageSquarePlus className="size-4" />Änderung melden</button>}
      </div>
      {open && (
        <form className="mb-3 space-y-2 rounded-xl bg-slate-50 p-3" onSubmit={(e) => { e.preventDefault(); request.mutate({ childId: k.id, message: msg }, { onSuccess: () => { setMsg(''); setOpen(false); } }); }}>
          <textarea className="input h-auto min-h-20 py-2" autoFocus required placeholder="z. B. neue Adresse, mehr Betreuungsstunden ab März, Schreibweise des Namens …" value={msg} onChange={(e) => setMsg(e.target.value)} aria-label="Änderungswunsch" />
          <div className="flex gap-2">
            <button className="btn-primary" disabled={request.isPending}>An die Leitung senden</button>
            <button type="button" className="btn-ghost size-9 px-0" onClick={() => setOpen(false)} aria-label="Abbrechen"><X className="size-4" /></button>
          </div>
          <ErrorText error={request.error} />
        </form>
      )}
      {k.changeRequests.length ? (
        <ul className="space-y-2 text-sm">
          {k.changeRequests.map((r) => (
            <li key={r.id} className="rounded-lg border border-slate-200 px-3 py-2">
              <div className="flex items-center gap-2">
                <span className={`badge ${STATUS_STYLE[r.status]}`}>{r.status}</span>
                <span className="text-xs text-slate-500">{fmtDate(r.createdAt.slice(0, 10))}{r.requestedByName ? ` · ${r.requestedByName}` : ''}</span>
              </div>
              <p className="mt-1 whitespace-pre-line text-slate-700">{r.message}</p>
              {r.response && <p className="mt-1 text-xs text-slate-500">Antwort{r.handledByName ? ` von ${r.handledByName}` : ''}: {r.response}</p>}
            </li>
          ))}
        </ul>
      ) : !open && <p className="text-sm text-slate-500">Keine.</p>}
    </div>
  );
}


/**
 * Staff reviews for the board (/gespraeche): list, new review, results with answers by name, write and release
 * feedback, template of the questions. ?gespraech=ID opens a review.
 */
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { CalendarClock, Plus, Send, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { api, call, type AudienceRule } from '../../api';
import { AudiencePicker } from '../../components/AudiencePicker';
import { CardHeader, Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { fmtDate } from '../../lib/dates';
import { relTime } from '../../lib/notifications';
import { useQuestions, useReview, useReviewActions, useReviews, type ReviewDetail } from './queries';

export function ReviewsPage() {
  return (
    <RequirePermission perm="reviews.manage">
      <Reviews />
    </RequirePermission>
  );
}

const STATUS_TONE: Record<string, string> = { fragebogen: 'tone-info', auswertung: 'tone-warning', freigegeben: 'tone-success', abgeschlossen: 'tone-muted' };

function Reviews() {
  const list = useReviews();
  const search = useSearch({ strict: false }) as { gespraech?: number | string };
  const navigate = useNavigate();
  const selected = search.gespraech ? Number(search.gespraech) : null;
  const [mode, setMode] = useState<'liste' | 'neu' | 'fragen'>('liste');
  const open = (id: number | null) => void navigate({ to: '/gespraeche', search: id ? { gespraech: id } : {} });

  return (
    <>
      <PageHeader title="Mitarbeitergespräche" description="Feedback an das Team – auf Wunsch mit Fragebögen an Kolleginnen, Kollegen und Familien. Die Antworten sieht nur der Vorstand.">
        <button className="btn-primary" onClick={() => setMode('neu')}>
          <Plus className="size-4" />
          Neues Gespräch
        </button>
        <button className="btn-ghost" onClick={() => setMode(mode === 'fragen' ? 'liste' : 'fragen')}>
          Fragen bearbeiten
        </button>
      </PageHeader>

      {mode === 'neu' && (
        <NewReview
          onDone={(id) => {
            setMode('liste');
            if (id) open(id);
          }}
        />
      )}
      {mode === 'fragen' && <QuestionsEditor onDone={() => setMode('liste')} />}

      {selected && <Detail key={selected} id={selected} onClose={() => open(null)} />}

      <section className="card p-0">
        {list.isPending ? (
          <Loading />
        ) : list.data?.length ? (
          <ul className="divide-y divide-slate-100">
            {list.data.map((r) => (
              <li key={r.id}>
                <button onClick={() => open(r.id)} className={`flex w-full flex-wrap items-center gap-3 px-5 py-4 text-left hover:bg-slate-50 ${r.id === selected ? 'bg-brand-50/60' : ''}`}>
                  <span className="min-w-48 flex-1">
                    <span className="block font-medium text-slate-900">{r.employeeName}</span>
                    <span className="text-xs text-slate-500">
                      {r.title}
                      {r.meetingDate ? ` · Gespräch ${fmtDate(r.meetingDate)}${r.meetingTime ? ` ${r.meetingTime}` : ''}` : ''}
                    </span>
                  </span>
                  {r.with360 && <span className="text-xs text-slate-500 tabular-nums">{r.submitted}/{r.requests} Fragebögen</span>}
                  {r.withSelf && <span className="text-xs text-slate-500">{r.selfSubmitted ? 'Selbsteinschätzung da' : 'Selbsteinschätzung offen'}</span>}
                  <span className={`badge ${STATUS_TONE[r.status]}`}>{r.statusLabel}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>Noch keine Gespräche.</Empty>
        )}
      </section>
    </>
  );
}

/** Team members (staff, lead) and all active people to choose from */
function usePeople() {
  return useQuery({ queryKey: ['users', 'list'], queryFn: () => call(api.users.$get()) });
}

function PersonPicker({ value, onChange, exclude }: { value: number[]; onChange: (v: number[]) => void; exclude?: number }) {
  const people = usePeople();
  const all = (people.data ?? []).filter((u) => u.active && u.id !== exclude);
  return (
    <div>
      <label className="label" htmlFor="rv-person">Einzelne Personen</label>
      <div className="flex flex-wrap items-center gap-2">
        {value.map((id) => (
          <span key={id} className="badge tone-neutral">
            {all.find((u) => u.id === id)?.name ?? id}
            <button type="button" onClick={() => onChange(value.filter((x) => x !== id))} aria-label="entfernen">
              <X className="size-3" />
            </button>
          </span>
        ))}
        <select id="rv-person" className="input h-8 w-auto py-0" value="" onChange={(e) => e.target.value && onChange([...value, Number(e.target.value)])}>
          <option value="">Person hinzufügen …</option>
          {all.filter((u) => !value.includes(u.id)).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
      </div>
    </div>
  );
}

function NewReview({ onDone }: { onDone: (id?: number) => void }) {
  const people = usePeople();
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => call(api.settings.$get()) });
  const { create } = useReviewActions();
  const staff = (people.data ?? []).filter((u) => u.active && u.roles.some((r) => ['mitarbeiter', 'leitung'].includes(r)));
  const allow360 = settings.data?.reviews360 ?? true;
  const [v, setV] = useState({ employeeId: '', title: `Mitarbeitergespräch ${new Date().getFullYear()}`, with360: true, withSelf: true, dueDate: '', meetingDate: '', meetingTime: '', location: '' });
  const [rules, setRules] = useState<AudienceRule[]>([]);
  const [ids, setIds] = useState<number[]>([]);
  const with360 = allow360 && v.with360;
  return (
    <form
      className="card mb-6 space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate(
          {
            employeeId: Number(v.employeeId),
            title: v.title,
            with360,
            withSelf: v.withSelf,
            respondentRules: with360 ? rules : [],
            respondentIds: with360 ? ids : [],
            dueDate: with360 || v.withSelf ? v.dueDate || null : null,
            meetingDate: v.meetingDate || null,
            meetingTime: v.meetingTime || null,
            location: v.location || null,
          },
          { onSuccess: (r) => onDone(r.id) },
        );
      }}
    >
      <CardHeader title="Neues Gespräch" />
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="rv-emp">Mit wem?</label>
          <select id="rv-emp" className="input" required value={v.employeeId} onChange={(e) => setV({ ...v, employeeId: e.target.value })}>
            <option value="">Bitte wählen</option>
            {staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="rv-title">Titel</label>
          <input id="rv-title" className="input" required value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="rv-md">Gesprächstermin (optional)</label>
          <div className="flex gap-2">
            <input id="rv-md" type="date" className="input" value={v.meetingDate} onChange={(e) => setV({ ...v, meetingDate: e.target.value })} />
            <input type="time" className="input w-28" value={v.meetingTime} onChange={(e) => setV({ ...v, meetingTime: e.target.value })} aria-label="Uhrzeit" />
          </div>
        </div>
        <div>
          <label className="label" htmlFor="rv-loc">Ort</label>
          <input id="rv-loc" className="input" value={v.location} onChange={(e) => setV({ ...v, location: e.target.value })} />
        </div>
      </div>

      <fieldset className="space-y-3 rounded-xl bg-slate-50 p-4">
        <label className="flex items-center gap-2 text-sm font-medium text-slate-900">
          <input type="checkbox" className="accent-brand-600" checked={v.withSelf} onChange={(e) => setV({ ...v, withSelf: e.target.checked })} />
          Selbsteinschätzung der Person
        </label>
        <p className="text-xs text-slate-500">Dieselben Themen in Ich-Form. Die Antworten sieht nur der Vorstand – getrennt von denen der anderen.</p>
      </fieldset>

      {allow360 ? (
        <fieldset className="space-y-4 rounded-xl bg-slate-50 p-4">
          <label className="flex items-center gap-2 text-sm font-medium text-slate-900">
            <input type="checkbox" className="accent-brand-600" checked={v.with360} onChange={(e) => setV({ ...v, with360: e.target.checked })} />
            Fragebögen verschicken (360-Grad-Feedback)
          </label>
          {v.with360 && (
            <>
              <AudiencePicker value={rules} onChange={setRules} legend="Fragebogen an" emptyLabel="niemand – oder einzelne Personen wählen" />
              <PersonPicker value={ids} onChange={setIds} exclude={Number(v.employeeId) || undefined} />
              <p className="text-xs text-slate-500">Antworten sind namentlich und nur für den Vorstand sichtbar.</p>
            </>
          )}
        </fieldset>
      ) : (
        <p className="text-sm text-slate-500">Fragebögen an andere sind ausgeschaltet (Einstellungen → Mitarbeitergespräche) – das Feedback schreibt der Vorstand direkt.</p>
      )}

      {(with360 || v.withSelf) && (
        <div>
          <label className="label" htmlFor="rv-due">Antworten bis</label>
          <input id="rv-due" type="date" className="input w-auto" value={v.dueDate} onChange={(e) => setV({ ...v, dueDate: e.target.value })} />
        </div>
      )}

      <div className="flex gap-2">
        <button className="btn-primary" disabled={create.isPending}>Gespräch anlegen{with360 || v.withSelf ? ' und Fragebögen senden' : ''}</button>
        <button type="button" className="btn-ghost" onClick={() => onDone()}>Abbrechen</button>
      </div>
      <ErrorText error={create.error} />
    </form>
  );
}

function Detail({ id, onClose }: { id: number; onClose: () => void }) {
  const q = useReview(id);
  const a = useReviewActions();
  if (!q.data) return <div className="card mb-6">{q.isPending ? <Loading /> : <ErrorText error={q.error} />}</div>;
  const r = q.data;
  const closed = !!r.closedAt;
  return (
    <section className="card mb-6 border-brand-200 sm:p-7">
      <CardHeader title={`${r.employeeName} · ${r.title}`} description={r.statusLabel}>
        <button className="btn-ghost size-8 px-0" onClick={onClose} aria-label="Schließen">
          <X className="size-4" />
        </button>
      </CardHeader>
      <div className="mt-2 grid gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="min-w-0 space-y-10">
          {(r.with360 || r.withSelf) && <Answers r={r} />}
          <Feedback r={r} />
        </div>
        <div className="min-w-0 space-y-10">
          <Meeting r={r} />
          {(r.with360 || r.withSelf) && <Respondents r={r} />}
          <div className="flex flex-wrap gap-2">
            {!closed && (
              <button className="btn-secondary" disabled={a.close.isPending} onClick={() => confirm('Gespräch abschließen? Danach lässt es sich nicht mehr ändern; die Antworten werden nach der Aufbewahrungsfrist gelöscht.') && a.close.mutate(r.id)}>
                Abschließen
              </button>
            )}
            <button className="link-danger ml-auto" disabled={a.remove.isPending} onClick={() => confirm(`Gespräch „${r.title}“ mit ${r.employeeName} samt Antworten löschen?`) && a.remove.mutate(r.id, { onSuccess: onClose })}>
              <Trash2 className="size-4" />
              Löschen
            </button>
          </div>
          <ErrorText error={a.close.error ?? a.remove.error} />
        </div>
      </div>
    </section>
  );
}

function Answers({ r }: { r: ReviewDetail }) {
  const done = r.respondents.filter((x) => x.submittedAt);
  const self = r.self?.submittedAt ? r.self.answers : null;
  if (r.answersDeletedAt) return <p className="text-sm text-slate-500">Die Antworten wurden nach der Aufbewahrungsfrist gelöscht ({fmtDate(r.answersDeletedAt.slice(0, 10))}).</p>;
  return (
    <div>
      <h3 className="section-title mb-1">Antworten</h3>
      <p className="mb-4 text-xs text-slate-500">
        {r.with360 ? `${done.length} von ${r.respondents.length} Fragebögen ausgefüllt` : ''}
        {r.with360 && r.withSelf ? ' · ' : ''}
        {r.withSelf ? (self ? 'Selbsteinschätzung liegt vor' : 'Selbsteinschätzung fehlt noch') : ''} – nur für den Vorstand sichtbar
      </p>
      {done.length === 0 && !self ? (
        <p className="text-sm text-slate-500">Noch keine Antworten.</p>
      ) : (
        <ol className="space-y-6">
          {r.questions.map((q) => {
            const answers = done.map((x) => ({ name: x.name, value: x.answers[String(q.id)] })).filter((x) => x.value);
            const nums = answers.map((x) => Number(x.value)).filter((n) => !Number.isNaN(n));
            return (
              <li key={q.id}>
                <div className="mb-2 text-sm font-medium text-slate-900">{q.text}</div>
                {q.kind === 'skala' && nums.length > 0 && (
                  <div className="mb-2 text-xs text-slate-500">
                    Durchschnitt der anderen <span className="font-semibold text-slate-900 tabular-nums">{(nums.reduce((s, n) => s + n, 0) / nums.length).toFixed(1).replace('.', ',')}</span> von 5
                  </div>
                )}
                <ul className="space-y-1.5">
                  {self?.[String(q.id)] && (
                    <li className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 rounded-md bg-brand-50 py-1 text-sm">
                      <span className="truncate pl-1 font-medium text-brand-800">Selbst</span>
                      <span className="whitespace-pre-line text-slate-800">{q.kind === 'skala' ? `${self[String(q.id)]} / 5` : self[String(q.id)]}</span>
                    </li>
                  )}
                  {answers.map((x) => (
                    <li key={x.name} className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 text-sm">
                      <span className="truncate text-slate-500">{x.name}</span>
                      <span className="whitespace-pre-line text-slate-800">{q.kind === 'skala' ? `${x.value} / 5` : x.value}</span>
                    </li>
                  ))}
                  {answers.length === 0 && !self?.[String(q.id)] && <li className="text-sm text-slate-500">keine Antwort</li>}
                </ul>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

function Feedback({ r }: { r: ReviewDetail }) {
  const { update, share } = useReviewActions();
  const [text, setText] = useState(r.feedback ?? '');
  const closed = !!r.closedAt;
  const dirty = text !== (r.feedback ?? '');
  return (
    <div>
      <h3 className="section-title mb-1">Feedback an {r.employeeName.split(' ')[0]}</h3>
      <p className="mb-3 text-xs text-slate-500">
        {r.feedbackSharedAt ? `Freigegeben ${relTime(r.feedbackSharedAt)} – ${r.employeeName.split(' ')[0]} sieht dieses Feedback.` : 'Sieht die Person erst nach der Freigabe.'}
      </p>
      <textarea className="input h-auto min-h-48 py-3 leading-relaxed" disabled={closed} value={text} onChange={(e) => setText(e.target.value)} placeholder="Was läuft gut, was nehmt ihr euch gemeinsam vor? Fasse die Rückmeldungen in eigenen Worten zusammen." />
      {!closed && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button className="btn-secondary" disabled={!dirty || update.isPending} onClick={() => update.mutate({ id: r.id, feedback: text })}>
            Speichern
          </button>
          {!r.feedbackSharedAt && (
            <button
              className="btn-primary"
              disabled={!text.trim() || share.isPending}
              onClick={() =>
                confirm('Feedback freigeben? Die Person wird benachrichtigt und sieht den Text. Offene Fragebögen werden geschlossen.') &&
                update.mutate({ id: r.id, feedback: text }, { onSuccess: () => share.mutate(r.id) })
              }
            >
              <Send className="size-4" />
              Speichern und freigeben
            </button>
          )}
        </div>
      )}
      <ErrorText error={update.error ?? share.error} />
    </div>
  );
}

function Meeting({ r }: { r: ReviewDetail }) {
  const { update } = useReviewActions();
  const [v, setV] = useState({ meetingDate: r.meetingDate ?? '', meetingTime: r.meetingTime ?? '', location: r.location ?? '' });
  const dirty = v.meetingDate !== (r.meetingDate ?? '') || v.meetingTime !== (r.meetingTime ?? '') || v.location !== (r.location ?? '');
  return (
    <div>
      <h3 className="section-title mb-3 flex items-center gap-2">
        <CalendarClock className="size-4 text-slate-500" />
        Gespräch
      </h3>
      <div className="space-y-3">
        <div className="flex gap-2">
          <input type="date" className="input" disabled={!!r.closedAt} value={v.meetingDate} onChange={(e) => setV({ ...v, meetingDate: e.target.value })} aria-label="Datum" />
          <input type="time" className="input w-28" disabled={!!r.closedAt} value={v.meetingTime} onChange={(e) => setV({ ...v, meetingTime: e.target.value })} aria-label="Uhrzeit" />
        </div>
        <input className="input" placeholder="Ort" disabled={!!r.closedAt} value={v.location} onChange={(e) => setV({ ...v, location: e.target.value })} aria-label="Ort" />
        {dirty && (
          <button className="btn-secondary" disabled={update.isPending} onClick={() => update.mutate({ id: r.id, meetingDate: v.meetingDate || null, meetingTime: v.meetingTime || null, location: v.location || null })}>
            Termin speichern
          </button>
        )}
        <p className="text-xs text-slate-500">Der Termin steht im Kalender – nur für die Person und den Vorstand sichtbar.</p>
      </div>
      <ErrorText error={update.error} />
    </div>
  );
}

function Respondents({ r }: { r: ReviewDetail }) {
  const a = useReviewActions();
  const [adding, setAdding] = useState(false);
  const [rules, setRules] = useState<AudienceRule[]>([]);
  const [ids, setIds] = useState<number[]>([]);
  const open = r.status === 'fragebogen';
  return (
    <div>
      <h3 className="section-title mb-1">Fragebögen</h3>
      <p className="mb-3 text-xs text-slate-500">{r.dueDate ? `Antworten bis ${fmtDate(r.dueDate)}` : 'ohne Frist'}{open ? '' : ' · geschlossen'}</p>
      <ul className="space-y-1.5 text-sm">
        {r.self && (
          <li className="flex items-center justify-between gap-3">
            <span className="truncate font-medium text-slate-800">Selbsteinschätzung</span>
            <span className={`badge ${r.self.submittedAt ? 'tone-success' : 'tone-neutral'}`}>{r.self.submittedAt ? 'ausgefüllt' : 'offen'}</span>
          </li>
        )}
        {r.respondents.map((x) => (
          <li key={x.id} className="flex items-center justify-between gap-3">
            <span className="truncate text-slate-800">{x.name}</span>
            <span className={`badge ${x.submittedAt ? 'tone-success' : 'tone-neutral'}`}>{x.submittedAt ? 'ausgefüllt' : 'offen'}</span>
          </li>
        ))}
      </ul>
      {open && (
        <div className="mt-4 flex flex-wrap gap-2">
          {r.with360 && <button className="btn-ghost" onClick={() => setAdding((s) => !s)}>Weitere Personen befragen</button>}
          <button className="btn-secondary" disabled={a.closeQuestionnaire.isPending} onClick={() => confirm('Fragebögen schließen? Danach kann niemand mehr antworten.') && a.closeQuestionnaire.mutate(r.id)}>
            Fragebögen schließen
          </button>
        </div>
      )}
      {adding && (
        <div className="mt-4 space-y-3 rounded-xl bg-slate-50 p-4">
          <AudiencePicker value={rules} onChange={setRules} legend="Fragebogen an" emptyLabel="niemand – oder einzelne Personen wählen" />
          <PersonPicker value={ids} onChange={setIds} exclude={r.employeeId} />
          <button className="btn-primary" disabled={a.addRespondents.isPending || (rules.length === 0 && ids.length === 0)} onClick={() => a.addRespondents.mutate({ id: r.id, respondentRules: rules, respondentIds: ids }, { onSuccess: () => setAdding(false) })}>
            Fragebögen senden
          </button>
        </div>
      )}
      <ErrorText error={a.addRespondents.error ?? a.closeQuestionnaire.error} />
    </div>
  );
}

function QuestionsEditor({ onDone }: { onDone: () => void }) {
  const q = useQuestions();
  return q.data ? <QuestionsForm key={q.data.map((x) => x.id).join(',')} initial={q.data} onDone={onDone} /> : <Loading />;
}

function QuestionsForm({ initial, onDone }: { initial: { text: string; selfText: string | null; kind: 'text' | 'skala' }[]; onDone: () => void }) {
  const { saveQuestions } = useReviewActions();
  const [qs, setQs] = useState(initial.map((x) => ({ text: x.text, selfText: x.selfText ?? '', kind: x.kind })));
  const set = (i: number, p: Partial<(typeof qs)[number]>) => setQs(qs.map((x, j) => (j === i ? { ...x, ...p } : x)));
  return (
    <section className="card mb-6">
      <CardHeader title="Fragen für die Fragebögen" description="Gelten für neue Gespräche; laufende behalten ihre Fragen. Schreib {name}, wo der Vorname der Person stehen soll. Die zweite Zeile ist die Frage für die Selbsteinschätzung (leer = wie oben)." />
      <ol className="space-y-5">
        {qs.map((x, i) => (
          <li key={i} className="flex flex-wrap items-start gap-2">
            <span className="mt-2 w-6 text-right text-sm text-slate-500 tabular-nums">{i + 1}.</span>
            <div className="min-w-64 flex-1 space-y-1.5">
              <input className="input" value={x.text} onChange={(e) => set(i, { text: e.target.value })} aria-label={`Frage ${i + 1}`} placeholder="Frage an andere, z. B. Wie erlebst du {name} …?" />
              <input className="input" value={x.selfText} onChange={(e) => set(i, { selfText: e.target.value })} aria-label={`Frage ${i + 1} als Selbsteinschätzung`} placeholder="Selbsteinschätzung, z. B. Wie erlebst du dich …?" />
            </div>
            <select className="input w-auto" value={x.kind} onChange={(e) => set(i, { kind: e.target.value as 'text' | 'skala' })} aria-label={`Art der Frage ${i + 1}`}>
              <option value="text">Freitext</option>
              <option value="skala">Bewertung 1–5</option>
            </select>
            <button className="btn-ghost mt-0.5 size-9 px-0" onClick={() => setQs(qs.filter((_, j) => j !== i))} aria-label={`Frage ${i + 1} entfernen`}>
              <X className="size-4" />
            </button>
          </li>
        ))}
      </ol>
      <div className="mt-4 flex flex-wrap gap-2">
        <button className="btn-ghost" onClick={() => setQs([...qs, { text: '', selfText: '', kind: 'text' }])}>
          <Plus className="size-4" />
          Frage hinzufügen
        </button>
        <button className="btn-primary ml-auto" disabled={saveQuestions.isPending} onClick={() => saveQuestions.mutate(qs.filter((x) => x.text.trim()).map((x) => ({ ...x, selfText: x.selfText.trim() || null })), { onSuccess: onDone })}>
          Fragen speichern
        </button>
        <button className="btn-ghost" onClick={onDone}>Abbrechen</button>
      </div>
      <ErrorText error={saveQuestions.error} />
    </section>
  );
}

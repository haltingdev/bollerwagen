/** Fill in a questionnaire (/fragebogen/$id) and own feedback (/mein-feedback). */
import { Link, useParams } from '@tanstack/react-router';
import { CalendarClock, CheckCircle2, Lock } from 'lucide-react';
import { useState } from 'react';
import { Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { fmtDate } from '../../lib/dates';
import { relTime } from '../../lib/notifications';
import { useMyReviews, useQuestionnaire, useReviewActions } from './queries';

export function QuestionnairePage() {
  const id = Number((useParams({ strict: false }) as { id: string }).id);
  const q = useQuestionnaire(id);
  if (!q.data) return q.isPending ? <Loading /> : <ErrorText error={q.error} />;
  return <Questionnaire key={q.data.id} data={q.data} />;
}

type Data = NonNullable<ReturnType<typeof useQuestionnaire>['data']>;

function Questionnaire({ data }: { data: Data }) {
  const { answer } = useReviewActions();
  const [values, setValues] = useState<Record<string, string>>(data.answers);
  const [sent, setSent] = useState(false);
  const first = data.employeeName.split(' ')[0];
  const readOnly = !data.open;
  return (
    <>
      <PageHeader
        title={data.isSelf ? 'Deine Selbsteinschätzung' : `Fragebogen zu ${first}`}
        description={
          <>
            {data.isSelf
              ? 'Wie siehst du dich selbst? Deine Antworten sieht nur der Vorstand; sie helfen, das Gespräch vorzubereiten.'
              : `Deine Antworten sieht nur der Vorstand – mit deinem Namen. ${first} sieht sie nicht, sondern bekommt vom Vorstand ein zusammengefasstes Feedback.`}
            {data.dueDate ? ` Bitte bis ${fmtDate(data.dueDate)}.` : ''}
          </>
        }
      />
      {readOnly && (
        <p className="card mb-6 flex items-center gap-2 text-sm text-slate-600">
          <Lock className="size-4 text-slate-500" />
          Der Fragebogen ist geschlossen.
        </p>
      )}
      {(sent || data.submittedAt) && !readOnly && (
        <p className="card mb-6 flex items-center gap-2 text-sm text-slate-700">
          <CheckCircle2 className="size-4 text-success" />
          Abgeschickt{data.submittedAt ? ` ${relTime(data.submittedAt)}` : ''} – danke! Bis zum Schließen kannst du deine Antworten noch ändern.
        </p>
      )}
      <form
        className="card max-w-3xl space-y-8 sm:p-7"
        onSubmit={(e) => {
          e.preventDefault();
          answer.mutate({ id: data.id, answers: values, submit: true }, { onSuccess: () => setSent(true) });
        }}
      >
        {data.questions.map((q, i) => (
          <fieldset key={q.id}>
            <legend className="mb-3 text-sm font-medium text-slate-900">
              <span className="mr-2 text-slate-500 tabular-nums">{i + 1}.</span>
              {q.text}
            </legend>
            {q.kind === 'skala' ? (
              <div className="flex flex-wrap items-center gap-2" role="radiogroup">
                <span className="text-xs text-slate-500">gar nicht</span>
                {['1', '2', '3', '4', '5'].map((n) => (
                  <label key={n} className={`flex size-10 cursor-pointer items-center justify-center rounded-lg border text-sm font-medium transition-colors ${values[q.id] === n ? 'border-brand-600 bg-brand-50 text-brand-800' : 'border-slate-200 text-slate-700 hover:bg-slate-50'}`}>
                    <input type="radio" className="sr-only" name={`q${q.id}`} value={n} disabled={readOnly} checked={values[q.id] === n} onChange={() => setValues({ ...values, [q.id]: n })} />
                    {n}
                  </label>
                ))}
                <span className="text-xs text-slate-500">sehr</span>
              </div>
            ) : (
              <textarea className="input h-auto min-h-24 py-2.5 leading-relaxed" disabled={readOnly} value={values[q.id] ?? ''} onChange={(e) => setValues({ ...values, [q.id]: e.target.value })} aria-label={q.text} />
            )}
          </fieldset>
        ))}
        {!readOnly && (
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary" disabled={answer.isPending}>{data.submittedAt || sent ? 'Änderungen abschicken' : 'Abschicken'}</button>
            <button type="button" className="btn-ghost" disabled={answer.isPending} onClick={() => answer.mutate({ id: data.id, answers: values, submit: false })}>
              Zwischenspeichern
            </button>
          </div>
        )}
        <ErrorText error={answer.error} />
      </form>
    </>
  );
}

export function MyFeedbackPage() {
  return (
    <RequirePermission perm="reviews.own">
      <MyFeedback />
    </RequirePermission>
  );
}

function MyFeedback() {
  const q = useMyReviews();
  return (
    <>
      <PageHeader title="Mein Feedback" description="Termine und Feedback aus deinen Mitarbeitergesprächen. Das Feedback erscheint, sobald der Vorstand es freigegeben hat." />
      {q.isPending ? (
        <Loading />
      ) : q.data?.length ? (
        <div className="max-w-3xl space-y-6">
          {q.data.map((r) => (
            <article key={r.id} className="card sm:p-7">
              <h2 className="text-lg font-semibold text-slate-900">{r.title}</h2>
              {r.meetingDate && (
                <p className="mt-1 flex items-center gap-2 text-sm text-slate-600">
                  <CalendarClock className="size-4 text-slate-500" />
                  Gespräch am {fmtDate(r.meetingDate)}
                  {r.meetingTime ? `, ${r.meetingTime} Uhr` : ''}
                  {r.location ? ` · ${r.location}` : ''}
                </p>
              )}
              {r.self && (
                <p className="mt-4 text-sm">
                  <Link to="/fragebogen/$id" params={{ id: String(r.self.requestId) }} className="font-medium text-brand-700 hover:underline">
                    {r.self.open && !r.self.submittedAt ? 'Selbsteinschätzung ausfüllen' : 'Deine Selbsteinschätzung ansehen'}
                  </Link>
                  {r.self.submittedAt && <span className="ml-2 text-xs text-slate-500">abgeschickt {relTime(r.self.submittedAt)}</span>}
                </p>
              )}
              {r.feedback ? (
                <div className="mt-6">
                  <h3 className="section-title mb-2">Feedback vom Vorstand</h3>
                  <p className="max-w-prose text-[15px] leading-relaxed whitespace-pre-line text-slate-800">{r.feedback}</p>
                </div>
              ) : (
                <p className="mt-6 text-sm text-slate-500">Das Feedback ist noch in Vorbereitung.</p>
              )}
            </article>
          ))}
        </div>
      ) : (
        <div className="card max-w-3xl">
          <Empty>Noch keine Gespräche.</Empty>
        </div>
      )}
      <p className="mt-6 text-xs text-slate-500">
        Fragebögen zu Kolleginnen und Kollegen findest du in der <Link to="/" className="underline">Übersicht</Link> und in deinen Benachrichtigungen.
      </p>
    </>
  );
}

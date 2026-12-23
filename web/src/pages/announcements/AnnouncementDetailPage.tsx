import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { ArrowLeft, BellRing, CheckCircle2, Lock, LockOpen, Pencil, Pin, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AnnouncementDetail } from '../../api';
import { Comments } from '../../components/Comments';
import { Attachments } from '../../components/Attachments';
import { CardHeader, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { fmtDate } from '../../lib/dates';
import { relTime } from '../../lib/notifications';
import { AnnouncementForm } from './AnnouncementForm';
import { useAnnouncement, useAnnouncementActions } from './queries';

export function AnnouncementDetailPage() {
  return (
    <RequirePermission perm={['announcements.view', 'announcements.create']}>
      <Detail />
    </RequirePermission>
  );
}

function Detail() {
  const { id } = useParams({ strict: false }) as { id: string };
  const q = useAnnouncement(Number(id));
  const a = useAnnouncementActions();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const data = q.data;

  // mark as read on opening (once per announcement)
  const readMutate = a.read.mutate;
  useEffect(() => {
    if (data && data.publishedAt && !data.mine && !data.readAt) readMutate(data.id);
  }, [data, readMutate]);

  if (!data) return q.isPending ? <Loading /> : <ErrorText error={q.error} />;
  if (editing)
    return (
      <AnnouncementForm
        initial={data}
        saving={a.update.isPending}
        error={a.update.error}
        onSave={(json) => a.update.mutate({ id: data.id, json }, { onSuccess: () => setEditing(false) })}
        onCancel={() => setEditing(false)}
      />
    );

  return (
    <>
      <Link to="/mitteilungen" className="mb-4 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="size-4" />Alle Mitteilungen</Link>
      <PageHeader
        meta={data.publishedAt ? `${data.authorName ?? '–'} · ${relTime(data.publishedAt)}` : 'Entwurf'}
        title={<span className="flex items-center gap-2">{data.pinned && <Pin className="size-6 text-slate-500" />}{data.title}</span>}
      >
        {data.canEdit && (
          <>
            <button className="btn-secondary" onClick={() => setEditing(true)}><Pencil className="size-4" />{data.publishedAt ? 'Bearbeiten' : 'Bearbeiten / veröffentlichen'}</button>
            <button className="btn-danger" aria-label="Löschen" disabled={a.remove.isPending} onClick={() => confirm(`„${data.title}“ löschen?`) && a.remove.mutate(data.id, { onSuccess: () => void navigate({ to: '/mitteilungen' }) })}>
              <Trash2 className="size-4" />
            </button>
          </>
        )}
      </PageHeader>

      <div className={`grid gap-6 ${data.stats ? 'lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]' : 'max-w-3xl'}`}>
        <div className="space-y-6">
          <section className="card">
            <p className="text-[15px] leading-relaxed whitespace-pre-line text-slate-800">{data.body}</p>
            {data.requiresAck && !data.mine && data.publishedAt && (
              <div className={`mt-5 flex flex-wrap items-center gap-3 rounded-xl p-3 ${data.acknowledgedAt ? 'bg-success-soft' : 'bg-warning-soft'}`}>
                {data.acknowledgedAt ? (
                  <span className="inline-flex items-center gap-2 text-sm font-medium text-success-strong"><CheckCircle2 className="size-5" />Du hast am {fmtDate(data.acknowledgedAt.slice(0, 10))} bestätigt.</span>
                ) : (
                  <>
                    <span className="text-sm text-warning-strong">Bitte bestätige, dass du die Mitteilung gelesen hast.</span>
                    <button className="btn-primary ml-auto" disabled={a.ack.isPending} onClick={() => a.ack.mutate(data.id)}>Gelesen und verstanden</button>
                  </>
                )}
              </div>
            )}
            {data.subjectId && <Attachments subjectId={data.subjectId} />}
            {data.allowComments && data.subjectId && data.publishedAt && <Comments subjectId={data.subjectId} />}
          </section>
          {data.poll && <PollCard a={data} />}
        </div>
        {data.stats && <StatsCard a={data} />}
      </div>
      <ErrorText error={a.ack.error ?? a.remove.error} />
    </>
  );
}

function PollCard({ a }: { a: AnnouncementDetail }) {
  const p = a.poll!;
  const act = useAnnouncementActions();
  const [sel, setSel] = useState<number[]>(p.myVotes);
  const [changing, setChanging] = useState(false);
  const canVote = !p.closed && !!a.publishedAt && !a.mine;
  const voting = canVote && (p.myVotes.length === 0 || changing);
  const max = Math.max(1, ...p.options.map((o) => o.count ?? 0));
  const toggle = (id: number) => setSel(p.kind === 'single' ? [id] : sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);
  return (
    <section className="card">
      <CardHeader
        title="Umfrage"
        description={[p.kind === 'multiple' ? 'Mehrere Antworten möglich' : 'Eine Antwort', p.anonymous ? 'anonym' : null, p.closed ? 'beendet' : p.closesAt ? `bis ${fmtDate(p.closesAt)}` : null, `${p.voters} ${p.voters === 1 ? 'Stimme' : 'Stimmen'}`].filter(Boolean).join(' · ')}
      >
        {a.canEdit && (
          <button className="btn-ghost h-8 text-xs" disabled={act.closePoll.isPending} onClick={() => act.closePoll.mutate({ id: a.id, closed: !p.closed })}>
            {p.closed ? <LockOpen className="size-3.5" /> : <Lock className="size-3.5" />}
            {p.closed ? 'Wieder öffnen' : 'Beenden'}
          </button>
        )}
      </CardHeader>
      <ul className="space-y-2">
        {p.options.map((o) => {
          const mine = p.myVotes.includes(o.id);
          return (
            <li key={o.id}>
              {voting ? (
                <label className={`flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 text-sm transition ${sel.includes(o.id) ? 'border-brand-500 bg-brand-50' : 'border-slate-200 hover:border-slate-300'}`}>
                  <input type={p.kind === 'single' ? 'radio' : 'checkbox'} name={`poll-${p.id}`} className="accent-brand-600" checked={sel.includes(o.id)} onChange={() => toggle(o.id)} />
                  <span className="font-medium text-slate-800">{o.label}</span>
                </label>
              ) : (
                <div className="rounded-xl border border-slate-200 px-3 py-2.5">
                  <div className="flex items-center gap-2 text-sm">
                    <span className={`font-medium ${mine ? 'text-brand-800' : 'text-slate-800'}`}>{o.label}</span>
                    {mine && <CheckCircle2 className="size-4 text-brand-700" aria-label="deine Wahl" />}
                    {o.count !== null && <span className="ml-auto font-semibold text-slate-700">{o.count}</span>}
                  </div>
                  {o.count !== null && (
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-100">
                      <div className="h-full rounded-full bg-brand-500" style={{ width: `${(o.count / max) * 100}%` }} />
                    </div>
                  )}
                  {o.names && o.names.length > 0 && <p className="mt-1 text-xs text-slate-500">{o.names.join(', ')}</p>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {!p.resultsVisible && !voting && <p className="mt-2 text-xs text-slate-500">Ergebnisse sind {p.showResults === 'nach_ende' ? 'nach dem Ende' : 'nach deiner Abstimmung'} sichtbar.</p>}
      <div className="mt-3 flex gap-2">
        {voting && (
          <button className="btn-primary" disabled={act.vote.isPending || sel.length === 0} onClick={() => act.vote.mutate({ id: a.id, optionIds: sel }, { onSuccess: () => setChanging(false) })}>
            Abstimmen
          </button>
        )}
        {canVote && !voting && <button className="btn-ghost" onClick={() => { setSel(p.myVotes); setChanging(true); }}>Stimme ändern</button>}
        {voting && changing && <button className="btn-ghost" onClick={() => setChanging(false)}>Abbrechen</button>}
      </div>
      <ErrorText error={act.vote.error ?? act.closePoll.error} />
    </section>
  );
}

function StatsCard({ a }: { a: AnnouncementDetail }) {
  const s = a.stats!;
  const act = useAnnouncementActions();
  const [show, setShow] = useState(false);
  const open = s.people.filter((p) => (a.requiresAck ? !p.acknowledgedAt : !p.readAt));
  return (
    <section className="card self-start">
      <CardHeader title="Gelesen" description={`${s.recipients} Empfänger`} />
      <dl className="grid grid-cols-2 gap-3 text-center">
        <div className="rounded-xl bg-slate-50 p-3"><dt className="text-xs text-slate-500">gelesen</dt><dd className="font-display text-2xl font-semibold text-slate-900">{s.read}</dd></div>
        {a.requiresAck && <div className="rounded-xl bg-slate-50 p-3"><dt className="text-xs text-slate-500">bestätigt</dt><dd className="font-display text-2xl font-semibold text-slate-900">{s.acknowledged}</dd></div>}
      </dl>
      {open.length > 0 && (
        <div className="mt-3 space-y-2">
          <button className="text-xs font-medium text-brand-700" onClick={() => setShow((v) => !v)}>{show ? 'ausblenden' : `${open.length} noch offen anzeigen`}</button>
          {show && <p className="text-xs text-slate-600">{open.map((p) => p.name).join(', ')}</p>}
          <button className="btn-secondary w-full" disabled={act.remind.isPending} onClick={() => act.remind.mutate(a.id)}>
            <BellRing className="size-4" />
            {open.length} {a.requiresAck ? 'ohne Bestätigung' : 'ohne Lesen'} erinnern
          </button>
          {act.remind.data && <p className="text-xs text-success">{act.remind.data.reminded} Personen erinnert.</p>}
        </div>
      )}
      <ErrorText error={act.remind.error} />
    </section>
  );
}

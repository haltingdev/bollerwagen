import { Link } from '@tanstack/react-router';
import { BarChart3, CheckCircle2, MessageSquare, Pin, Plus } from 'lucide-react';
import { useState } from 'react';
import type { Announcement } from '../../api';
import { Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { relTime } from '../../lib/notifications';
import { AnnouncementForm } from './AnnouncementForm';
import { useAnnouncementActions, useAnnouncements } from './queries';

export function AnnouncementsPage() {
  return (
    <RequirePermission perm={['announcements.view', 'announcements.create']}>
      <Announcements />
    </RequirePermission>
  );
}

function Announcements() {
  const me = useUser();
  const canWrite = can(me, 'announcements.create', 'announcements.send');
  const list = useAnnouncements();
  const { create } = useAnnouncementActions();
  const [writing, setWriting] = useState(false);
  const [filter, setFilter] = useState<'alle' | 'offen' | 'umfragen' | 'meine'>('alle');
  const rows = (list.data ?? []).filter((a) =>
    filter === 'offen' ? !a.mine && a.publishedAt && (!a.readAt || (a.requiresAck && !a.acknowledgedAt)) : filter === 'umfragen' ? a.hasPoll : filter === 'meine' ? a.mine : true,
  );
  return (
    <>
      <PageHeader title="Mitteilungen" description="Ankündigungen und Umfragen von Leitung, Vorstand und Team.">
        {canWrite && !writing && (
          <button className="btn-primary" onClick={() => setWriting(true)}>
            <Plus className="size-4" />
            Mitteilung
          </button>
        )}
      </PageHeader>
      {writing && (
        <div className="mb-6">
          <AnnouncementForm saving={create.isPending} error={create.error} onSave={(json) => create.mutate(json, { onSuccess: () => setWriting(false) })} onCancel={() => setWriting(false)} />
        </div>
      )}
      <div className="mb-4 inline-flex rounded-lg bg-slate-100 p-1 text-sm">
        {(['alle', 'offen', 'umfragen', ...(canWrite ? ['meine' as const] : [])] as const).map((f) => (
          <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)} className={`rounded-md px-3 py-1 font-medium capitalize ${filter === f ? 'bg-white shadow-sm' : 'text-slate-500'}`}>
            {f === 'offen' ? 'Ungelesen' : f}
          </button>
        ))}
      </div>
      {list.isPending ? <Loading /> : rows.length ? (
        <ul className="space-y-3">{rows.map((a) => <Row key={a.id} a={a} />)}</ul>
      ) : (
        <div className="card"><Empty hint="Über Mitteilungen informiert die Kita alle auf einmal, z. B. zu Elternabend, Schließtagen oder mit einer Umfrage. Neue erscheinen hier.">Noch keine Mitteilungen.</Empty></div>
      )}
      <ErrorText error={list.error} />
    </>
  );
}

function Row({ a }: { a: Announcement }) {
  const unread = !a.mine && !!a.publishedAt && !a.readAt;
  const needsAck = !a.mine && a.requiresAck && !a.acknowledgedAt;
  return (
    <li>
      <Link to="/mitteilungen/$id" params={{ id: String(a.id) }} className={`card block transition hover:border-brand-200 hover:shadow-(--shadow-card-hover) ${unread ? 'border-brand-300' : ''}`}>
        <div className="flex flex-wrap items-center gap-2">
          {a.pinned && <Pin className="size-4 text-slate-500" aria-label="angeheftet" />}
          <h2 className={`text-base ${unread ? 'font-semibold text-slate-900' : 'font-semibold text-slate-800'}`}>{a.title}</h2>
          {unread && <span className="badge tone-strong">neu</span>}
          {!a.publishedAt && <span className="badge tone-neutral">Entwurf</span>}
          {needsAck && <span className="badge tone-warning">bitte bestätigen</span>}
          {a.hasPoll && <span className={`badge ${a.pollOpen ? 'tone-accent' : 'tone-muted'}`}><BarChart3 className="size-3" />{a.pollOpen ? 'Umfrage' : 'Umfrage beendet'}</span>}
          {a.allowComments && <MessageSquare className="size-3.5 text-slate-500" aria-label="Kommentare" />}
          {!a.mine && a.requiresAck && a.acknowledgedAt && <CheckCircle2 className="size-4 text-success" aria-label="bestätigt" />}
        </div>
        <p className="mt-1 line-clamp-2 text-sm text-slate-600">{a.body}</p>
        <p className="mt-2 text-xs text-slate-500">{a.authorName ?? '–'} · {relTime(a.publishedAt ?? a.createdAt)}</p>
      </Link>
    </li>
  );
}

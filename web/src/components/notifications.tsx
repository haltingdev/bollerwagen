import { Link, useNavigate } from '@tanstack/react-router';
import { Bell, BookOpen, DatabaseBackup, CalendarClock, HandHeart, Newspaper, SquareCheckBig, UserPlus, CalendarRange, CheckCheck, MessageSquare, MessageSquareHeart, Sun, Thermometer, type LucideIcon, BriefcaseBusiness } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Notification } from '../api';
import { relTime, useInbox, useNotificationActions, useUnread } from '../lib/notifications';
import { Empty, Loading } from './ui';

export const CATEGORY_ICON: Record<Notification['category'], LucideIcon> = {
  mitteilungen: Newspaper,
  aufnahme: UserPlus,
  personal: BriefcaseBusiness,
  aufgaben: SquareCheckBig,
  urlaub: Sun,
  dienstplan: CalendarClock,
  betreuung: Thermometer,
  termine: CalendarRange,
  dienste: HandHeart,
  kommentare: MessageSquare,
  feedback: MessageSquareHeart,
  wiki: BookOpen,
  system: DatabaseBackup,
};

/** An entry in the inbox; a click marks it as read and opens the link */
export function NotificationRow({ n, onOpen }: { n: Notification; onOpen?: () => void }) {
  const { read } = useNotificationActions();
  const navigate = useNavigate();
  const Icon = CATEGORY_ICON[n.category];
  return (
    <button
      className={`flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition hover:bg-slate-50 ${n.readAt ? '' : 'bg-brand-50/50'}`}
      onClick={() => {
        if (!n.readAt) read.mutate(n.id);
        onOpen?.();
        if (n.link) void navigate({ href: n.link });
      }}
    >
      <span className="icon-chip size-8 shrink-0 tone-neutral">
        <Icon className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block text-sm ${n.readAt ? 'text-slate-700' : 'font-semibold text-slate-900'}`}>{n.title}</span>
        {n.body && <span className="line-clamp-2 block text-xs text-slate-500">{n.body}</span>}
        <span className="mt-0.5 block text-[11px] text-slate-500">{relTime(n.createdAt)}</span>
      </span>
      {!n.readAt && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-brand-500" aria-label="ungelesen" />}
    </button>
  );
}

/** Bell in the header with counter and quick view */
export function NotificationBell() {
  const unread = useUnread();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button
        className="btn-ghost relative size-9 px-0"
        onClick={() => setOpen((v) => !v)}
        aria-label={unread ? `Benachrichtigungen, ${unread} ungelesen` : 'Benachrichtigungen'}
        aria-expanded={open}
      >
        <Bell className="size-5" />
        {unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-danger px-1 text-[11px] font-semibold text-white ring-2 ring-white">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
      {open && <Popover onClose={() => setOpen(false)} />}
    </div>
  );
}

function Popover({ onClose }: { onClose: () => void }) {
  const inbox = useInbox();
  const { readAll } = useNotificationActions();
  return (
    <div className="absolute right-0 z-40 mt-2 w-[22rem] max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-200 bg-white p-2 shadow-xl">
      <div className="flex items-center justify-between px-3 py-2">
        <span className="font-display text-sm font-semibold text-slate-900">Benachrichtigungen</span>
        {!!inbox.data?.unread && (
          <button className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:text-brand-900" onClick={() => readAll.mutate()}>
            <CheckCheck className="size-3.5" />
            alle gelesen
          </button>
        )}
      </div>
      <div className="max-h-96 overflow-y-auto">
        {inbox.isPending ? (
          <Loading />
        ) : inbox.data?.items.length ? (
          inbox.data.items.slice(0, 8).map((n) => <NotificationRow key={n.id} n={n} onOpen={onClose} />)
        ) : (
          <Empty>Nichts Neues.</Empty>
        )}
      </div>
      <Link to="/benachrichtigungen" onClick={onClose} className="mt-1 block rounded-lg px-3 py-2 text-center text-sm font-medium text-slate-600 hover:bg-slate-50">
        Alle anzeigen & Einstellungen
      </Link>
    </div>
  );
}

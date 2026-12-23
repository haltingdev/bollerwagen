import { Link } from '@tanstack/react-router';
import { Download } from 'lucide-react';
import type { ReactNode } from 'react';
import type { LeaveRequest } from '../api';
import { can, useUser, type Permission } from '../lib/auth';
import { useAreaIntro } from './areaIntro';
import { InfoHint } from './help';

/** Help next to a heading: topic (for screen readers) and short text */
export type Help = { label: string; text: ReactNode };

/**
 * Page header. No line above the title (the sidebar shows the area); `meta` is shown small below it,
 * e.g. author and time of an announcement. At the first visit of an area its intro (areaIntro.ts)
 * stands in place of the description, so that a page explains itself only once.
 */
export function PageHeader({
  title,
  meta,
  description,
  help,
  children,
}: {
  title: ReactNode;
  meta?: ReactNode;
  description?: ReactNode;
  /** "?" next to the title with a short explanation */
  help?: Help;
  children?: ReactNode;
}) {
  const intro = useAreaIntro();
  return (
    <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-[28px] leading-tight font-semibold sm:text-[32px]">
          {title}
          {help && <InfoHint label={help.label} className="ml-1.5 -translate-y-0.5">{help.text}</InfoHint>}
        </h1>
        {meta && <div className="mt-1 text-sm text-slate-500">{meta}</div>}
        {intro ? (
          <aside className="mt-2 max-w-2xl" aria-label={`Kurz erklärt: ${intro.title}`}>
            <p className="text-[15px] leading-relaxed text-slate-600">
              {intro.text}{' '}
              {/* a small button that ends the text: on its own line below, it looked detached from it */}
              <button
                type="button"
                className="ml-1 inline-flex h-6 items-center rounded-md border border-slate-200 bg-white px-2 align-middle text-xs font-medium whitespace-nowrap text-slate-700 shadow-sm shadow-slate-900/5 transition hover:border-slate-300 hover:bg-slate-50"
                onClick={intro.dismiss}
              >
                Verstanden
              </button>
            </p>
          </aside>
        ) : (
          description && <p className="mt-2 max-w-2xl text-[15px] text-slate-500">{description}</p>
        )}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/** Header inside a card */
export function CardHeader({ title, description, help, children }: { title: ReactNode; description?: ReactNode; help?: Help; children?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="flex items-center gap-1 text-base font-semibold">
          {title}
          {help && <InfoHint label={help.label}>{help.text}</InfoHint>}
        </h2>
        {description && <p className="mt-0.5 text-sm text-slate-500">{description}</p>}
      </div>
      {children && <div className="flex items-center gap-2">{children}</div>}
    </div>
  );
}

export function ErrorText({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : String(error);
  return <p className="notice-danger mt-3 px-3 py-2 text-sm">{msg}</p>;
}

export function Loading() {
  return <p className="py-8 text-center text-sm text-slate-500">Lädt …</p>;
}

/**
 * Empty state. With `hint` and `action` it explains how to go on
 * (nothing here yet, what it is for, a button to create it).
 */
export function Empty({ children, hint, action }: { children: ReactNode; hint?: ReactNode; action?: ReactNode }) {
  if (!hint && !action) return <p className="py-6 text-center text-sm text-slate-500">{children}</p>;
  return (
    <div className="mx-auto flex max-w-md flex-col items-center py-8 text-center">
      <p className="text-sm font-medium text-slate-700">{children}</p>
      {hint && <p className="mt-1 text-sm text-slate-500">{hint}</p>}
      {action && <div className="mt-4 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}

const STATUS_STYLE: Record<LeaveRequest['status'], { pill: string; dot: string }> = {
  beantragt: { pill: 'tone-warning ring-warning-line', dot: 'bg-amber-500' },
  genehmigt: { pill: 'tone-success ring-success-line', dot: 'bg-emerald-500' },
  abgelehnt: { pill: 'tone-danger ring-danger-line', dot: 'bg-red-500' },
  storniert: { pill: 'bg-slate-50 text-slate-500 ring-slate-200', dot: 'bg-slate-400' },
};

export function StatusBadge({ status }: { status: LeaveRequest['status'] }) {
  const s = STATUS_STYLE[status];
  return (
    <span className={`badge capitalize ring-1 ring-inset ${s.pill}`}>
      <span className={`size-1.5 rounded-full ${s.dot}`} />
      {status}
    </span>
  );
}

/** Entry of a description list (<dl>): label and value, an empty value as "–" */
export function Def({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div>
      <dt className="eyebrow mb-1">{label}</dt>
      <dd className="whitespace-pre-line text-slate-800">{value || <span className="text-slate-500">–</span>}</dd>
    </div>
  );
}

export function Pill({ children, className = 'tone-neutral' }: { children: ReactNode; className?: string }) {
  return <span className={`badge ${className}`}>{children}</span>;
}

export function YearSelect({ value, onChange }: { value: number; onChange: (y: number) => void }) {
  const now = new Date().getFullYear();
  const years = [now - 1, now, now + 1, now + 2];
  if (!years.includes(value)) years.push(value);
  return (
    <select className="input w-auto pr-8" value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label="Jahr">
      {years.sort().map((y) => (
        <option key={y}>{y}</option>
      ))}
    </select>
  );
}

/** Shows the content only if the user has one of the permissions. */
export function RequirePermission({ perm, children }: { perm: Permission | Permission[]; children: ReactNode }) {
  const user = useUser();
  if (!can(user, ...(Array.isArray(perm) ? perm : [perm]))) return <Empty>Für diesen Bereich fehlt dir die Berechtigung.</Empty>;
  return <>{children}</>;
}

/** Single figure: label, number, optional extra. No icon: the number is the content. */
export function StatTile({ label, value, hint, emphasis }: { label: ReactNode; value: ReactNode; hint?: ReactNode; emphasis?: boolean }) {
  return (
    <div className={`card ${emphasis ? 'border-brand-200' : ''}`}>
      <div className="text-sm text-slate-500">{label}</div>
      <div className={`font-display mt-2 text-[32px] leading-none font-semibold tabular-nums ${emphasis ? 'text-brand-700' : 'text-slate-900'}`}>{value}</div>
      {hint && <div className="mt-3 text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

/** Several figures in one quiet row instead of equal tiles; with `to` a figure becomes a link */
export function Stats({
  items,
  className = 'mb-6',
}: {
  items: { key?: string | number; label: ReactNode; value: ReactNode; hint?: ReactNode; emphasis?: boolean; to?: string }[];
  className?: string;
}) {
  return (
    <div className={`card grid grid-cols-2 gap-x-4 gap-y-5 sm:flex sm:gap-0 sm:divide-x sm:divide-slate-100 sm:px-0 ${className}`}>
      {items.map((i, n) => {
        const inner = (
          <>
            <div className="truncate text-sm text-slate-500">{i.label}</div>
            <div className={`font-display mt-1 text-[28px] leading-tight font-semibold tabular-nums ${i.emphasis ? 'text-brand-700' : 'text-slate-900'}`}>{i.value}</div>
            {i.hint && <div className="mt-0.5 truncate text-xs text-slate-500">{i.hint}</div>}
          </>
        );
        return i.to ? (
          <Link key={i.key ?? n} to={i.to} className="group -my-2 min-w-0 rounded-lg py-2 transition-colors hover:bg-slate-50 sm:flex-1 sm:px-5">
            {inner}
          </Link>
        ) : (
          <div key={i.key ?? n} className="min-w-0 sm:flex-1 sm:px-5">
            {inner}
          </div>
        );
      })}
    </div>
  );
}

export function Avatar({ name, size = 'md' }: { name: string; size?: 'sm' | 'md' }) {
  const initials = name
    .split(/\s+/)
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-brand-100 font-semibold text-brand-800 ${
        size === 'sm' ? 'size-8 text-xs' : 'size-9 text-sm'
      }`}
      aria-hidden
    >
      {initials}
    </span>
  );
}

/** Date for headings: "Mittwoch · 11. November 2026" */
export function todayLabel() {
  const d = new Date();
  return `${d.toLocaleDateString('de-DE', { weekday: 'long' })} · ${d.toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' })}`;
}

/**
 * Download address: a list of the public API as CSV (Excel) or iCalendar, with the permissions of the
 * signed-in person.
 */
export function exportUrl(operation: string, format: 'csv' | 'ics', params: Record<string, string | number | null | undefined> = {}, filename?: string) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== '') q.set(k, String(v));
  if (filename) q.set('filename', filename);
  return `/api/integrations/export/${operation}.${format}${q.size ? `?${q}` : ''}`;
}

/** Download button (CSV for tables, ICS for calendars) */
export function DownloadLink({ href, children, title, className = 'btn-secondary' }: { href: string; children: ReactNode; title?: string; className?: string }) {
  return (
    <a className={className} href={href} download title={title}>
      <Download className="size-4" />
      {children}
    </a>
  );
}

import { CalendarPlus, Check, Copy, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useCalendarFeed, useFeedActions } from '../pages/mine';
import { CardHeader, ErrorText } from './ui';
import { fmtDateTime } from '../lib/dates';


/** Personal calendar feed: create the link (visible only once), renew it, revoke it */
export function CalendarFeedCard() {
  const feed = useCalendarFeed();
  const { create, revoke } = useFeedActions();
  const [copied, setCopied] = useState(false);
  const fresh = create.data;
  return (
    <section className="card" id="kalender-abo">
      <CardHeader
        title={<span className="flex items-center gap-2"><CalendarPlus className="size-4 text-slate-500" />Kalender abonnieren</span>}
        description="Termine, Schließzeiten und deine Dienste im Kalender auf dem Handy (Apple, Google, Outlook). Aktualisiert sich etwa stündlich."
      />
      {fresh ? (
        <div className="space-y-3">
          <p className="text-sm text-slate-700">Dein persönlicher Link – <strong>nur jetzt sichtbar</strong>. Behandle ihn wie ein Passwort: Wer ihn hat, sieht deine Termine.</p>
          <div className="flex gap-2">
            <input className="input font-mono text-xs" readOnly value={fresh.url} onFocus={(e) => e.currentTarget.select()} aria-label="Abo-Link" />
            <button
              className="btn-secondary shrink-0"
              onClick={() => {
                void navigator.clipboard?.writeText(fresh.url);
                setCopied(true);
              }}
            >
              {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
              {copied ? 'Kopiert' : 'Kopieren'}
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            <a className="btn-primary" href={fresh.webcal}>Im Kalender öffnen</a>
            <a className="btn-ghost" href={`https://calendar.google.com/calendar/r?cid=${encodeURIComponent(fresh.webcal)}`} target="_blank" rel="noreferrer">Google Kalender</a>
          </div>
        </div>
      ) : feed.data?.active ? (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-slate-600">
            Abo aktiv seit {fmtDateTime(feed.data.createdAt)}
            {feed.data.lastUsedAt ? ` · zuletzt abgerufen ${fmtDateTime(feed.data.lastUsedAt)}` : ' · noch nicht abgerufen'}
          </span>
          <span className="ml-auto flex gap-2">
            <button className="btn-secondary" disabled={create.isPending} onClick={() => confirm('Neuen Link erzeugen? Der bisherige Link funktioniert dann nicht mehr.') && create.mutate()}>
              <RefreshCw className="size-4" />
              Neuer Link
            </button>
            <button className="btn-ghost text-slate-500 hover:text-danger" disabled={revoke.isPending} onClick={() => confirm('Abo beenden? Kalender-Apps erhalten dann keine Termine mehr.') && revoke.mutate()}>
              <Trash2 className="size-4" />
              Beenden
            </button>
          </span>
        </div>
      ) : (
        <button className="btn-primary" disabled={create.isPending} onClick={() => create.mutate()}>
          <CalendarPlus className="size-4" />
          Abo-Link erstellen
        </button>
      )}
      <ErrorText error={feed.error ?? create.error ?? revoke.error} />
    </section>
  );
}

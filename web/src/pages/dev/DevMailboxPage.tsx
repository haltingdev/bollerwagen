import { Inbox, LogIn } from 'lucide-react';
import { Empty, Loading } from '../../components/ui';
import { loginPathFrom, useDevMails } from '../../lib/devMailbox';

/** Development mailbox: shows mails sent locally (reachable without login, development only) */
export function DevMailboxPage() {
  const mails = useDevMails();
  return (
    <div className="mx-auto max-w-3xl p-4 md:p-8">
      <div className="mb-6 flex items-center gap-3">
        <span className="icon-chip tone-neutral">
          <Inbox className="size-5" />
        </span>
        <div>
          <h1 className="text-2xl font-semibold">Entwicklungs-Postfach</h1>
          <p className="text-sm text-slate-500">Mails, die der lokale Server verschickt hätte (kein SMTP konfiguriert). Aktualisiert sich alle 3 Sekunden.</p>
        </div>
        <a href="/" className="btn-secondary ml-auto">
          Zur App
        </a>
      </div>
      {mails.isPending ? (
        <Loading />
      ) : mails.data === null ? (
        <div className="card">
          <Empty>Das Entwicklungs-Postfach ist nicht aktiv (Produktion oder SMTP konfiguriert).</Empty>
        </div>
      ) : mails.data?.length ? (
        <ul className="space-y-3">
          {mails.data.map((m) => {
            const link = loginPathFrom(m.text);
            return (
              <li key={m.id} className="card">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-base font-semibold">{m.subject}</h2>
                  <span className="text-xs text-slate-500">{new Date(m.sentAt).toLocaleString('de-DE')}</span>
                </div>
                <p className="mb-3 text-xs text-slate-500">
                  An {m.to.join(', ')}
                  {m.fromName ? ` · von ${m.fromName}` : ''}
                </p>
                {link && (
                  <a href={link} className="btn-primary mb-3">
                    <LogIn className="size-4" />
                    Als {m.to[0]} anmelden
                  </a>
                )}
                <pre className="rounded-lg bg-slate-50 p-3 text-xs whitespace-pre-wrap text-slate-700">{m.text}</pre>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="card">
          <Empty>Noch keine Mails verschickt.</Empty>
        </div>
      )}
    </div>
  );
}

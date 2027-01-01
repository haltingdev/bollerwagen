/**
 * Above every page of a hosted kita: everybody learns that the kita can only be read; whoever takes care of the
 * settings also hears in time that the trial ends, a payment failed or the subscription was cancelled.
 */
import { Link, useRouterState } from '@tanstack/react-router';
import { Archive, CreditCard, Info, Lock, TriangleAlert, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { can, useUser } from '../lib/auth';
import { fmtDay } from '../lib/dates';
import { useKitaSettings } from '../lib/kita';

const DAY = 86_400_000;

function Box({ tone, icon: Icon, children, action }: { tone: 'warning' | 'info'; icon: LucideIcon; children: ReactNode; action?: ReactNode }) {
  return (
    <div role="status" className={`tone-${tone} mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl px-4 py-3 text-sm`}>
      <span className="flex min-w-0 flex-1 basis-72 items-start gap-2">
        <Icon className="mt-0.5 size-4 shrink-0" />
        <span>{children}</span>
      </span>
      {action}
    </div>
  );
}

const ToSubscription = ({ label }: { label: string }) => (
  <Link to="/einstellungen/abo" className="btn-primary h-8">
    <CreditCard className="size-4" />
    {label}
  </Link>
);

export function SubscriptionBanner() {
  const user = useUser();
  const s = useKitaSettings().data?.subscription;
  const path = useRouterState({ select: (r) => r.location.pathname });
  // the page says the same in more detail
  if (!s || path === '/einstellungen/abo') return null;
  const manages = can(user, 'settings.manage');

  if (s.readOnly)
    return (
      <Box
        tone="warning"
        icon={Lock}
        action={
          <span className="flex flex-wrap gap-2">
            {can(user, 'data.export') && (
              <Link to="/einstellungen/export" className="btn-secondary h-8">
                <Archive className="size-4" />
                Daten exportieren
              </Link>
            )}
            {manages && <ToSubscription label="Zum Abo" />}
          </span>
        }
      >
        Die App ist zurzeit im Lesemodus, weil für eure Kita kein gültiges Abo besteht. Alle Daten sind noch da, nur Änderungen sind nicht möglich.
        {!manages && ' Bitte wendet euch an den Vorstand.'}
      </Box>
    );

  // the details, and with them these hints, only reach whoever manages the settings
  if (!s.readOnlyFrom) return null;
  const from = fmtDay(s.readOnlyFrom);
  const daysLeft = (new Date(s.readOnlyFrom).getTime() - Date.now()) / DAY;
  if (s.phase === 'past_due' || s.phase === 'unpaid')
    return (
      <Box tone="warning" icon={TriangleAlert} action={<ToSubscription label="Zahlung prüfen" />}>
        Die letzte Rechnung konnte nicht abgebucht werden. Bitte prüft die Zahlungsart, denn wenn die Zahlung bis zum {from} offen bleibt, lässt sich die App danach nur noch lesen.
      </Box>
    );
  if (s.phase === 'trial' && daysLeft <= 7)
    return (
      <Box tone="info" icon={CreditCard} action={<ToSubscription label="Abo buchen" />}>
        Eure Testphase endet am {from}. Wenn ihr bis dahin ein Abo bucht, geht es ohne Unterbrechung weiter, sonst lässt sich die App danach nur noch lesen.
      </Box>
    );
  if (s.phase === 'active' && daysLeft <= 30)
    return (
      <Box tone="info" icon={Info} action={<ToSubscription label="Abo ansehen" />}>
        Euer Abo ist gekündigt und läuft am {from} aus. Danach lässt sich die App nur noch lesen, und eure Daten könnt ihr weiterhin exportieren.
      </Box>
    );
  return null;
}

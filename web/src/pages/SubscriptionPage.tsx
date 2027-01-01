/**
 * Settings, subscription of a hosted kita (`settings.manage`): where it stands, and the way to the provider's page for
 * booking, invoices and the payment method. No payment data is entered here.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, CreditCard, ExternalLink, Loader2 } from 'lucide-react';
import { api, call } from '../api';
import { ErrorText, Loading, PageHeader, RequirePermission } from '../components/ui';
import { fmtDay } from '../lib/dates';
import { useKitaSettings, type KitaSettings } from '../lib/kita';

type Subscription = NonNullable<KitaSettings['subscription']>;

export function SubscriptionPage() {
  return (
    <RequirePermission perm="settings.manage">
      <PageHeader title="Abo" description="Stand eurer Testphase oder eures Abos, Rechnungen und Zahlungsart." />
      <Content />
    </RequirePermission>
  );
}

function Content() {
  const qc = useQueryClient();
  const settings = useKitaSettings();
  const has = !!settings.data?.subscription;
  // asks the provider, so that a booking shows as soon as somebody comes back from there
  const fresh = useQuery({
    queryKey: ['subscription'],
    enabled: has,
    staleTime: 5_000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const s = await call(api.subscription.refresh.$post());
      qc.setQueryData<KitaSettings>(['settings'], (old) => old && { ...old, subscription: s });
      return s;
    },
  });
  const open = useMutation({
    mutationFn: () => call(api.subscription.session.$post()),
    onSuccess: ({ url }) => window.location.assign(url),
  });
  if (settings.isPending) return <Loading />;
  const s = fresh.data ?? settings.data?.subscription;
  if (!s) return settings.error ? <ErrorText error={settings.error} /> : <p className="card text-sm text-slate-600">Für diese Kita wird hier kein Abo verwaltet.</p>;
  const { title, text, good } = describe(s);
  const books = s.phase === 'trial' || s.phase === 'trial_expired' || s.phase === 'canceled';
  return (
    <div className="card">
      <div className="flex gap-3">
        <span className={`icon-chip shrink-0 ${good ? 'tone-success' : 'tone-warning'}`}>{good ? <CircleCheck className="size-[18px]" /> : <CreditCard className="size-[18px]" />}</span>
        <div className="min-w-0 text-sm">
          <p className="font-semibold text-slate-900">{title}</p>
          <p className="mt-1 text-slate-600">{text}</p>
        </div>
      </div>
      {s.phase !== 'free' && (
        <div className="mt-5 border-t border-slate-200 pt-5">
          <p className="mb-3 text-sm text-slate-600">
            {books
              ? 'Die Tarife seht ihr auf der nächsten Seite, und bezahlt wird dort über unseren Zahlungsdienstleister. Damit wir den passenden Tarif vorschlagen können, übermittelt die App die Zahl eurer betreuten Kinder, aber keine Namen.'
              : 'Auf der nächsten Seite findet ihr eure Rechnungen und könnt die Zahlungsart ändern, den Tarif wechseln oder das Abo kündigen.'}
          </p>
          <button className="btn-primary" disabled={open.isPending || open.isSuccess} onClick={() => open.mutate()}>
            {open.isPending || open.isSuccess ? <Loader2 className="size-4 animate-spin" /> : <ExternalLink className="size-4" />}
            {books ? 'Abo buchen' : 'Abo verwalten'}
          </button>
        </div>
      )}
      <ErrorText error={open.error ?? fresh.error} />
    </div>
  );
}

function describe(s: Subscription): { title: string; text: string; good: boolean } {
  const day = (iso: string | null | undefined) => (iso ? fmtDay(iso) : '');
  switch (s.phase) {
    case 'trial':
      return { good: true, title: 'Testphase', text: `Ihr könnt Bollerwagen bis zum ${day(s.readOnlyFrom ?? s.trialEndsAt)} kostenlos mit allen Funktionen ausprobieren. Wenn ihr schon vorher bucht, bleibt der Rest der Testphase kostenlos.` };
    case 'trial_expired':
      return { good: false, title: 'Testphase beendet', text: 'Die Testphase ist abgelaufen, deshalb lässt sich die App zurzeit nur lesen. Eure Daten sind noch da, und sobald ihr ein Abo gebucht habt, könnt ihr weiterarbeiten.' };
    case 'active':
      return s.cancelled
        ? { good: true, title: 'Abo gekündigt', text: `Euer Abo läuft noch bis zum ${day(s.readOnlyFrom ?? s.periodEnd)}. Danach lässt sich die App nur noch lesen. Bis dahin könnt ihr die Kündigung zurücknehmen.` }
        : { good: true, title: 'Abo aktiv', text: s.periodEnd ? `Euer Abo läuft, und die nächste Zahlung wird am ${day(s.periodEnd)} abgebucht.` : 'Euer Abo ist aktiv.' };
    case 'past_due':
    case 'unpaid':
      return {
        good: false,
        title: 'Zahlung offen',
        text: s.readOnly
          ? 'Die letzte Rechnung ist noch nicht bezahlt, deshalb lässt sich die App zurzeit nur lesen. Sobald die Zahlung eingegangen ist, könnt ihr weiterarbeiten.'
          : `Die letzte Rechnung konnte nicht abgebucht werden. Bitte prüft die Zahlungsart, denn wenn die Zahlung bis zum ${day(s.readOnlyFrom)} offen bleibt, lässt sich die App danach nur noch lesen.`,
      };
    case 'canceled':
      return { good: false, title: 'Abo beendet', text: s.readOnly ? 'Euer Abo ist beendet, deshalb lässt sich die App zurzeit nur lesen. Eure Daten könnt ihr weiterhin exportieren, und mit einem neuen Abo könnt ihr weiterarbeiten.' : `Euer Abo ist beendet, und ihr könnt die App noch bis zum ${day(s.readOnlyFrom)} vollständig nutzen.` };
    default:
      return { good: true, title: 'Kostenlos', text: 'Eure Kita nutzt Bollerwagen kostenlos, es ist kein Abo nötig.' };
  }
}

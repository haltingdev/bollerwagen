import { BellRing, CheckCheck, Send, SlidersHorizontal, X } from 'lucide-react';
import { NotificationRow } from '../components/notifications';
import { InstallAppButton, IosInstallSteps } from '../components/PushSetup';
import { CardHeader, Empty, ErrorText, Loading, PageHeader } from '../components/ui';
import { relTime, useInbox, useNotificationActions, usePreferences, useSetPreference } from '../lib/notifications';
import { usePushActions, usePushHere } from '../lib/push';

export function NotificationsPage() {
  const inbox = useInbox();
  const { readAll } = useNotificationActions();
  return (
    <>
      <PageHeader title="Benachrichtigungen" description="Neuigkeiten zu Urlaub, Dienstplan, Terminen und Kommentaren. Per E-Mail oder aufs Handy kommt nur, was du unter „Was kommt wie?“ eingeschaltet hast.">
        {!!inbox.data?.unread && (
          <button className="btn-secondary" onClick={() => readAll.mutate()} disabled={readAll.isPending}>
            <CheckCheck className="size-4" />
            Alle als gelesen markieren
          </button>
        )}
      </PageHeader>
      {/* On a phone the push card is at the top, otherwise to the right of the inbox */}
      <div className="grid gap-6 lg:grid-cols-[1fr_22rem] lg:grid-rows-[auto_1fr]">
        <section className="card self-start p-2 lg:row-span-2">
          {inbox.isPending ? (
            <Loading />
          ) : inbox.data?.items.length ? (
            <div className="space-y-0.5">{inbox.data.items.map((n) => <NotificationRow key={n.id} n={n} />)}</div>
          ) : (
            <Empty>Noch keine Benachrichtigungen.</Empty>
          )}
          <ErrorText error={inbox.error} />
        </section>
        <div className="order-first lg:order-none lg:col-start-2 lg:row-start-1">
          <PushCard />
        </div>
        <div className="self-start lg:col-start-2 lg:row-start-2">
          <ChannelPreferences />
        </div>
      </div>
    </>
  );
}

function PushCard() {
  const here = usePushHere();
  const { enable, disable, remove, test, setDiscreet } = usePushActions();
  const busy = enable.isPending || disable.isPending;
  const devices = here.devices.data ?? [];
  return (
    <section className="card">
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            <BellRing className="size-4 text-slate-500" />
            Push aufs Handy
          </span>
        }
        description="Benachrichtigungen erscheinen auf dem Gerät, auch wenn die App geschlossen ist."
      />
      {here.support === 'ios-install' ? (
        <div className="space-y-2 text-sm text-slate-600">
          <p>Auf iPhone und iPad geht Push nur mit der App auf dem Home-Bildschirm:</p>
          <IosInstallSteps />
        </div>
      ) : here.support === 'unsupported' ? (
        <p className="text-sm text-slate-600">Dieser Browser unterstützt keine Push-Benachrichtigungen. E-Mail und das Postfach funktionieren weiter.</p>
      ) : here.loading ? (
        <Loading />
      ) : here.enabled ? (
        <div className="space-y-3">
          <p className="flex items-center gap-2 text-sm text-slate-700">
            <span className="badge tone-success">Eingeschaltet</span>
            auf diesem Gerät
          </p>
          {here.current && (
            <label className="flex items-start gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-brand-600"
                checked={here.current.discreet}
                disabled={setDiscreet.isPending}
                onChange={(e) => setDiscreet.mutate({ id: here.current!.id, discreet: e.target.checked })}
              />
              <span>
                Ohne Namen und Inhalte
                <span className="block text-xs text-slate-500">Auf dem Sperrbildschirm steht nur das Thema, z. B. „Betreuung & Meldungen“. Lesen kannst du es in der App.</span>
              </span>
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <button className="btn-secondary" onClick={() => test.mutate()} disabled={test.isPending}>
              <Send className="size-4" />
              Testnachricht
            </button>
            <button className="btn-ghost" onClick={() => disable.mutate()} disabled={busy}>
              Ausschalten
            </button>
          </div>
          {test.data && test.data.delivered === 0 && <p className="notice-warning px-3 py-2 text-sm">Die Nachricht ließ sich nicht zustellen. Schalte Push hier aus und wieder ein.</p>}
        </div>
      ) : here.permission === 'denied' ? (
        <p className="notice-warning px-3 py-2 text-sm">Benachrichtigungen sind für diese Seite im Browser blockiert. Erlaube sie in den Einstellungen des Browsers und lade die Seite neu.</p>
      ) : (
        <button className="btn-primary" onClick={() => enable.mutate()} disabled={busy}>
          <BellRing className="size-4" />
          Auf diesem Gerät einschalten
        </button>
      )}
      <InstallAppButton className="btn-ghost mt-3 -ml-2" />
      <ErrorText error={enable.error ?? disable.error ?? test.error ?? remove.error ?? setDiscreet.error} />

      {devices.length > 0 && (
        <div className="mt-5 border-t border-slate-100 pt-4">
          <h3 className="eyebrow mb-2">Deine Geräte</h3>
          <ul className="space-y-1.5">
            {devices.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0">
                  <span className="text-slate-800">{d.label ?? 'Gerät'}</span>
                  {d.endpoint === here.endpoint && <span className="badge tone-brand ml-2">dieses</span>}
                  {d.discreet && <span className="badge tone-neutral ml-2">ohne Namen</span>}
                  <span className="block text-xs text-slate-500">seit {relTime(d.createdAt)}</span>
                </span>
                <button
                  className="btn-ghost size-8 px-0"
                  title="Gerät entfernen"
                  aria-label={`${d.label ?? 'Gerät'} entfernen`}
                  disabled={remove.isPending}
                  onClick={() => (d.endpoint === here.endpoint ? disable.mutate() : remove.mutate(d.id))}
                >
                  <X className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function ChannelPreferences() {
  const prefs = usePreferences();
  const set = useSetPreference();
  return (
    <section className="card">
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            <SlidersHorizontal className="size-4 text-slate-500" />
            Was kommt wie?
          </span>
        }
        description="Im Postfach hier landet immer alles. Push wirkt nur auf Geräten, auf denen du es eingeschaltet hast."
      />
      <table className="w-full text-sm">
        <thead>
          <tr className="text-xs text-slate-500">
            <th className="pb-2 text-left font-medium">Thema</th>
            <th className="w-14 pb-2 text-center font-medium">E-Mail</th>
            <th className="w-14 pb-2 text-center font-medium">Push</th>
          </tr>
        </thead>
        <tbody>
          {prefs.data?.map((p) => (
            <tr key={p.category} className="border-t border-slate-100">
              <td className="py-1.5 pr-2 text-slate-700">{p.label}</td>
              <td className="text-center">
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={`${p.label} per E-Mail`}
                  className="size-4 accent-brand-600"
                  checked={p.email}
                  disabled={set.isPending}
                  onChange={(e) => set.mutate({ category: p.category, email: e.target.checked })}
                />
              </td>
              <td className="text-center">
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={`${p.label} per Push`}
                  className="size-4 accent-brand-600"
                  checked={p.push}
                  disabled={set.isPending}
                  onChange={(e) => set.mutate({ category: p.category, push: e.target.checked })}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ErrorText error={prefs.error ?? set.error} />
    </section>
  );
}

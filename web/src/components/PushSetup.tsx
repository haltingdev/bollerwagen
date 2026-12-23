/** Parts for push and installation, used in the tour, on the notifications page and in the account menu */
import { BellRing, Check, Download } from 'lucide-react';
import { ErrorText } from './ui';
import { pushSupport, useInstallApp, usePushActions, usePushHere } from '../lib/push';

/** Install button; only visible while the browser offers the installation */
export function InstallAppButton({ className = 'btn-secondary', role, onDone }: { className?: string; role?: 'menuitem'; onDone?: () => void }) {
  const { install } = useInstallApp();
  if (!install) return null;
  return (
    <button type="button" role={role} className={className} onClick={() => void install().finally(() => onDone?.())}>
      <Download className="size-4" />
      App installieren
    </button>
  );
}

/** Instructions for iPhone/iPad: push only works there in the app on the home screen */
export function IosInstallSteps() {
  return (
    <ol className="list-decimal space-y-1 pl-5">
      <li>In Safari auf „Teilen“ tippen</li>
      <li>„Zum Home-Bildschirm“ wählen</li>
      <li>Die App von dort öffnen und Push unter „Benachrichtigungen“ einschalten</li>
    </ol>
  );
}

/** Should the tour show a push step? (Not if the browser cannot do it or blocks it) */
export function pushStepWanted() {
  const support = pushSupport();
  if (support === 'unsupported') return false;
  return support === 'ios-install' || !('Notification' in window) || Notification.permission !== 'denied';
}

/** Content of the tour step: turn on directly, without leaving the page */
export function PushTourStep() {
  const here = usePushHere();
  const { enable } = usePushActions();
  if (here.support === 'ios-install')
    return (
      <div className="space-y-2">
        <p>Damit Krankmeldungen, Dienste und Mitteilungen direkt aufs Handy kommen, lege die App auf den Home-Bildschirm:</p>
        <IosInstallSteps />
      </div>
    );
  return (
    <div className="space-y-3">
      <p>Krankmeldungen, offene Dienste und neue Mitteilungen kommen auf Wunsch direkt auf dieses Gerät – auch wenn die App geschlossen ist. Was genau kommt, stellst du unter „Benachrichtigungen“ ein.</p>
      <div className="flex flex-wrap gap-2">
        {here.enabled ? (
          <span className="badge tone-success">
            <Check className="size-3.5" />
            Push ist eingeschaltet
          </span>
        ) : (
          <button type="button" className="btn-primary" onClick={() => enable.mutate()} disabled={enable.isPending || here.loading}>
            <BellRing className="size-4" />
            Push einschalten
          </button>
        )}
        <InstallAppButton />
      </div>
      <ErrorText error={enable.error} />
    </div>
  );
}

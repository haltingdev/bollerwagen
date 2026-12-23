/** Web push in the browser: register the service worker (public/sw.js), turn push on and off on this device. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { api, call } from '../api';

// --- Installing the app (Android, Chrome/Edge on a computer; Safari does not know the event) ---

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
let installEvent: InstallPromptEvent | null = null;
const installListeners = new Set<() => void>();
const setInstallEvent = (e: InstallPromptEvent | null) => {
  installEvent = e;
  installListeners.forEach((l) => l());
};

/** Call early: the browser offers the installation only once per page load */
function captureInstallPrompt() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // own button instead of the browser's bar
    setInstallEvent(e as InstallPromptEvent);
  });
  window.addEventListener('appinstalled', () => setInstallEvent(null));
}

/** `install` is null while the browser offers no installation (already installed, Safari, …) */
export function useInstallApp() {
  const event = useSyncExternalStore(
    (l) => {
      installListeners.add(l);
      return () => installListeners.delete(l);
    },
    () => installEvent,
  );
  if (!event) return { install: null };
  return {
    install: async () => {
      await event.prompt();
      const { outcome } = await event.userChoice;
      // The event can only be used once
      setInstallEvent(null);
      return outcome === 'accepted';
    },
  };
}

export function registerServiceWorker(navigate: (path: string) => void) {
  captureInstallPrompt();
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js').catch(() => {}));
  // Notification tapped while the app is open: change the page without a reload
  navigator.serviceWorker.addEventListener('message', (e) => {
    const d = e.data as { type?: string; path?: string } | null;
    if (d?.type === 'navigate' && d.path?.startsWith('/')) navigate(d.path);
  });
}

/** Started as an app from the home screen */
export const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

// iPadOS reports itself as a Mac; the touchscreen gives it away
const isIOS = (ua = navigator.userAgent) => /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);

export type PushSupport = 'ok' | 'ios-install' | 'unsupported';

/** On iPhone/iPad push exists only for apps on the home screen (from iOS 16.4) */
export function pushSupport(): PushSupport {
  const apis = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (isIOS() && !isStandalone()) return 'ios-install';
  return apis ? 'ok' : 'unsupported';
}

/** e.g. "Safari auf iPhone", only for recognising it in the device list */
export function deviceLabel(ua = navigator.userAgent): string {
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : null;
  return `${isStandalone() ? 'App' : browser}${os ? ` auf ${os}` : ''}`;
}

function keyBytes(base64url: string) {
  const s = atob(base64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (base64url.length % 4)) % 4));
  return Uint8Array.from(s, (ch) => ch.charCodeAt(0));
}

async function currentSubscription() {
  if (pushSupport() !== 'ok') return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return (await reg?.pushManager.getSubscription()) ?? null;
}

export const useDevices = () => useQuery({ queryKey: ['push', 'devices'], queryFn: () => call(api.notifications.push.devices.$get()) });

/** State on this device: push is on if the browser has a subscription and the server knows it */
export function usePushHere() {
  const devices = useDevices();
  const sub = useQuery({ queryKey: ['push', 'subscription'], queryFn: async () => (await currentSubscription())?.endpoint ?? null });
  const permission = 'Notification' in window ? Notification.permission : 'denied';
  const endpoint = sub.data ?? null;
  return {
    support: pushSupport(),
    permission,
    enabled: !!endpoint && !!devices.data?.some((d) => d.endpoint === endpoint),
    /** this device in the server's list */
    current: devices.data?.find((d) => d.endpoint === endpoint) ?? null,
    endpoint,
    devices,
    loading: devices.isPending || sub.isPending,
  };
}

export function usePushActions() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['push'] });
  return {
    enable: useMutation({
      mutationFn: async () => {
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') throw new Error('Benachrichtigungen sind für diese Seite im Browser blockiert. Du kannst sie in den Einstellungen des Browsers erlauben.');
        const reg = (await navigator.serviceWorker.getRegistration('/')) ?? (await navigator.serviceWorker.register('/sw.js'));
        await navigator.serviceWorker.ready;
        const { publicKey } = await call(api.notifications.push.key.$get());
        const applicationServerKey = keyBytes(publicKey);
        let sub = await reg.pushManager.getSubscription();
        // subscription with another key (e.g. after the instance moved): subscribe again
        const oldKey = sub?.options.applicationServerKey;
        if (sub && oldKey && !new Uint8Array(oldKey).every((b, i) => b === applicationServerKey[i])) {
          await sub.unsubscribe();
          sub = null;
        }
        sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
        const json = sub.toJSON();
        await call(api.notifications.push.devices.$post({ json: { endpoint: json.endpoint!, keys: { p256dh: json.keys!.p256dh!, auth: json.keys!.auth! }, label: deviceLabel() } }));
      },
      onSettled: refresh,
    }),
    disable: useMutation({
      mutationFn: async () => {
        const sub = await currentSubscription();
        if (!sub) return;
        await call(api.notifications.push.devices.remove.$post({ json: { endpoint: sub.endpoint } }));
        await sub.unsubscribe();
      },
      onSettled: refresh,
    }),
    setDiscreet: useMutation({
      mutationFn: (v: { id: number; discreet: boolean }) => call(api.notifications.push.devices[':id'].$patch({ param: { id: String(v.id) }, json: { discreet: v.discreet } })),
      onSettled: refresh,
    }),
    remove: useMutation({
      mutationFn: (id: number) => call(api.notifications.push.devices.remove.$post({ json: { id } })),
      onSettled: refresh,
    }),
    test: useMutation({ mutationFn: () => call(api.notifications.push.test.$post()), onSettled: refresh }),
  };
}

/** On sign-out: stop push on this device, so that the next person on a shared device sees nothing of others */
export async function unsubscribeOnLogout() {
  try {
    const sub = await currentSubscription();
    if (!sub) return;
    await Promise.race([call(api.notifications.push.devices.remove.$post({ json: { endpoint: sub.endpoint } })), new Promise((r) => setTimeout(r, 2000))]);
    await sub.unsubscribe();
  } catch {
    // signing out must not fail because of this; the server cleans up dead subscriptions itself
  }
}

/** Number of unread notifications on the app icon (where the browser can do it) */
export function setAppBadge(unread: number) {
  const nav = navigator as { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  if (!isStandalone() || !nav.setAppBadge) return;
  void (unread > 0 ? nav.setAppBadge(unread) : nav.clearAppBadge?.())?.catch(() => {});
}

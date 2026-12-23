/*
 * Service worker of the app (PWA): shows web push, opens the matching page on tap, and a notice when offline.
 * Caches nothing on purpose: the data is personal.
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: event.data ? event.data.text() : '' };
  }
  // Safari requires a visible notification for every push
  event.waitUntil(
    self.registration.showNotification(data.title || 'Neue Benachrichtigung', {
      body: data.body || undefined,
      tag: data.tag || undefined,
      icon: '/icon-192.png',
      lang: 'de',
      data: { url: data.url || '/benachrichtigungen' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin);
  if (url.origin !== self.location.origin) return;
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const win = wins.find((w) => new URL(w.url).origin === self.location.origin);
      if (win) {
        await win.focus();
        // The app changes the page itself (without a reload), see lib/push.ts
        win.postMessage({ type: 'navigate', path: url.pathname + url.search + url.hash });
        return;
      }
      await self.clients.openWindow(url.href);
    })(),
  );
});

// The browser renewed the subscription (rare): register the new one with the server while the session is valid
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const key = event.oldSubscription?.options?.applicationServerKey;
      const sub = event.newSubscription ?? (key ? await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }) : null);
      if (!sub) return;
      const json = sub.toJSON();
      await fetch('/api/notifications/push/devices', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys }),
      });
      if (event.oldSubscription) {
        await fetch('/api/notifications/push/devices/remove', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ endpoint: event.oldSubscription.endpoint }),
        });
      }
    })().catch(() => {}),
  );
});

const OFFLINE_PAGE = `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Keine Verbindung</title><meta name="theme-color" content="#077464">
<style>body{font-family:system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#f8fafc;color:#0f172a}
main{max-width:22rem;padding:2rem;text-align:center}h1{font-size:1.15rem;margin:1rem 0 .5rem}
p{color:#475569;line-height:1.5;margin:0 0 1.25rem}button{font:inherit;font-weight:600;color:#fff;background:#077464;border:0;border-radius:.5rem;padding:.6rem 1.1rem}</style></head>
<body><main><h1>Keine Verbindung</h1><p>Die Kita-App braucht Internet. Sobald du wieder online bist, geht es weiter.</p>
<button onclick="location.reload()">Erneut versuchen</button></main></body></html>`;

// Page loads only: without a network, show a notice instead of the browser's error page
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request).catch(() => new Response(OFFLINE_PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } })));
});

// Only for reminder notifications: their Done / Snooze buttons and clicks.
// It does not cache or intercept anything.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const { id, url } = e.notification.data || {};
  const action = e.action || 'open';
  e.waitUntil(
    (async () => {
      const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const tab = tabs.find((c) => new URL(c.url).origin === self.location.origin);
      if (tab) {
        tab.postMessage({ type: 'reminder', action, id });
        if (action === 'open') await tab.focus();
      } else if (url) {
        await self.clients.openWindow(action === 'open' ? url : `${url}?reminder=${action}`);
      }
    })(),
  );
});

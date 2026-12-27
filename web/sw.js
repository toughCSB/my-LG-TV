// Only the generic offline document and its public retry script are stored. No account, QR, control,
// viewing history, video response or navigation URL may enter Cache Storage.
const cacheName = 'mytv-offline-v3';
const fallback = '/offline.html';
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const page = await fetch(fallback, { cache: 'no-store', credentials: 'omit', redirect: 'error' });
    if (!page.ok || !page.headers.get('content-type')?.startsWith('text/html')) throw Error('offline page');
    const script = await fetch('/install.js', {cache:'no-store',credentials:'omit',redirect:'error'});
    if (!script.ok || !script.headers.get('content-type')?.includes('javascript')) throw Error('offline script');
    const cache = await caches.open(cacheName);
    await cache.put(fallback, page);
    await cache.put('/install.js?offline', script);
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('mytv-offline-') && key !== cacheName) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method === 'GET' && req.url === self.location.origin + '/install.js?offline') {
    event.respondWith((async () => (await caches.open(cacheName)).match('/install.js?offline'))());
    return;
  }
  if (req.method !== 'GET' || req.mode !== 'navigate') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname !== '/') return;
  event.respondWith((async () => {
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 6000);
    try {
      const page = await fetch(req, { signal:abort.signal, cache:'no-store' });
      if (page.status < 500) return page;
    } catch {
      // The NAS cannot be reached from outside the home network.
    } finally {
      clearTimeout(timeout);
    }
    return (await caches.open(cacheName)).match(fallback);
  })());
});
self.addEventListener('push', (event) => {
  const request = event.data?.json() || {};
  event.waitUntil(
    self.registration.showNotification('MyTV 매니저', {
      body: request.body || '관리 화면에서 승인 요청을 확인하세요.',
      tag: request.id || 'view-request',
      icon: '/mytv-192.png',
    })
  );
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(clients.openWindow('/#home'));
});

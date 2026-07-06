// Tabiyat service worker — minimal but real.
//
// Scope: caches the static app shell (this single-page app's HTML/CSS/JS is
// all in one file, plus the icons/manifest) so the app still opens offline.
// API calls (/api/...) are intentionally NOT cached — medicines, prices,
// cart, and orders must always come from the live backend, never stale
// offline data. This is also a baseline requirement for Android's Trusted
// Web Activity / PWABuilder packaging (a fetch handler + manifest are what
// make the app "installable").
const CACHE_NAME = 'tabiyat-shell-v1';
const SHELL_ASSETS = [
  '/',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Never cache API calls — always go to the network for live data.
  if (url.pathname.startsWith('/api/')) return;

  // Network-first for the app shell, falling back to cache when offline.
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {});
        return response;
      })
      .catch(() => caches.match(event.request).then((cached) => cached || caches.match('/')))
  );
});

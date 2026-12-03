const CACHE_NAME = 'netchat-web-shell-v1';
const SHELL_ASSETS = [
  '/manifest.json',
  '/favicon.svg',
  '/logo.svg',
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
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Never cache APK downloads, version manifests, Firebase/Google APIs, or Supabase APIs
  if (
    url.origin !== self.location.origin ||
    url.pathname === '/Netchat.apk' ||
    url.pathname === '/version.json' ||
    url.pathname.startsWith('/__/')
  ) {
    return;
  }

  // Network-first for navigation & JS/CSS, cache fallback for icons/static assets
  event.respondWith(
    fetch(request)
      .then((res) => {
        if (res && res.status === 200 && SHELL_ASSETS.includes(url.pathname)) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(request))
  );
});

// Dieting Bondhu Service Worker — instant-boot offline-first & low-data strategy
const CACHE_NAME = 'db-v25';
const FONT_CACHE = 'db-fonts-v1';
const ASSETS = [
  '/',
  '/index.html',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/manifest.json'
];
let lowDataMode = false;

self.addEventListener('message', e => {
  if (!e.data) return;
  if (e.data.type === 'SKIP_WAITING') self.skipWaiting();
  if (e.data.type === 'LOW_DATA') lowDataMode = !!e.data.value;
});

// Install: pre-cache core shell & activate immediately without waiting
self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(
    caches.open(CACHE_NAME).then(c =>
      Promise.all(
        ASSETS.map(url =>
          fetch(new Request(url, { cache: 'reload' }))
            .then(res => (res && res.ok ? c.put(url, res) : null))
            .catch(() => c.add(url).catch(() => null))
        )
      )
    )
  );
});

// Activate: clean up outdated caches & claim all open clients immediately
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME && k !== FONT_CACHE).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// Fetch handler
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (!/^https?:$/i.test(url.protocol)) return;

  // 0. Version check: strictly bypass caching (skip in low data mode)
  if (url.pathname === '/version.json') {
    if (lowDataMode) {
      e.respondWith(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
      return;
    }
    e.respondWith(fetch(e.request, { cache: 'no-store' }));
    return;
  }

  // 1. Google Fonts: Cache-first (skip remote download in low data mode)
  if (url.hostname.includes('fonts.googleapis.com') || url.hostname.includes('fonts.gstatic.com')) {
    e.respondWith(
      caches.open(FONT_CACHE).then(cache =>
        cache.match(e.request).then(cached => {
          if (cached) return cached;
          if (lowDataMode) {
            return new Response('', { status: 200, headers: { 'Content-Type': 'text/css' } });
          }
          return fetch(e.request).then(res => {
            if (res && res.status === 200) cache.put(e.request, res.clone());
            return res;
          }).catch(() => new Response('', { status: 200, headers: { 'Content-Type': 'text/css' } }));
        })
      )
    );
    return;
  }

  // 2. HTML navigation requests (/, /index.html): Instant Cache-First + Background Revalidation!
  // Prevents offline / slow-data black screens completely by serving cached shell in <5ms.
  if (e.request.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html') {
    e.respondWith(
      caches.open(CACHE_NAME).then(async cache => {
        const cached =
          (await cache.match(e.request, { ignoreSearch: true })) ||
          (await cache.match('/index.html')) ||
          (await cache.match('/'));

        const revalidate = () =>
          fetch(e.request).then(res => {
            if (res && res.status === 200) {
              cache.put('/index.html', res.clone());
              cache.put('/', res.clone());
            }
            return res;
          }).catch(() => null);

        if (cached) {
          if (!lowDataMode) e.waitUntil(revalidate());
          return cached;
        }
        const netRes = await revalidate();
        return netRes || (await caches.match('/index.html')) || Response.error();
      })
    );
    return;
  }

  // 3. Same-origin assets (icons, manifest): Cache-First / Stale-While-Revalidate (ignoreSearch fallback for ?v=...)
  if (url.origin === location.origin) {
    e.respondWith(
      caches.open(CACHE_NAME).then(async cache => {
        const cached =
          (await cache.match(e.request)) ||
          (await cache.match(e.request, { ignoreSearch: true }));
        const netFetch = fetch(e.request).then(res => {
          if (res && res.status === 200) {
            cache.put(e.request, res.clone());
            cache.put(url.pathname, res.clone());
          }
          return res;
        }).catch(() => null);

        if (cached) {
          if (!lowDataMode) e.waitUntil(netFetch);
          return cached;
        }
        return (await netFetch) || Response.error();
      })
    );
    return;
  }

  // 4. Any external requests: Network with cache fallback
  e.respondWith(
    fetch(e.request).catch(() => caches.match(e.request))
  );
});

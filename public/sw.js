/* NOVEXIA — Versioned Service Worker (Safe Fintech Caching Policy)
 * - NEVER caches /api/* or any private/authenticated/financial data.
 * - NEVER interrupts active financial transactions (waits for explicit UPDATE_NOW).
 * - NEVER clears IndexedDB, cookies, localStorage, login sessions, or wallet backups.
 */
const SW_VERSION = '2.0.0';
const CACHE_NAME = `novexia-static-v${SW_VERSION}`;
const PRECACHE_URLS = [
  '/manifest.webmanifest',
  '/icon.svg',
  '/favicon.ico',
  '/favicon-32x32.png',
  '/apple-touch-icon.png',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
];

const NEVER_CACHE_HOST_PATTERNS = [
  /trongrid\.io/i,
  /tronscan\.org/i,
  /binance\.vision/i,
  /twelvedata\.com/i,
  /googleapis\.com/i,
  /firebase/i,
  /identitytoolkit/i,
];

function shouldBypassCache(request) {
  if (request.method !== 'GET') return true;
  if (request.headers.get('authorization')) return true;
  const url = new URL(request.url);
  if (url.pathname.startsWith('/api/')) return true;
  if (url.pathname === '/sw.js' || url.pathname.endsWith('/manifest.webmanifest')) return true;
  if (NEVER_CACHE_HOST_PATTERNS.some((re) => re.test(url.hostname))) return true;
  if (url.origin !== self.location.origin) return true;
  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS).catch(() => undefined))
      // Intentionally do NOT call skipWaiting() here so active transactions are never interrupted.
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('novexia-static-') && k !== CACHE_NAME)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'GET_VERSION' && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ version: SW_VERSION, cacheName: CACHE_NAME });
    return;
  }
  if (data.type === 'UPDATE_NOW') {
    self.skipWaiting();
    return;
  }
  if (data.type === 'CLEAR_CACHES_AND_RELOAD') {
    event.waitUntil(
      caches
        .keys()
        .then((keys) =>
          Promise.all(keys.filter((k) => k.startsWith('novexia-')).map((k) => caches.delete(k))),
        )
        .then(() =>
          self.clients.matchAll({ type: 'window' }).then((clients) => {
            for (const client of clients) {
              client.postMessage({ type: 'CACHES_CLEARED', version: SW_VERSION });
            }
          }),
        ),
    );
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (shouldBypassCache(req)) return;

  // Navigation requests: Network-first with graceful cached fallback for offline resilience.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(async () => {
        const cached = await caches.match('/');
        return cached || new Response('Offline — please reconnect to access NOVEXIA.', { status: 503 });
      }),
    );
    return;
  }

  // Static same-origin assets only (scripts, styles, icons, fonts, images): stale-while-revalidate.
  const dest = req.destination;
  if (['script', 'style', 'image', 'font', 'manifest'].includes(dest)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        const networkPromise = fetch(req)
          .then((res) => {
            if (res && res.status === 200 && res.type === 'basic') {
              cache.put(req, res.clone()).catch(() => undefined);
            }
            return res;
          })
          .catch(() => cached);
        return cached || networkPromise;
      }),
    );
  }
});

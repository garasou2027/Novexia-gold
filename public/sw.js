/* NOVEXIA — Versioned Service Worker (Safe Fintech Caching Policy)
 * - NEVER caches /api/*, Vite dev modules (/src/*, /node_modules/*, /@vite/*), or private/financial data.
 * - Uses Network-First for HTML, scripts, and styles so ES module exports can NEVER go stale after updates.
 * - NEVER clears IndexedDB, cookies, localStorage, login sessions, or wallet backups.
 */
const SW_VERSION = '2.1.0';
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
  /^localhost$/i,
  /^127\.0\.0\.1$/,
  /^ais-dev-/i,
];

const NEVER_CACHE_PATH_PREFIXES = [
  '/api/',
  '/src/',
  '/@vite/',
  '/@fs/',
  '/@id/',
  '/node_modules/',
  '/assets/aistudio/',
];

function shouldBypassCache(request) {
  if (request.method !== 'GET') return true;
  if (request.headers.get('authorization')) return true;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return true;
  if (url.pathname === '/sw.js' || url.pathname.endsWith('/manifest.webmanifest')) return true;
  if (NEVER_CACHE_PATH_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) return true;
  if (NEVER_CACHE_HOST_PATTERNS.some((re) => re.test(url.hostname))) return true;
  if (url.search && /[?&](v|t|import|url|worker)=?/i.test(url.search)) return true;
  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS).catch(() => undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('novexia-') && k !== CACHE_NAME)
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
      fetch(req, { cache: 'no-store' }).catch(async () => {
        const cached = await caches.match('/');
        return cached || new Response('Offline — please reconnect to access NOVEXIA.', { status: 503 });
      }),
    );
    return;
  }

  // Scripts & styles: strictly Network-first so updated bundles NEVER clash with stale exports.
  const dest = req.destination;
  if (dest === 'script' || dest === 'style') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.status === 200 && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy).catch(() => undefined));
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match(req);
          return cached || Response.error();
        }),
    );
    return;
  }

  // Static images, fonts, manifests only: stale-while-revalidate.
  if (['image', 'font', 'manifest'].includes(dest)) {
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

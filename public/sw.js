/* Keeps the app's pages and scripts on this computer so they open without the network.
   API data is handled separately (src/lib/offline). Bump VERSION to drop old copies. */
const VERSION = 'v1';
const STATIC = 'gaj-static-' + VERSION; // hashed build files: never change
const PAGES = 'gaj-pages-' + VERSION; // pages, page data and public files: network first

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const k of await caches.keys()) {
        if (k.startsWith('gaj-') && !k.endsWith(VERSION)) await caches.delete(k);
      }
      await self.clients.claim();
    })()
  );
});

// A page and its client-side-navigation data share one URL, so give each its own key.
function pageKey(req, url) {
  const kind = req.headers.get('RSC') ? 'rsc' : 'html';
  return new Request(url.origin + url.pathname + '?__sw=' + kind);
}

async function cacheFirst(req) {
  const cache = await caches.open(STATIC);
  const hit = await cache.match(req, { ignoreSearch: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

async function networkFirst(req, url) {
  const cache = await caches.open(PAGES);
  const isPage = req.mode === 'navigate' || req.headers.get('RSC');
  const key = isPage ? pageKey(req, url) : req;
  try {
    const res = await withTimeout(fetch(req), 6000);
    // A redirect (for example to /login) or an error is not a page worth keeping.
    if (res.ok && !res.redirected) cache.put(key, res.clone());
    return res;
  } catch (e) {
    const hit = await cache.match(key, { ignoreVary: true });
    if (hit) return hit;
    if (req.mode === 'navigate') {
      return new Response(
        '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
          '<title>Offline</title><body style="font-family:sans-serif;padding:2rem"><h2>This page is not saved for offline use yet</h2>' +
          '<p>Open it once while online, or switch to Offline mode while online so it is saved.</p>',
        { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    }
    throw e;
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // data: handled by the page
  if (url.pathname.startsWith('/_next/static/')) return event.respondWith(cacheFirst(req));
  if (url.pathname.startsWith('/_next/')) return; // image optimiser, dev hot reload
  if (url.pathname === '/sw.js') return;
  event.respondWith(networkFirst(req, url));
});

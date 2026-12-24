// Runs in the background so Ping opens and works without signal.
//
// IMPORTANT: after changing ANY file, increase VERSION by one. Phones keep
// using the old copy until this number changes.
const VERSION = 12;

const APP_CACHE = `ping-app-${VERSION}`;
const TILE_CACHE = 'ping-tiles-v1'; // same name as in js/map.js
const APP_FILES = [
  './',
  './index.html',
  './style.css',
  './manifest.webmanifest',
  './js/app.js',
  './js/arrowcheck.js',
  './js/compass.js',
  './js/geo.js',
  './js/help.js',
  './js/location.js',
  './js/map.js',
  './js/net.js',
  './js/places.js',
  './js/share.js',
  './js/storage.js',
  './vendor/leaflet.css',
  './vendor/leaflet.js',
  './vendor/magvar.js',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

// Pictures behind the start screen. Kept once seen, not downloaded in advance.
const PLACE_CACHE = 'ping-places-v1'; // same name as in js/places.js

const TILE_HOST = 'tile.openstreetmap.org';
const TILE_FRESH_MS = 7 * 24 * 60 * 60 * 1000;
const TILE_WAIT_MS = 8000;
const MAX_TILES = 800;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(APP_CACHE);
    await cache.addAll(APP_FILES.map((file) => new Request(file, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('ping-app-') && name !== APP_CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.hostname === TILE_HOST) {
    event.respondWith(tile(event));
  } else if (url.origin === location.origin && url.pathname.includes('/places/')) {
    event.respondWith(placePicture(event));
  } else if (url.origin === location.origin && !url.pathname.endsWith('/online.txt')) {
    event.respondWith(appFile(request));
  }
});

async function placePicture(event) {
  const cache = await caches.open(PLACE_CACHE);
  const saved = await cache.match(event.request.url);
  if (saved) return saved;
  const reply = await fetch(event.request);
  if (reply.ok) event.waitUntil(cache.put(event.request.url, reply.clone()).catch(() => {}));
  return reply;
}

async function appFile(request) {
  const cache = await caches.open(APP_CACHE);
  const saved = await cache.match(request, { ignoreSearch: true });
  return saved || fetch(request);
}

// Only map pictures the person has actually looked at are kept.
// OpenStreetMap's rules don't allow downloading whole areas in advance.
async function tile(event) {
  const { request } = event;
  const cache = await caches.open(TILE_CACHE);
  const saved = await cache.match(request.url);
  const age = saved ? Date.now() - Number(saved.headers.get('x-saved-at')) : Infinity;
  if (age < TILE_FRESH_MS) return saved;

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TILE_WAIT_MS);
  try {
    const reply = await fetch(request, { signal: abort.signal });
    if (!reply.ok) return saved || reply;
    const picture = await reply.blob();
    const headers = { 'content-type': 'image/png', 'x-saved-at': String(Date.now()) };
    event.waitUntil(keepTile(cache, request.url, new Response(picture, { headers })));
    return new Response(picture, { headers });
  } catch {
    return saved || Response.error();
  } finally {
    clearTimeout(timer);
  }
}

async function keepTile(cache, url, response) {
  try {
    await cache.put(url, response);
    const all = await cache.keys(); // oldest first
    await Promise.all(all.slice(0, Math.max(0, all.length - MAX_TILES)).map((k) => cache.delete(k)));
  } catch { /* phone storage is full; the map still works online */ }
}

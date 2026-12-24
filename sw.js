// Runs in the background so Ping opens and works without signal.
// The map is kept separately, by js/tiles.js.
//
// IMPORTANT: after changing ANY file, increase VERSION by one. Phones keep
// using the old copy until this number changes.
const VERSION = 24;

const APP_CACHE = `ping-app-${VERSION}`;
const APP_FILES = [
  './',
  './index.html',
  './style.css',
  './manifest.webmanifest',
  './js/aloud.js',
  './js/app.js',
  './js/arrowcheck.js',
  './js/background.js',
  './js/checkphone.js',
  './js/compass.js',
  './js/dom.js',
  './js/geo.js',
  './js/guide.js',
  './js/help.js',
  './js/live.js',
  './js/location.js',
  './js/map.js',
  './js/mapstyle.js',
  './js/meetup.js',
  './js/messages.js',
  './js/net.js',
  './js/places.js',
  './js/screens.js',
  './js/settings.js',
  './js/share.js',
  './js/stops.js',
  './js/storage.js',
  './js/tiles.js',
  './js/voice.js',
  './js/wording.js',
  './js/screens/find.js',
  './js/screens/live.js',
  './js/screens/meet.js',
  './js/screens/note.js',
  './js/screens/receive.js',
  './js/screens/save.js',
  './js/screens/send.js',
  './js/screens/settings.js',
  './js/screens/start.js',
  './vendor/maplibre.css',
  './vendor/maplibre.js',
  './vendor/maplibre-worker.js',
  './vendor/magvar.js',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

// Pictures behind the start screen. Kept once seen, not downloaded in advance.
const PLACE_CACHE = 'ping-places-v1'; // same name as in js/places.js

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
    await caches.delete('ping-tiles-v1'); // the old picture map
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin === location.origin && url.pathname.includes('/places/')) {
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

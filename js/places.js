// Famous places shown behind the start screen, purely for looks.
// The 3D pictures in places/ are made by the scripts in tools/.
const PLACE_CACHE = 'ping-places-v1'; // same name as in sw.js

export const PLACES = [
  { name: 'Eiffel Tower, Paris', picture: 'paris' },
  { name: 'Empire State Building, New York', picture: 'new-york' },
  { name: 'Big Ben, London', picture: 'london' },
  { name: 'Tokyo Tower, Tokyo', picture: 'tokyo' },
  { name: 'Sagrada Família, Barcelona', picture: 'barcelona' },
  { name: 'Transamerica Pyramid, San Francisco', picture: 'san-francisco' },
  { name: 'Royal Palace, Amsterdam', picture: 'amsterdam' },
  { name: 'Opera House, Sydney', picture: 'sydney' },
  { name: 'Maracanã Stadium, Rio de Janeiro', picture: 'rio' },
  { name: 'Pyramids of Giza, Egypt', picture: 'giza' },
  { name: 'Colosseum, Rome', picture: 'rome' },
  { name: 'Hagia Sophia, Istanbul', picture: 'istanbul' },
];

const SLOW_MS = 4000;
export const pictureUrl = (place) => new URL(`places/${place.picture}.webp`, document.baseURI).href;
const shuffle = (list) => [...list].sort(() => Math.random() - 0.5);

async function savedPlaces() {
  try {
    const cache = await caches.open(PLACE_CACHE);
    const urls = new Set((await cache.keys()).map((r) => r.url));
    return PLACES.filter((p) => urls.has(pictureUrl(p)));
  } catch {
    return [];
  }
}

async function load(place) {
  const img = new Image();
  img.src = pictureUrl(place);
  await img.decode();
  return place;
}

/**
 * Picks a place other than the last one and waits until its picture is ready.
 * With little or no signal, uses one seen before. Returns null if there's none.
 */
export async function nextPlace(last) {
  const saved = shuffle((await savedPlaces()).filter((p) => p !== last));
  if (navigator.onLine) {
    const fresh = shuffle(PLACES.filter((p) => p !== last))[0];
    const slow = new Promise((_, reject) => {
      if (saved.length) setTimeout(reject, SLOW_MS);
    });
    try {
      return await Promise.race([load(fresh), slow]);
    } catch { /* fall through to one we already have */ }
  }
  for (const place of [...saved, last]) {
    if (!place) continue;
    try { return await load(place); } catch { /* try the next */ }
  }
  return null;
}

/** On the very first visit sw.js isn't running yet, so keep the picture here. */
export async function keepPicture(place) {
  try {
    const cache = await caches.open(PLACE_CACHE);
    if (!(await cache.match(pictureUrl(place)))) await cache.add(pictureUrl(place));
  } catch { /* no room or no signal; it's only decoration */ }
}

// Fetches the map's building blocks and keeps the ones already used, so the
// map still works without signal. Data: OpenFreeMap (free, no key needed),
// made from OpenStreetMap.
//
// The map comes in squares ("tiles"). The most detailed ones are about 1.5 km
// wide in the UK and stay sharp however far you zoom in.

const HOST = 'https://tiles.openfreemap.org';
const CACHE = 'ping-map-v1';
const MAX_ZOOM = 14;
const MAX_TILES = 200;
const FRESH_MS = 30 * 24 * 60 * 60 * 1000;
const GIVE_UP_MS = 12000;

export const TILE_MAX_ZOOM = MAX_ZOOM;
const tileUrl = (z, x, y) => `${HOST}/planet/latest/${z}/${x}/${y}.pbf`;

/** From this phone if we have it, otherwise from the internet. */
async function get(url, freshMs, signal) {
  const cache = await caches.open(CACHE).catch(() => null);
  const saved = await cache?.match(url).catch(() => null);
  const age = saved ? Date.now() - Number(saved.headers.get('x-saved-at')) : Infinity;
  if (age < freshMs) return saved.arrayBuffer();

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), GIVE_UP_MS);
  const cancel = () => abort.abort();
  signal?.addEventListener('abort', cancel);
  try {
    const reply = await fetch(url, { signal: abort.signal });
    if (!reply.ok) throw new Error(`Map server said ${reply.status}`);
    const data = await reply.arrayBuffer();
    cache?.put(url, new Response(data.slice(0), { headers: { 'x-saved-at': String(Date.now()) } }))
      .then(() => tidy(cache)).catch(() => {}); // phone storage full: the map still works online
    return data;
  } catch (error) {
    if (saved) return saved.arrayBuffer();
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

async function tidy(cache) {
  const tiles = (await cache.keys()).filter((k) => k.url.includes('/planet/')); // oldest first
  await Promise.all(tiles.slice(0, Math.max(0, tiles.length - MAX_TILES)).map((k) => cache.delete(k)));
}

/** Answers the map's requests: ping://tile/z/x/y and ping://font/name/range */
export async function answerMap({ url }, { signal } = {}) {
  const [, kind, ...parts] = /^ping:\/\/(tile|font)\/(.*)$/.exec(url) ?? [];
  if (kind === 'tile') return { data: await get(tileUrl(...parts[0].split('/')), FRESH_MS, signal) };
  try {
    return { data: await get(`${HOST}/fonts/${parts[0]}.pbf`, Infinity, signal) };
  } catch {
    return { data: new ArrayBuffer(0) }; // no lettering is better than no map
  }
}

/** The tiles covering everything within `metres` of a place, at one zoom. */
export function tilesAround({ lat, lng }, metres, z = MAX_ZOOM) {
  const count = 2 ** z;
  const dLat = metres / 111195;
  const dLng = dLat / Math.max(0.01, Math.cos((lat * Math.PI) / 180));
  const column = (l) => Math.floor(((l + 180) / 360) * count);
  const row = (l) => {
    const r = (Math.max(-85, Math.min(85, l)) * Math.PI) / 180;
    return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * count);
  };
  const list = [];
  for (let x = column(lng - dLng); x <= column(lng + dLng); x++) {
    for (let y = row(lat + dLat); y <= row(lat - dLat); y++) list.push([z, ((x % count) + count) % count, y]);
  }
  return list;
}

/**
 * Keeps the map around a spot, so it's there on the way back without signal.
 * About 1 km around it in detail, and a few wider views for zooming out.
 * Returns false if some of it couldn't be fetched.
 */
const mapToKeep = (spot) => {
  const metres = navigator.connection?.saveData ? 0 : 1000;
  return [MAX_ZOOM, 13, 12, 11, 10, 8].flatMap((z) => tilesAround(spot, metres, z));
};
export async function keepMapAround(spot) {
  const wanted = mapToKeep(spot);
  const results = await Promise.allSettled(wanted.map(([z, x, y]) => get(tileUrl(z, x, y), FRESH_MS)));
  return results.every((one) => one.status === 'fulfilled');
}

/** How much of the map around a spot is on this phone: { kept, wanted } */
export async function countKeptMap(spot) {
  const wanted = mapToKeep(spot);
  const cache = await caches.open(CACHE);
  const found = await Promise.all(wanted.map(([z, x, y]) => cache.match(tileUrl(z, x, y))));
  return { kept: found.filter(Boolean).length, wanted: wanted.length };
}

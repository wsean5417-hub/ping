// The small backup map. Uses Leaflet (loaded in index.html as window.L) and
// OpenStreetMap pictures ("tiles"). Tiles already seen are kept by sw.js.

const TILE_SIZE = 256;
const MAX_ZOOM = 19;
const TILE_CACHE = 'ping-tiles-v1'; // same name as in sw.js
const tileUrl = (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;

async function isSaved(url) {
  try {
    const cache = await caches.open(TILE_CACHE);
    return Boolean(await cache.match(url));
  } catch {
    return false;
  }
}

/** One picture inside a tile, positioned and sized in pixels. */
function addPicture(tile, url, left, top, size) {
  return new Promise((resolve, reject) => {
    const img = document.createElement('img');
    img.alt = '';
    img.crossOrigin = 'anonymous'; // lets sw.js keep a proper copy
    img.style.cssText =
      `position:absolute;left:${left}px;top:${top}px;width:${size}px;height:${size}px;max-width:none`;
    img.onload = resolve;
    img.onerror = () => { img.remove(); reject(new Error('tile')); };
    img.src = url;
    tile.append(img);
  });
}

/**
 * No signal and this exact tile was never seen? Fill in from saved tiles at
 * other zoom levels: smaller ones shrunk, or a bigger one enlarged.
 */
async function fillFromSaved(tile, { x, y, z }) {
  for (let n = 1; n <= 2; n++) {
    const count = 2 ** n;
    const size = TILE_SIZE / count;
    const found = [];
    for (let i = 0; i < count; i++) {
      for (let j = 0; j < count; j++) {
        const url = tileUrl(z + n, x * count + i, y * count + j);
        if (z + n <= MAX_ZOOM && (await isSaved(url))) found.push([url, i * size, j * size]);
      }
    }
    if (found.length) {
      await Promise.allSettled(found.map(([url, l, t]) => addPicture(tile, url, l, t, size)));
      return;
    }
  }
  for (let n = 1; n <= 5 && z - n >= 0; n++) {
    const count = 2 ** n;
    const url = tileUrl(z - n, Math.floor(x / count), Math.floor(y / count));
    if (await isSaved(url)) {
      await addPicture(
        tile, url,
        -(x % count) * TILE_SIZE, -(y % count) * TILE_SIZE, TILE_SIZE * count,
      ).catch(() => {});
      return;
    }
  }
}

function createTileLayer(L) {
  const Layer = L.GridLayer.extend({
    createTile(coords, done) {
      const tile = document.createElement('div');
      tile.style.overflow = 'hidden';
      const count = 2 ** coords.z;
      const spot = { z: coords.z, x: ((coords.x % count) + count) % count, y: coords.y };
      addPicture(tile, tileUrl(spot.z, spot.x, spot.y), 0, 0, TILE_SIZE)
        .catch(() => { this.hasGaps = true; return fillFromSaved(tile, spot); })
        .finally(() => done(null, tile));
      return tile;
    },
  });
  return new Layer({
    maxZoom: MAX_ZOOM,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  });
}

export function createMap(element) {
  const L = window.L;
  if (!L) return null; // map failed to load; arrow and distance still work

  const map = L.map(element, {
    zoomControl: false, attributionControl: true, maxZoom: MAX_ZOOM,
    dragging: false, touchZoom: false, doubleClickZoom: false,
    scrollWheelZoom: false, boxZoom: false, keyboard: false,
  }).setView([0, 0], 2);
  map.attributionControl.setPrefix(false);
  const tiles = createTileLayer(L);
  L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
  const zoomButtons = L.control.zoom({ position: 'topleft' });

  const pin = (className, html) =>
    L.divIcon({ className: '', html: `<div class="${className}">${html}</div>`, iconSize: [0, 0] });
  const spotPin = L.marker([0, 0], {
    icon: pin('pin-spot', '<span>Your spot</span>'), interactive: false, keyboard: false,
  });
  const herePin = L.marker([0, 0], {
    icon: pin('pin-here', '<span>You</span>'), interactive: false, keyboard: false, zIndexOffset: 500,
  });
  const hereCircle = L.circle([0, 0], { radius: 1, interactive: false, className: 'here-circle' });

  let spot = null;
  let here = null;
  let userMoved = false;

  function fit() {
    if (!spot) return;
    const points = [[spot.lat, spot.lng]];
    if (here) points.push([here.lat, here.lng]);
    map.invalidateSize({ animate: false });
    map.fitBounds(points, { padding: [48, 48], maxZoom: 17, animate: false });
    // Only start fetching pictures once we know where to look.
    if (!map.hasLayer(tiles)) tiles.addTo(map);
  }
  map.on('dragstart', () => { userMoved = true; });

  return {
    show(nextSpot, nextHere) {
      const spotChanged = nextSpot !== spot;
      const hereAppeared = !here && nextHere;
      spot = nextSpot;
      here = nextHere;
      spotPin.setLatLng([spot.lat, spot.lng]).addTo(map);
      if (here) {
        herePin.setLatLng([here.lat, here.lng]).addTo(map);
        // Keep the two labels on opposite sides so they don't overlap.
        element.classList.toggle('you-above', here.lat > spot.lat);
        hereCircle.setLatLng([here.lat, here.lng]).setRadius(here.accuracy).addTo(map);
      } else {
        herePin.remove();
        hereCircle.remove();
      }
      if (spotChanged) userMoved = false;
      if (userMoved) return;
      // Re-frame only when needed, so the map doesn't twitch with every step.
      const view = map.getBounds().pad(-0.12);
      const visible = view.contains([spot.lat, spot.lng]) &&
        (!here || view.contains([here.lat, here.lng]));
      const pixels = here
        ? map.latLngToContainerPoint([here.lat, here.lng])
          .distanceTo(map.latLngToContainerPoint([spot.lat, spot.lng]))
        : Infinity;
      const tooSmall = pixels < 40 && map.getZoom() < 17;
      if (spotChanged || hereAppeared || !visible || tooSmall) fit();
    },
    recentre() {
      userMoved = false;
      fit();
    },
    /** The big map can be dragged and zoomed; the small one stays put. */
    setBig(big) {
      for (const way of ['dragging', 'touchZoom', 'doubleClickZoom', 'scrollWheelZoom']) {
        map[way][big ? 'enable' : 'disable']();
      }
      if (big) zoomButtons.addTo(map);
      else zoomButtons.remove();
      this.recentre();
    },
    /** Signal is back: fetch the pictures we couldn't get before. */
    retryGaps() {
      if (tiles.hasGaps) {
        tiles.hasGaps = false;
        tiles.redraw();
      }
    },
  };
}

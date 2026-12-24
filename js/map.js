// The map behind the arrow, and the backup if the compass is unreliable. Uses Leaflet (loaded in index.html as window.L) and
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
async function fillFromSaved(tile, { x, y, z }, tileSize) {
  for (let n = 1; n <= 2; n++) {
    const count = 2 ** n;
    const size = tileSize / count;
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
        -(x % count) * tileSize, -(y % count) * tileSize, tileSize * count,
      ).catch(() => {});
      return;
    }
  }
}

/**
 * sharp: on high-resolution screens, show the next zoom level's pictures at
 * half size. Crisp, but street names get small and it needs more downloads.
 */
function createTileLayer(L, { sharp = false } = {}) {
  const extraZoom = sharp && devicePixelRatio > 1.3 ? 1 : 0;
  const tileSize = TILE_SIZE / 2 ** extraZoom;
  const Layer = L.GridLayer.extend({
    createTile(coords, done) {
      const tile = document.createElement('div');
      tile.style.overflow = 'hidden';
      const z = coords.z + extraZoom;
      const count = 2 ** z;
      const spot = { z, x: ((coords.x % count) + count) % count, y: coords.y };
      addPicture(tile, tileUrl(spot.z, spot.x, spot.y), 0, 0, tileSize)
        .catch(() => { this.hasGaps = true; return fillFromSaved(tile, spot, tileSize); })
        .finally(() => done(null, tile));
      return tile;
    },
  });
  return new Layer({
    tileSize,
    maxZoom: MAX_ZOOM - extraZoom,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  });
}

const pinIcon = (L, className, label) => L.divIcon({
  className: '', html: `<div class="${className}"><span>${label}</span></div>`, iconSize: [0, 0],
});

/** A still, sharp map of one spot, for behind a card. Labels must be our own words. */
export function createBackdrop(element) {
  const L = window.L;
  if (!L) return null;

  const zoom = 17;
  const map = L.map(element, {
    zoomControl: false, dragging: false, touchZoom: false, doubleClickZoom: false,
    scrollWheelZoom: false, boxZoom: false, keyboard: false,
  }).setView([0, 0], zoom);
  map.attributionControl.setPrefix(false);
  const tiles = createTileLayer(L, { sharp: true });
  const marker = L.marker([0, 0], {
    icon: pinIcon(L, 'pin-spot', ''), interactive: false, keyboard: false,
  });

  return {
    /** covered: pixels hidden at the bottom, so the spot sits above them. */
    showSpot(spot, covered, label) {
      marker.setIcon(pinIcon(L, 'pin-spot', label));
      map.invalidateSize({ animate: false });
      const centre = map.project([spot.lat, spot.lng], zoom).add([0, covered / 2]);
      map.setView(map.unproject(centre, zoom), zoom, { animate: false });
      marker.setLatLng([spot.lat, spot.lng]).addTo(map);
      if (!map.hasLayer(tiles)) tiles.addTo(map);
    },
  };
}

/**
 * onMoved(true) when the person drags or zooms the map themselves,
 * onMoved(false) when it goes back to following them.
 */
export function createMap(element, onMoved = () => {}) {
  const L = window.L;
  if (!L) return null; // map failed to load; arrow and distance still work

  const map = L.map(element, {
    zoomControl: false, attributionControl: true, maxZoom: MAX_ZOOM, boxZoom: false,
  }).setView([0, 0], 2);
  map.attributionControl.setPrefix(false);
  const tiles = createTileLayer(L);
  L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);

  const spotPin = L.marker([0, 0], {
    icon: pinIcon(L, 'pin-spot', 'Your spot'), interactive: false, keyboard: false,
  });
  const herePin = L.marker([0, 0], {
    icon: pinIcon(L, 'pin-here', 'You'), interactive: false, keyboard: false, zIndexOffset: 500,
  });
  const hereCircle = L.circle([0, 0], { radius: 1, interactive: false, className: 'here-circle' });

  let spot = null;
  let here = null;
  let userMoved = false;
  let fitting = false;
  let covered = { top: 0, left: 0 }; // how much of each edge the card hides

  const setMoved = (moved) => {
    if (moved !== userMoved) onMoved((userMoved = moved));
  };

  // The part of the map not hidden under the buttons or the card.
  function clearArea() {
    const size = map.getSize();
    let top = covered.top + 76;
    let bottom = 136;
    // Always leave some room, or the map can't be framed at all.
    const squeeze = Math.min(1, Math.max(0, size.y - 90) / (top + bottom));
    top *= squeeze;
    bottom *= squeeze;
    return { top, bottom, left: covered.left + 60, right: 60 };
  }

  function isClear(place) {
    const { top, bottom, left, right } = clearArea();
    const slack = 24; // re-frame a little late, so the map doesn't twitch
    const size = map.getSize();
    const p = map.latLngToContainerPoint([place.lat, place.lng]);
    return p.x > left - slack && p.x < size.x - right + slack &&
      p.y > top - slack && p.y < size.y - bottom + slack;
  }

  function fit() {
    if (!spot) return;
    const points = [[spot.lat, spot.lng]];
    if (here) points.push([here.lat, here.lng]);
    const { top, bottom, left, right } = clearArea();
    fitting = true;
    map.invalidateSize({ animate: false });
    map.fitBounds(points, {
      paddingTopLeft: [left, top], paddingBottomRight: [right, bottom],
      maxZoom: 17, animate: false,
    });
    fitting = false;
    // Only start fetching pictures once we know where to look.
    if (!map.hasLayer(tiles)) tiles.addTo(map);
  }
  map.on('dragstart zoomstart', () => { if (!fitting) setMoved(true); });
  map.on('resize', () => { if (!fitting && !userMoved) fit(); });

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
      if (spotChanged) setMoved(false);
      if (userMoved) return;
      // Re-frame only when needed, so the map doesn't twitch with every step.
      const visible = isClear(spot) && (!here || isClear(here));
      const pixels = here
        ? map.latLngToContainerPoint([here.lat, here.lng])
          .distanceTo(map.latLngToContainerPoint([spot.lat, spot.lng]))
        : Infinity;
      const tooSmall = pixels < 40 && map.getZoom() < 17;
      if (spotChanged || hereAppeared || !visible || tooSmall) fit();
    },
    recentre() {
      setMoved(false);
      fit();
    },
    setSpotLabel(label) { spotPin.setIcon(pinIcon(L, 'pin-spot', label)); },
    /** Tell the map how much of its top or left edge the card hides. */
    setCovered(next) {
      if (next.top === covered.top && next.left === covered.left) return;
      covered = next;
      if (!userMoved) fit();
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

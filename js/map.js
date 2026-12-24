// The map behind the arrow, and the backup if the compass is unreliable.
// The phone draws it itself, so it's sharp on every screen and at every zoom.
// Uses MapLibre (loaded in index.html as window.maplibregl). How it looks is in
// mapstyle.js; fetching and keeping the map is in tiles.js.
import { mapStyle } from './mapstyle.js';
import { answerMap } from './tiles.js';
import { getUnits } from './geo.js';

const CLOSE_ZOOM = 16.3;
const lib = window.maplibregl;
if (lib) {
  lib.setWorkerUrl(new URL('../vendor/maplibre-worker.js', import.meta.url).href);
  lib.addProtocol('ping', answerMap);
}

/** Returns null if this phone can't draw maps; arrow and distance still work. */
function drawMap(container, spot, options) {
  if (!lib) return null;
  try {
    const map = new lib.Map({
      container,
      style: mapStyle(matchMedia('(prefers-color-scheme: dark)').matches),
      center: [spot.lng, spot.lat],
      zoom: CLOSE_ZOOM,
      maxZoom: 20,
      attributionControl: false,
      fadeDuration: 150,
      // North stays up, so the map always matches words like "Head south".
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      ...options,
    });
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    map.addControl(new lib.AttributionControl({ compact: false }), 'bottom-right');
    // Usually no signal. retryGaps() tries again later.
    map.on('error', () => { map.hasGaps = true; });
    return map;
  } catch {
    return null;
  }
}

/** Phones can take the map's graphics away. That must never stop the arrow. */
const neverFail = (actions) => Object.fromEntries(Object.entries(actions).map(([name, action]) => [
  name, (...values) => { try { action(...values); } catch { /* the map catches up when it's back */ } },
]));

/** A labelled dot. */
function pin(className) {
  const holder = document.createElement('div');
  const dot = document.createElement('div');
  const label = document.createElement('span');
  dot.className = className;
  // Where to go must never be hidden by someone standing there.
  holder.style.zIndex = { 'pin-other': 1, 'pin-spot': 2, 'pin-here': 3 }[className];
  dot.append(label);
  holder.append(dot);
  holder.setAttribute('role', 'img');
  const marker = lib ? new lib.Marker({ element: holder }) : null;
  return {
    setLabel(text) { // as plain text: it can be a name someone else typed
      label.textContent = text;
      holder.setAttribute('aria-label', text);
    },
    setFaded(faded) { dot.classList.toggle('faded', faded); },
    moveTo(map, { lat, lng }) { marker.setLngLat([lng, lat]).addTo(map); },
    remove() { marker?.remove(); },
  };
}

/** A still map of one spot, for behind a card. */
export function createBackdrop(container) {
  let map;
  const marker = pin('pin-spot');
  return neverFail({
    /** covered: pixels hidden at the bottom, so the spot sits above them. */
    showSpot(spot, covered, label) {
      map ??= drawMap(container, spot, { interactive: false });
      if (!map) return;
      map.resize();
      marker.setLabel(label);
      marker.moveTo(map, spot);
      map.easeTo({ center: [spot.lng, spot.lat], zoom: CLOSE_ZOOM, offset: [0, -covered / 2], duration: 0 });
    },
  });
}

/** The circle showing how exact GPS is, as a 64-sided shape. */
function circleAround({ lat, lng, accuracy }) {
  const dLat = accuracy / 111195;
  const dLng = dLat / Math.max(0.01, Math.cos((lat * Math.PI) / 180));
  const ring = [];
  for (let i = 0; i <= 64; i++) {
    const a = (i / 64) * 2 * Math.PI;
    ring.push([lng + dLng * Math.cos(a), lat + dLat * Math.sin(a)]);
  }
  return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } };
}

/**
 * onMoved(true) when the person drags or zooms the map themselves,
 * onMoved(false) when it goes back to following them.
 */
export function createMap(container, onMoved = () => {}) {
  let map; // made on the first show()
  let scale;
  const scaleUnit = () => (getUnits() === 'feet' ? 'imperial' : 'metric');
  let ready = false;
  const spotPin = pin('pin-spot');
  const herePin = pin('pin-here');
  herePin.setLabel('You');

  let spot = null;
  let here = null;
  let userMoved = false;
  let newTarget = true; // guiding to somewhere different, not a friend moving
  let resizing = false;
  const others = new Map(); // pins for other people, by id
  let covered = { top: 0, left: 0 }; // how much of each edge the card hides

  const setMoved = (moved) => {
    if (moved !== userMoved) onMoved((userMoved = moved));
  };

  function start() {
    map = drawMap(container, spot, {});
    if (!map) return;
    scale = new lib.ScaleControl({ maxWidth: 70, unit: scaleUnit() });
    map.addControl(scale, 'bottom-left');
    container.querySelector('.maplibregl-ctrl-scale')?.setAttribute('aria-hidden', 'true'); // easily mistaken for the distance
    // Only a finger or mouse has an originalEvent; our own moves don't.
    const byHand = (event) => { if (event.originalEvent) setMoved(true); };
    map.on('movestart', byHand); // dragging, or the arrow keys
    map.on('zoomstart', byHand);
    container.addEventListener('wheel', () => setMoved(true), { passive: true });
    map.on('resize', () => { if (!resizing && !userMoved) fit(); });
    map.on('webglcontextlost', () => { ready = false; });
    map.on('style.load', () => { // also when the graphics come back
      map.addSource('gps', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({ id: 'gps', type: 'fill', source: 'gps', paint: { 'fill-color': '#1f6fe0', 'fill-opacity': 0.16 } });
      map.addLayer({ id: 'gps-edge', type: 'line', source: 'gps', paint: { 'line-color': '#1f6fe0', 'line-width': 1.5 } });
      ready = true;
      drawCircle();
    });
  }

  function drawCircle() {
    if (ready) map.getSource('gps').setData(here ? circleAround(here) : { type: 'FeatureCollection', features: [] });
  }

  const size = () => ({ x: container.clientWidth, y: container.clientHeight });

  // The part of the map not hidden under the buttons or the card.
  function clearArea() {
    let top = covered.top + 108;
    let bottom = 136;
    // Always leave some room, or the map can't be framed at all.
    const squeeze = Math.min(1, Math.max(0, size().y - 90) / (top + bottom));
    top *= squeeze;
    bottom *= squeeze;
    return { top, bottom, left: covered.left + 60, right: 60 };
  }

  function isClear(place) {
    const { top, bottom, left, right } = clearArea();
    const slack = 24; // re-frame a little late, so the map doesn't twitch
    const p = map.project([place.lng, place.lat]);
    return p.x > left - slack && p.x < size().x - right + slack &&
      p.y > top - slack && p.y < size().y - bottom + slack;
  }

  function fit() {
    if (!spot || !map) return;
    const bounds = new lib.LngLatBounds([spot.lng, spot.lat], [spot.lng, spot.lat]);
    if (here) bounds.extend([here.lng, here.lat]);
    resizing = true;
    map.resize();
    resizing = false;
    map.fitBounds(bounds, { padding: clearArea(), maxZoom: CLOSE_ZOOM, duration: 0 });
  }

  return neverFail({
    show(nextSpot, nextHere) {
      const spotChanged = newTarget;
      newTarget = false;
      const hereAppeared = !here && nextHere;
      spot = nextSpot;
      here = nextHere;
      if (map === undefined) start();
      if (!map) return;
      spotPin.moveTo(map, spot);
      if (here) {
        herePin.moveTo(map, here);
        // Keep the two labels on opposite sides so they don't overlap.
        container.classList.toggle('you-above', here.lat > spot.lat);
      } else {
        herePin.remove();
      }
      drawCircle();
      if (spotChanged) setMoved(false);
      if (userMoved) return;
      // Re-frame only when needed, so the map doesn't twitch with every step.
      const visible = isClear(spot) && (!here || isClear(here));
      const pixels = here
        ? map.project([here.lng, here.lat]).dist(map.project([spot.lng, spot.lat]))
        : Infinity;
      const tooSmall = pixels < 40 && map.getZoom() < CLOSE_ZOOM - 0.1;
      if (spotChanged || hereAppeared || !visible || tooSmall) fit();
    },
    /** Everyone else sharing: [{ id, lat, lng, label, faded }] */
    showOthers(list) {
      if (!map) return;
      for (const [id, dot] of others) {
        if (!list.some((o) => o.id === id)) { dot.remove(); others.delete(id); }
      }
      for (const { id, label, faded, ...place } of list) {
        if (!others.has(id)) others.set(id, pin('pin-other'));
        const dot = others.get(id);
        dot.setLabel(label);
        dot.setFaded(faded);
        dot.moveTo(map, place);
      }
    },
    recentre() {
      setMoved(false);
      fit();
    },
    /** The next show() is for a different place: frame it afresh. */
    startOver() { newTarget = true; },
    setSpotLabel(label) { spotPin.setLabel(label); },
    /** Tell the map how much of its top or left edge the card hides. */
    setCovered(next) {
      if (next.top === covered.top && next.left === covered.left) return;
      covered = next;
      if (!userMoved) fit();
    },
    unitsChanged() { scale?.setUnit(scaleUnit()); },
    /** Signal is back: fetch the parts we couldn't get before. */
    retryGaps() {
      if (!ready || !map.hasGaps) return;
      map.hasGaps = false;
      map.refreshTiles('osm');
    },
  });
}

/**
 * A map to choose a place on: the place is whatever is in the middle.
 * Drag the map, tap a place, or use the arrow keys.
 * people: [{ label, lat, lng, me }]. onMoved() when the place has changed.
 * Returns null if this phone can't draw maps.
 */
export function createPicker(container, centre, people, { onMoved, onTouched }) {
  const map = drawMap(container, centre, { zoom: 15.5 });
  if (!map) return null;
  for (const { label, me, ...place } of people) {
    const dot = pin(me ? 'pin-here' : 'pin-other');
    dot.setLabel(label);
    dot.moveTo(map, place);
  }
  let goingTo = null; // where it's moving to, if it is
  const go = (center) => {
    map.easeTo({ center, duration: 300 });
    goingTo = center;
  };
  map.on('click', ({ lngLat }) => { onTouched(); go(lngLat); });
  map.getCanvas().addEventListener('keydown', ({ key }) => { if (key.startsWith('Arrow')) onTouched(); });
  map.on('dragstart', onTouched);
  map.on('moveend', () => { goingTo = null; onMoved(); });
  map.getCanvas().setAttribute('aria-label', 'Map. Use the arrow keys to move the meeting point.');
  return {
    centre() {
      const { lat, lng } = map.getCenter().wrap();
      return { lat, lng };
    },
    goTo({ lat, lng }) { go([lng, lat]); },
    /** Move the place by this many metres. */
    nudge(north, east) {
      const { lat, lng } = map.getCenter();
      map.jumpTo({ center: [lng + east / (111195 * Math.max(0.01, Math.cos((lat * Math.PI) / 180))), lat + north / 111195] });
    },
    /**
     * How much of each edge is covered, so the place is in the middle of what's
     * left. Answers where that is on the map, which is where the pin belongs.
     */
    setCovered(edges) {
      const old = map.getPadding();
      if (Object.keys(edges).some((side) => Math.abs(edges[side] - old[side]) > 0.5)) {
        map.jumpTo({ center: goingTo ?? map.getCenter(), padding: edges });
      }
      return map.project(map.getCenter());
    },
    close() { map.remove(); },
  };
}

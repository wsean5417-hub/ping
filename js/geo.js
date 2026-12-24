// Pure maths: distance, direction and wording. No phone features used here.

const EARTH_RADIUS_M = 6371008.8;
const rad = (deg) => (deg * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

export const wrap360 = (d) => ((d % 360) + 360) % 360;
/** Shortest turn, from -180 (left) to 180 (right). */
export const wrap180 = (d) => wrap360(d + 180) - 180;

/** Metres between two {lat, lng} points. */
export function distanceBetween(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Direction from a to b in degrees: 0 = true north, 90 = east. */
export function bearingBetween(a, b) {
  const dLng = rad(b.lng - a.lng);
  const y = Math.sin(dLng) * Math.cos(rad(b.lat));
  const x =
    Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) -
    Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(dLng);
  return wrap360(deg(Math.atan2(y, x)));
}

// Both the saved spot and the current position can be wrong, so the two
// errors are combined. Beyond MAX_NEAR_M, "look around" would be misleading.
const MAX_NEAR_M = 50;
const MIN_NEAR_M = 8;

export function errorRange(spot, here) {
  return Math.max(MIN_NEAR_M, Math.hypot(spot.accuracy, here.accuracy));
}

/**
 * 'near'  - within the GPS error, time to look around
 * 'vague' - within the GPS error, but the error is too big to be useful
 * 'far'   - keep walking
 */
export function proximity(distance, range, wasNear = false) {
  // Once near, need to move a bit further out before switching back,
  // otherwise the message flickers as the GPS wobbles.
  const limit = wasNear ? range * 1.3 : range;
  if (distance > limit) return 'far';
  return range > MAX_NEAR_M ? 'vague' : 'near';
}

const FEET = 3.28084;
const MILE = 1609.344;
let units = 'metres';
/** 'metres', or 'feet' for feet and miles. */
export function setUnits(next) { units = next; }
export const getUnits = () => units;

const tidy = (n, step) => (Math.round(n / step) * step).toLocaleString('en-GB', { maximumFractionDigits: 2 });
export function formatDistance(m) {
  if (units === 'metres') return `${tidy(m, m < 100 ? 1 : 5)} m`;
  const feet = m * FEET;
  if (feet < 1000) return `${tidy(feet, feet < 100 ? 5 : 10)} ft`;
  // Fine enough below a mile to hear or see that you're getting nearer.
  const miles = tidy(m / MILE, m < MILE ? 0.01 : m < 10 * MILE ? 0.1 : 1);
  return `${miles} ${miles === '1' ? 'mile' : 'miles'}`;
}
/** The same, in full words for reading aloud. */
export const sayDistance = (m) => formatDistance(m).replace(/^1 m$/, '1 metre').replace(/ m$/, ' metres').replace(/ ft$/, ' feet');
/** For round figures in sentences: "4 km" or "2.5 miles". */
export const roughDistance = (m) => (units === 'metres' ? `${tidy(m / 1000, 0.5)} km` : `${tidy(m / MILE, 0.5)} miles`);

const COMPASS_WORDS = [
  'north', 'north-east', 'east', 'south-east',
  'south', 'south-west', 'west', 'north-west',
];
export const directionWord = (bearing) =>
  COMPASS_WORDS[Math.round(wrap360(bearing) / 45) % 8];

export function turnWords(relative) {
  const r = wrap180(relative);
  if (Math.abs(r) <= 20) return 'Straight ahead';
  if (Math.abs(r) >= 150) return "It's behind you";
  const side = r > 0 ? 'right' : 'left';
  return Math.abs(r) < 60 ? `A little to your ${side}` : `Turn ${side}`;
}

export function timeAgo(then, now = Date.now()) {
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const mins = Math.floor(Math.max(0, now - then) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${plural(mins, 'minute')} ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    const rest = mins % 60;
    return `${plural(hours, 'hour')}${rest ? ` ${rest} min` : ''} ago`;
  }
  return `${plural(Math.floor(hours / 24), 'day')} ago`;
}

/** The point in the middle of a few places that are near each other. */
export function middleOf(places) {
  const first = places[0].lng;
  const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
  // Measured from the first, so it works across the 180° line.
  const lng = first + mean(places.map((p) => wrap180(p.lng - first)));
  return { lat: mean(places.map((p) => p.lat)), lng: wrap180(lng) };
}

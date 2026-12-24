// Remembers the saved spot on this phone, even after the page is closed.

const KEY = 'ping.spot.v1';
const LAST_KEY = 'ping.last.v1';
const KEEP_LAST_MS = 24 * 60 * 60 * 1000;

const isNumber = (n) => typeof n === 'number' && Number.isFinite(n);

const cleanText = (t, max) => (typeof t === 'string' ? t.trim().slice(0, max) : '');

/**
 * A spot is { lat, lng, accuracy, savedAt, note }. The note is text the
 * person typed, and may be empty. Returns null if it isn't a spot.
 */
export function validSpot(s) {
  if (!s || !isNumber(s.lat) || !isNumber(s.lng)) return null;
  if (Math.abs(s.lat) > 90 || Math.abs(s.lng) > 180) return null;
  if (!isNumber(s.accuracy) || s.accuracy < 0 || !isNumber(s.savedAt)) return null;
  // An earlier version kept the floor separately; fold it into the note.
  const { floor, ...spot } = s;
  const oldFloor = cleanText(floor, 20);
  const prefix = /^\S{1,4}$/.test(oldFloor) ? `Floor ${oldFloor}` : oldFloor;
  return { ...spot, note: cleanText([prefix, cleanText(s.note, 200)].filter(Boolean).join(', '), 200) };
}

export function loadSpot() {
  try {
    return validSpot(JSON.parse(localStorage.getItem(KEY)));
  } catch {
    return null;
  }
}

/** Returns false if the phone refused to store it. */
export function saveSpot(spot) {
  try {
    localStorage.setItem(KEY, JSON.stringify(spot));
    // Ask the browser not to tidy our data away. It may say no; that's fine.
    navigator.storage?.persist?.().catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/** Clears the spot, keeping a copy for a day in case it was a mistake. */
export function clearSpot(spot) {
  try {
    if (spot) localStorage.setItem(LAST_KEY, JSON.stringify({ spot, clearedAt: Date.now() }));
  } catch { /* no room for a copy */ }
  try {
    localStorage.removeItem(KEY);
  } catch { /* nothing stored, nothing to clear */ }
}

/** The spot cleared within the last day, or null. Older ones are deleted. */
export function loadLastSpot() {
  try {
    const last = JSON.parse(localStorage.getItem(LAST_KEY));
    if (!last) return null;
    const age = Date.now() - last.clearedAt;
    if (age >= 0 && age < KEEP_LAST_MS) return validSpot(last.spot);
    forgetLastSpot();
  } catch { /* unreadable, same as none */ }
  return null;
}

export function forgetLastSpot() {
  try {
    localStorage.removeItem(LAST_KEY);
  } catch { /* nothing stored */ }
}

/** Runs the callback if the spot changes in another tab. */
export function onSpotChangedElsewhere(callback) {
  addEventListener('storage', (e) => {
    if (e.key === KEY || e.key === null) callback(loadSpot());
  });
}

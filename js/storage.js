// Remembers spots on this phone, even after the page is closed. Your own spot
// and one a friend sent are kept apart, so neither can replace the other.

const KEY = 'ping.spot.v1';
const FRIEND_KEY = 'ping.friend.v1';
const LAST_KEY = 'ping.last.v1';
const KEEP_LAST_MS = 24 * 60 * 60 * 1000;

const isNumber = (n) => typeof n === 'number' && Number.isFinite(n);

/** Typed text, minus invisible characters that could garble or hide things. */
export function cleanText(t, max) {
  if (typeof t !== 'string') return '';
  const text = t
    .replace(/(?!\n)\p{Cc}/gu, ' ')
    // Joiners and flag tags are invisible too, but emoji need them.
    .replace(/(?![\u200d\u{e0020}-\u{e007f}])\p{Cf}/gu, '')
    .trim().slice(0, max)
    .replace(/\p{Cs}/gu, ''); // half an emoji, if the limit cut one in two
  return /[^\s\p{Cf}\p{Mn}]/u.test(text) ? text : '';
}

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

// If the phone won't store things, keep them until the page is closed.
const memory = new Map();
/** False if your own spot will be lost when the page closes. */
export const isSpotStored = () => !memory.has(KEY);

/** False if anything would be lost by reloading the page. */
export const isEverythingStored = () => memory.size === 0;

/** Can this phone store things at all? Private browsing can stop it. */
export function canRemember() {
  try {
    localStorage.setItem('ping.test', '1');
    localStorage.removeItem('ping.test');
    return isEverythingStored();
  } catch {
    return false;
  }
}

function load(key) {
  if (memory.has(key)) return validSpot(memory.get(key));
  try {
    return validSpot(JSON.parse(localStorage.getItem(key)));
  } catch {
    return null;
  }
}
export const loadSpot = () => load(KEY);
/** Also has via: 'link' or 'code'. Its note is the friend's message. */
export const loadFriendSpot = () => load(FRIEND_KEY);

/** Returns false if the phone refused to store it. */
function save(key, spot) {
  try {
    localStorage.setItem(key, JSON.stringify(spot));
    // Ask the browser not to tidy our data away. It may say no; that's fine.
    navigator.storage?.persist?.().catch(() => {});
    memory.delete(key);
    return true;
  } catch {
    memory.set(key, spot);
    return false;
  }
}

export const saveSpot = (spot) => save(KEY, spot);
export const saveFriendSpot = (spot) => save(FRIEND_KEY, spot);

export function clearFriendSpot() {
  memory.delete(FRIEND_KEY);
  try {
    localStorage.removeItem(FRIEND_KEY);
  } catch { /* nothing stored */ }
}

/** Clears the spot, keeping a copy for a day in case it was a mistake. */
export function clearSpot(spot) {
  memory.delete(KEY);
  const last = { spot, clearedAt: Date.now() };
  try {
    localStorage.setItem(LAST_KEY, JSON.stringify(last));
  } catch {
    memory.set(LAST_KEY, last);
  }
  try {
    localStorage.removeItem(KEY);
  } catch { /* nothing stored, nothing to clear */ }
}

/** The spot cleared within the last day, or null. Older ones are deleted. */
export function loadLastSpot() {
  try {
    const last = memory.get(LAST_KEY) ?? JSON.parse(localStorage.getItem(LAST_KEY));
    if (!last) return null;
    const age = Date.now() - last.clearedAt;
    if (age >= 0 && age < KEEP_LAST_MS) return validSpot(last.spot);
    forgetLastSpot();
  } catch { /* unreadable, same as none */ }
  return null;
}

export function forgetLastSpot() {
  memory.delete(LAST_KEY);
  try {
    localStorage.removeItem(LAST_KEY);
  } catch { /* nothing stored */ }
}

/** Runs the callback if a spot changes in another tab. */
export function onSpotChangedElsewhere(callback) {
  addEventListener('storage', (e) => {
    if (e.key === KEY || e.key === null) callback('mine', loadSpot());
    if (e.key === FRIEND_KEY) callback('friend', loadFriendSpot());
  });
}

// A live share in progress: see js/meetup.js. Kept so it carries on if Ping is
// closed and opened again before its time is up.
const LIVE_KEY = 'ping.live.v1';
const isCode = (t, length) => typeof t === 'string' && t.length === length && /^[A-Za-z0-9_-]+$/.test(t);

export function loadLive() {
  const s = loadAny(LIVE_KEY);
  if (s?.endsAt > 0 && s.endsAt <= Date.now()) { // its time is up: keep nothing
    clearLive();
    return null;
  }
  if (s && isCode(s.room, 22) && isCode(s.key, 22) && (!s.token || isCode(s.token, 32)) &&
      isNumber(s.endsAt)) {
    return { ...s, note: cleanText(s.note, 100), name: cleanText(s.name, 20), meet: validSpot(s.meet), meetSetAt: isNumber(s.meetSetAt) ? s.meetSetAt : 0, meetBy: cleanText(s.meetBy, 20) };
  }
  return null;
}
export const saveLive = (session) => saveAny(LIVE_KEY, session);
export const clearLive = () => clearAny(LIVE_KEY);
/** Runs the callback if a live share is started, changed or stopped in another tab. */
export function onLiveChangedElsewhere(callback) {
  addEventListener('storage', (e) => { if (e.key === LIVE_KEY || e.key === null) callback(); });
}

// Shares to stop, that the service hasn't confirmed yet: see js/stops.js.
const STOPS_KEY = 'ping.stops.v1';
export function loadStops() {
  const stops = loadAny(STOPS_KEY);
  if (!Array.isArray(stops)) return [];
  return stops.filter((s) => s && isCode(s.room, 22) && isCode(s.token, 32) && !(s.endsAt > 0 && s.endsAt < Date.now()));
}
export function saveStops(stops) {
  if (stops.length) saveAny(STOPS_KEY, stops);
  else clearAny(STOPS_KEY);
}

function loadAny(key) {
  if (memory.has(key)) return memory.get(key);
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}
function saveAny(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    memory.delete(key);
  } catch {
    memory.set(key, structuredClone(value));
  }
}
function clearAny(key) {
  memory.delete(key);
  try {
    localStorage.removeItem(key);
  } catch { /* nothing stored */ }
}

// The name shown to people you share live with. Never sent otherwise.
const NAME_KEY = 'ping.name.v1';
export function loadName() {
  try {
    return cleanText(localStorage.getItem(NAME_KEY), 20);
  } catch {
    return '';
  }
}
export function saveName(name) {
  try {
    if (name) localStorage.setItem(NAME_KEY, name);
    else localStorage.removeItem(NAME_KEY);
  } catch { /* they can type it again */ }
}

// Choices in js/settings.js: { name: true or false }.
const SETTINGS_KEY = 'ping.settings.v1';
export const loadSettings = () => loadAny(SETTINGS_KEY) ?? {};
export const saveSettings = (settings) => saveAny(SETTINGS_KEY, settings);

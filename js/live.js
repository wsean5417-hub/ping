// Live sharing: the scrambling, and the connection to the service in server/.
//
// A live link is  .../ping/#live=1,<room>,<key>
// The room says which share it is. The key unscrambles positions, and is never
// sent to the service. Only the owner's phone has the token that the room's
// name was made from, so only they can start or end the share.
import { cleanText, validSpot } from './storage.js';

// Where the service is, starting with wss://. Empty: live sharing is hidden.
// It must also be listed after connect-src at the top of index.html.
export const LIVE_SERVICE = 'wss://ping-live.wsean5417.workers.dev';

export const MEET_ACCURACY_M = 5; // a place picked on the map
const PING_MS = 20000;
const SILENT_MS = 45000;
// The service only passes on short messages.
const MAX_NOTE_BYTES = 240;
const MAX_NAME_BYTES = 60;
const MAX_MEET_NOTE_BYTES = 150;
const DAY_S = 24 * 60 * 60;

const toText = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const toBytes = (text) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
const randomText = (n) => toText(crypto.getRandomValues(new Uint8Array(n)));
const utf8 = (text) => new TextEncoder().encode(text);

export async function newShare(minutes, note, name = '') {
  const token = randomText(24);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(token)));
  return {
    room: toText(hash.slice(0, 16)), key: randomText(16), token, owner: true, minutes,
    note: shorten(note, 100, MAX_NOTE_BYTES), name: shortName(name), meet: null, endsAt: Date.now() + minutes * 60000,
  };
}
export const newToken = () => randomText(24);
export const liveLink = ({ room, key }, page) => `${page}#live=1,${room},${key}`;

export const shortMeetNote = (note) => shorten(note, 60, MAX_MEET_NOTE_BYTES);
export const shortName = (name) => shorten(name, 20, MAX_NAME_BYTES);
function shorten(words, letters, bytes) {
  let text = cleanText(words, letters);
  while (utf8(JSON.stringify(text)).length > bytes) text = cleanText(text, text.length - 1);
  return text;
}

const readKey = (key) => crypto.subtle.importKey('raw', toBytes(key), 'AES-GCM', false, ['encrypt', 'decrypt']);
// Ties each position to its share and sender, so they can't be swapped around.
const label = (room, id) => utf8(`ping-live-1|${room}|${id}`);

/**
 * What's sent: where I am, my message and name, how many seconds old that is,
 * and the newest meeting point I know of, with who chose it. meetSetAt is when it was chosen, by
 * the service's clock: 0 if never, and with no meet if it was removed.
 */
export async function scramble(session, id, { lat, lng, accuracy }, { note = '', name = '', age = 0, meet = null, meetSetAt = 0, meetBy = '' } = {}) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const short = (n) => Number(n.toFixed(5));
  const text = JSON.stringify([
    short(lat), short(lng), Math.ceil(accuracy), note, name, Math.round(age), 
    meetSetAt ? [meet && short(meet.lat), meet && short(meet.lng), meetSetAt, meet?.note ?? '', meetBy] : null,
  ]);
  const hidden = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: label(session.room, id) }, await readKey(session.key), utf8(text));
  return toText(new Uint8Array([...iv, ...new Uint8Array(hidden)]));
}

/** Returns a spot, also with { name, meet, meetSetAt, meetBy }, or null if it wasn't scrambled with this key by this person. */
export async function unscramble(session, id, data, savedAt) {
  try {
    const bytes = toBytes(data);
    const text = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: label(session.room, id) },
      await readKey(session.key), bytes.slice(12));
    const [lat, lng, accuracy, note, name, age, meet] = JSON.parse(new TextDecoder().decode(text));
    const seconds = age > 0 ? Math.min(age, DAY_S) : 0;
    const place = Array.isArray(meet) ? meet : [];
    return validSpot({
      lat, lng, accuracy, note, savedAt: savedAt - seconds * 1000, name: cleanText(name, 20),
      meet: validSpot({ lat: place[0], lng: place[1], accuracy: MEET_ACCURACY_M, savedAt, note: cleanText(place[3], 60) }),
      meetSetAt: Number.isSafeInteger(place[2]) && place[2] > 0 ? place[2] : 0,
      meetBy: cleanText(place[4], 20),
    });
  } catch {
    return null;
  }
}

/**
 * Stays connected to a share until close() is called or it ends, reconnecting
 * after lost signal. session.token: also share; without it, only watch.
 *   onStatus(connected)   onJoined(endsAt, ids of everyone sharing)
 *   onPerson(id, owner, spot, isNew)   isNew: sent just now, not before we joined
 *   onLeft(id)            onEnd('ended' | 'full' | 'failed' | 'replaced')
 *   isAllowed()           false if we should no longer connect
 */
export function connect(session, { onStatus, onJoined, onPerson, onLeft, onEnd, isAllowed = () => true }) {
  let socket = null;
  let me = null;
  let joined = false;
  let over = false;
  let tries = 0;
  let retryTimer;
  let heardAt = 0;
  let clockGap = null; // our clock minus the service's, once we know
  let queue = Promise.resolve(); // handles messages one at a time, in order

  function open() {
    clearTimeout(retryTimer);
    drop();
    if (over) return;
    if (!isAllowed()) { finish('replaced'); return; }
    heardAt = Date.now();
    const s = new WebSocket(`${LIVE_SERVICE}/v1/room/${session.room}`);
    socket = s;
    s.onopen = () => s.send(JSON.stringify({
      t: 'join',
      ...(session.token && { token: session.token }),
      // Only the first time: a finished share must not start again by itself.
      ...(session.owner && !session.started && { minutes: session.minutes }),
    }));
    s.onmessage = ({ data }) => {
      heardAt = Date.now();
      if (data !== 'pong') queue = queue.then(() => (s === socket ? handle(JSON.parse(data)) : null)).catch(() => {});
    };
    s.onclose = ({ code }) => {
      if (s !== socket) return;
      queue = queue.then(() => {
        if (s !== socket) return;
        if (code === 4404 || code === 4410) finish('ended');
        else if (code === 4412) finish('replaced');
        // Once we've been let in, a full room is only full for now.
        else if (code === 4409 && !(session.started && (!session.token || session.shared))) finish('full');
        else if (code === 4400 && !session.started) finish('failed');
        else if (code === 4400) { tries = Math.max(tries, 4); retry(); } // slowly
        else retry();
      });
    };
  }

  function drop() {
    const s = socket;
    socket = null;
    if (joined) onStatus(false);
    joined = false;
    try { s?.close(); } catch { /* already gone */ }
  }
  function retry() {
    drop();
    retryTimer = setTimeout(open, Math.min(15000, 1000 * 2 ** tries++) * (0.7 + Math.random() * 0.6));
  }
  function finish(why) {
    if (over) return;
    close();
    onEnd(why);
  }
  function close() {
    over = true;
    clearTimeout(retryTimer);
    clearInterval(heartbeat);
    document.removeEventListener('visibilitychange', hurry);
    removeEventListener('online', hurry);
    drop();
  }

  async function handle(message) {
    const person = async ({ id, owner, data, at }, isNew) => {
      if (id === me) return;
      const spot = await unscramble(session, id, data, Math.min(Date.now(), at + clockGap));
      if (!spot || over) return;
      // Nobody can choose a place in the future, and so block later choices.
      onPerson(id, owner, { ...spot, meetSetAt: Math.min(spot.meetSetAt, at) }, isNew);
    };
    if (message.t === 'joined') {
      me = message.you;
      clockGap = Date.now() - message.now;
      tries = 0;
      joined = true;
      session.started = true;
      onJoined(message.endsAt + clockGap, message.people.map((p) => p.id));
      onStatus(true);
      for (const p of message.people) await person(p, false);
    } else if (message.t === 'pos') await person(message, true);
    else if (message.t === 'left') onLeft(message.id);
    else if (message.t === 'ended') finish('ended');
  }

  // Coming back to Ping, or getting signal back: don't wait for the next try.
  function hurry() {
    if (document.visibilityState !== 'visible' || over) return;
    if (!joined && Date.now() - heardAt > 2000) { tries = 0; open(); } else check();
  }
  function check() {
    if (joined && Date.now() - heardAt > SILENT_MS) open();
    else if (joined) socket.send('ping');
    else if (socket && Date.now() - heardAt > SILENT_MS / 3) retry();
  }
  const heartbeat = setInterval(check, PING_MS);
  document.addEventListener('visibilitychange', hurry);
  addEventListener('online', hurry);
  open();

  return {
    /** The time by the service's clock, which everyone shares. Null if we don't know yet. */
    now: () => (clockGap === null ? null : Math.round(Date.now() - clockGap)),
    /** What the service calls us, if we're sharing. */
    get id() { return me; },
    /** Says stop straight away, if connected. stops.js makes sure of it. */
    sayStop() { if (joined && me) socket.send(JSON.stringify({ t: 'stop' })); },
    /** Returns true if it was sent. */
    async send(reading, extras) {
      if (!joined || !me) return false;
      const s = socket;
      const data = await scramble(session, me, reading, extras);
      if (s !== socket || !joined) return false;
      s.send(JSON.stringify({ t: 'pos', data }));
      return true;
    },
    close,
  };
}

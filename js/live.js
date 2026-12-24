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

const PING_MS = 20000;
const SILENT_MS = 45000;
const MAX_NOTE_BYTES = 240; // the service only passes on short messages

const toText = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const toBytes = (text) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
const randomText = (n) => toText(crypto.getRandomValues(new Uint8Array(n)));
const utf8 = (text) => new TextEncoder().encode(text);

export async function newShare(minutes, note) {
  const token = randomText(24);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(token)));
  return {
    room: toText(hash.slice(0, 16)), key: randomText(16), token, owner: true, minutes,
    note: shortNote(note), endsAt: Date.now() + minutes * 60000,
  };
}
export const newToken = () => randomText(24);
export const liveLink = ({ room, key }, page) => `${page}#live=1,${room},${key}`;

function shortNote(note) {
  let text = cleanText(note, 100);
  while (utf8(text).length > MAX_NOTE_BYTES) text = cleanText(text, text.length - 1);
  return text;
}

const readKey = (key) => crypto.subtle.importKey('raw', toBytes(key), 'AES-GCM', false, ['encrypt', 'decrypt']);
// Ties each position to its share and sender, so they can't be swapped around.
const label = (room, id) => utf8(`ping-live-1|${room}|${id}`);

export async function scramble(session, id, { lat, lng, accuracy }, note = '') {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const text = JSON.stringify([Number(lat.toFixed(5)), Number(lng.toFixed(5)), Math.ceil(accuracy), note]);
  const hidden = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: label(session.room, id) }, await readKey(session.key), utf8(text));
  return toText(new Uint8Array([...iv, ...new Uint8Array(hidden)]));
}

/** Returns a spot, or null if it wasn't scrambled with this key by this person. */
export async function unscramble(session, id, data, savedAt) {
  try {
    const bytes = toBytes(data);
    const text = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: label(session.room, id) },
      await readKey(session.key), bytes.slice(12));
    const [lat, lng, accuracy, note] = JSON.parse(new TextDecoder().decode(text));
    return validSpot({ lat, lng, accuracy, savedAt, note });
  } catch {
    return null;
  }
}

/**
 * Stays connected to a share until close() is called or it ends, reconnecting
 * after lost signal. session.token: also share; without it, only watch.
 *   onStatus(connected)   onJoined(endsAt)   onPerson(id, owner, spot)
 *   onLeft(id)            onEnd('ended' | 'full' | 'failed')
 */
export function connect(session, { onStatus, onJoined, onPerson, onLeft, onEnd }) {
  let socket = null;
  let me = null;
  let joined = false;
  let over = false;
  let tries = 0;
  let retryTimer;
  let heardAt = 0;
  let clockGap = 0; // our clock minus the service's
  let queue = Promise.resolve(); // handles messages one at a time, in order

  function open() {
    clearTimeout(retryTimer);
    drop();
    if (over) return;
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
        else if (code === 4409) finish('full');
        else if (code === 4400) finish('failed');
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
    const person = async ({ id, owner, data, at }) => {
      if (id === me) return;
      const spot = await unscramble(session, id, data, Math.min(Date.now(), at + clockGap));
      if (spot && !over) onPerson(id, owner, spot);
    };
    if (message.t === 'joined') {
      me = message.you;
      clockGap = Date.now() - message.now;
      tries = 0;
      joined = true;
      session.started = true;
      onJoined(message.endsAt + clockGap);
      onStatus(true);
      for (const p of message.people) await person(p);
    } else if (message.t === 'pos') await person(message);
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
    /** Returns true if it was sent. */
    async send(reading, note) {
      if (!joined || !me) return false;
      const s = socket;
      const data = await scramble(session, me, reading, note);
      if (s !== socket || !joined) return false;
      s.send(JSON.stringify({ t: 'pos', data }));
      return true;
    },
    /** Returns true if the service was told. */
    stop() {
      if (!joined || !me) return false;
      socket.send(JSON.stringify({ t: 'stop' }));
      return true;
    },
    reconnect: open,
    close,
  };
}

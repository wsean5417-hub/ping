// Makes sure "stop sharing" always gets through. Each stop is stored on the
// phone and sent again until the service confirms it, even if there was no
// signal at the time or Ping was closed.
import { LIVE_SERVICE } from './live.js';
import { loadStops, saveStops } from './storage.js';

const TRY_EVERY_MS = 10000;
const GIVE_UP_MS = 8000; // on one try
const GONE = [4404, 4410]; // that share is over, so there's nothing left to stop

const trying = new Set();

export const stopsWaiting = () => loadStops().length > 0;

export function addStop({ room, token, endsAt }) {
  saveStops([...loadStops(), { room, token, endsAt }]);
  sendStops();
}

export function sendStops() {
  if (!LIVE_SERVICE) return;
  for (const { room, token } of loadStops()) {
    if (trying.has(token)) continue;
    trying.add(token);
    const socket = new WebSocket(`${LIVE_SERVICE}/v1/room/${room}`);
    let over = false;
    const finish = (confirmed) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      trying.delete(token);
      if (confirmed) saveStops(loadStops().filter((s) => s.token !== token));
      try { socket.close(); } catch { /* already closed */ }
    };
    const timer = setTimeout(() => finish(false), GIVE_UP_MS);
    socket.onopen = () => socket.send(JSON.stringify({ t: 'join', token }));
    socket.onmessage = ({ data }) => {
      let type = null;
      try { type = JSON.parse(data).t; } catch { /* not for us */ }
      if (type === 'joined') socket.send(JSON.stringify({ t: 'stop' }));
      if (type === 'stopped' || type === 'ended') finish(true);
    };
    socket.onclose = ({ code }) => finish(GONE.includes(code));
  }
}

setInterval(sendStops, TRY_EVERY_MS);
addEventListener('online', sendStops);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sendStops(); });

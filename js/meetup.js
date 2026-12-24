// Runs one live share at a time: yours, a friend's, or both ways. Decides when
// to send your position and remembers the share if Ping is closed. The screens
// are in app.js.
import { connect, newShare, newToken } from './live.js';
import { distanceBetween } from './geo.js';
import { watchLocation } from './location.js';
import { clearLive, loadLive, saveLive } from './storage.js';

const MIN_GAP_MS = 4000;
const MIN_MOVE_M = 4;
const STILL_HERE_MS = 25000; // send even if not moving, so friends know we're still there
const OLD_MS = 30000;

/**
 * onChange()            something to show has changed
 * onFriend(spot)        where the friend is now
 * onEnd(why, sharing)   'ended', 'full', 'failed' or 'time'; were we sharing?
 */
export function createMeetup({ onChange, onFriend, onEnd }) {
  // { room, key, token, owner, minutes, started, note, endsAt, stopping, friendId }
  let session = null;
  let link = null;
  let connected = false;
  let friend = null;
  let stopGps = null;
  let here = null;
  let sent = null;
  let endTimer;

  const sharing = () => Boolean(session?.token) && !session.stopping;

  function start(next) {
    if (sharing() && connected) link.stop(); // don't leave the old one running
    leave();
    session = next;
    saveLive(session);
    link = connect(session, {
      onStatus(now) { connected = now; onChange(); },
      onJoined(endsAt) {
        session.endsAt = endsAt;
        saveLive(session);
        runOutAt(endsAt);
        if (session.stopping) tellStopped();
        sent = null;
        sendIfNeeded();
      },
      onPerson(id, owner, spot) {
        // A guest follows the owner. The owner follows the first to share back.
        if (session.leaving) return;
        if (session.owner ? session.friendId && session.friendId !== id : !owner) return;
        if (session.friendId !== id) { session.friendId = id; saveLive(session); }
        friend = { ...spot, via: 'live', room: session.room };
        onFriend(friend);
        onChange();
      },
      onLeft(id) {
        if (id !== session.friendId) return;
        session.friendId = null;
        friend = null;
        saveLive(session);
        onChange();
      },
      onEnd: (why) => over(why),
    });
    runOutAt(session.endsAt);
    followGps();
    onChange();
  }

  function runOutAt(time) {
    clearTimeout(endTimer);
    if (time) endTimer = setTimeout(() => over('time'), Math.max(0, time - Date.now()));
  }

  function followGps() {
    stopGps?.();
    stopGps = null;
    here = null;
    if (!sharing()) return;
    stopGps = watchLocation({
      startWithLatest: true,
      onReading(reading) { here = reading; sendIfNeeded(); },
      onProblem() { /* the friend sees "last seen"; app.js explains refusals */ },
    });
  }

  async function sendIfNeeded() {
    if (!sharing() || !here || Date.now() - here.at > OLD_MS) return;
    const since = sent ? Date.now() - sent.when : Infinity;
    const moved = sent ? distanceBetween(sent, here) : Infinity;
    if (since < MIN_GAP_MS || (moved < MIN_MOVE_M && since < STILL_HERE_MS)) return;
    const before = sent;
    sent = { lat: here.lat, lng: here.lng, when: Date.now() };
    if (!(await link.send(here, session.note).catch(() => false))) sent = before;
  }
  setInterval(sendIfNeeded, 5000);

  function tellStopped() {
    if (!link.stop()) return; // no signal; told when it comes back
    if (session.owner) return; // the service answers that it has ended
    if (session.leaving) { leave(); onChange(); return; }
    session.token = null;
    session.stopping = false;
    saveLive(session);
    onChange();
  }

  function over(why) {
    const wasSharing = sharing();
    leave();
    onEnd(why, wasSharing);
    onChange();
  }

  /** Forget the share on this phone. Doesn't tell the service. */
  function leave() {
    link?.close();
    stopGps?.();
    clearTimeout(endTimer);
    link = stopGps = session = friend = here = sent = null;
    connected = false;
    clearLive();
  }

  return {
    get active() { return Boolean(session) && !session.leaving && !(session.owner && session.stopping); },
    get sharing() { return sharing(); },
    get owner() { return Boolean(session?.owner); },
    get connected() { return connected; },
    get endsAt() { return session?.endsAt ?? 0; },
    get friend() { return friend; },
    get room() { return session?.room ?? null; },
    get invitation() { return session && { room: session.room, key: session.key }; },

    /** Carry on with a share from before Ping was closed. */
    resume() {
      const saved = loadLive();
      if (saved) start(saved);
    },
    async share(minutes, note) { start(await newShare(minutes, note)); },
    follow({ room, key }) {
      if (session?.room === room) return; // already in it, perhaps as its owner
      start({ room, key, token: null, owner: false, note: '', endsAt: 0 });
    },
    shareBack() {
      if (!session || session.owner) return;
      session.token = newToken();
      session.stopping = false;
      saveLive(session);
      link.reconnect();
      followGps();
      onChange();
    },
    /** Stop sending our position. The owner stopping ends it for everyone. */
    stopSharing() {
      if (!sharing()) return;
      session.stopping = true;
      saveLive(session);
      followGps();
      if (connected) tellStopped();
      onChange();
    },
    /** Finished with this share: stop sending, and stop following. */
    quit() {
      if (!session) return;
      if (sharing() || session.stopping) {
        session.stopping = true;
        session.leaving = true;
        saveLive(session);
        followGps();
        if (connected) tellStopped();
      } else {
        leave();
      }
      onChange();
    },
  };
}

// Runs one live share at a time. Everyone with the link follows the owner, or
// goes to the meeting point if anyone sharing has chosen one. Every phone passes
// on the newest choice it knows, so it outlasts whoever made it. Decides when to send
// your position, and remembers the share if Ping is closed. The screens are in
// app.js. Stopping is in stops.js.
import { MEET_ACCURACY_M, connect, newShare, newToken, shortName } from './live.js';
import { distanceBetween } from './geo.js';
import { watchLocation } from './location.js';
import { addStop } from './stops.js';
import { clearLive, loadLive, onLiveChangedElsewhere, saveLive } from './storage.js';

const MIN_GAP_MS = 4000;
const MIN_MOVE_M = 4;
const STILL_HERE_MS = 25000; // send even if not moving, so friends know we're still there
const OLD_MS = 30000;
const PUSH_GAP_MS = 1500; // the service ignores anything sent within 0.9 s

const isVisible = () => document.visibilityState === 'visible';

/** Everyone else sharing in one room, and where they're meeting. */
function createGroup(room) {
  const people = new Map();
  const owner = () => [...people.values()].find((p) => p.owner);
  return {
    people,
    meet: null, // { lat, lng, savedAt }
    meetSetAt: 0, // when it was chosen or removed; the newest wins
    /** Returns true if this person knew of a newer meeting point. */
    add(id, isOwner, { meet, meetSetAt, ...where }) {
      people.set(id, { ...where, id, owner: isOwner, via: 'live', room });
      return this.setMeet(meet, meetSetAt);
    },
    setMeet(meet, setAt) {
      if (!(setAt > this.meetSetAt)) return false;
      this.meet = meet;
      this.meetSetAt = setAt;
      return true;
    },
    get ownerId() { return owner()?.id ?? null; },
    get ownerName() { return owner()?.name ?? ''; },
    /** Where to point: the meeting point, else this person. A spot or null. */
    target(followId) {
      if (!this.meet) return people.get(followId) ?? null;
      const { lat, lng, savedAt } = this.meet;
      return {
        lat, lng, savedAt, accuracy: MEET_ACCURACY_M, note: owner()?.note ?? '', id: `${lat},${lng}`, via: 'meet', room,
      };
    },
  };
}

/** Look at a share before joining it. Doesn't touch one already going on. */
export function previewShare({ room, key }, { onChange, onEnd }) {
  const group = createGroup(room);
  const preview = {
    group,
    endsAt: 0,
    get target() { return group.target(group.ownerId); },
  };
  const link = connect({ room, key, token: null }, {
    onStatus() {},
    onJoined(endsAt) { preview.endsAt = endsAt; },
    onPerson(id, owner, spot) { group.add(id, owner, spot); onChange(); },
    onLeft(id) { group.people.delete(id); },
    onEnd,
  });
  preview.close = link.close;
  return preview;
}

/**
 * onChange()                something to show has changed
 * onMeet(name, hadOne)      someone chose, changed or removed the meeting point;
 *                           the name may be empty
 * onTarget()                where the arrow should point has moved or changed
 * onLeft(person)            the person we were following stopped sharing
 * onEnd(why, sharing, room) 'ended', 'full', 'failed', 'time' or
 *                           'no-room-to-share'; were we sharing?
 */
export function createMeetup({ onChange, onMeet, onTarget, onLeft, onEnd }) {
  // { room, key, token, owner, minutes, started, shared, note, name, meet, meetSetAt, endsAt, followId }
  // token: only while sharing. started, shared: the service has let us in.
  let session = null;
  let group = null;
  let link = null;
  let connected = false;
  let pushes = 0; // times still to send at once, because the meeting point changed
  let stopGps = null;
  let gpsProblem = null;
  let here = null;
  let sent = null;
  let endTimer;
  let pushTimer;

  const sharing = () => Boolean(session?.token);

  /** False if another tab has stopped or changed this share since. */
  function isCurrent() {
    const stored = loadLive();
    return Boolean(session && stored) && stored.room === session.room && (stored.token ?? null) === (session.token ?? null);
  }
  function remember() {
    if (isCurrent()) saveLive(session);
    else detach();
  }

  function rememberMeet() {
    session.meet = group.meet;
    session.meetSetAt = group.meetSetAt;
  }

  function start(next, people = null) {
    detach();
    session = next;
    group = people ?? createGroup(session.room);
    group.setMeet(session.meet, session.meetSetAt);
    rememberMeet();
    if (!session.owner) session.followId ??= group.ownerId;
    saveLive(session);
    const mine = session; // ignore anything that arrives after leaving this share
    const ifMine = (action) => (...values) => { if (session === mine) action(...values); };
    link = connect(session, {
      isAllowed: isCurrent,
      onStatus: ifMine((now) => { connected = now; onChange(); }),
      onJoined: ifMine((endsAt) => {
        session.endsAt = endsAt;
        if (session.token) session.shared = true;
        remember();
        if (!session) return;
        runOutAt(endsAt);
        sent = null;
        sendIfNeeded();
      }),
      onPerson: ifMine((id, owner, spot, isNew) => {
        const hadOne = Boolean(group.meet);
        const newMeet = group.add(id, owner, spot);
        const newOwner = owner && !session.owner && !session.followId;
        if (newOwner) session.followId = id;
        if (newMeet) rememberMeet();
        if (newMeet || newOwner) remember();
        if (!session) return;
        onTarget();
        // Only who chose it can be the first to tell us, unless we've just joined.
        if (newMeet) onMeet(isNew ? spot.name || 'Your friend' : '', hadOne);
        onChange();
      }),
      onLeft: ifMine((id) => {
        const person = group.people.get(id);
        group.people.delete(id);
        if (person && session.followId === id) onLeft(person);
        onChange();
      }),
      onEnd: ifMine(over),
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
    stopGps = here = gpsProblem = null;
    if (!sharing()) return;
    stopGps = watchLocation({
      startWithLatest: true,
      onReading(reading) {
        here = reading;
        if (gpsProblem) { gpsProblem = null; onChange(); }
        sendIfNeeded();
      },
      onProblem(problem) { gpsProblem = problem; onChange(); },
    });
  }

  async function sendIfNeeded() {
    // Only while Ping is on screen, as we tell people.
    if (!sharing() || !here || !isVisible()) return;
    if (pushes === 0 && Date.now() - here.at > OLD_MS) return;
    const since = sent ? Date.now() - sent.when : Infinity;
    const moved = sent ? distanceBetween(sent, here) : Infinity;
    if (pushes > 0) {
      if (since < PUSH_GAP_MS) {
        clearTimeout(pushTimer);
        pushTimer = setTimeout(sendIfNeeded, PUSH_GAP_MS - since);
        return;
      }
    } else if (since < MIN_GAP_MS || (moved < MIN_MOVE_M && since < STILL_HERE_MS)) return;
    if (!isCurrent()) { detach(); onChange(); return; }
    const before = sent;
    sent = { lat: here.lat, lng: here.lng, when: Date.now() };
    const { note, name } = session;
    const { meet, meetSetAt } = group;
    const extras = { note, name, age: (Date.now() - here.at) / 1000, meet, meetSetAt };
    if (!(await link.send(here, extras).catch(() => false))) {
      sent = before;
    } else if (pushes > 0) { // twice, in case the first arrived too soon to count
      pushes--;
      sendIfNeeded();
    }
  }
  setInterval(sendIfNeeded, 5000);

  function over(why) {
    if (why === 'replaced') { // Ping is open in another tab, which has it now
      detach();
      onChange();
      return;
    }
    const wasSharing = sharing();
    const { room } = session;
    if (why === 'full' && wasSharing && !session.owner) { // room to follow, but not to share
      start({ ...session, token: null }, group);
      onEnd('no-room-to-share', false, room);
      return;
    }
    if (wasSharing && why !== 'ended') addStop(session); // make sure
    forget();
    onEnd(why, wasSharing, room);
    onChange();
  }

  /** Let go of the share in this tab, but leave it stored. */
  function detach() {
    link?.close();
    stopGps?.();
    clearTimeout(endTimer);
    clearTimeout(pushTimer);
    link = stopGps = session = group = here = sent = gpsProblem = null;
    connected = false;
    pushes = 0;
  }
  function forget() {
    const current = isCurrent();
    detach();
    if (current) clearLive();
  }

  function resume() {
    if (!isVisible()) return; // when it's looked at
    const saved = loadLive();
    if (!saved) return;
    if (saved.stopping) { // from an earlier version of Ping
      clearLive();
      if (saved.token) addStop(saved);
      return;
    }
    start(saved);
  }
  // Only one tab takes part at a time: the one looked at last.
  document.addEventListener('visibilitychange', () => {
    if (!isVisible()) return;
    if (session && !isCurrent()) detach();
    if (!session) resume();
    onChange();
  });
  onLiveChangedElsewhere(() => {
    if (!session || isCurrent()) return;
    detach();
    onChange();
  });

  return {
    get active() { return Boolean(session); },
    get sharing() { return sharing(); },
    get owner() { return Boolean(session?.owner); },
    get connected() { return connected; },
    get endsAt() { return session?.endsAt ?? 0; },
    get people() { return group ? [...group.people.values()] : []; },
    get here() { return here; },
    get gpsProblem() { return gpsProblem; },
    get meet() { return group?.meet ? group.target(null) : null; },
    /** Where our arrow should point: the meeting point, else the person we follow. */
    get target() { return group?.target(session.followId) ?? null; },
    get ownerName() { return group?.ownerName ?? ''; },
    get room() { return session?.room ?? null; },
    get invitation() { return session && { room: session.room, key: session.key }; },

    /** Carry on with a share from before Ping was closed. */
    resume,
    async share(minutes, note, name) {
      const next = await newShare(minutes, note, name);
      this.quit();
      start(next);
    },
    /** Join a share, after looking at it with previewShare(). */
    follow({ room, key }, preview) {
      if (session?.room === room) return;
      this.quit();
      start({ room, key, token: null, owner: false, note: '', name: '', meet: null, endsAt: preview.endsAt }, preview.group);
    },
    shareBack(name) {
      if (!session || session.owner || session.token) return;
      start({ ...session, token: newToken(), shared: false, name: shortName(name) }, group);
    },
    /** Stop sending our position. The owner stopping ends it for everyone. */
    stopSharing() {
      if (!sharing()) return;
      if (session.owner) {
        this.quit();
        return;
      }
      const { room, token, endsAt } = session;
      start({ ...session, token: null }, group);
      addStop({ room, token, endsAt });
    },
    /** Finished with this share: stop sending, and stop following. */
    quit() {
      if (!session) return;
      const { room, token, endsAt } = session;
      forget();
      if (token) addStop({ room, token, endsAt });
      onChange();
    },
    /** Anyone sharing can choose: { lat, lng }, or null to go back to following people. */
    setMeet(place) {
      if (!sharing()) return;
      const meet = place && { lat: place.lat, lng: place.lng, accuracy: MEET_ACCURACY_M, savedAt: Date.now(), note: '' };
      group.setMeet(meet, Math.max(link.now(), group.meetSetAt + 1));
      rememberMeet();
      pushes = 2;
      remember();
      sendIfNeeded();
      onChange();
    },
    /** Point our arrow at this person, while there's no meeting point. */
    followPerson(id) {
      if (!group?.people.has(id)) return;
      session.followId = id;
      remember();
    },
  };
}

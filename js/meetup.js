// Runs one live share at a time. Everyone with the link follows the owner, or
// goes to the meeting point if anyone sharing has chosen one. Every phone passes
// on the newest choice it knows, so it outlasts whoever made it. Decides when to send
// your position, and remembers the share if Ping is closed. The screens are in
// app.js. Stopping is in stops.js.
import { MEET_ACCURACY_M, connect, newShare, newToken, shortMeetNote, shortName } from './live.js';
import { distanceBetween } from './geo.js';
import { watchLocation } from './location.js';
import { addStop } from './stops.js';
import { clearLive, loadLive, onLiveChangedElsewhere, saveLive } from './storage.js';

const MIN_GAP_MS = 4000;
const MIN_MOVE_M = 4;
const STILL_HERE_MS = 25000; // send even if not moving, so friends know we're still there
const OLD_MS = 30000;
const PUSH_GAP_MS = 1500; // the service ignores anything sent within 0.9 s

export const THERE_M = 25; // this close to the meeting point counts as there
const ROUGH_GPS_M = 50; // too vague to say someone has arrived

const isVisible = () => document.visibilityState === 'visible';

/** Everyone else sharing in one room, and where they're meeting. */
function createGroup(room) {
  const people = new Map();
  const owner = () => [...people.values()].find((p) => p.owner);
  return {
    people,
    meet: null, // { lat, lng, savedAt, note }
    meetSetAt: 0, // when it was chosen or removed; the newest wins
    meetBy: '', // the name of whoever did
    /** Returns true if this person knew of a newer meeting point. */
    add(id, isOwner, { meet, meetSetAt, meetBy, ...where }) {
      people.set(id, { ...where, id, owner: isOwner, via: 'live', room });
      return this.setMeet(meet, meetSetAt, meetBy);
    },
    setMeet(meet, setAt, by) {
      if (!(setAt > this.meetSetAt)) return false;
      const words = (m) => m && [m.lat, m.lng, m.note].join();
      const isSame = words(meet) === words(this.meet) && by === this.meetBy && this.meetSetAt > 0;
      this.meet = meet;
      this.meetSetAt = setAt;
      this.meetBy = by;
      return !isSame;
    },
    get ownerId() { return owner()?.id ?? null; },
    get ownerName() { return owner()?.name ?? ''; },
    /** Where to point: the meeting point, else this person. A spot or null. */
    target(followId) {
      if (!this.meet) return people.get(followId) ?? null;
      const { lat, lng, savedAt, note } = this.meet;
      return {
        lat, lng, savedAt, accuracy: MEET_ACCURACY_M, note: note || (owner()?.note ?? ''), id: `${lat},${lng}`, via: 'meet', room,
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
 * onArrive(person)          someone else has reached the meeting point
 * onTarget()                where the arrow should point has moved or changed
 * onLeft(person)            the person we were following stopped sharing
 * onEnd(why, sharing, room, meet) 'ended', 'full', 'failed', 'time' or
 *                           'no-room-to-share'; were we sharing,
 *                           and where was the meeting point, as a spot?
 */
export function createMeetup({ onChange, onMeet, onArrive, onTarget, onLeft, onEnd }) {
  // { room, key, token, owner, minutes, started, shared, note, name, meet, meetSetAt, meetBy, meetPickedAt, endsAt, followId }
  // meetPickedAt: our own clock when we chose, until we know the service's time.
  // token: only while sharing. started, shared: the service has let us in.
  const oldSelves = new Set(); // what the service called us in shares we've stopped
  let turn = 0; // changes if starting is cancelled
  let session = null;
  let group = null;
  let link = null;
  let connected = false;
  let arrived = new Set(); // ids of people already at this meeting point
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
    else over('replaced');
  }

  function rememberMeet() {
    session.meet = group.meet;
    session.meetSetAt = group.meetSetAt;
    session.meetBy = group.meetBy;
  }

  const isThere = (p) => Boolean(group.meet) && p.accuracy <= ROUGH_GPS_M && distanceBetween(p, group.meet) < THERE_M;
  /** A new meeting point: whoever is there already hasn't just arrived. */
  function resetArrived() {
    arrived = new Set([...group.people.values()].filter(isThere).map((p) => p.id));
  }
  /** Returns true the first time this person gets to this meeting point. */
  function hasArrived(person) {
    if (arrived.has(person.id) || !isThere(person)) return false;
    arrived.add(person.id);
    return true;
  }

  function start(next, people = null) {
    detach();
    session = next;
    group = people ?? createGroup(session.room);
    group.setMeet(session.meet, session.meetSetAt, session.meetBy);
    rememberMeet();
    resetArrived();
    if (!session.owner) session.followId ??= group.ownerId;
    saveLive(session);
    const mine = session; // ignore anything that arrives after leaving this share
    const ifMine = (action) => (...values) => { if (session === mine) action(...values); };
    link = connect(session, {
      isAllowed: isCurrent,
      onStatus: ifMine((now) => { connected = now; onChange(); }),
      onJoined: ifMine((endsAt, ids) => {
        session.endsAt = endsAt;
        if (session.token) session.shared = true;
        useServiceTime();
        remember();
        // People who stopped while we weren't connected.
        for (const id of [...(group?.people.keys() ?? [])]) if (session && !ids.includes(id)) personLeft(id);
        if (!session) return;
        runOutAt(endsAt);
        sent = null;
        sendIfNeeded();
      }),
      onPerson: ifMine((id, owner, spot, isNew) => {
        if (oldSelves.has(id)) return;
        const hadOne = Boolean(group.meet);
        const known = group.meetSetAt;
        const newMeet = group.add(id, owner, spot);
        const newOwner = owner && !session.owner && !session.followId;
        if (newOwner) session.followId = id;
        if (newMeet) resetArrived();
        const person = group.people.get(id);
        const justArrived = hasArrived(person) && isNew && Date.now() - person.savedAt < OLD_MS;
        if (group.meetSetAt !== known) rememberMeet();
        if (group.meetSetAt !== known || newOwner) remember();
        if (!session) return;
        onTarget();
        if (newMeet) onMeet(group.meetBy, hadOne);
        if (justArrived) onArrive(person);
        onChange();
      }),
      onLeft: ifMine(personLeft),
      onEnd: ifMine(over),
    });
    runOutAt(session.endsAt);
    followGps();
    onChange();
  }

  function personLeft(id) {
    const person = group.people.get(id);
    group.people.delete(id);
    if (person && session.followId === id) onLeft(person);
    onChange();
  }

  /** Our clock may be wrong, so date our choice by the service's. */
  function useServiceTime() {
    const now = link.now();
    const { meetPickedAt } = session;
    if (meetPickedAt) {
      delete session.meetPickedAt;
      group.meetSetAt = Math.max(group.meetSetAt, now - (Date.now() - meetPickedAt));
    }
    group.meetSetAt = Math.min(group.meetSetAt, now);
    rememberMeet();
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
    if (!isCurrent()) { over('replaced'); return; }
    const before = sent;
    sent = { lat: here.lat, lng: here.lng, when: Date.now() };
    const { note, name } = session;
    const { meet, meetSetAt, meetBy } = group;
    const extras = { note, name, age: (Date.now() - here.at) / 1000, meet, meetSetAt, meetBy };
    if (!(await link.send(here, extras).catch(() => false))) {
      sent = before;
    } else if (pushes > 0) { // twice, in case the first arrived too soon to count
      pushes--;
      sendIfNeeded();
    }
  }
  setInterval(sendIfNeeded, 5000);

  function over(why) {
    if (why === 'replaced' && session.endsAt > 0 && session.endsAt <= Date.now()) why = 'time';
    if (why === 'replaced') { // Ping is open in another tab, which has it now
      detach();
      onChange();
      return;
    }
    const wasSharing = sharing();
    const { room } = session;
    const meet = group.meet && group.target(null);
    if (why === 'full' && wasSharing && !session.owner) { // room to follow, but not to share
      start({ ...session, token: null }, group);
      onEnd('no-room-to-share', false, room);
      return;
    }
    if (wasSharing && why !== 'ended') addStop(session); // make sure
    forget();
    onEnd(why, wasSharing, room, meet);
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
  /** Stop a share that this phone has stored but this tab has let go of. */
  function stopStored() {
    const stored = loadLive();
    if (stored?.token && stored.token !== session?.token) addStop(stored);
  }
  function sayStop() {
    if (link.id) oldSelves.add(link.id);
    link.sayStop();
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
    if (session && !isCurrent()) over('replaced');
    if (!session) resume();
    onChange();
  });
  onLiveChangedElsewhere(() => {
    if (session && !isCurrent()) over('replaced');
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
    /** What was typed about the meeting point. */
    get meetNote() { return group?.meet?.note ?? ''; },
    get room() { return session?.room ?? null; },
    get invitation() { return session && { room: session.room, key: session.key }; },

    /** Carry on with a share from before Ping was closed. */
    resume,
    async share(minutes, note, name) {
      const mine = ++turn;
      const next = await newShare(minutes, note, name);
      if (mine !== turn) return; // cancelled meanwhile
      stopStored();
      this.quit();
      start(next);
    },
    /** Join a share, after looking at it with previewShare(). */
    follow({ room, key }, preview) {
      if (session?.room === room) return;
      stopStored();
      this.quit();
      start({ room, key, token: null, owner: false, note: '', name: '', meet: null, meetSetAt: 0, meetBy: '', endsAt: preview.endsAt }, preview.group);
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
      sayStop();
      start({ ...session, token: null }, group);
      addStop({ room, token, endsAt });
    },
    /** Finished with this share: stop sending, and stop following. */
    quit() {
      turn++;
      if (!session) return;
      const { room, token, endsAt } = session;
      if (token) sayStop();
      forget();
      if (token) addStop({ room, token, endsAt });
      onChange();
    },
    /** Anyone sharing can choose: { lat, lng, note }, or null to go back to following people. */
    setMeet(place) {
      if (!sharing()) return;
      const meet = place && { lat: place.lat, lng: place.lng, accuracy: MEET_ACCURACY_M, savedAt: Date.now(), note: shortMeetNote(place.note) };
      if (link.now() === null) session.meetPickedAt = Date.now();
      group.setMeet(meet, Math.max(link.now() ?? 0, group.meetSetAt + 1), session.name || 'Your friend');
      rememberMeet();
      resetArrived();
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

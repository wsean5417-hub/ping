// Everything to do with GPS.
// A reading is { lat, lng, accuracy, at, course, speed }. Accuracy is in metres.
// course (degrees from true north) and speed (metres a second) may be null.
// Problems are one of: 'insecure', 'unsupported', 'denied', 'unavailable'.

// How far out a reading can be before it needs a word of warning.
export const POOR_ACCURACY_M = 30;
export const WEAK_GPS_M = 50;
export const ROUGH_M = 500; // Precise Location is probably off
export const STALE_MS = 30000; // and how old

const GPS_OPTIONS = { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 };
const RESTART_AFTER_MS = 20000;
const OLD_FIX_MS = 10000;
const FIRST_OLD_MS = 30000;
const LATEST_MS = 120000; // it's shown as old after 30 seconds
const DAY_MS = 24 * 60 * 60 * 1000;
const SECOND_LOOK_MS = 2500;
const numberOrNull = (n) => (Number.isFinite(n) ? n : null);

let latest = null; // the newest reading anywhere in Ping

function blockedReason() {
  if (!window.isSecureContext) return 'insecure';
  if (!('geolocation' in navigator)) return 'unsupported';
  return null;
}

/**
 * Follow the phone's position until the returned stop() is called.
 * Restarts itself if readings dry up, which phones do after a screen lock.
 * startWithLatest: begin with a recent reading if there is one. A phone that
 * isn't moving can take a while to give another.
 */
export function watchLocation({ onReading, onProblem, startWithLatest = false }) {
  const blocked = blockedReason();
  if (blocked) {
    onProblem(blocked);
    return () => {};
  }

  let watchId = null;
  let lastActivity = 0;
  let denied = false;
  let newest = -Infinity; // the phone's own time for the newest reading
  let first = true;
  let stopped = false;

  const start = () => {
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    lastActivity = Date.now();
    watchId = navigator.geolocation.watchPosition(
      ({ coords, timestamp }) => {
        lastActivity = Date.now();
        denied = false;
        if (timestamp < newest - OLD_FIX_MS) return; // older than one we've had
        newest = Math.max(newest, timestamp);
        // The first reading after opening Ping can be an old one, so believe its
        // date. Later ones are new whatever the date says: clocks can disagree.
        const age = Date.now() - timestamp;
        const isOld = first && age > FIRST_OLD_MS && age < DAY_MS;
        first = false;
        latest = {
          lat: coords.latitude,
          lng: coords.longitude,
          accuracy: coords.accuracy,
          at: isOld ? timestamp : Date.now(),
          fixedAt: timestamp,
          course: numberOrNull(coords.heading),
          speed: numberOrNull(coords.speed),
        };
        onReading(latest);
      },
      (error) => {
        denied = error.code === error.PERMISSION_DENIED;
        onProblem(denied ? 'denied' : 'unavailable');
      },
      GPS_OPTIONS,
    );
  };

  const onVisible = () => {
    if (document.visibilityState !== 'visible') return;
    first = true;
    start();
  };
  const timer = setInterval(() => {
    const quiet = Date.now() - lastActivity > RESTART_AFTER_MS;
    if (quiet && !denied && document.visibilityState === 'visible') start();
  }, 5000);

  document.addEventListener('visibilitychange', onVisible);
  start();
  if (startWithLatest && latest && Date.now() - latest.at < LATEST_MS) {
    const recent = latest;
    queueMicrotask(() => { if (newest === -Infinity && !stopped) onReading(recent); });
  }

  return () => {
    stopped = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisible);
    navigator.geolocation.clearWatch(watchId);
  };
}

/**
 * The first GPS reading is often poor, so listen for a few seconds
 * and keep the most accurate. Rejects with { problem }.
 */
export function takeBestReading({
  onProgress = () => {}, settleMs = 8000, giveUpMs = 45000, goodEnoughM = 5, signal,
} = {}) {
  return new Promise((resolve, reject) => {
    let best = null;
    let count = 0;
    let settleTimer = null;
    let goodTimer = null;
    let finished = false;
    let stop = () => {};

    const finish = (problem) => {
      if (finished) return;
      finished = true;
      clearTimeout(settleTimer);
      clearTimeout(goodTimer);
      clearTimeout(giveUpTimer);
      stop();
      if (best) resolve(best);
      else reject({ problem });
    };
    const giveUpTimer = setTimeout(() => finish('unavailable'), giveUpMs);
    signal?.addEventListener('abort', () => { best = null; finish('cancelled'); });

    stop = watchLocation({
      onReading(reading) {
        if (finished) return;
        // Phones can hand over an old position first. Compare the phone's own
        // timestamps, not our clock, which may not match.
        const bestIsOld = best && reading.fixedAt - best.fixedAt > OLD_FIX_MS;
        if (!best || bestIsOld || reading.accuracy <= best.accuracy) best = reading;
        count++;
        onProgress(best);
        settleTimer ??= setTimeout(finish, settleMs);
        // Good already? Wait briefly for a second reading, in case it's old.
        if (best.accuracy <= goodEnoughM) {
          if (count > 1) finish();
          else goodTimer = setTimeout(finish, SECOND_LOOK_MS);
        }
      },
      onProblem(problem) {
        // 'unavailable' is often temporary; keep trying until giveUpMs.
        if (problem !== 'unavailable') finish(problem);
      },
    });
    if (finished) stop();
  });
}

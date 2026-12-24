// Everything to do with GPS.
// A reading is { lat, lng, accuracy, at, course, speed }. Accuracy is in metres.
// course (degrees from true north) and speed (metres a second) may be null.
// Problems are one of: 'insecure', 'unsupported', 'denied', 'unavailable'.

const GPS_OPTIONS = { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 };
const RESTART_AFTER_MS = 20000;
const numberOrNull = (n) => (Number.isFinite(n) ? n : null);

function blockedReason() {
  if (!window.isSecureContext) return 'insecure';
  if (!('geolocation' in navigator)) return 'unsupported';
  return null;
}

/**
 * Follow the phone's position until the returned stop() is called.
 * Restarts itself if readings dry up, which phones do after a screen lock.
 */
export function watchLocation({ onReading, onProblem }) {
  const blocked = blockedReason();
  if (blocked) {
    onProblem(blocked);
    return () => {};
  }

  let watchId = null;
  let lastActivity = 0;
  let denied = false;

  const start = () => {
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    lastActivity = Date.now();
    watchId = navigator.geolocation.watchPosition(
      ({ coords }) => {
        lastActivity = Date.now();
        denied = false;
        onReading({
          lat: coords.latitude,
          lng: coords.longitude,
          accuracy: coords.accuracy,
          at: Date.now(),
          course: numberOrNull(coords.heading),
          speed: numberOrNull(coords.speed),
        });
      },
      (error) => {
        denied = error.code === error.PERMISSION_DENIED;
        onProblem(denied ? 'denied' : 'unavailable');
      },
      GPS_OPTIONS,
    );
  };

  const onVisible = () => {
    if (document.visibilityState === 'visible') start();
  };
  const timer = setInterval(() => {
    const quiet = Date.now() - lastActivity > RESTART_AFTER_MS;
    if (quiet && !denied && document.visibilityState === 'visible') start();
  }, 5000);

  document.addEventListener('visibilitychange', onVisible);
  start();

  return () => {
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
    let settleTimer = null;
    let finished = false;
    let stop = () => {};

    const finish = (problem) => {
      if (finished) return;
      finished = true;
      clearTimeout(settleTimer);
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
        if (!best || reading.accuracy <= best.accuracy) best = reading;
        onProgress(best);
        settleTimer ??= setTimeout(finish, settleMs);
        if (best.accuracy <= goodEnoughM) finish();
      },
      onProblem(problem) {
        // 'unavailable' is often temporary; keep trying until giveUpMs.
        if (problem !== 'unavailable') finish(problem);
      },
    });
    if (finished) stop();
  });
}

// Things that carry on whichever screen is showing: keeping the phone awake,
// noticing when signal comes and goes, keeping maps, and updating Ping.
import { $ } from './dom.js';
import { showMessage } from './messages.js';
import { watchConnection } from './net.js';
import { isEverythingStored, loadFriendSpot, loadSpot } from './storage.js';
import { keepMapAround } from './tiles.js';
import { finding, map } from './screens/find.js';
import { meetup } from './screens/live.js';

export let online = null; // null until first checked

// Stop the phone dimming while walking. Not every phone supports this.
let screenLock = null;
export async function keepScreenOn() {
  if (!(finding || meetup.sharing)) letScreenSleep();
  if (!(finding || meetup.sharing) || document.visibilityState !== 'visible') return;
  try {
    if (screenLock && !screenLock.released) return;
    screenLock = await navigator.wakeLock?.request('screen');
    if (!(finding || meetup.sharing)) letScreenSleep(); // they left while we were asking
  } catch { /* e.g. battery saver; the app still works */ }
}
export function letScreenSleep() {
  if (finding || meetup.sharing) return;
  screenLock?.release().catch(() => {});
  screenLock = null;
}

// Keep the map around each saved spot. If some of it fails, try again later.
const keptAround = new Set();
export async function keepMaps() {
  if (online === false || document.visibilityState !== 'visible') return;
  for (const spot of [loadSpot(), loadFriendSpot()]) {
    const key = spot && `${spot.lat},${spot.lng}`;
    if (!key || keptAround.has(key)) continue;
    keptAround.add(key);
    if (!(await keepMapAround(spot).catch(() => false))) keptAround.delete(key);
  }
}

/** Called once, when Ping starts. */
export function startBackground() {
  setInterval(keepMaps, 30000);
  watchConnection((working) => {
    online = working;
    $('no-signal').hidden = online;
    if (!online) return;
    map?.retryGaps();
    keepMaps();
  });
  $('no-signal').onclick = () => showMessage(
    'No internet right now',
    'The arrow and distance still work. The map only shows the area around your spot and the parts you have already looked at.',
  );
  if ('serviceWorker' in navigator) lookForUpdates();
}

export let updateReady = false; // a newer Ping has been downloaded

function lookForUpdates() {
  const opened = Date.now();
  let touched = false;
  for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => { touched = true; }, { once: true });

  // A newer version has taken over. Switch to it now if they've only just opened
  // Ping, otherwise next time they're on the main screen. Never mid-journey.
  const updating = Boolean(navigator.serviceWorker.controller); // false on the very first visit
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!updating || updateReady) return;
    updateReady = true;
    const justOpened = !touched && Date.now() - opened < 20000;
    const explaining = $('message').open && !location.hash;
    if (justOpened && !explaining && isEverythingStored() && !meetup.sharing) location.reload();
  });
  navigator.serviceWorker.register('./sw.js').then((registration) => {
    // Home Screen apps can stay open for days, so look again when they return.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') registration.update().catch(() => {});
    });
  }).catch(() => {});
  navigator.serviceWorker.ready.then(() => { $('offline-ready').hidden = false; });
}

// Ties everything together: which screen is showing and what it says.
import {
  bearingBetween, directionWord, distanceBetween, errorRange,
  formatMetres, proximity, timeAgo, turnWords, wrap180,
} from './geo.js';
import {
  clearSpot, forgetLastSpot, loadLastSpot, loadSpot, onSpotChangedElsewhere, saveSpot,
} from './storage.js';
import { createArrowCheck } from './arrowcheck.js';
import { takeBestReading, watchLocation } from './location.js';
import { createCompass } from './compass.js';
import { createBackdrop, createMap } from './map.js';
import { keepPicture, nextPlace, pictureUrl } from './places.js';
import { watchConnection } from './net.js';
import { isIphone, openHelp } from './help.js';
import magnetic from '../vendor/magvar.js';

const POOR_ACCURACY_M = 30;
const WEAK_GPS_M = 50;
const STALE_MS = 30000;

const $ = (id) => document.getElementById(id);
const setText = (id, text) => {
  // Only touch the page when words change, so screen readers aren't spammed.
  if ($(id).textContent !== text) $(id).textContent = text;
};

function showScreen(name) {
  for (const el of document.querySelectorAll('[data-screen]')) {
    el.hidden = el.dataset.screen !== name;
  }
  document.body.dataset.showing = name;
  scrollTo(0, 0);
  $('picture').hidden = !['start', 'saving'].includes(name);
  $('backdrop').hidden = name !== 'saved';
}

// ---------- Maps behind the simple screens ----------

let place = null;
async function showStart() {
  showScreen('start');
  $('last-spot').hidden = !loadLastSpot();
  // A different famous place each time. Say where it is, so nobody thinks
  // Ping has got their location wrong.
  const next = await nextPlace(place);
  if (!next) return;
  place = next;
  $('picture').style.backgroundImage = `url("${pictureUrl(place)}")`;
  setText('place', `Just for show: ${place.name}`);
  $('place').style.setProperty('--letters', $('place').textContent.length);
  $('place').classList.add('ready');
  keepPicture(place);
}

let backdrop; // made the first time it's needed
function showSpotBehind(spot, covered) {
  if (backdrop === undefined) backdrop = createBackdrop($('backdrop'));
  backdrop?.showSpot(spot, covered);
}

// ---------- Messages ----------

const LOCATION_PROBLEMS = {
  denied: "Ping isn't allowed to see your location, so it can't guide you.",
  unavailable: "Your phone can't find its location. Check Location is turned on, and move into the open.",
  unsupported: "This browser can't find your location. Try Safari on iPhone or Chrome on Android.",
  insecure: 'Location only works on a secure page. The web address must start with https.',
};

let helpTopic = null;
function showMessage(title, text, topic = null) {
  setText('message-title', title);
  setText('message-text', text);
  helpTopic = topic;
  $('message-how').hidden = !topic;
  if (!$('message').open) $('message').showModal();
}
$('message-ok').onclick = () => $('message').close();
$('message-how').onclick = () => { $('message').close(); openHelp(helpTopic); };

// ---------- Saving a spot ----------

let cancelSaving = null;

async function rememberThisSpot() {
  showScreen('saving');
  setText('saving-progress', 'Stand still for a few seconds.');
  cancelSaving = new AbortController();
  try {
    const best = await takeBestReading({
      signal: cancelSaving.signal,
      onProgress: (r) =>
        setText('saving-progress', `Stand still. Accurate to about ${formatMetres(r.accuracy)} so far.`),
    });
    const before = loadSpot(); // "Try again" keeps the note already written
    const spot = {
      lat: best.lat, lng: best.lng, accuracy: best.accuracy, savedAt: Date.now(),
      note: before?.note ?? '',
    };
    const stored = saveSpot(spot);
    showSaved(spot, stored);
  } catch (error) {
    if (!error?.problem) throw error;
    // A failed "Try again" must not lose the spot saved before it.
    const earlier = loadSpot();
    if (earlier) showSaved(earlier, true);
    else showStart();
    if (error.problem !== 'cancelled') {
      showMessage('Spot not saved', LOCATION_PROBLEMS[error.problem],
        error.problem === 'denied' ? 'location' : null);
    }
  }
}

let justSaved = null;
function showSaved(spot, stored) {
  justSaved = spot;
  const poor = spot.accuracy > POOR_ACCURACY_M;
  setText('saved-title', poor ? 'Spot saved, but not very exactly' : 'Spot saved');
  setText('saved-accuracy', formatMetres(spot.accuracy));
  let advice = 'You can close Ping. Your spot will still be here.';
  if (!stored) {
    advice = "Your phone wouldn't store this spot. Keep this page open, and turn off private browsing next time.";
  } else if (spot.accuracy > 500) {
    advice = "Your phone is only sharing a rough location. Turn on Precise Location for your browser in your phone's settings.";
  } else if (poor) {
    advice = 'Move into the open, away from buildings and trees, then try again.';
  }
  setText('saved-advice', advice);
  $('save-again').hidden = !poor;
  showNote(spot);
  showScreen('saved');
  showSpotBehind(spot, $('saved-sheet').offsetHeight + 40);
}

$('remember').onclick = rememberThisSpot;
$('save-again').onclick = rememberThisSpot;
$('cancel-saving').onclick = () => cancelSaving?.abort();
$('guide-me').onclick = () => {
  compass.start(); // must happen directly in this tap, for iPhone permission
  startFinding(justSaved);
};

// ---------- Note ----------

function showNote({ note: text }) {
  setText('saved-note', text || 'Add a note');
  setText('spot-note-text', text);
  for (const id of ['saved-note', 'spot-note']) {
    if (text) $(id).setAttribute('aria-label', `${text}. Tap to change.`);
    else $(id).removeAttribute('aria-label');
  }
  $('spot-note').hidden = !text;
  $('add-note').hidden = Boolean(text) || !finding;
}

const currentSpot = () => finding?.spot ?? justSaved;

function editNote() {
  $('note').value = currentSpot().note;
  $('note-editor').showModal();
}
function saveNote() {
  const spot = currentSpot();
  spot.note = $('note').value.trim();
  $('note-editor').close();
  showNote(spot);
  if (!saveSpot(spot)) {
    showMessage('Note not stored', "Your phone wouldn't store this. Keep this page open so you don't lose it.");
  }
}
for (const id of ['saved-note', 'spot-note', 'add-note']) $(id).onclick = editNote;
$('note-save').onclick = saveNote;
$('note-cancel').onclick = () => $('note-editor').close();

// ---------- Finding the way back ----------
// startFinding() accepts any spot (see validSpot in storage.js). A spot sent by
// a friend could be passed in here later without changing anything below.

let finding = null; // { spot, stop, here, problem, near, arrowCheck }
let heading = null; // degrees from magnetic north
let compassStatus = null;
let map; // made the first time it's needed
let arrowAngle = 0;

const compass = createCompass({
  onHeading(h) { heading = h; requestDraw(); },
  onStatus(status) {
    compassStatus = status;
    requestDraw();
  },
});

function startFinding(spot) {
  finding?.stop();
  finding = { spot, stop: () => {}, here: null, problem: null, near: false, arrowCheck: createArrowCheck() };
  showNote(spot);
  $('directions').href = directionsUrl(spot);
  showScreen('finding');
  if (map === undefined) {
    map = createMap($('map'), (moved) => { $('recentre').hidden = !moved; });
  }
  map?.setCovered($('card').offsetHeight);
  map?.show(spot, null);
  followLocation();
  compass.start(); // on iPhone this may answer 'needs-tap'
  keepScreenOn();
  requestDraw();
}

function followLocation() {
  const current = finding;
  current.stop();
  current.problem = null;
  current.stop = watchLocation({
    onReading(reading) {
      current.here = reading;
      current.problem = null;
      const pointing = compassStatus === 'on' && heading !== null;
      current.arrowCheck.add(reading, pointing ? heading + magneticOffset(reading) : null);
      map?.show(current.spot, reading);
      requestDraw();
    },
    onProblem(problem) {
      // A brief gap in GPS isn't worth a warning if we had a recent reading.
      const recent = current.here && Date.now() - current.here.at < STALE_MS;
      if (problem === 'unavailable' && recent) return;
      current.problem = problem;
      requestDraw();
    },
  });
}

function stopFinding() {
  finding?.stop();
  finding = null;
  justSaved = null;
  $('add-note').hidden = true;
  $('note-editor').close();
  $('confirm-back').close();
  showStart();
}

let drawQueued = false;
function requestDraw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => { drawQueued = false; draw(); });
}

function draw() {
  if (!finding) return;
  const { spot, here, problem } = finding;

  $('find-problem').hidden = !problem;
  if (problem) {
    setText('find-problem-text', LOCATION_PROBLEMS[problem]);
    $('find-how').hidden = problem !== 'denied';
  }
  setText('saved-ago', `Saved ${timeAgo(spot.savedAt)}`);

  let place = 'far';
  let bearing = null;
  if (here) {
    const distance = distanceBetween(here, spot);
    const range = errorRange(spot, here);
    place = proximity(distance, range, finding.near);
    finding.near = place !== 'far';
    bearing = bearingBetween(here, spot);

    setText('distance', formatMetres(distance));
    $('distance').style.setProperty('--letters', $('distance').textContent.length);
    setText('gps-note', gpsNote(here, place, range));
  } else {
    setText('distance', '–');
    setText('gps-note', problem ? '' : 'Finding where you are…');
  }
  // This close, GPS error makes any arrow random, so the message replaces it.
  $('near').hidden = place !== 'near';
  $('dial').hidden = place === 'near';
  $('card').classList.toggle('is-near', place === 'near');
  drawDial(place, bearing, here);
}

function gpsNote(here, place, range) {
  const age = Date.now() - here.at;
  if (age > STALE_MS) return `Waiting for GPS. This is from ${timeAgo(here.at)}.`;
  if (place === 'vague') return `Your spot is within about ${formatMetres(range)}. GPS can't be more exact here.`;
  if (here.accuracy > WEAK_GPS_M) return `GPS is weak: could be ${formatMetres(here.accuracy)} out`;
  return `GPS within ${formatMetres(here.accuracy)}`;
}

function drawDial(place, bearing, here) {
  const arrowWorks = ['on', 'shaky'].includes(compassStatus) && heading !== null;
  const blocked = compassStatus === 'denied';
  const needsTap = (blocked || compassStatus === 'needs-tap') && place !== 'near';
  const showArrow = arrowWorks && bearing !== null && place !== 'near';
  const arrowWrong = finding.arrowCheck.isWrong();
  $('arrow').toggleAttribute('hidden', !showArrow);
  $('arrow').classList.toggle('doubtful', arrowWrong || compassStatus === 'shaky');
  $('directions').hidden = place === 'near';
  $('turn-on-arrow').hidden = !needsTap;
  setText('turn-on-arrow', blocked ? 'Arrow blocked. Fix it' : 'Turn on the arrow');

  let inDial = '';
  let below = '';
  if (place === 'near') {
    // Nothing to add: the big message says it all.
  } else if (needsTap) {
    below = bearing === null ? '' : `Head ${directionWord(bearing)}`;
  } else if (bearing === null) {
    inDial = finding.problem ? 'No location' : 'Finding you…';
  } else if (showArrow) {
    const trueHeading = heading + magneticOffset(here);
    const relative = wrap180(bearing - trueHeading);
    arrowAngle += wrap180(relative - arrowAngle); // always turn the short way
    $('arrow').style.transform = `rotate(${arrowAngle.toFixed(1)}deg)`;
    if (arrowWrong) below = 'Arrow may be wrong. Follow the map.';
    else if (compassStatus === 'shaky') below = 'Compass unsure: move your phone in a figure of eight';
    else below = turnWords(relative);
  } else {
    inDial = `Head ${directionWord(bearing)}`;
    below = {
      none: 'No compass found. Use the map.',
      shaky: 'Compass unsure: move your phone in a figure of eight',
    }[compassStatus] ?? '';
  }
  setText('dial-text', inDial);
  $('dial-text').hidden = !inDial;
  setText('turn', below);
}

// Compasses point to magnetic north, which can be over 15° from true north.
let offsetFor = null;
let offset = 0;
function magneticOffset(here) {
  if (!offsetFor || distanceBetween(offsetFor, here) > 20000) {
    offsetFor = here;
    offset = magnetic.magvar(here.lat, here.lng);
  }
  return offset;
}

$('turn-on-arrow').onclick = () => {
  if (compassStatus === 'denied') openHelp('compass');
  else compass.start();
};
$('find-retry').onclick = () => { followLocation(); requestDraw(); };
$('find-how').onclick = () => openHelp('location');

$('back').onclick = () => $('confirm-back').showModal();
$('back-no').onclick = () => $('confirm-back').close();
$('back-yes').onclick = () => { clearSpot(finding.spot); stopFinding(); };

$('bring-back').onclick = () => {
  const spot = loadLastSpot();
  if (!spot) { // it expired while the page was open
    $('last-spot').hidden = true;
    return;
  }
  compass.start(); // needs to be in this tap, for iPhone permission
  if (saveSpot(spot)) forgetLastSpot();
  startFinding(spot);
};
$('forget-last').onclick = () => { forgetLastSpot(); $('last-spot').hidden = true; };

// ---------- Walking directions, in the phone's own maps app ----------

function directionsUrl({ lat, lng }) {
  const to = `${lat.toFixed(6)},${lng.toFixed(6)}`;
  return isIphone
    ? `https://maps.apple.com/?daddr=${to}&dirflg=w`
    : `https://www.google.com/maps/dir/?api=1&destination=${to}&travelmode=walking`;
}
$('directions').onclick = (event) => {
  if (online !== false) return;
  event.preventDefault();
  showMessage('Directions need internet', 'You have no internet right now. Follow the arrow and distance instead.');
};

// ---------- Map ----------

$('recentre').onclick = () => map?.recentre();

// The card grows and shrinks with its messages. Keep the pins clear of it.
new ResizeObserver(() => {
  const height = $('card').offsetHeight;
  if (!height) return;
  document.body.style.setProperty('--card', `${height}px`);
  map?.setCovered(height);
}).observe($('card'));

// ---------- Screen, signal and offline ----------

let online = null; // null until first checked

// Stop the phone dimming while walking. Not every phone supports this.
let screenLock = null;
async function keepScreenOn() {
  if (!finding || document.visibilityState !== 'visible') return;
  try {
    if (!screenLock || screenLock.released) screenLock = await navigator.wakeLock?.request('screen');
  } catch { /* e.g. battery saver; the app still works */ }
}
document.addEventListener('visibilitychange', keepScreenOn);

setInterval(requestDraw, 5000); // keeps "Saved 5 minutes ago" up to date

watchConnection((working) => {
  online = working;
  $('no-signal').hidden = online;
  if (online) map?.retryGaps();
});
$('no-signal').onclick = () => showMessage(
  'No internet right now',
  'The arrow and distance still work. The map only shows the parts you have already looked at.',
);
$('open-help').onclick = () => openHelp();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
  navigator.serviceWorker.ready.then(() => { $('offline-ready').hidden = false; });
}

// ---------- Start ----------

onSpotChangedElsewhere((spot) => {
  if (spot) startFinding(spot);
  else if (finding) stopFinding();
});

loadLastSpot(); // deletes it if it's over a day old
const saved = loadSpot();
if (saved) startFinding(saved);
else showStart();

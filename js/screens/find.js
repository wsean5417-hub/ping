// Finding the way back.
// Works the same for your own spot ('mine') and one a friend sent ('friend').
// Everything below reads finding.spot afresh each time, so live sharing can
// replace finding.spot as the friend moves, then call requestDraw().
import { goQuiet, guideWithoutLooking, spokenGuide } from '../aloud.js';
import { createArrowCheck } from '../arrowcheck.js';
import { keepScreenOn, letScreenSleep, online } from '../background.js';
import { createCompass, magneticOffset } from '../compass.js';
import { $, setText, sideways } from '../dom.js';
import {
  bearingBetween, directionWord, distanceBetween, errorRange, formatDistance,
  proximity, timeAgo, turnWords, wrap180,
} from '../geo.js';
import { isIphone, openHelp } from '../help.js';
import { STALE_MS, watchLocation, WEAK_GPS_M } from '../location.js';
import { createMap } from '../map.js';
import { LOCATION_PROBLEMS, showMessage } from '../messages.js';
import { showScreen } from '../screens.js';
import { clearFriendSpot, clearSpot } from '../storage.js';
import { friendAge } from '../wording.js';
import { checkStopped, meetup, showOthers } from './live.js';
import { showNote } from './note.js';
import { forgetJustSaved } from './save.js';
import { showStart } from './start.js';

export let resume = null; // what they were being guided to, to go back to afterwards

export let finding = null; // { kind, spot, stop, here, problem, near, arrowCheck }
export let heading = null; // degrees from magnetic north
export let compassStatus = null;
export let map; // made the first time it's needed
let arrowAngle = 0;

export const compass = createCompass({
  onHeading(h) { heading = h; requestDraw(); },
  onStatus(status) {
    compassStatus = status;
    requestDraw();
  },
});

export function startFinding(spot, kind = 'mine') {
  finding?.stop();
  finding = { kind, spot, stop: () => {}, here: null, problem: null, near: false, arrowCheck: createArrowCheck() };
  showNote(spot);
  $('directions').href = directionsUrl(spot);
  showScreen('finding');
  followLocation(); // before the map, which matters less
  compass.start(); // on iPhone this may answer 'needs-tap'
  if (map === undefined) {
    map = createMap($('map'), (moved) => { $('recentre').hidden = !moved; });
  }
  aimAt(spot);
  map?.setCovered(coveredByCard());
  map?.show(spot, null);
  showOthers();
  keepScreenOn();
  requestDraw();
}

/** Words and map framing for somewhere new. */
export function aimAt(spot) {
  const mine = finding.kind === 'mine';
  const meeting = spot.via === 'meet';
  finding.near = false;
  finding.readNote = finding.mentionedNote = false;
  spokenGuide.reset(); // say the new direction, even if it's in the same words
  setText('back', mine ? "I'm back" : meeting ? 'Finish' : 'Found them');
  map?.startOver();
  map?.setSpotLabel(mine ? 'Your spot' : meeting ? 'Meet here' : spot.name || 'Friend');
}

function followLocation() {
  const current = finding;
  current.stop();
  current.problem = null;
  current.stop = watchLocation({
    startWithLatest: true,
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

export function endFinding() {
  finding?.stop();
  finding = null;
  forgetJustSaved();
  $('add-note').hidden = true;
  $('note-editor').close();
  $('confirm-back').close();
  goQuiet();
  letScreenSleep();
}

/** Leave for a moment, to share say. finishSharing() goes back to it. */
export function pauseFinding() {
  if (!finding) return;
  resume = { spot: finding.spot, kind: finding.kind };
  endFinding();
}
export function forgetResume() { resume = null; }

/** Back to the main screen. Doesn't clear anything. */
export function stopFinding() {
  endFinding();
  showStart();
}

let drawQueued = false;
export function requestDraw() {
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
  const age = finding.kind === 'mine' ? `saved ${timeAgo(spot.savedAt)}` : friendAge(spot);
  setText('saved-ago', age[0].toUpperCase() + age.slice(1));

  const stale = Boolean(here) && Date.now() - here.at > STALE_MS;
  $('guide').classList.toggle('stale', stale);

  let place = 'far';
  let bearing = null;
  if (here) {
    const distance = distanceBetween(here, spot);
    const range = errorRange(spot, here);
    // An old position can't tell us they're nearly there.
    place = stale ? 'far' : proximity(distance, range, finding.near);
    finding.near = place !== 'far';
    bearing = bearingBetween(here, spot);

    setText('distance', formatDistance(distance));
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
  guideWithoutLooking(place, bearing, here, stale);
}

function gpsNote(here, place, range) {
  const age = Date.now() - here.at;
  if (age > STALE_MS) return `Waiting for GPS. This is from ${age < 60000 ? 'under a minute ago' : timeAgo(here.at)}.`;
  if (place === 'vague') return `${finding.kind === 'mine' ? 'Your spot is' : finding.spot.via === 'meet' ? "It's" : 'They are'} within about ${formatDistance(range)}. GPS can't be more exact here.`;
  if (here.accuracy > WEAK_GPS_M) return `GPS is weak: could be ${formatDistance(here.accuracy)} out`;
  return `GPS within ${formatDistance(here.accuracy)}`;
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

$('turn-on-arrow').onclick = () => {
  if (compassStatus === 'denied') openHelp('compass');
  else compass.start();
};
$('find-retry').onclick = () => { followLocation(); requestDraw(); };
$('find-how').onclick = () => openHelp('location');

$('back').onclick = () => {
  const { kind, spot } = finding;
  let title = 'Found them?';
  let text = "This clears the spot your friend sent. Your own spot isn't affected.";
  let yes = 'Yes, found them';
  if (kind === 'mine') {
    title = 'Are you back?';
    text = 'This clears your spot and note. You can bring them back for the next 24 hours.';
    yes = "Yes, I'm back";
  } else if (spot.room) {
    const meeting = spot.via === 'meet';
    const live = spot.room === meetup.room;
    if (meeting) {
      title = 'Finished?';
      yes = 'Yes, finish';
    }
    text = `This stops guiding you ${meeting ? 'to the meeting point' : 'to them'}.`;
    if (live && meetup.owner && meetup.sharing) {
      text += ` It also ends live sharing for everyone.${meeting ? " They keep the meeting point. If you're waiting for others, leave Ping open instead." : ''}`;
    } else if (live && meetup.sharing) text += ' It also stops sharing your location.';
  }
  setText('confirm-title', title);
  setText('confirm-text', text);
  setText('back-yes', yes);
  $('confirm-back').showModal();
};

$('back-no').onclick = () => $('confirm-back').close();
$('back-yes').onclick = () => {
  if (finding.kind === 'mine') clearSpot(finding.spot);
  else {
    if (finding.spot.room && finding.spot.room === meetup.room) {
      if (meetup.sharing) checkStopped();
      meetup.quit();
    }
    clearFriendSpot();
  }
  stopFinding();
};

export function directionsUrl({ lat, lng }) {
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

$('recentre').onclick = () => map?.recentre();

// The card grows and shrinks with its messages. Keep the pins clear of it.
// With the phone sideways, the card is at the left instead of the top.
const coveredByCard = () => (sideways.matches
  ? { top: 0, left: $('card').offsetLeft + $('card').offsetWidth }
  : { top: $('card').offsetHeight, left: 0 });

function cardChanged() {
  const height = $('card').offsetHeight;
  if (!height) return;
  document.body.style.setProperty('--card', `${height}px`);
  map?.setCovered(coveredByCard());
}
new ResizeObserver(cardChanged).observe($('card'));
sideways.addEventListener('change', cardChanged);

document.addEventListener('close', requestDraw, true); // directions wait while a box is open

// Ties everything together: which screen is showing and what it says.
import {
  bearingBetween, directionWord, distanceBetween, errorRange,
  formatMetres, proximity, timeAgo, turnWords, wrap180,
} from './geo.js';
import {
  cleanText, clearFriendSpot, clearSpot, forgetLastSpot, loadFriendSpot, loadLastSpot, loadSpot,
  isEverythingStored, isSpotStored, onSpotChangedElsewhere, saveFriendSpot, saveSpot,
} from './storage.js';
import { CODE_ACCURACY_M, CODE_RANGE_M, cleanCode, makeCode, makeLink, readCode, readLink } from './share.js';
import { LIVE_SERVICE, liveLink } from './live.js';
import { createMeetup } from './meetup.js';
import { createArrowCheck } from './arrowcheck.js';
import { takeBestReading, watchLocation } from './location.js';
import { createCompass } from './compass.js';
import { createBackdrop, createMap } from './map.js';
import { keepMapAround } from './tiles.js';
import { keepPicture, nextPlace, pictureUrl } from './places.js';
import { watchConnection } from './net.js';
import { isIphone, openHelp } from './help.js';
import magnetic from '../vendor/magvar.js';

const POOR_ACCURACY_M = 30;
const WEAK_GPS_M = 50;
const STALE_MS = 30000;
const SHARE_FRESH_MS = 3 * 60000;
const LIVE_NOW_MS = 50000;
const OLD_SHARE_MS = 30 * 60000;

const $ = (id) => document.getElementById(id);
const setText = (id, text) => {
  // Only touch the page when words change, so screen readers aren't spammed.
  if ($(id).textContent !== text) $(id).textContent = text;
};

let settling;
function showScreen(name) {
  for (const el of document.querySelectorAll('[data-screen]')) {
    el.hidden = el.dataset.screen !== name;
  }
  document.body.dataset.showing = name;
  scrollTo(0, 0);
  // Ignore taps for a moment, so a double tap can't press the next screen's button.
  document.body.classList.add('settling');
  clearTimeout(settling);
  settling = setTimeout(() => document.body.classList.remove('settling'), 450);
  // Tells screen readers that the screen has changed.
  document.querySelector(`[data-screen="${name}"] [tabindex="-1"]`)?.focus({ preventScroll: true });
  $('picture').hidden = !['start', 'saving', 'live-setup', 'live'].includes(name);
  $('backdrop').hidden = !['saved', 'share', 'received'].includes(name);
  $('go-home').hidden = name !== 'finding';
  showLiveState();
}

// ---------- Maps behind the simple screens ----------

let place = null;
let updateReady = false; // a newer Ping has been downloaded
/** explaining: a message is about to show, so don't reload it away. */
async function showStart({ explaining = false } = {}) {
  if (updateReady && !explaining && isEverythingStored() && !meetup.sharing) {
    history.replaceState('main-screen', ''); // so it opens here, not on the map
    location.reload();
    return;
  }
  showScreen('start');
  const mine = loadSpot();
  const friend = loadFriendSpot();
  $('remember').hidden = Boolean(mine);
  $('to-my-spot').hidden = !mine;
  $('last-spot').hidden = Boolean(mine) || !loadLastSpot();
  $('to-friend').hidden = !friend;
  $('start-notes').hidden = Boolean(friend) || !$('last-spot').hidden; // makes room on small phones
  nameFriendButton();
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

function nameFriendButton() {
  const friend = loadFriendSpot();
  if (!friend) return;
  if (friend.via === 'live') setText('to-friend', friend.ended ? "Friend's last place" : `Friend, ${friendAge(friend)}`);
  else setText('to-friend', `Friend's spot, ${friend.via === 'code' ? '' : 'sent '}${timeAgo(friend.savedAt)}`);
}

let backdrop; // made the first time it's needed
function showSpotBehind(spot, covered, label) {
  if (backdrop === undefined) backdrop = createBackdrop($('backdrop'));
  backdrop?.showSpot(spot, covered, label);
}

// ---------- Messages ----------

const LOCATION_PROBLEMS = {
  denied: "Ping isn't allowed to see your location, so it can't guide you.",
  unavailable: "Your phone can't find its location. Check Location is turned on, and move into the open.",
  unsupported: "This browser can't find your location. Try Safari on iPhone or Chrome on Android.",
  insecure: 'Location only works on a secure page. The web address must start with https.',
};

let helpTopic = null;
let afterMessage = null;
$('message').onclose = () => { afterMessage?.(); afterMessage = null; };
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

/** Shows the waiting screen while GPS settles. Throws { problem } if it can't. */
function readPosition(title, options = {}) {
  showScreen('saving');
  setText('saving-title', title);
  setText('saving-progress', 'Stand still for a few seconds.');
  cancelSaving = new AbortController();
  return takeBestReading({
    signal: cancelSaving.signal,
    onProgress: (r) =>
      setText('saving-progress', `Stand still. Accurate to about ${formatMetres(r.accuracy)} so far.`),
    ...options,
  });
}

function explainNoPosition(title, problem) {
  if (problem === 'cancelled') return;
  showMessage(title, LOCATION_PROBLEMS[problem], problem === 'denied' ? 'location' : null);
}

async function rememberThisSpot() {
  try {
    const best = await readPosition('Finding this spot…');
    const before = loadSpot(); // "Try again" keeps the note already written
    const spot = {
      lat: best.lat, lng: best.lng, accuracy: best.accuracy, savedAt: Date.now(),
      note: before?.note ?? '',
    };
    const stored = saveSpot(spot);
    showSaved(spot, stored);
    keepMaps();
  } catch (error) {
    if (!error?.problem) throw error;
    // A failed "Try again" must not lose the spot saved before it.
    const earlier = loadSpot();
    if (earlier) showSaved(earlier, isSpotStored());
    else showStart({ explaining: error.problem !== 'cancelled' });
    explainNoPosition('Spot not saved', error.problem);
  }
}

const ROUGH_M = 500;
const ROUGH_ADVICE = "Your phone is only sharing a rough location. Turn on Precise Location for your browser in your phone's settings.";

let justSaved = null;
function showSaved(spot, stored) {
  justSaved = spot;
  const poor = spot.accuracy > POOR_ACCURACY_M;
  setText('saved-title', poor ? 'Spot saved, but not very exactly' : 'Spot saved');
  setText('saved-accuracy', formatMetres(spot.accuracy));
  // Safari can clear a website's data after a week without a visit.
  const mayForget = isIphone && !navigator.standalone;
  let advice = mayForget
    ? 'You can close Ping. Open it at least once a week, or your iPhone may forget this spot.'
    : 'You can close Ping. Your spot will still be here.';
  if (!stored) {
    advice = "Your phone wouldn't store this spot. Keep this page open, and turn off private browsing next time.";
  } else if (spot.accuracy > ROUGH_M) {
    advice = ROUGH_ADVICE;
  } else if (poor) {
    advice = 'Move into the open, away from buildings and trees, then try again.';
  }
  setText('saved-advice', advice);
  $('save-again').hidden = !poor;
  showNote(spot);
  showScreen('saved');
  showSpotBehind(spot, $('saved-sheet').offsetHeight + 40, 'Your spot');
}

$('remember').onclick = rememberThisSpot;
$('save-again').onclick = rememberThisSpot;
$('cancel-saving').onclick = () => cancelSaving?.abort();
$('guide-me').onclick = () => {
  compass.start(); // must happen directly in this tap, for iPhone permission
  startFinding(justSaved);
};

// ---------- Sending your location ----------

let sharing = null;
let resume = null; // what they were being guided to, to go back to afterwards

function finishSharing(options) {
  sharing = null;
  if (resume) startFinding(resume.spot, resume.kind);
  else showStart(options);
}

function sendMyLocation() {
  resume = finding && { spot: finding.spot, kind: finding.kind };
  endFinding();
  $('share-note').value = '';
  shareWhereIAm();
}

async function shareWhereIAm() {
  try {
    const best = await readPosition('Finding where you are…');
    sharing = { lat: best.lat, lng: best.lng, accuracy: best.accuracy, savedAt: Date.now() };
    const code = makeCode(sharing);
    setText('share-code', `${code.slice(0, 3)} ${code.slice(3)}`);
    setText('share-link', 'Send link');
    checkSharing();
    showScreen('share');
    showSpotBehind(sharing, $('share-sheet').offsetHeight + 40, 'You');
  } catch (error) {
    if (!error?.problem) throw error;
    finishSharing({ explaining: error.problem !== 'cancelled' });
    explainNoPosition("Can't find where you are", error.problem);
  }
}

/** A code can't say how old or rough it is, so only offer good, fresh ones. */
function checkSharing() {
  if (!sharing) return;
  const { accuracy, savedAt } = sharing;
  const old = Date.now() - savedAt > SHARE_FRESH_MS;
  let about = `Accurate to about ${formatMetres(accuracy)}`;
  if (old) about = `This is where you were ${timeAgo(savedAt)}.`;
  else if (accuracy > ROUGH_M) about = ROUGH_ADVICE;
  else if (accuracy > POOR_ACCURACY_M) about += '. For better, move into the open and start again';
  setText('share-accuracy', about);
  $('share-live').hidden = !LIVE_SERVICE || meetup.active;
  $('share-link').hidden = old;
  $('share-again').hidden = !old;
  $('share-code-box').hidden = old || accuracy > CODE_ACCURACY_M;
}

const thisPage = () => location.origin + location.pathname.replace(/index\.html$/, '');

async function sendLink() {
  const url = makeLink({ ...sharing, note: cleanText($('share-note').value, 100) }, thisPage());
  await shareUrl(url, "Here's where I am. Tap to find me:", 'share-link');
}

/** Opens the phone's share menu, or copies the link if there isn't one. */
async function shareUrl(url, text, button) {
  if (navigator.share) {
    try {
      await navigator.share({ text, url });
      return;
    } catch (error) {
      if (error.name === 'AbortError') return; // they closed the share menu
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    setText(button, 'Link copied. Paste it in a message');
  } catch {
    const codeShown = button === 'share-link' && !$('share-code-box').hidden;
    showMessage("Couldn't open sharing", codeShown ? 'Read out the code instead.' : 'Your browser blocked it. Try again.');
  }
}

$('send').onclick = sendMyLocation;
$('share-link').onclick = sendLink;
$('share-again').onclick = shareWhereIAm;
$('share-note').oninput = () => setText('share-link', 'Send link');
$('send-from-map').onclick = () => (canShareBack() ? askToShareBack() : sendMyLocation());
$('share-done').onclick = () => finishSharing();

// ---------- Live sharing ----------
// meetup.js does the work. This is what it looks like.

let starting = null; // waiting for the service to answer

const meetup = createMeetup({
  onChange() {
    if (starting && meetup.connected) {
      clearTimeout(starting);
      starting = null;
      showLive();
    }
    showLiveState();
    keepScreenOn();
  },
  onFriend(spot) {
    if (received?.live) showReceivedLive(spot);
    if (loadFriendSpot()?.room !== spot.room) return; // not accepted yet
    saveFriendSpot(spot);
    if (finding?.spot.room !== spot.room) return;
    finding.spot = spot;
    $('directions').href = directionsUrl(spot);
    showNote(spot);
    map?.show(spot, finding.here);
    requestDraw();
  },
  onEnd(why, wasSharing) {
    const friend = loadFriendSpot();
    if (friend?.via === 'live') {
      const last = { ...friend, ended: true };
      saveFriendSpot(last);
      if (finding?.spot.via === 'live') finding.spot = last;
      requestDraw();
    }
    if (received?.live) {
      setText('received-about', why === 'full' ? 'Too many people are following already.' : 'This live share has ended. Ask your friend to share again.');
      $('received-go').hidden = true;
    }
    if (!wasSharing) return;
    if (document.body.dataset.showing === 'live') finishSharing({ explaining: true });
    showMessage('Live sharing has ended', 'Your friend can no longer see where you are.');
  },
});

const canShareBack = () => meetup.active && !meetup.owner && !meetup.sharing && finding?.spot.room === meetup.room;
const endsWords = () => {
  const minutes = Math.max(1, Math.ceil((meetup.endsAt - Date.now()) / 60000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hour${hours === 1 ? '' : 's'}${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
};

function showLiveState() {
  const showing = document.body.dataset.showing;
  $('live-pill').hidden = !meetup.sharing || showing === 'live';
  $('send-from-map').hidden = showing !== 'finding' || meetup.sharing;
  setText('send-label', canShareBack() ? 'Share back' : 'Send');
  if (showing === 'start') nameFriendButton();
  if (showing !== 'live' || !meetup.sharing) return;
  setText('live-title', meetup.owner ? "You're sharing live" : "You're sharing back");
  setText('live-about', meetup.connected
    ? `${meetup.friend ? 'Your friend is sharing too. ' : ''}Ends in ${endsWords()}.`
    : 'No connection. Your friend sees where you were last. Trying again…');
  $('live-friend').hidden = !meetup.friend;
  $('live-link').hidden = !meetup.owner;
  $('live-link').classList.toggle('primary', !meetup.friend);
}

$('share-live').onclick = () => { $('live-note').value = $('share-note').value; showScreen('live-setup'); };
$('live-cancel').onclick = () => {
  if (starting) meetup.quit();
  clearTimeout(starting);
  starting = null;
  finishSharing();
};
$('live-start').onclick = async () => {
  if (starting) return;
  $('live-start').disabled = true;
  setText('live-start', 'Starting…');
  starting = setTimeout(() => {
    starting = null;
    meetup.quit();
    readyToStart();
    showMessage("Couldn't start sharing", 'Live sharing needs internet. Try again, or send your location once instead.');
  }, 12000);
  await meetup.share(Number(document.querySelector('[name="minutes"]:checked').value), $('live-note').value);
};
function readyToStart() {
  $('live-start').disabled = false;
  setText('live-start', 'Start sharing');
}

function showLive() {
  readyToStart();
  setText('live-link', 'Send link');
  if (finding) {
    resume = { spot: finding.spot, kind: finding.kind };
    endFinding();
  }
  showScreen('live');
}
$('live-pill').onclick = () => { if (!finding) resume = null; showLive(); };
$('live-close').onclick = () => finishSharing();
$('live-stop').onclick = () => { meetup.stopSharing(); finishSharing(); };
$('live-link').onclick = () => shareUrl(liveLink(meetup.invitation, thisPage()), 'Follow me live. Tap to find me:', 'live-link');
$('live-friend').onclick = () => {
  compass.start(); // must happen directly in this tap, for iPhone permission
  saveFriendSpot(meetup.friend);
  startFinding(meetup.friend, 'friend');
};

function askToShareBack() {
  setText('share-back-text', `Your friend will see you move while Ping is open, until you stop or for ${endsWords()}. So will anyone else sharing with this link.`);
  $('share-back').showModal();
}
$('share-back-no').onclick = () => $('share-back').close();
$('share-back-yes').onclick = () => { $('share-back').close(); meetup.shareBack(); };

// ---------- Getting a friend's location ----------

function friendAge(spot) {
  const ago = timeAgo(spot.savedAt);
  if (spot.via !== 'live') return `${spot.via === 'code' ? 'code entered' : 'sent'} ${ago}`;
  if (spot.ended) return `sharing ended, last seen ${ago}`;
  return Date.now() - spot.savedAt < LIVE_NOW_MS ? 'live now' : `last seen ${ago}`;
}

let received = null;
function showReceived(spot, title, about) {
  received = spot;
  $('received-go').hidden = false;
  $('received-go').disabled = false;
  setText('received-go', 'Guide me there');
  setText('received-title', title);
  setText('received-about', about);
  setText('received-note', `“${spot.note}”`);
  $('received-note').hidden = !spot.note;
  $('received-replaces').hidden = !loadFriendSpot();
  showScreen('received');
  showSpotBehind(spot, $('received-sheet').offsetHeight + 40, 'Friend');
}

/** A live link: connect first, so they can see who and where before accepting. */
function openLive(invitation) {
  if (meetup.room === invitation.room && meetup.owner) { // their own link
    clearLink();
    showLive();
    return;
  }
  received = { live: invitation };
  setText('received-title', 'A friend is sharing their live location');
  $('received-note').hidden = true;
  $('received-replaces').hidden = !loadFriendSpot();
  $('received-go').hidden = false;
  const busy = meetup.sharing && meetup.room !== invitation.room;
  $('received-go').disabled = !busy;
  setText('received-go', busy ? 'Stop mine and open this' : 'Guide me there');
  setText('received-about', busy ? "You're sharing live yourself. Opening this will stop it." : 'Finding them…');
  showScreen('received');
  if (busy) return;
  meetup.follow(invitation);
  if (meetup.friend) showReceivedLive(meetup.friend);
}

function showReceivedLive(spot) {
  if (document.body.dataset.showing !== 'received') return;
  const first = $('received-go').disabled;
  $('received-go').disabled = false;
  setText('received-note', `“${spot.note}”`);
  $('received-note').hidden = !spot.note;
  setText('received-about', `${friendAge(spot)[0].toUpperCase()}${friendAge(spot).slice(1)}, for another ${endsWords()}.`);
  if (first) showSpotBehind(spot, $('received-sheet').offsetHeight + 40, 'Friend');
}

// Take the spot out of the address, so reloading doesn't bring it back.
const clearLink = () => history.replaceState(null, '', location.pathname + location.search);

$('received-go').onclick = () => {
  if (received.live && !meetup.friend) { // they agreed to stop their own share
    meetup.quit();
    openLive(received.live);
    return;
  }
  compass.start(); // must happen directly in this tap, for iPhone permission
  if (received.live) received = meetup.friend;
  clearLink();
  const stored = saveFriendSpot(received);
  startFinding(received, 'friend');
  received = null;
  keepMaps();
  if (!stored) showMessage('Keep this page open', "Your phone wouldn't store this spot, so it will be lost if you close Ping.");
};
$('received-no').onclick = () => {
  // Following only starts for good once they accept.
  if (received.live && !meetup.sharing && loadFriendSpot()?.room !== meetup.room) meetup.quit();
  received = null;
  clearLink();
  showStart();
};

/** Returns true if Ping was opened from a shared link. */
function openLink() {
  const link = readLink(location.hash);
  if (!link) return false;
  if (link.live) {
    openLive(link.live);
    return true;
  }
  if (link.spot) {
    const { savedAt, accuracy } = link.spot;
    const old = Date.now() - savedAt > OLD_SHARE_MS ? ' They may have moved.' : '';
    showReceived(link.spot, 'A friend sent you their location',
      `Sent ${timeAgo(savedAt)}, accurate to about ${formatMetres(accuracy)}.${old}`);
    return true;
  }
  showStart({ explaining: true });
  if (link.problem === 'unknown') {
    showMessage('This link needs a newer Ping', 'Tap OK, wait a few seconds, then open the link again.');
    // Leave the link in place until then, so an update can open it.
    afterMessage = () => {
      if (updateReady && !meetup.sharing) location.reload();
      else clearLink();
    };
  } else {
    clearLink();
    showMessage("This link doesn't work", 'Part of it may be missing. Ask your friend to send it again.');
  }
  return true;
}
// A link tapped while Ping is already open: start afresh from it.
addEventListener('hashchange', () => {
  if (!readLink(location.hash)) return;
  if ($('note-editor').open) saveNote();
  if (isEverythingStored()) {
    location.reload();
    return;
  }
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  endFinding();
  openLink();
});

$('enter-code').onclick = () => {
  $('code').value = '';
  setText('code-problem', '');
  $('code-entry').showModal();
};
$('code-cancel').onclick = () => $('code-entry').close();
$('code').onkeydown = (event) => { if (event.key === 'Enter') useCode(); };
$('code').oninput = () => setText('code-problem', '');
$('code-go').onclick = useCode;

async function useCode() {
  const code = cleanCode($('code').value);
  if (!code) {
    setText('code-problem', 'The code should be 6 numbers.');
    return;
  }
  $('code-entry').close();
  try {
    // A rough idea of where we are is enough to make sense of a code.
    const here = await readPosition('Looking up the code…', { goodEnoughM: 300, settleMs: 4000 });
    if (here.accuracy > 1000) {
      showStart({ explaining: true });
      showMessage('Need a better location',
        "Codes need your phone's exact location. Turn on Precise Location for your browser, or ask for a link instead.", 'location');
      return;
    }
    const spot = readCode(code, here);
    const distance = distanceBetween(here, spot);
    const check = distance > CODE_RANGE_M
      ? 'Codes only work within about 4 km, so this may be wrong. Ask for a link instead.'
      : 'If that sounds wrong, check the code. Codes only work within about 4 km.';
    showReceived(spot, 'Is this the place?',
      `About ${formatMetres(distance)} ${directionWord(bearingBetween(here, spot))} of you. ${check}`);
  } catch (error) {
    if (!error?.problem) throw error;
    showStart({ explaining: error.problem !== 'cancelled' });
    explainNoPosition("Can't use the code yet", error.problem);
  }
}

// ---------- Note ----------

function showNote({ note: text }) {
  setText('saved-note', text || 'Add a note');
  setText('spot-note-text', text);
  for (const id of ['saved-note', 'spot-note']) {
    if (text) $(id).setAttribute('aria-label', `${text}. Tap to ${finding?.kind === 'friend' ? 'read' : 'change'}.`);
    else $(id).removeAttribute('aria-label');
  }
  $('spot-note').classList.toggle('from-friend', finding?.kind === 'friend');
  $('spot-note').hidden = !text;
  $('add-note').hidden = Boolean(text) || finding?.kind !== 'mine';
}

const currentSpot = () => finding?.spot ?? justSaved;

function editNote() {
  if (finding?.kind === 'friend') {
    showMessage('Message from your friend', finding.spot.note);
    return;
  }
  $('note').value = currentSpot().note;
  $('note-editor').showModal();
}
function saveNote() {
  const spot = currentSpot();
  spot.note = cleanText($('note').value, 200);
  $('note-editor').close();
  showNote(spot);
  if (!saveSpot(spot)) {
    showMessage('Note not stored', "Your phone wouldn't store this. Keep this page open so you don't lose it.");
  }
}
for (const id of ['saved-note', 'spot-note', 'add-note']) $(id).onclick = editNote;
$('note-save').onclick = saveNote;
// The phone's Back button closes the box. Keep what was typed.
$('note-editor').oncancel = (event) => { event.preventDefault(); saveNote(); };
$('note-cancel').onclick = () => $('note-editor').close();

// ---------- Finding the way back ----------
// Works the same for your own spot ('mine') and one a friend sent ('friend').
// Everything below reads finding.spot afresh each time, so live sharing can
// replace finding.spot as the friend moves, then call requestDraw().

let finding = null; // { kind, spot, stop, here, problem, near, arrowCheck }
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

function startFinding(spot, kind = 'mine') {
  finding?.stop();
  finding = { kind, spot, stop: () => {}, here: null, problem: null, near: false, arrowCheck: createArrowCheck() };
  showNote(spot);
  setText('back', kind === 'mine' ? "I'm back" : 'Found them');
  $('directions').href = directionsUrl(spot);
  showScreen('finding');
  followLocation(); // before the map, which matters less
  compass.start(); // on iPhone this may answer 'needs-tap'
  if (map === undefined) {
    map = createMap($('map'), (moved) => { $('recentre').hidden = !moved; });
  }
  map?.startOver();
  map?.setSpotLabel(kind === 'mine' ? 'Your spot' : 'Friend');
  map?.setCovered(coveredByCard());
  map?.show(spot, null);
  keepScreenOn();
  requestDraw();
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

function endFinding() {
  finding?.stop();
  finding = null;
  justSaved = null;
  $('add-note').hidden = true;
  $('note-editor').close();
  $('confirm-back').close();
  letScreenSleep();
}

/** Back to the main screen. Doesn't clear anything. */
function stopFinding() {
  endFinding();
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
  if (place === 'vague') return `${finding.kind === 'mine' ? 'Your spot is' : 'They are'} within about ${formatMetres(range)}. GPS can't be more exact here.`;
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

$('back').onclick = () => {
  const mine = finding.kind === 'mine';
  const live = finding.spot.via === 'live' && !finding.spot.ended;
  setText('confirm-title', mine ? 'Are you back?' : 'Found them?');
  setText('confirm-text', mine
    ? 'This clears your spot and note. You can bring them back for the next 24 hours.'
    : live
      ? `This stops following them${meetup.sharing ? ', and stops sharing your location' : ''}. Your own spot isn't affected.`
      : "This clears the spot your friend sent. Your own spot isn't affected.");
  setText('back-yes', mine ? "Yes, I'm back" : 'Yes, found them');
  $('confirm-back').showModal();
};
$('go-home').onclick = stopFinding;
function goTo(spot, kind) {
  if (!spot) { // cleared in another tab
    showStart();
    return;
  }
  compass.start();
  startFinding(spot, kind);
}
$('to-my-spot').onclick = () => goTo(loadSpot(), 'mine');
$('to-friend').onclick = () => goTo(loadFriendSpot(), 'friend');
$('back-no').onclick = () => $('confirm-back').close();
$('back-yes').onclick = () => {
  if (finding.kind === 'mine') clearSpot(finding.spot);
  else {
    if (finding.spot.room && finding.spot.room === meetup.room) meetup.quit();
    clearFriendSpot();
  }
  stopFinding();
};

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
// With the phone sideways, the card is at the left instead of the top.
const sideways = matchMedia('(orientation: landscape) and (max-height: 500px)');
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

// ---------- Screen, signal and offline ----------

let online = null; // null until first checked

// Stop the phone dimming while walking. Not every phone supports this.
let screenLock = null;
async function keepScreenOn() {
  if (!(finding || meetup.sharing)) letScreenSleep();
  if (!(finding || meetup.sharing) || document.visibilityState !== 'visible') return;
  try {
    if (screenLock && !screenLock.released) return;
    screenLock = await navigator.wakeLock?.request('screen');
    if (!(finding || meetup.sharing)) letScreenSleep(); // they left while we were asking
  } catch { /* e.g. battery saver; the app still works */ }
}
function letScreenSleep() {
  if (finding || meetup.sharing) return;
  screenLock?.release().catch(() => {});
  screenLock = null;
}
document.addEventListener('visibilitychange', () => { keepScreenOn(); requestDraw(); checkSharing(); });

setInterval(() => { requestDraw(); checkSharing(); showLiveState(); }, 5000); // keeps "Saved 5 minutes ago" up to date

// Keep the map around each saved spot. If some of it fails, try again later.
const keptAround = new Set();
async function keepMaps() {
  if (online === false || document.visibilityState !== 'visible') return;
  for (const spot of [loadSpot(), loadFriendSpot()]) {
    const key = spot && `${spot.lat},${spot.lng}`;
    if (!key || keptAround.has(key)) continue;
    keptAround.add(key);
    if (!(await keepMapAround(spot).catch(() => false))) keptAround.delete(key);
  }
}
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
$('open-help').onclick = () => openHelp();

if ('serviceWorker' in navigator) {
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

// ---------- Start ----------

onSpotChangedElsewhere((kind, spot) => {
  // Don't interrupt sending, receiving or following a friend.
  const atStart = document.body.dataset.showing === 'start';
  if (kind === 'friend') {
    // Not every time a live friend moves, only if there's one more or fewer.
    if (atStart && $('to-friend').hidden === Boolean(spot)) showStart();
    return;
  }
  if (finding?.kind !== 'mine' && !atStart) return;
  if (spot) startFinding(spot);
  else stopFinding();
});

loadLastSpot(); // deletes it if it's over a day old
if (LIVE_SERVICE) meetup.resume();
$('help-live').hidden = !LIVE_SERVICE;
if (!openLink()) {
  const mine = loadSpot();
  const friend = loadFriendSpot();
  const wantsMain = history.state === 'main-screen';
  if (wantsMain) history.replaceState(null, '');
  // With one spot, go straight to it. With two, let them choose.
  if (wantsMain) showStart();
  else if (mine && !friend) startFinding(mine);
  else if (friend && !mine) startFinding(friend, 'friend');
  else showStart();
}

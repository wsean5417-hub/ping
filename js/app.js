// Ties everything together: which screen is showing and what it says.
import {
  bearingBetween, directionWord, distanceBetween, errorRange,
  formatDistance, middleOf, proximity, roughDistance, sayDistance, timeAgo, turnWords, wrap180,
} from './geo.js';
import {
  cleanText, clearFriendSpot, clearSpot, forgetLastSpot, loadFriendSpot, loadLastSpot, loadSpot,
  isEverythingStored, isSpotStored, loadName, onSpotChangedElsewhere, saveFriendSpot, saveName, saveSpot,
} from './storage.js';
import { CODE_ACCURACY_M, CODE_RANGE_M, cleanCode, makeCode, makeLink, readCode, readLink } from './share.js';
import { LIVE_SERVICE, liveLink } from './live.js';
import { THERE_M, createMeetup, previewShare } from './meetup.js';
import { sendStops, stopsWaiting } from './stops.js';
import { createArrowCheck } from './arrowcheck.js';
import { takeBestReading, watchLocation } from './location.js';
import { setUpCheck } from './checkphone.js';
import { createCompass } from './compass.js';
import { createBackdrop, createMap, createPicker } from './map.js';
import { keepMapAround } from './tiles.js';
import { keepPicture, nextPlace, pictureUrl } from './places.js';
import { watchConnection } from './net.js';
import { isIphone, openHelp } from './help.js';
import { createFacingSignal, createSpokenGuide } from './guide.js';
import { changeSetting, moreContrast, onSettings, settings } from './settings.js';
import {
  buzz, canSpeak, isSpeechBlocked, prepareSound, signalFacing, signalTrouble, speak, stopSpeaking, unlockSpeech, whenSpeechChanges,
} from './voice.js';
import magnetic from '../vendor/magvar.js';

const POOR_ACCURACY_M = 30;
const WEAK_GPS_M = 50;
const WALKING_MS = 0.6; // metres a second
const STOPPED_MS = 0.4;
const COURSE_FRESH_MS = 4000;
const SIDE_LOST_MS = 4000;
const STALE_MS = 30000;
const SHARE_FRESH_MS = 3 * 60000;
const LIVE_NOW_MS = 50000;
const BANNER_MS = 15000;
const NUDGE_M = 10;
const CHANGED = [200, 100, 200]; // how it buzzes when something has changed
const OLD_SHARE_MS = 30 * 60000;

const sideways = matchMedia('(orientation: landscape) and (max-height: 500px)');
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
  showSpeaker();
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
  if (friend.via === 'meet') setText('to-friend', 'Go to meeting point');
  else if (friend.via === 'live') setText('to-friend', friend.ended ? `${friend.name || 'Friend'}, last place` : `${friend.name || 'Friend'}, ${friendAge(friend)}`);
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
  const wasOpen = $('message').open;
  if (!wasOpen) $('message').showModal();
  if (settings.speak) speak(`${title}. ${text}`, { important: true });
  else if (wasOpen) $('message-title').focus(); // new words in an open box aren't read out otherwise
}
$('message-ok').onclick = () => $('message').close();
$('message-how').onclick = () => { $('message').close(); openHelp(helpTopic); };

/** A short message that goes away by itself, so walking isn't interrupted. */
let bannerTimer;
let bannerLines = [];
let bannerMissed = false; // it appeared behind a box, where screen readers can't see it
function showBanner(text) {
  if (!bannerLines.includes(text)) bannerLines.push(text);
  bannerLines = bannerLines.slice(-3);
  setText('banner', bannerLines.join('\n'));
  $('banner').classList.add('showing');
  if (settings.speak) speak(text, { important: true });
  bannerMissed = Boolean(document.querySelector('dialog[open]'));
  hideBannerLater();
}
function hideBannerLater() {
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => {
    // Nobody can have read it behind a message box, or with the phone away.
    if (document.querySelector('dialog[open]') || document.visibilityState !== 'visible') hideBannerLater();
    else hideBanner();
  }, BANNER_MS);
}
function hideBanner() {
  clearTimeout(bannerTimer);
  bannerLines = [];
  setText('banner', '');
  $('banner').classList.remove('showing');
}
// ---------- Easier to see, hear and use ----------

for (const box of document.querySelectorAll('[data-setting]')) {
  box.onchange = () => choose(box.dataset.setting, box.checked);
}
$('speak').onclick = (event) => {
  if (event === unlockedBy) return; // this tap was to start speaking again
  choose('speak', !settings.speak);
};
$('say-again').onclick = () => {
  if (finding?.near) finding.readNote = true;
  spokenGuide.reset();
  requestDraw();
};

const CARE = "Ping points in a straight line. It doesn't know about roads, steps or water, so take care.";

function choose(name, on) {
  prepareSound(); // must happen directly in this tap
  changeSetting(name, on);
  if (name === 'speak') {
    spokenGuide.reset();
    announce(''); // or a screen reader could find an old direction there
    if (on) speak(`Speaking directions. ${CARE}`, { important: true });
    else stopSpeaking();
  }
  if (name === 'facing' && on) showFacing();
}

/** For screen readers. Emptied first, or they'd ignore the same words again. */
let announcing;
function announce(text) {
  clearTimeout(announcing);
  setText('spoken', '');
  if (text) announcing = setTimeout(() => setText('spoken', text), 100);
}

const isSpeaking = () => settings.speak && canSpeak && !isSpeechBlocked();
let cautioned = false;
const spokenGuide = createSpokenGuide((text) => {
  // Nothing behind a box is read out, so wait until it's closed.
  if (document.querySelector('dialog[open]')) return false;
  if (isSpeaking()) return speak(text);
  announce(cautioned ? text : `${text} ${CARE}`);
  cautioned = true;
  return true;
});
const facingSignal = createFacingSignal(showFacing);
function showFacing() {
  signalFacing();
  $('dial').classList.add('facing');
  setTimeout(() => $('dial').classList.remove('facing'), 900);
}

// Phones stay silent until there's been a tap, so get ready at each one.
let unlockedBy = null;
addEventListener('click', (event) => {
  if (settings.facing) prepareSound();
  if (!settings.speak || !unlockSpeech()) return;
  unlockedBy = event;
  announce('');
  spokenGuide.reset();
  showSpeaker();
  requestDraw();
}, { capture: true });
let wasBlocked = false;
whenSpeechChanges(({ blocked, lost }) => {
  showSpeaker();
  if (!settings.speak) return;
  if (blocked && !wasBlocked) {
    signalTrouble();
    if (lost) announce(lost);
  } else if (lost || wasBlocked) { // a hiccup, or it's working again: say where to go now
    announce('');
    spokenGuide.reset();
    requestDraw();
  }
  wasBlocked = blocked;
});
function showSpeaker() {
  const finding = document.body.dataset.showing === 'finding';
  $('speak').hidden = !finding || !canSpeak;
  $('speak').setAttribute('aria-pressed', settings.speak);
  const needsTap = settings.speak && isSpeechBlocked();
  $('speak-label').hidden = !needsTap;
  if (needsTap) $('speak').removeAttribute('aria-label'); // its name is what it shows
  else $('speak').setAttribute('aria-label', 'Speak directions');
  $('say-again').hidden = !finding || !isSpeaking();
}

// When a box closes: say what was waiting behind it.
document.addEventListener('close', () => {
  if (bannerMissed) {
    bannerMissed = false;
    setText('banner', '');
    setTimeout(() => { if (bannerLines.length) setText('banner', bannerLines.join('\n')); }, 100);
  }
  requestDraw();
  keepFocus();
}, true);

/** If the button they were on has gone, screen readers would lose their place. */
let lastFocus = null;
addEventListener('focusin', (event) => { lastFocus = event.target; });
addEventListener('click', () => keepFocus());
function keepFocus() {
  setTimeout(() => {
    const lost = !document.activeElement || document.activeElement === document.body;
    if (!lost || !lastFocus || lastFocus.getClientRects().length || document.querySelector('dialog[open]')) return;
    document.querySelector(`[data-screen="${document.body.dataset.showing}"] [tabindex="-1"]`)?.focus({ preventScroll: true });
  }, 60);
}

onSettings(() => {
  for (const box of document.querySelectorAll('[data-setting]')) box.checked = settings[box.dataset.setting];
  // The phone's own contrast setting wins.
  const contrast = document.querySelector('[data-setting="contrast"]');
  contrast.disabled = moreContrast.matches;
  if (moreContrast.matches) contrast.checked = true;
  $('speak-setting').hidden = !canSpeak;
  showSpeaker();
  for (const el of document.querySelectorAll('[data-nudge]')) el.setAttribute('aria-label', `${el.textContent} ${sayDistance(NUDGE_M)}`);
  for (const el of document.querySelectorAll('[data-metres]')) el.textContent = roughDistance(Number(el.dataset.metres));
});

// ---------- Saving a spot ----------

let cancelSaving = null;

/** Shows the waiting screen while GPS settles. Throws { problem } if it can't. */
function readPosition(title, options = {}) {
  showScreen('saving');
  setText('saving-title', title);
  setText('saving-progress', 'Stand still for a few seconds. If your phone asks to use your location, tap Allow.');
  cancelSaving = new AbortController();
  return takeBestReading({
    signal: cancelSaving.signal,
    onProgress: (r) =>
      setText('saving-progress', `Stand still. Accurate to about ${formatDistance(r.accuracy)} so far.`),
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
  setText('saved-accuracy', formatDistance(spot.accuracy));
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
  // Where they were going may have changed since: a new meeting point, say.
  let spot = resume?.spot;
  if (resume?.kind === 'friend') spot = (spot.room && spot.room === meetup.room && meetup.target) || loadFriendSpot();
  if (spot) startFinding(spot, resume.kind);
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
  let about = `Accurate to about ${formatDistance(accuracy)}`;
  if (old) about = `This is where you were ${timeAgo(savedAt)}.`;
  else if (accuracy > ROUGH_M) about = ROUGH_ADVICE;
  else if (accuracy > POOR_ACCURACY_M) about += '. For better, move into the open and start again';
  setText('share-accuracy', about);
  $('share-live').hidden = !LIVE_SERVICE || meetup.sharing;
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

const isLiveShowing = () => ['live', 'pick'].includes(document.body.dataset.showing);
let starting = null; // waiting for the service to answer

const meetup = createMeetup({
  onChange() {
    if (starting && meetup.connected) {
      clearTimeout(starting);
      starting = null;
      showLive();
    }
    // Stopped, or another tab has taken over: leave the screens about sharing.
    if (isLiveShowing() && !meetup.sharing) {
      closePicker();
      finishSharing();
    }
    showLiveState();
    keepScreenOn();
  },
  onMeet: explainMeet,
  onArrive(person) {
    showBanner(`${nameOf(person)} has arrived`);
    buzz(CHANGED);
  },
  onTarget: followTarget,
  onLeft(person) {
    if (finding?.spot.id !== person.id) return;
    showMessage(`${person.name || 'Your friend'} stopped sharing`, 'Your arrow points to where they were last.');
  },
  onEnd(why, wasSharing, room, meet) {
    if (starting) {
      stopWaiting();
      showMessage("Couldn't start sharing", 'Try again, or send your location once instead.');
      return;
    }
    if (why === 'no-room-to-share') {
      showMessage("You can't share back", '6 people are sharing already. You can still follow along.');
      return;
    }
    const friend = loadFriendSpot();
    if (friend?.room === room) {
      const last = { ...friend, ended: true };
      saveFriendSpot(last);
      if (finding?.spot.room === room) {
        finding.spot = last;
        map?.showOthers([]);
      }
      requestDraw();
    }
    // They may never have tapped Go to meeting point. Keep it for them.
    if (meet && !friend) saveFriendSpot({ ...meet, ended: true });
    if (!wasSharing) return;
    closePicker();
    if (isLiveShowing()) finishSharing({ explaining: true });
    showMessage('Live sharing has ended', `${why === 'ended' || why === 'time' ? 'Nobody can see where you are any more.' : 'Ping is no longer sending where you are.'}${loadFriendSpot()?.via === 'meet' ? ' Ping can still guide you to the meeting point.' : ''}`);
  },
});

/** What to call someone, for people who gave no name too. */
function nameOf(person) {
  if (person.name) return person.name;
  const number = meetup.people.filter((p) => !p.name).findIndex((p) => p.id === person.id);
  return number > 0 ? `Friend ${number + 1}` : 'Friend';
}
const isLiveNow = (person) => Date.now() - person.savedAt < LIVE_NOW_MS;

/** Point the arrow at the meeting point, or whoever we're following. */
function followTarget() {
  const target = meetup.target;
  if (!target) {
    // The meeting point was removed, and we weren't following anyone before it.
    const last = loadFriendSpot();
    if (last?.via !== 'meet' || last.ended || last.room !== meetup.room) return;
    clearFriendSpot();
    if (finding?.spot.room === last.room) {
      resume = null;
      endFinding();
      showScreen('live');
    }
    return;
  }
  if (loadFriendSpot()?.room !== target.room) return; // not going there
  saveFriendSpot(target);
  if (finding?.spot.room !== target.room) return;
  const before = finding.spot;
  finding.spot = target;
  if (before.id !== target.id) {
    aimAt(target);
    keepMaps();
  }
  $('directions').href = directionsUrl(target);
  showNote(target);
  map?.show(target, finding.here);
  showOthers();
  requestDraw();
}

/** Someone else chose, moved or removed the meeting point. */
function explainMeet(name, hadOne) {
  buzz(CHANGED);
  const guided = Boolean(finding) && finding.spot.room === meetup.room;
  if (meetup.meet) {
    let next = 'Go to the main screen to get there.';
    if (guided) next = 'Your arrow now points to the new place.';
    else if (picker) next = 'If you choose one now, it will replace theirs.';
    else if (isLiveShowing() || (document.body.dataset.showing === 'start' && loadFriendSpot()?.room === meetup.room)) next = 'Tap Go to meeting point to get there.';
    else if (meetup.sharing) next = 'Tap the red Live button to get there.';
    const who = name || 'Someone';
    const note = meetup.meetNote ? ` “${meetup.meetNote}”` : '';
    if (hadOne) showMessage('Meeting point changed', `${who} changed the meeting point.${note} ${next}`);
    else showMessage('Meeting point chosen', `${who} chose a meeting point.${note} ${next}`);
  } else if (hadOne) {
    let next = '';
    if (guided) next = ` Your arrow points to ${meetup.target?.name || 'your friend'} again.`;
    else if (document.body.dataset.showing === 'live') next = ' Choose who to go to, or pick a new place.';
    showMessage('Meeting point removed', `${name || 'Someone'} removed the meeting point.${next}`);
  }
}

function showOthers() {
  if (!finding) return;
  const inShare = finding.spot.room && finding.spot.room === meetup.room;
  map?.showOthers(!inShare ? [] : meetup.people
    .filter((p) => p.id !== finding.spot.id)
    .map((p) => ({ id: p.id, lat: p.lat, lng: p.lng, label: nameOf(p), faded: !isLiveNow(p) })));
}

const canShareBack = () => meetup.active && !meetup.owner && !meetup.sharing && finding?.spot.room === meetup.room;
const endsWords = () => timeLeft(meetup.endsAt);
const timeLeft = (endsAt) => {
  const minutes = Math.max(1, Math.ceil((endsAt - Date.now()) / 60000));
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
  setText('live-ends', `Ends in ${endsWords()}.`);
  let about = sharingToo();
  if (!meetup.connected) about = 'No connection. Others see where you were last. Trying again…';
  else if (meetup.gpsProblem === 'denied') about = "Others can't see you: Ping isn't allowed to see your location. Tap ? for help.";
  else if (!meetup.here) about = 'Finding where you are…';
  setText('live-about', about);
  const { meet, people, owner } = meetup;
  const other = loadFriendSpot();
  $('live-replaces').hidden = !other || other.room === meetup.room || !(meet || people.length);
  $('live-go').hidden = !meet;
  $('live-meet').hidden = false;
  setText('live-meet', meet ? 'Change meeting point' : 'Choose a meeting point');
  $('live-link').hidden = !owner;
  $('live-link').classList.toggle('primary', !meet && !people.length);
  listPeople(people, meet);
}

function sharingToo() {
  const { length } = meetup.people;
  if (!length) return '';
  return length === 1 ? `${nameOf(meetup.people[0])} is sharing too. ` : `${length} others are sharing too. `;
}

/** With a meeting point: how far each person has to go. Without: who to go to. */
function listPeople(people, meet) {
  const list = $('live-people');
  list.hidden = !people.length;
  // Change only what's different, so nobody loses their place in the list.
  if (list.dataset.meeting !== String(Boolean(meet))) {
    list.dataset.meeting = Boolean(meet);
    list.replaceChildren();
  }
  for (const row of [...list.children]) if (!people.some((p) => p.id === row.dataset.id)) row.remove();
  for (const { id } of people) {
    if ([...list.children].some((row) => row.dataset.id === id)) continue;
    const row = document.createElement('li');
    row.dataset.id = id;
    if (!meet) {
      const button = document.createElement('button');
      button.onclick = () => guideToPerson(id);
      row.append(button);
    }
    list.append(row);
  }
  for (const row of list.children) {
    const p = people.find(({ id }) => id === row.dataset.id);
    let text = `Guide me to ${nameOf(p)}`;
    if (meet) {
      const left = distanceBetween(p, meet);
      text = `${nameOf(p)}: ${left < THERE_M ? 'there' : `${formatDistance(left)} to go`}${isLiveNow(p) ? '' : `, last seen ${timeAgo(p.savedAt)}`}`;
    }
    const holder = meet ? row : row.firstChild;
    if (holder.textContent !== text) holder.textContent = text;
  }
}

function guideToPerson(id) {
  compass.start(); // must happen directly in this tap, for iPhone permission
  meetup.followPerson(id);
  goToTarget();
}
function goToTarget() {
  const { target } = meetup;
  if (!target) return;
  saveFriendSpot(target);
  startFinding(target, 'friend');
  keepMaps();
}
$('live-go').onclick = () => { compass.start(); goToTarget(); };

// Choosing a meeting point
let picker = null;
let middle = null;

$('live-meet').onclick = () => {
  const { people, meet } = meetup;
  const me = meetup.here;
  if (!me) { // the point travels with our position, so it couldn't be sent
    if (meetup.gpsProblem === 'denied') showMessage("Can't choose a place yet", LOCATION_PROBLEMS.denied.replace(', so it can\'t guide you', ''), 'location');
    else showMessage('Still finding you', 'Wait a few seconds, then try again.');
    return;
  }
  const everyone = [...people, me];
  showScreen('pick');
  picker = createPicker($('pick-map'), meet ?? me, [
    ...people.map((p) => ({ label: nameOf(p), lat: p.lat, lng: p.lng })),
    { label: 'You', lat: me.lat, lng: me.lng, me: true },
  ], { onMoved: describePick, onTouched() { $('pick-friend').value = ''; } });
  if (!picker) {
    showLive();
    showMessage("Can't choose a place", "This phone can't show the map.");
    return;
  }
  middle = everyone.length > 1 ? middleOf(everyone) : null;
  $('pick-middle').hidden = !middle;
  $('pick-friend').hidden = !people.length;
  $('pick-friend').replaceChildren(new Option('A friend', '', true, true), ...people.map((p) => new Option(`Where ${nameOf(p)} is`, p.id)));
  $('pick-steps').open = false;
  fitPicker();
  describePick();
  $('pick-remove').hidden = !meet;
  $('pick-note').value = meetup.meetNote;
};
/** Says where the pin is, for people who can't see or judge the map. */
function describePick() {
  if (!picker || !meetup.here) return;
  const place = picker.centre();
  const away = distanceBetween(meetup.here, place);
  setText('pick-where', away < 5 ? 'The pin is where you are. Move the map, or tap a place.'
    : `The pin is ${formatDistance(away)} ${directionWord(bearingBetween(meetup.here, place))} of you.`);
}
$('pick-friend').onchange = () => {
  const person = meetup.people.find((p) => p.id === $('pick-friend').value);
  if (person) picker.goTo(person);
};
for (const button of document.querySelectorAll('[data-nudge]')) {
  button.onclick = () => {
    $('pick-friend').value = ''; // the pin isn't there any more
    picker?.nudge(...button.dataset.nudge.split(',').map((way) => way * NUDGE_M));
  };
}
/** Put the pin in the middle of the part of the map that isn't covered. */
function fitPicker() {
  if (!picker) return;
  const all = $('pick-map').getBoundingClientRect();
  const card = $('pick-card').getBoundingClientRect();
  const actions = $('pick-actions').getBoundingClientRect();
  const within = (edge, size) => Math.max(0, Math.min(edge, size - 60)); // there's always some map left
  const edges = { left: 0, top: 0, right: 0, bottom: within(all.bottom - actions.top, all.height) };
  if (sideways.matches) edges.left = within(card.right - all.left, all.width);
  else edges.top = within(card.bottom - all.top, all.height - edges.bottom);
  document.body.style.setProperty('--pick-actions', `${edges.bottom}px`);
  // The pin goes wherever the map says its middle is, so what's sent is what's shown.
  const middle = picker.setCovered(edges);
  $('pick-pin').style.left = `${all.left + middle.x}px`;
  $('pick-pin').style.top = `${all.top + middle.y}px`;
}
new ResizeObserver(fitPicker).observe($('pick-card'));
new ResizeObserver(fitPicker).observe($('pick-actions'));
addEventListener('resize', fitPicker);
function closePicker() {
  picker?.close();
  picker = null;
}
$('pick-note').onkeydown = (event) => { if (event.key === 'Enter') $('pick-note').blur(); }; // puts the keyboard away
$('pick-me').onclick = () => { $('pick-friend').value = ''; if (meetup.here) picker.goTo(meetup.here); };
$('pick-middle').onclick = () => { $('pick-friend').value = ''; picker.goTo(middle); };
$('pick-cancel').onclick = () => { closePicker(); showLive(); };
$('pick-go').onclick = () => {
  compass.start(); // must happen directly in this tap, for iPhone permission
  const place = { ...picker.centre(), note: $('pick-note').value };
  closePicker();
  meetup.setMeet(place);
  goToTarget();
};
$('pick-remove').onclick = () => {
  closePicker();
  meetup.setMeet(null);
  if (loadFriendSpot()?.room === meetup.room) { // leave any other friend's spot alone
    if (meetup.target) saveFriendSpot(meetup.target);
    else clearFriendSpot();
  }
  resume = null;
  showLive();
};

$('share-live').onclick = () => { $('live-note').value = $('share-note').value; $('live-name').value = loadName(); showScreen('live-setup'); };
$('live-cancel').onclick = () => {
  if (starting) {
    stopWaiting();
    meetup.quit();
  }
  finishSharing();
};
$('live-start').onclick = async () => {
  if (starting) return;
  $('live-start').disabled = true;
  setText('live-start', 'Starting…');
  starting = setTimeout(() => {
    stopWaiting();
    meetup.quit();
    showMessage("Couldn't start sharing", 'Live sharing needs internet. Try again, or send your location once instead.');
  }, 12000);
  const name = cleanText($('live-name').value, 20);
  saveName(name);
  await meetup.share(Number(document.querySelector('[name="minutes"]:checked').value), $('live-note').value, name);
};
function stopWaiting() {
  clearTimeout(starting);
  starting = null;
  readyToStart();
}
function readyToStart() {
  $('live-start').disabled = false;
  setText('live-start', 'Start sharing');
}

function showLive() {
  if (received) { // they were looking at someone's link
    received.preview?.close();
    received = null;
    clearLink();
  }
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
$('live-stop').onclick = () => { meetup.stopSharing(); checkStopped(); };

/** Say so if stopping hasn't got through. stops.js keeps trying. */
function checkStopped() {
  setTimeout(() => {
    if (!stopsWaiting()) return;
    showMessage('Stopped on this phone', "There's no connection, so others still see the last place you were. That clears once Ping is open with internet again.");
  }, 4000);
}
$('live-link').onclick = () => shareUrl(liveLink(meetup.invitation, thisPage()), meetup.meet ? "Let's meet here. Tap for your own arrow:" : 'Follow me live. Tap to find me:', 'live-link');

function askToShareBack() {
  setText('share-back-text', `Everyone with this link will see you move while Ping is open, until you stop or for ${endsWords()}.`);
  $('share-back-name').value = loadName();
  $('share-back').showModal();
}
$('share-back-no').onclick = () => $('share-back').close();
$('share-back-yes').onclick = () => { 
  const name = cleanText($('share-back-name').value, 20);
  saveName(name);
  $('share-back').close();
  meetup.shareBack(name);
};

// ---------- Getting a friend's location ----------

function friendAge(spot) {
  const ago = timeAgo(spot.savedAt);
  if (spot.via === 'meet') return spot.ended ? 'meeting point, live sharing has ended' : 'meeting point';
  if (spot.via !== 'live') return `${spot.via === 'code' ? 'code entered' : 'sent'} ${ago}`;
  if (spot.ended) return `sharing ended, last seen ${ago}`;
  return Date.now() - spot.savedAt < LIVE_NOW_MS ? 'live now' : `last seen ${ago}`;
}

let received = null;
function showReceived(spot, title, about) {
  $('received-ends').hidden = true;
  received?.preview?.close();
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

/** A live link: look first, so they can see who and where before accepting. */
function openLive(invitation) {
  if (!meetup.active) meetup.resume(); // another tab may have had it
  if (meetup.room === invitation.room && meetup.owner) { // their own link
    clearLink();
    showLive();
    return;
  }
  received?.preview?.close();
  received = { live: invitation };
  const current = received;
  setText('received-title', 'A friend is sharing their live location');
  $('received-ends').hidden = true;
  $('received-note').hidden = true;
  $('received-replaces').hidden = !loadFriendSpot() || loadFriendSpot().room === invitation.room;
  $('received-go').hidden = false;
  $('received-go').disabled = true;
  setText('received-go', stopsMine() ? 'Stop sharing mine and go' : 'Guide me there');
  setText('received-about', 'Finding them…');
  showScreen('received');
  setTimeout(() => {
    if (received === current && !current.preview.target) setText('received-about', "Can't find them yet. Check you have internet, and that your friend has Ping open.");
  }, 12000);
  current.preview = previewShare(invitation, {
    onChange: showReceivedLive,
    onEnd(why) {
      if (received !== current) return;
      setText('received-about', why === 'full' ? 'Too many people are following already.' : 'This live share has ended. Ask your friend to share again.');
      $('received-go').hidden = true;
      $('received-ends').hidden = true;
      if (why !== 'full' && loadFriendSpot()?.room === invitation.room) saveFriendSpot({ ...loadFriendSpot(), ended: true });
    },
  });
}

/** Would accepting the link on screen stop our own share? */
const stopsMine = () => meetup.sharing && meetup.room !== received.live.room;

function showReceivedLive() {
  const target = received?.preview?.target;
  if (!target || $('received-go').hidden) return;
  const { group, endsAt } = received.preview;
  const meeting = target.via === 'meet';
  $('received-go').disabled = false;
  setText('received-title', meeting ? `Meet ${group.ownerName || 'your friend'} here` : `${group.ownerName || 'A friend'} is sharing their live location`);
  setText('received-note', `“${target.note}”`);
  $('received-note').hidden = !target.note;
  const age = friendAge(target);
  const what = meeting ? "You'll get your own arrow there." : `${age[0].toUpperCase()}${age.slice(1)}.`;
  setText('received-go', stopsMine() ? 'Stop sharing mine and go' : 'Guide me there');
  const warning = stopsMine() ? " You're sharing live yourself, and this will stop that." : '';
  setText('received-about', `${what}${warning}`);
  setText('received-ends', `Sharing for another ${timeLeft(endsAt)}.`);
  $('received-ends').hidden = false;
  if (received.shown === target.id) return;
  received.shown = target.id;
  showSpotBehind(target, $('received-sheet').offsetHeight + 40, meeting ? 'Meet here' : group.ownerName || 'Friend');
}

// Take the spot out of the address, so reloading doesn't bring it back.
const clearLink = () => history.replaceState(null, '', location.pathname + location.search);

$('received-go').onclick = () => {
  compass.start(); // must happen directly in this tap, for iPhone permission
  if (received.live) {
    const { live, preview } = received;
    const stopping = stopsMine();
    preview.close();
    meetup.follow(live, preview);
    received = meetup.target ?? preview.target;
    if (stopping) checkStopped();
  }
  clearLink();
  const stored = saveFriendSpot(received);
  startFinding(received, 'friend');
  received = null;
  keepMaps();
  if (!stored) showMessage('Keep this page open', "Your phone wouldn't store this spot, so it will be lost if you close Ping.");
};
$('received-no').onclick = () => {
  received.preview?.close();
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
      `Sent ${timeAgo(savedAt)}, accurate to about ${formatDistance(accuracy)}.${old}`);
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
      ? `Codes only work within about ${roughDistance(CODE_RANGE_M)}, so this may be wrong. Ask for a link instead.`
      : `If that sounds wrong, check the code. Codes only work within about ${roughDistance(CODE_RANGE_M)}.`;
    showReceived(spot, 'Is this the place?',
      `About ${formatDistance(distance)} ${directionWord(bearingBetween(here, spot))} of you. ${check}`);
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
    showMessage(finding.spot.via === 'meet' ? 'About the meeting point' : 'Message from your friend', finding.spot.note);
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
function aimAt(spot) {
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

function endFinding() {
  finding?.stop();
  finding = null;
  justSaved = null;
  $('add-note').hidden = true;
  $('note-editor').close();
  $('confirm-back').close();
  if (settings.speak) stopSpeaking();
  spokenGuide.reset();
  announce('');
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

/** The same directions, for ears and hands. */
function guideWithoutLooking(place, bearing, here, stale) {
  const { spot, problem, arrowCheck, kind } = finding;
  const canPoint = compassStatus === 'on' && heading !== null && bearing !== null && !stale && !arrowCheck.isWrong();
  const relative = canPoint ? wrap180(bearing - heading - magneticOffset(here)) : null;
  if (settings.facing) facingSignal.update(place === 'far' ? relative : null);

  if (!here) {
    // Screen readers have already read the warning on screen.
    if (problem && isSpeaking()) spokenGuide.update({ words: LOCATION_PROBLEMS[problem].replace(/\.$/, '') });
    return;
  }
  if (stale) {
    spokenGuide.update({ words: 'Waiting for GPS' });
    return;
  }
  // Without a compass, the way they're walking tells us left from right, but
  // only while they're walking: a moment later they may have turned.
  const moving = here.course !== null && Date.now() - here.at < COURSE_FRESH_MS
    && here.speed > (finding.walking ? STOPPED_MS : WALKING_MS);
  finding.walking = moving;
  const byWalking = relative === null && bearing !== null && moving;
  const side = byWalking ? wrap180(bearing - here.course) : relative;
  if (side !== null) finding.sideAt = Date.now();
  // The compass or GPS coming and going shouldn't be read out each time.
  else if (place === 'far' && Date.now() - (finding.sideAt ?? 0) < SIDE_LOST_MS) return;
  // "Turn right" could sound like an instruction to step into the road.
  let words = side === null ? `Head ${directionWord(bearing)}` : turnWords(side).replace(/^Turn /, "It's to your ");
  if (byWalking) words = `From the way you're walking, ${words[0].toLowerCase()}${words.slice(1)}`;
  const range = sayDistance(errorRange(spot, here));

  if (place === 'near') {
    // Notes can be private, such as a door code, so they're only read when asked for.
    let note = '';
    if (spot.note && finding.readNote) note = `. ${kind === 'mine' ? 'Your note says' : 'The message says'}: ${spot.note}`;
    else if (spot.note && isSpeaking() && !finding.mentionedNote) note = `. There's a ${kind === 'mine' ? 'note' : 'message'}. Tap Say again to hear it`;
    // No direction: this close, GPS can't tell which side it's on.
    const said = spokenGuide.update({ key: 'near', words: `You're nearly there, within about ${range}. Look around${note}` });
    if (said) {
      if (note && !finding.readNote) finding.mentionedNote = true;
      finding.readNote = false;
    }
  } else if (place === 'vague') {
    const rough = here.accuracy > ROUGH_M ? '. Turn on Precise Location in your phone\'s settings' : '';
    spokenGuide.update({ key: 'vague', words: `It's somewhere within about ${range}. GPS isn't exact enough to say more${rough}` });
  } else {
    if (here.accuracy > WEAK_GPS_M) finding.weak = true;
    else if (here.accuracy < WEAK_GPS_M / 2) finding.weak = false;
    const metres = distanceBetween(here, spot);
    let extra = '';
    if (compassStatus === 'needs-tap') extra = 'Tap Turn on the arrow, to hear left and right';
    else if (compassStatus === 'denied') extra = 'The arrow is blocked. Tap Fix it, to hear left and right';
    else if (compassStatus === 'none') extra = 'This phone has no compass, so Ping can only say left and right while you walk';
    else if (compassStatus === 'shaky') extra = 'The compass is unsure. Move your phone in a figure of eight';
    else if (arrowCheck.isWrong()) extra = 'The compass may be wrong';
    else if (finding.weak) extra = 'GPS is weak here';
    spokenGuide.update({ words, metres, distance: sayDistance(metres), extra });
  }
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
    if (finding.spot.room && finding.spot.room === meetup.room) {
      if (meetup.sharing) checkStopped();
      meetup.quit();
    }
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

onSettings(() => { map?.unitsChanged(); requestDraw(); showLiveState(); });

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

setInterval(() => { requestDraw(); checkSharing(); keepFocus(); showLiveState(); showOthers(); showReceivedLive(); }, 5000); // keeps "Saved 5 minutes ago" up to date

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
setUpCheck({ startCompass: () => compass.start(), compassStatus: () => compassStatus });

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
if (LIVE_SERVICE) {
  meetup.resume();
  sendStops();
  // A share that ran out while Ping was closed.
  const friend = loadFriendSpot();
  if (friend?.room && !friend.ended && friend.room !== meetup.room && document.visibilityState === 'visible') {
    saveFriendSpot({ ...friend, ended: true });
  }
}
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

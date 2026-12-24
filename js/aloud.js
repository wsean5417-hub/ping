// The directions for people who aren't looking: spoken, for screen readers, and
// a signal when they face the right way. guide.js decides when; voice.js speaks.
import { magneticOffset } from './compass.js';
import { $, setText } from './dom.js';
import { directionWord, distanceBetween, errorRange, sayDistance, turnWords, wrap180 } from './geo.js';
import { createFacingSignal, createSpokenGuide } from './guide.js';
import { ROUGH_M, WEAK_GPS_M } from './location.js';
import { LOCATION_PROBLEMS } from './messages.js';
import { onScreenChange } from './screens.js';
import { onSettings, settings } from './settings.js';
import {
  canSpeak, isSpeechBlocked, prepareSound, signalFacing, signalTrouble,
  speak, stopSpeaking, unlockSpeech, whenSpeechChanges,
} from './voice.js';
import { compassStatus, finding, heading, requestDraw } from './screens/find.js';
import { choose } from './screens/settings.js';

const WALKING_MS = 0.6; // metres a second
const STOPPED_MS = 0.4;
const COURSE_FRESH_MS = 4000;
const SIDE_LOST_MS = 4000;
const CARE = "Ping points in a straight line. It doesn't know about roads, steps or water, so take care.";

/** Call directly in a tap. */
export function turnSpeaking(on) {
  spokenGuide.reset();
  announce(''); // or a screen reader could find an old direction there
  if (on) speak(`Speaking directions. ${CARE}`, { important: true });
  else stopSpeaking();
}
/** They've stopped being guided. */
export function goQuiet() {
  if (settings.speak) stopSpeaking();
  spokenGuide.reset();
  announce('');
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

/** For screen readers. Emptied first, or they'd ignore the same words again. */
let announcing;
function announce(text) {
  clearTimeout(announcing);
  setText('spoken', '');
  if (text) announcing = setTimeout(() => setText('spoken', text), 100);
}

const isSpeaking = () => settings.speak && canSpeak && !isSpeechBlocked();
let cautioned = false;
export const spokenGuide = createSpokenGuide((text) => {
  // Nothing behind a box is read out, so wait until it's closed.
  if (document.querySelector('dialog[open]')) return false;
  if (isSpeaking()) return speak(text);
  announce(cautioned ? text : `${text} ${CARE}`);
  cautioned = true;
  return true;
});
const facingSignal = createFacingSignal(showFacing);
export function showFacing() {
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

/** The same directions, for ears and hands. */
export function guideWithoutLooking(place, bearing, here, stale) {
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

onSettings(showSpeaker);
onScreenChange(showSpeaker);

// Speaks, buzzes and beeps. Phones only allow sound after a tap, so prepare()
// must be called from one.
import { isIphone } from './help.js';

const MAX_SPEAKING_MS = 20000; // some browsers never say when they've finished
const FIRST_START_MS = 7000; // a slow phone can take seconds to find its voice
const START_MS = 4000;
const RETRY_MS = 3000;
const MAX_FAILURES = 3;
const MAX_QUEUE = 3;

export const canSpeak = 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
const queue = []; // important messages, which are never cut off or dropped
let saying = null; // { words, important, silent }. Kept, or some browsers stop halfway
let hasSpoken = false;
let triedInTap = false;
let blocked = false;
let failures = 0;
let holdUntil = 0;
let timer = null;
let onChange = () => {};

/** True if the phone won't speak until there's a tap. */
export const isSpeechBlocked = () => blocked;
/**
 * callback({ blocked, lost }): speaking has stopped or started working.
 * lost: a direction that wasn't said. Important messages are kept and tried again.
 */
export function whenSpeechChanges(callback) { onChange = callback; }

function say(text, { important = false, silent = false } = {}) {
  const words = new SpeechSynthesisUtterance(text);
  words.lang = 'en-GB';
  if (silent) words.volume = 0;
  const mine = { words, important, silent };
  stopCurrent();
  saying = mine;
  const isMine = () => saying === mine;
  // iPhones don't report a refusal. They just never start.
  timer = setTimeout(() => { if (isMine()) failed(true); }, hasSpoken ? START_MS : FIRST_START_MS);
  words.onstart = () => {
    hasSpoken = true;
    failures = 0;
    // Even if we'd given up on it: it was only slow.
    if (blocked) {
      blocked = false;
      saying ??= mine;
      onChange({ blocked, lost: null });
    }
    if (!isMine()) return;
    clearTimeout(timer);
    timer = setTimeout(() => { if (isMine()) finished(); }, MAX_SPEAKING_MS);
  };
  words.onend = () => { if (isMine()) finished(); };
  words.onerror = ({ error }) => { if (isMine()) failed(error === 'not-allowed'); };
  speechSynthesis.speak(words);
}
function stopCurrent() {
  clearTimeout(timer);
  saying = null; // first, so its events are ignored
  speechSynthesis.cancel();
}
function finished() {
  clearTimeout(timer);
  if (saying.important) queue.shift();
  saying = null;
  sayNext();
}
function sayNext() {
  if (blocked || saying?.important || !queue.length || document.visibilityState !== 'visible') return;
  if (Date.now() < holdUntil) return; // failed() has set a timer
  say(queue[0], { important: true });
}
/** needsTap: the phone won't speak without one. Otherwise it's a hiccup, such as a phone call. */
function failed(needsTap) {
  clearTimeout(timer);
  const { words, important, silent } = saying;
  const lost = important || silent ? null : words.text;
  saying = null;
  failures++;
  if (needsTap || failures >= MAX_FAILURES) {
    // Left in the phone's own queue, in case it was only slow.
    blocked = true;
    triedInTap = false;
  } else {
    holdUntil = Date.now() + RETRY_MS;
    setTimeout(sayNext, RETRY_MS + 50);
  }
  onChange({ blocked, lost });
}

/**
 * Call directly in a tap. iPhones only speak if the first time is in one.
 * Answers whether this tap was needed to get speech going.
 */
export function unlockSpeech() {
  if (!canSpeak || (hasSpoken && !blocked) || (triedInTap && !blocked)) return false;
  blocked = false;
  triedInTap = true;
  failures = 0;
  holdUntil = 0;
  if (queue.length) say(queue[0], { important: true });
  else say(' ', { silent: true });
  return true;
}

/** important: must be heard, one after another. Returns false if a direction can't be said now. */
export function speak(text, { important = false } = {}) {
  if (!canSpeak) return false;
  if (important) {
    if (!queue.includes(text)) queue.push(text);
    // Drop the oldest, but not halfway through it.
    if (queue.length > MAX_QUEUE) queue.splice(saying?.important ? 1 : 0, 1);
    sayNext();
    return true;
  }
  if (blocked || queue.length || Date.now() < holdUntil || document.visibilityState !== 'visible') return false;
  if (saying?.silent) return false; // a moment, while it gets going
  say(text);
  return true;
}
/** Call directly in a tap. Answers whether the phone really started speaking. */
export function trySpeaking(text) {
  if (!canSpeak) return Promise.resolve(false);
  stopSpeaking();
  return new Promise((done) => {
    const words = new SpeechSynthesisUtterance(text);
    words.lang = 'en-GB';
    const finish = (spoke) => {
      clearTimeout(giveUp);
      if (spoke) {
        hasSpoken = true;
        blocked = false;
      }
      done(spoke);
      onChange({ blocked, lost: null });
    };
    const giveUp = setTimeout(() => finish(false), FIRST_START_MS);
    words.onstart = () => finish(true);
    words.onerror = () => finish(false);
    speechSynthesis.speak(words);
  });
}
export function stopSpeaking() {
  queue.length = 0;
  if (canSpeak) stopCurrent();
}
if (canSpeak) {
  // Don't mistake a phone in a pocket for one that can't speak.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sayNext();
    else stopCurrent();
  });
}

/** Android only: iPhones don't let websites vibrate. */
export function buzz(pattern) {
  try { return navigator.vibrate?.(pattern) ?? false; } catch { return false; }
}

let audio = null;
export function prepareSound() {
  try {
    audio ??= new AudioContext();
    if (audio.state !== 'running') audio.resume().catch(() => {});
  } catch { /* no sound on this phone */ }
}
function beep(pitch = 880) {
  if (audio?.state !== 'running') return;
  const tone = audio.createOscillator();
  const volume = audio.createGain();
  const now = audio.currentTime;
  tone.frequency.value = pitch;
  volume.gain.setValueAtTime(0.0001, now);
  volume.gain.exponentialRampToValueAtTime(0.3, now + 0.02);
  volume.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);
  tone.connect(volume).connect(audio.destination);
  tone.start(now);
  tone.stop(now + 0.3);
}

/** You're facing the right way: a short buzz, or a soft beep on iPhones. */
/** Speaking has stopped working: felt or heard, for people who aren't looking. */
export function signalTrouble() {
  if (document.visibilityState !== 'visible') return;
  beep(330);
  buzz([80, 80, 80, 80, 80]);
}
export function signalFacing() {
  if (document.visibilityState !== 'visible') return;
  if (isIphone || !navigator.vibrate) beep();
  else buzz(120);
}

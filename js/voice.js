// Speaks, buzzes and beeps. Phones only allow sound after a tap, so prepare()
// must be called from one.
import { isIphone } from './help.js';

const MAX_SPEAKING_MS = 15000; // some browsers never say when they've finished
const MUST_START_MS = 2000;

export const canSpeak = 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
let importantUntil = 0;
let current = null; // kept, or some browsers drop it before it's finished
let blocked = false;
let onBlocked = () => {};

/** True if the phone is refusing to speak until there's a tap. */
export const isSpeechBlocked = () => blocked;
/** callback(text): the phone wouldn't say this. */
export function whenSpeechBlocked(callback) { onBlocked = callback; }

/** Call directly in a tap. iPhones only speak if the first time is in one. */
export function unlockSpeech() {
  if (!canSpeak || !blocked) return;
  blocked = false;
  const silence = new SpeechSynthesisUtterance(' ');
  silence.volume = 0;
  speechSynthesis.speak(silence);
}

/** important: not to be cut off by directions. Returns false if one is still being said. */
export function speak(text, { important = false } = {}) {
  if (!canSpeak || blocked || document.visibilityState !== 'visible') return false;
  const busy = Date.now() < importantUntil;
  if (!important && busy) return false;
  const words = new SpeechSynthesisUtterance(text);
  words.lang = 'en-GB';
  importantUntil = important ? Date.now() + MAX_SPEAKING_MS : 0;
  const refused = () => {
    if (current !== words) return;
    importantUntil = 0;
    blocked = true;
    onBlocked(text);
  };
  // iPhones don't report a refusal. They just never start.
  const notStarted = setTimeout(refused, MUST_START_MS + (busy ? MAX_SPEAKING_MS : 0));
  words.onstart = () => clearTimeout(notStarted);
  words.onend = () => {
    clearTimeout(notStarted);
    if (current === words) importantUntil = 0;
  };
  words.onerror = ({ error }) => {
    clearTimeout(notStarted);
    if (error === 'canceled' || error === 'interrupted') return;
    refused();
  };
  current = words;
  if (!busy) speechSynthesis.cancel(); // important ones wait their turn
  speechSynthesis.speak(words);
  return true;
}
export function stopSpeaking() {
  importantUntil = 0;
  current = null;
  if (canSpeak) speechSynthesis.cancel();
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
function beep() {
  if (audio?.state !== 'running') return;
  const tone = audio.createOscillator();
  const volume = audio.createGain();
  const now = audio.currentTime;
  tone.frequency.value = 880;
  volume.gain.setValueAtTime(0.0001, now);
  volume.gain.exponentialRampToValueAtTime(0.3, now + 0.02);
  volume.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);
  tone.connect(volume).connect(audio.destination);
  tone.start(now);
  tone.stop(now + 0.3);
}

/** You're facing the right way: a short buzz, or a soft beep on iPhones. */
export function signalFacing() {
  if (document.visibilityState !== 'visible') return;
  if (isIphone || !navigator.vibrate) beep();
  else buzz(120);
}

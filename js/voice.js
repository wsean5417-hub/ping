// Speaks, buzzes and beeps. Phones only allow sound after a tap, so prepare()
// must be called from one.
import { isIphone } from './help.js';

const MAX_SPEAKING_MS = 15000; // some browsers never say when they've finished

export const canSpeak = 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
let importantUntil = 0;
let current = null; // kept, or some browsers drop it before it's finished

/** important: not to be cut off by directions. Returns false if one is still being said. */
export function speak(text, { important = false } = {}) {
  if (!canSpeak || document.visibilityState !== 'visible') return false;
  if (!important && Date.now() < importantUntil) return false;
  const words = new SpeechSynthesisUtterance(text);
  words.lang = 'en-GB';
  importantUntil = important ? Date.now() + MAX_SPEAKING_MS : 0;
  words.onend = words.onerror = () => { if (current === words) importantUntil = 0; };
  current = words;
  speechSynthesis.cancel();
  speechSynthesis.speak(words);
  return true;
}
export function stopSpeaking() {
  importantUntil = 0;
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

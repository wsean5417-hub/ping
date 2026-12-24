// Message boxes, and the banner that goes away by itself.
import { $, setText } from './dom.js';
import { openHelp } from './help.js';
import { settings } from './settings.js';
import { speak } from './voice.js';

const BANNER_MS = 15000;
export const ROUGH_ADVICE = "Your phone is only sharing a rough location. Turn on Precise Location for your browser in your phone's settings.";

export const LOCATION_PROBLEMS = {
  denied: "Ping isn't allowed to see your location, so it can't guide you.",
  unavailable: "Your phone can't find its location. Check Location is turned on, and move into the open.",
  unsupported: "This browser can't find your location. Try Safari on iPhone or Chrome on Android.",
  insecure: 'Location only works on a secure page. The web address must start with https.',
};

let helpTopic = null;
let afterMessage = null;
/** Runs once, when the message on show is closed. */
export function afterThisMessage(callback) { afterMessage = callback; }
$('message').onclose = () => { afterMessage?.(); afterMessage = null; };

export function showMessage(title, text, topic = null) {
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
export function showBanner(text) {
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

// When a box closes: say what was waiting behind it.
document.addEventListener('close', () => {
  if (bannerMissed) {
    bannerMissed = false;
    setText('banner', '');
    setTimeout(() => { if (bannerLines.length) setText('banner', bannerLines.join('\n')); }, 100);
  }
}, true);

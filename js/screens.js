// Which screen is showing, the map behind the simple ones, and keeping your place.
import { $ } from './dom.js';
import { createBackdrop } from './map.js';

const listeners = [];
/** Runs the callback each time a different screen shows. */
export function onScreenChange(callback) { listeners.push(callback); }

let settling;
export function showScreen(name) {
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
  for (const callback of listeners) callback();
}

let backdrop; // made the first time it's needed
export function showSpotBehind(spot, covered, label) {
  if (backdrop === undefined) backdrop = createBackdrop($('backdrop'));
  backdrop?.showSpot(spot, covered, label);
}

/** If the button they were on has gone, screen readers would lose their place. */
let lastFocus = null;
addEventListener('focusin', (event) => { lastFocus = event.target; });
addEventListener('click', () => keepFocus());
export function keepFocus() {
  setTimeout(() => {
    const lost = !document.activeElement || document.activeElement === document.body;
    if (!lost || !lastFocus || lastFocus.getClientRects().length || document.querySelector('dialog[open]')) return;
    document.querySelector(`[data-screen="${document.body.dataset.showing}"] [tabindex="-1"]`)?.focus({ preventScroll: true });
  }, 60);
}

document.addEventListener('close', keepFocus, true);

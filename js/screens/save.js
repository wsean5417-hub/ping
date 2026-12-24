// Remembering a spot.
import { keepMaps } from '../background.js';
import { $, setText } from '../dom.js';
import { formatDistance } from '../geo.js';
import { isIphone } from '../help.js';
import { POOR_ACCURACY_M, ROUGH_M, takeBestReading } from '../location.js';
import { LOCATION_PROBLEMS, ROUGH_ADVICE, showMessage } from '../messages.js';
import { showScreen, showSpotBehind } from '../screens.js';
import { isSpotStored, loadSpot, saveSpot } from '../storage.js';
import { compass, startFinding } from './find.js';
import { showNote } from './note.js';
import { showStart } from './start.js';

let cancelSaving = null;

/** Shows the waiting screen while GPS settles. Throws { problem } if it can't. */
export function readPosition(title, options = {}) {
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

export function explainNoPosition(title, problem) {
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

export let justSaved = null;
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

/** They've moved on from the Spot saved screen. */
export function forgetJustSaved() { justSaved = null; }

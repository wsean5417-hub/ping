// Sending where you are now, once, as a link or a code.
import { $, setText } from '../dom.js';
import { formatDistance, timeAgo } from '../geo.js';
import { LIVE_SERVICE } from '../live.js';
import { POOR_ACCURACY_M, ROUGH_M } from '../location.js';
import { ROUGH_ADVICE, showMessage } from '../messages.js';
import { showScreen, showSpotBehind } from '../screens.js';
import { CODE_ACCURACY_M, makeCode, makeLink } from '../share.js';
import { cleanText, loadFriendSpot } from '../storage.js';
import { forgetResume, pauseFinding, resume, startFinding } from './find.js';
import { askToShareBack, canShareBack, meetup } from './live.js';
import { explainNoPosition, readPosition } from './save.js';
import { showStart } from './start.js';

const SHARE_FRESH_MS = 3 * 60000;

let sharing = null; // where they were, once we know

export function finishSharing(options) {
  sharing = null;
  // Where they were going may have changed since: a new meeting point, say.
  let spot = resume?.spot;
  if (resume?.kind === 'friend') spot = (spot.room && spot.room === meetup.room && meetup.target) || loadFriendSpot();
  if (spot) startFinding(spot, resume.kind);
  else showStart(options);
}

function sendMyLocation() {
  forgetResume();
  pauseFinding();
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
export function checkSharing() {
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

export const thisPage = () => location.origin + location.pathname.replace(/index\.html$/, '');

async function sendLink() {
  const url = makeLink({ ...sharing, note: cleanText($('share-note').value, 100) }, thisPage());
  await shareUrl(url, "Here's where I am. Tap to find me:", 'share-link');
}

/** Opens the phone's share menu, or copies the link if there isn't one. */
export async function shareUrl(url, text, button) {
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

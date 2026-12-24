// Opening a link, or typing a code, from a friend.
import { keepMaps, updateReady } from '../background.js';
import { $, setText } from '../dom.js';
import { bearingBetween, directionWord, distanceBetween, formatDistance, roughDistance, timeAgo } from '../geo.js';
import { previewShare } from '../meetup.js';
import { afterThisMessage, showMessage } from '../messages.js';
import { showScreen, showSpotBehind } from '../screens.js';
import { cleanCode, CODE_RANGE_M, readCode, readLink } from '../share.js';
import { isEverythingStored, loadFriendSpot, saveFriendSpot } from '../storage.js';
import { friendAge, timeLeft } from '../wording.js';
import { compass, endFinding, startFinding } from './find.js';
import { checkStopped, meetup, showLive } from './live.js';
import { saveNote } from './note.js';
import { explainNoPosition, readPosition } from './save.js';
import { showStart } from './start.js';

const OLD_SHARE_MS = 30 * 60000;

let received = null; // what's on show: a spot, or { live, preview, shown } for a live link

/** They've gone somewhere else instead of answering. */
export function closeReceived() {
  if (!received) return;
  received.preview?.close();
  received = null;
  clearLink();
}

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

export function showReceivedLive() {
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
export function openLink() {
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
    afterThisMessage(() => {
      if (updateReady && !meetup.sharing) location.reload();
      else clearLink();
    });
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

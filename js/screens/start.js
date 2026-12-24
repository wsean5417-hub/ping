// The main screen.
import { updateReady } from '../background.js';
import { $, setText } from '../dom.js';
import { timeAgo } from '../geo.js';
import { keepPicture, nextPlace, pictureUrl } from '../places.js';
import { showScreen } from '../screens.js';
import { forgetLastSpot, isEverythingStored, loadFriendSpot, loadLastSpot, loadSpot, saveSpot } from '../storage.js';
import { friendAge } from '../wording.js';
import { compass, startFinding, stopFinding } from './find.js';
import { meetup } from './live.js';

let place = null; // the famous place on show

/** explaining: a message is about to show, so don't reload it away. */
export async function showStart({ explaining = false } = {}) {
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

export function nameFriendButton() {
  const friend = loadFriendSpot();
  if (!friend) return;
  if (friend.via === 'meet') setText('to-friend', 'Go to meeting point');
  else if (friend.via === 'live') setText('to-friend', friend.ended ? `${friend.name || 'Friend'}, last place` : `${friend.name || 'Friend'}, ${friendAge(friend)}`);
  else setText('to-friend', `Friend's spot, ${friend.via === 'code' ? '' : 'sent '}${timeAgo(friend.savedAt)}`);
}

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

// Starts Ping: joins the parts together and picks the first screen.
// Each screen has its own file in js/screens/.
import './screens/settings.js';
import './screens/note.js';
import { keepScreenOn, startBackground } from './background.js';
import { setUpCheck } from './checkphone.js';
import { $ } from './dom.js';
import { openHelp } from './help.js';
import { LIVE_SERVICE } from './live.js';
import { keepFocus } from './screens.js';
import { onSettings } from './settings.js';
import { sendStops } from './stops.js';
import { loadFriendSpot, loadLastSpot, loadSpot, onSpotChangedElsewhere, saveFriendSpot } from './storage.js';
import { compass, compassStatus, finding, map, requestDraw, startFinding, stopFinding } from './screens/find.js';
import { meetup, showLiveState, showOthers } from './screens/live.js';
import { openLink, showReceivedLive } from './screens/receive.js';
import { checkSharing } from './screens/send.js';
import { showStart } from './screens/start.js';

onSettings(() => { map?.unitsChanged(); requestDraw(); showLiveState(); });
$('open-help').onclick = () => openHelp();
setUpCheck({ startCompass: () => compass.start(), compassStatus: () => compassStatus });

document.addEventListener('visibilitychange', () => { keepScreenOn(); requestDraw(); checkSharing(); });

// Keeps "Saved 5 minutes ago" up to date.
setInterval(() => {
  requestDraw();
  checkSharing();
  keepFocus();
  showLiveState();
  showOthers();
  showReceivedLive();
}, 5000);

startBackground();

onSpotChangedElsewhere((kind, spot) => {
  // Don't interrupt sending, receiving or following a friend.
  const atStart = document.body.dataset.showing === 'start';
  if (kind === 'friend') {
    // Not every time a live friend moves, only if there's one more or fewer.
    if (atStart && $('to-friend').hidden === Boolean(spot)) showStart();
    return;
  }
  if (finding?.kind !== 'mine' && !atStart) return;
  if (spot) startFinding(spot);
  else stopFinding();
});

loadLastSpot(); // deletes it if it's over a day old
if (LIVE_SERVICE) {
  meetup.resume();
  sendStops();
  // A share that ran out while Ping was closed.
  const friend = loadFriendSpot();
  if (friend?.room && !friend.ended && friend.room !== meetup.room && document.visibilityState === 'visible') {
    saveFriendSpot({ ...friend, ended: true });
  }
}
$('help-live').hidden = !LIVE_SERVICE;
if (!openLink()) {
  const mine = loadSpot();
  const friend = loadFriendSpot();
  const wantsMain = history.state === 'main-screen';
  if (wantsMain) history.replaceState(null, '');
  // With one spot, go straight to it. With two, let them choose.
  if (wantsMain) showStart();
  else if (mine && !friend) startFinding(mine);
  else if (friend && !mine) startFinding(friend, 'friend');
  else showStart();
}

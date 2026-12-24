// Sharing live. meetup.js does the work. This is what it looks like.
import { keepMaps, keepScreenOn } from '../background.js';
import { $, setText } from '../dom.js';
import { distanceBetween, formatDistance, timeAgo } from '../geo.js';
import { liveLink } from '../live.js';
import { createMeetup, THERE_M } from '../meetup.js';
import { showBanner, showMessage } from '../messages.js';
import { onScreenChange, showScreen } from '../screens.js';
import { stopsWaiting } from '../stops.js';
import { cleanText, clearFriendSpot, loadFriendSpot, loadName, saveFriendSpot, saveName } from '../storage.js';
import { buzz } from '../voice.js';
import { isLiveNow, timeLeft } from '../wording.js';
import {
  aimAt, compass, directionsUrl, endFinding, finding, forgetResume,
  map, pauseFinding, requestDraw, startFinding,
} from './find.js';
import { closePicker, picker } from './meet.js';
import { showNote } from './note.js';
import { closeReceived } from './receive.js';
import { finishSharing, shareUrl, thisPage } from './send.js';
import { nameFriendButton } from './start.js';

const CHANGED = [200, 100, 200]; // how it buzzes when something has changed

const isLiveShowing = () => ['live', 'pick'].includes(document.body.dataset.showing);
let starting = null; // waiting for the service to answer

export const meetup = createMeetup({
  onChange() {
    if (starting && meetup.connected) {
      clearTimeout(starting);
      starting = null;
      showLive();
    }
    // Stopped, or another tab has taken over: leave the screens about sharing.
    if (isLiveShowing() && !meetup.sharing) {
      closePicker();
      finishSharing();
    }
    showLiveState();
    keepScreenOn();
  },
  onMeet: explainMeet,
  onArrive(person) {
    showBanner(`${nameOf(person)} has arrived`);
    buzz(CHANGED);
  },
  onTarget: followTarget,
  onLeft(person) {
    if (finding?.spot.id !== person.id) return;
    showMessage(`${person.name || 'Your friend'} stopped sharing`, 'Your arrow points to where they were last.');
  },
  onEnd(why, wasSharing, room, meet) {
    if (starting) {
      stopWaiting();
      showMessage("Couldn't start sharing", 'Try again, or send your location once instead.');
      return;
    }
    if (why === 'no-room-to-share') {
      showMessage("You can't share back", '6 people are sharing already. You can still follow along.');
      return;
    }
    const friend = loadFriendSpot();
    if (friend?.room === room) {
      const last = { ...friend, ended: true };
      saveFriendSpot(last);
      if (finding?.spot.room === room) {
        finding.spot = last;
        map?.showOthers([]);
      }
      requestDraw();
    }
    // They may never have tapped Go to meeting point. Keep it for them.
    if (meet && !friend) saveFriendSpot({ ...meet, ended: true });
    if (!wasSharing) return;
    closePicker();
    if (isLiveShowing()) finishSharing({ explaining: true });
    showMessage('Live sharing has ended', `${why === 'ended' || why === 'time' ? 'Nobody can see where you are any more.' : 'Ping is no longer sending where you are.'}${loadFriendSpot()?.via === 'meet' ? ' Ping can still guide you to the meeting point.' : ''}`);
  },
});

/** What to call someone, for people who gave no name too. */
export function nameOf(person) {
  if (person.name) return person.name;
  const number = meetup.people.filter((p) => !p.name).findIndex((p) => p.id === person.id);
  return number > 0 ? `Friend ${number + 1}` : 'Friend';
}

/** Point the arrow at the meeting point, or whoever we're following. */
function followTarget() {
  const target = meetup.target;
  if (!target) {
    // The meeting point was removed, and we weren't following anyone before it.
    const last = loadFriendSpot();
    if (last?.via !== 'meet' || last.ended || last.room !== meetup.room) return;
    clearFriendSpot();
    if (finding?.spot.room === last.room) {
      forgetResume();
      endFinding();
      showScreen('live');
    }
    return;
  }
  if (loadFriendSpot()?.room !== target.room) return; // not going there
  saveFriendSpot(target);
  if (finding?.spot.room !== target.room) return;
  const before = finding.spot;
  finding.spot = target;
  if (before.id !== target.id) {
    aimAt(target);
    keepMaps();
  }
  $('directions').href = directionsUrl(target);
  showNote(target);
  map?.show(target, finding.here);
  showOthers();
  requestDraw();
}

/** Someone else chose, moved or removed the meeting point. */
function explainMeet(name, hadOne) {
  buzz(CHANGED);
  const guided = Boolean(finding) && finding.spot.room === meetup.room;
  if (meetup.meet) {
    let next = 'Go to the main screen to get there.';
    if (guided) next = 'Your arrow now points to the new place.';
    else if (picker) next = 'If you choose one now, it will replace theirs.';
    else if (isLiveShowing() || (document.body.dataset.showing === 'start' && loadFriendSpot()?.room === meetup.room)) next = 'Tap Go to meeting point to get there.';
    else if (meetup.sharing) next = 'Tap the red Live button to get there.';
    const who = name || 'Someone';
    const note = meetup.meetNote ? ` “${meetup.meetNote}”` : '';
    if (hadOne) showMessage('Meeting point changed', `${who} changed the meeting point.${note} ${next}`);
    else showMessage('Meeting point chosen', `${who} chose a meeting point.${note} ${next}`);
  } else if (hadOne) {
    let next = '';
    if (guided) next = ` Your arrow points to ${meetup.target?.name || 'your friend'} again.`;
    else if (document.body.dataset.showing === 'live') next = ' Choose who to go to, or pick a new place.';
    showMessage('Meeting point removed', `${name || 'Someone'} removed the meeting point.${next}`);
  }
}

export function showOthers() {
  if (!finding) return;
  const inShare = finding.spot.room && finding.spot.room === meetup.room;
  map?.showOthers(!inShare ? [] : meetup.people
    .filter((p) => p.id !== finding.spot.id)
    .map((p) => ({ id: p.id, lat: p.lat, lng: p.lng, label: nameOf(p), faded: !isLiveNow(p) })));
}

export const canShareBack = () => meetup.active && !meetup.owner && !meetup.sharing && finding?.spot.room === meetup.room;
const endsWords = () => timeLeft(meetup.endsAt);

export function showLiveState() {
  const showing = document.body.dataset.showing;
  $('live-pill').hidden = !meetup.sharing || showing === 'live';
  $('send-from-map').hidden = showing !== 'finding' || meetup.sharing;
  setText('send-label', canShareBack() ? 'Share back' : 'Send');
  if (showing === 'start') nameFriendButton();
  if (showing !== 'live' || !meetup.sharing) return;
  setText('live-title', meetup.owner ? "You're sharing live" : "You're sharing back");
  setText('live-ends', `Ends in ${endsWords()}.`);
  let about = sharingToo();
  if (!meetup.connected) about = 'No connection. Others see where you were last. Trying again…';
  else if (meetup.gpsProblem === 'denied') about = "Others can't see you: Ping isn't allowed to see your location. Tap ? for help.";
  else if (!meetup.here) about = 'Finding where you are…';
  setText('live-about', about);
  const { meet, people, owner } = meetup;
  const other = loadFriendSpot();
  $('live-replaces').hidden = !other || other.room === meetup.room || !(meet || people.length);
  $('live-go').hidden = !meet;
  $('live-meet').hidden = false;
  setText('live-meet', meet ? 'Change meeting point' : 'Choose a meeting point');
  $('live-link').hidden = !owner;
  $('live-link').classList.toggle('primary', !meet && !people.length);
  listPeople(people, meet);
}

function sharingToo() {
  const { length } = meetup.people;
  if (!length) return '';
  return length === 1 ? `${nameOf(meetup.people[0])} is sharing too. ` : `${length} others are sharing too. `;
}

/** With a meeting point: how far each person has to go. Without: who to go to. */
function listPeople(people, meet) {
  const list = $('live-people');
  list.hidden = !people.length;
  // Change only what's different, so nobody loses their place in the list.
  if (list.dataset.meeting !== String(Boolean(meet))) {
    list.dataset.meeting = Boolean(meet);
    list.replaceChildren();
  }
  for (const row of [...list.children]) if (!people.some((p) => p.id === row.dataset.id)) row.remove();
  for (const { id } of people) {
    if ([...list.children].some((row) => row.dataset.id === id)) continue;
    const row = document.createElement('li');
    row.dataset.id = id;
    if (!meet) {
      const button = document.createElement('button');
      button.onclick = () => guideToPerson(id);
      row.append(button);
    }
    list.append(row);
  }
  for (const row of list.children) {
    const p = people.find(({ id }) => id === row.dataset.id);
    let text = `Guide me to ${nameOf(p)}`;
    if (meet) {
      const left = distanceBetween(p, meet);
      text = `${nameOf(p)}: ${left < THERE_M ? 'there' : `${formatDistance(left)} to go`}${isLiveNow(p) ? '' : `, last seen ${timeAgo(p.savedAt)}`}`;
    }
    const holder = meet ? row : row.firstChild;
    if (holder.textContent !== text) holder.textContent = text;
  }
}

function guideToPerson(id) {
  compass.start(); // must happen directly in this tap, for iPhone permission
  meetup.followPerson(id);
  goToTarget();
}
export function goToTarget() {
  const { target } = meetup;
  if (!target) return;
  saveFriendSpot(target);
  startFinding(target, 'friend');
  keepMaps();
}
$('live-go').onclick = () => { compass.start(); goToTarget(); };

$('share-live').onclick = () => { $('live-note').value = $('share-note').value; $('live-name').value = loadName(); showScreen('live-setup'); };
$('live-cancel').onclick = () => {
  if (starting) {
    stopWaiting();
    meetup.quit();
  }
  finishSharing();
};
$('live-start').onclick = async () => {
  if (starting) return;
  $('live-start').disabled = true;
  setText('live-start', 'Starting…');
  starting = setTimeout(() => {
    stopWaiting();
    meetup.quit();
    showMessage("Couldn't start sharing", 'Live sharing needs internet. Try again, or send your location once instead.');
  }, 12000);
  const name = cleanText($('live-name').value, 20);
  saveName(name);
  await meetup.share(Number(document.querySelector('[name="minutes"]:checked').value), $('live-note').value, name);
};
function stopWaiting() {
  clearTimeout(starting);
  starting = null;
  readyToStart();
}
function readyToStart() {
  $('live-start').disabled = false;
  setText('live-start', 'Start sharing');
}

export function showLive() {
  closeReceived();
  readyToStart();
  setText('live-link', 'Send link');
  pauseFinding();
  showScreen('live');
}
$('live-pill').onclick = () => { if (!finding) forgetResume(); showLive(); };
$('live-close').onclick = () => finishSharing();
$('live-stop').onclick = () => { meetup.stopSharing(); checkStopped(); };

/** Say so if stopping hasn't got through. stops.js keeps trying. */
export function checkStopped() {
  setTimeout(() => {
    if (!stopsWaiting()) return;
    showMessage('Stopped on this phone', "There's no connection, so others still see the last place you were. That clears once Ping is open with internet again.");
  }, 4000);
}
$('live-link').onclick = () => shareUrl(liveLink(meetup.invitation, thisPage()), meetup.meet ? "Let's meet here. Tap for your own arrow:" : 'Follow me live. Tap to find me:', 'live-link');

export function askToShareBack() {
  setText('share-back-text', `Everyone with this link will see you move while Ping is open, until you stop or for ${endsWords()}.`);
  $('share-back-name').value = loadName();
  $('share-back').showModal();
}
$('share-back-no').onclick = () => $('share-back').close();
$('share-back-yes').onclick = () => {
  const name = cleanText($('share-back-name').value, 20);
  saveName(name);
  $('share-back').close();
  meetup.shareBack(name);
};

onScreenChange(showLiveState);

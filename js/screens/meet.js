// Choosing a meeting point on the map.
import { $, setText, sideways } from '../dom.js';
import { bearingBetween, directionWord, distanceBetween, formatDistance, middleOf, sayDistance } from '../geo.js';
import { createPicker } from '../map.js';
import { LOCATION_PROBLEMS, showMessage } from '../messages.js';
import { showScreen } from '../screens.js';
import { onSettings } from '../settings.js';
import { clearFriendSpot, loadFriendSpot, saveFriendSpot } from '../storage.js';
import { compass, forgetResume } from './find.js';
import { goToTarget, meetup, nameOf, showLive } from './live.js';

const NUDGE_M = 10;
export let picker = null; // the map being chosen on, if there is one
let middle = null;

$('live-meet').onclick = () => {
  const { people, meet } = meetup;
  const me = meetup.here;
  if (!me) { // the point travels with our position, so it couldn't be sent
    if (meetup.gpsProblem === 'denied') showMessage("Can't choose a place yet", LOCATION_PROBLEMS.denied.replace(', so it can\'t guide you', ''), 'location');
    else showMessage('Still finding you', 'Wait a few seconds, then try again.');
    return;
  }
  const everyone = [...people, me];
  showScreen('pick');
  picker = createPicker($('pick-map'), meet ?? me, [
    ...people.map((p) => ({ label: nameOf(p), lat: p.lat, lng: p.lng })),
    { label: 'You', lat: me.lat, lng: me.lng, me: true },
  ], { onMoved: describePick, onTouched() { $('pick-friend').value = ''; } });
  if (!picker) {
    showLive();
    showMessage("Can't choose a place", "This phone can't show the map.");
    return;
  }
  middle = everyone.length > 1 ? middleOf(everyone) : null;
  $('pick-middle').hidden = !middle;
  $('pick-friend').hidden = !people.length;
  $('pick-friend').replaceChildren(new Option('A friend', '', true, true), ...people.map((p) => new Option(`Where ${nameOf(p)} is`, p.id)));
  $('pick-steps').open = false;
  fitPicker();
  describePick();
  $('pick-remove').hidden = !meet;
  $('pick-note').value = meetup.meetNote;
};
/** Says where the pin is, for people who can't see or judge the map. */
function describePick() {
  if (!picker || !meetup.here) return;
  const place = picker.centre();
  const away = distanceBetween(meetup.here, place);
  setText('pick-where', away < 5 ? 'The pin is where you are. Move the map, or tap a place.'
    : `The pin is ${formatDistance(away)} ${directionWord(bearingBetween(meetup.here, place))} of you.`);
}
$('pick-friend').onchange = () => {
  const person = meetup.people.find((p) => p.id === $('pick-friend').value);
  if (person) picker.goTo(person);
};
for (const button of document.querySelectorAll('[data-nudge]')) {
  button.onclick = () => {
    $('pick-friend').value = ''; // the pin isn't there any more
    picker?.nudge(...button.dataset.nudge.split(',').map((way) => way * NUDGE_M));
  };
}
/** Put the pin in the middle of the part of the map that isn't covered. */
function fitPicker() {
  if (!picker) return;
  const all = $('pick-map').getBoundingClientRect();
  const card = $('pick-card').getBoundingClientRect();
  const actions = $('pick-actions').getBoundingClientRect();
  const within = (edge, size) => Math.max(0, Math.min(edge, size - 60)); // there's always some map left
  const edges = { left: 0, top: 0, right: 0, bottom: within(all.bottom - actions.top, all.height) };
  if (sideways.matches) edges.left = within(card.right - all.left, all.width);
  else edges.top = within(card.bottom - all.top, all.height - edges.bottom);
  document.body.style.setProperty('--pick-actions', `${edges.bottom}px`);
  // The pin goes wherever the map says its middle is, so what's sent is what's shown.
  const middle = picker.setCovered(edges);
  $('pick-pin').style.left = `${all.left + middle.x}px`;
  $('pick-pin').style.top = `${all.top + middle.y}px`;
}
new ResizeObserver(fitPicker).observe($('pick-card'));
new ResizeObserver(fitPicker).observe($('pick-actions'));
addEventListener('resize', fitPicker);
export function closePicker() {
  picker?.close();
  picker = null;
}
$('pick-note').onkeydown = (event) => { if (event.key === 'Enter') $('pick-note').blur(); }; // puts the keyboard away
$('pick-me').onclick = () => { $('pick-friend').value = ''; if (meetup.here) picker.goTo(meetup.here); };
$('pick-middle').onclick = () => { $('pick-friend').value = ''; picker.goTo(middle); };
$('pick-cancel').onclick = () => { closePicker(); showLive(); };
$('pick-go').onclick = () => {
  compass.start(); // must happen directly in this tap, for iPhone permission
  const place = { ...picker.centre(), note: $('pick-note').value };
  closePicker();
  meetup.setMeet(place);
  goToTarget();
};
$('pick-remove').onclick = () => {
  closePicker();
  meetup.setMeet(null);
  if (loadFriendSpot()?.room === meetup.room) { // leave any other friend's spot alone
    if (meetup.target) saveFriendSpot(meetup.target);
    else clearFriendSpot();
  }
  forgetResume();
  showLive();
};

onSettings(() => {
  for (const el of document.querySelectorAll('[data-nudge]')) el.setAttribute('aria-label', `${el.textContent} ${sayDistance(NUDGE_M)}`);
});

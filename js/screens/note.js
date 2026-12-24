// The note on a spot, and reading a friend's message.
import { $, setText } from '../dom.js';
import { showMessage } from '../messages.js';
import { cleanText, saveSpot } from '../storage.js';
import { finding } from './find.js';
import { justSaved } from './save.js';

export function showNote({ note: text }) {
  setText('saved-note', text || 'Add a note');
  setText('spot-note-text', text);
  for (const id of ['saved-note', 'spot-note']) {
    if (text) $(id).setAttribute('aria-label', `${text}. Tap to ${finding?.kind === 'friend' ? 'read' : 'change'}.`);
    else $(id).removeAttribute('aria-label');
  }
  $('spot-note').classList.toggle('from-friend', finding?.kind === 'friend');
  $('spot-note').hidden = !text;
  $('add-note').hidden = Boolean(text) || finding?.kind !== 'mine';
}

const currentSpot = () => finding?.spot ?? justSaved;

function editNote() {
  if (finding?.kind === 'friend') {
    showMessage(finding.spot.via === 'meet' ? 'About the meeting point' : 'Message from your friend', finding.spot.note);
    return;
  }
  $('note').value = currentSpot().note;
  $('note-editor').showModal();
}
export function saveNote() {
  const spot = currentSpot();
  spot.note = cleanText($('note').value, 200);
  $('note-editor').close();
  showNote(spot);
  if (!saveSpot(spot)) {
    showMessage('Note not stored', "Your phone wouldn't store this. Keep this page open so you don't lose it.");
  }
}
for (const id of ['saved-note', 'spot-note', 'add-note']) $(id).onclick = editNote;
$('note-save').onclick = saveNote;
// The phone's Back button closes the box. Keep what was typed.
$('note-editor').oncancel = (event) => { event.preventDefault(); saveNote(); };
$('note-cancel').onclick = () => $('note-editor').close();

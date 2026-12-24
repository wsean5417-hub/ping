// The switches in Help, under Make Ping easier to use.
import { showFacing, turnSpeaking } from '../aloud.js';
import { $ } from '../dom.js';
import { roughDistance } from '../geo.js';
import { changeSetting, moreContrast, onSettings, settings } from '../settings.js';
import { canSpeak, prepareSound } from '../voice.js';

for (const box of document.querySelectorAll('[data-setting]')) {
  box.onchange = () => choose(box.dataset.setting, box.checked);
}

export function choose(name, on) {
  prepareSound(); // must happen directly in this tap
  changeSetting(name, on);
  if (name === 'speak') turnSpeaking(on);
  if (name === 'facing' && on) showFacing();
}

onSettings(() => {
  for (const box of document.querySelectorAll('[data-setting]')) box.checked = settings[box.dataset.setting];
  // The phone's own contrast setting wins.
  const contrast = document.querySelector('[data-setting="contrast"]');
  contrast.disabled = moreContrast.matches;
  if (moreContrast.matches) contrast.checked = true;
  $('speak-setting').hidden = !canSpeak;
  for (const el of document.querySelectorAll('[data-metres]')) el.textContent = roughDistance(Number(el.dataset.metres));
});

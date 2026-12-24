// Choices that make Ping easier to see, hear and use. Kept on this phone.
import { setUnits } from './geo.js';
import { isIphone } from './help.js';
import { loadSettings, saveSettings } from './storage.js';

const DEFAULTS = { speak: false, facing: false, bigger: false, contrast: false, feet: false };
const MAX_TEXT_SCALE = 2; // the screens are tested up to double size
export const moreContrast = matchMedia('(prefers-contrast: more)');
const listeners = [];

export const settings = { ...DEFAULTS };
for (const [name, value] of Object.entries(loadSettings())) {
  if (name in DEFAULTS) settings[name] = value === true;
}

export function changeSetting(name, on) {
  settings[name] = on;
  saveSettings(settings);
  apply();
}
/** Runs the callback now, and whenever a setting changes. */
export function onSettings(callback) {
  listeners.push(callback);
  callback();
}

/**
 * iPhones don't pass the text size chosen in Settings on to websites, except
 * through one special font. In other browsers our sizes, which are percentages,
 * follow the browser's own text size.
 */
function phoneTextScale() {
  if (!isIphone || !CSS.supports('font', '-apple-system-body')) return 1;
  const probe = document.createElement('span');
  probe.style.font = '-apple-system-body';
  document.body.append(probe);
  const size = parseFloat(getComputedStyle(probe).fontSize);
  probe.remove();
  return size > 0 ? size / 17 : 1; // 17 is the normal size
}

function apply() {
  const root = document.documentElement;
  const scale = Math.min(MAX_TEXT_SCALE, Math.max(1, phoneTextScale()) * (settings.bigger ? 1.3 : 1));
  root.style.setProperty('--text', scale.toFixed(3));
  root.classList.toggle('contrast', settings.contrast || moreContrast.matches);
  setUnits(settings.feet ? 'feet' : 'metres');
  for (const callback of listeners) callback();
}

moreContrast.addEventListener('change', apply);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') apply(); });
apply();

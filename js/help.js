// The help window, and working out which phone's instructions to show.

export const isIphone = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(navigator.userAgent);

const dialog = document.getElementById('help');

if (isIphone || isAndroid) {
  const other = isIphone ? 'android' : 'iphone';
  for (const el of dialog.querySelectorAll(`[data-phone="${other}"], [data-phone="both"]`)) el.hidden = true;
}
document.getElementById('close-help').onclick = () => dialog.close();

/** topic: 'location' | 'compass' | 'offline' | nothing */
export function openHelp(topic) {
  for (const d of dialog.querySelectorAll('details')) {
    d.open = Boolean(topic) && d.id === `help-${topic}`;
  }
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}

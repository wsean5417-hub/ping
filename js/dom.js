// The page itself: finding things on it and changing their words.

// A phone on its side.
export const sideways = matchMedia('(orientation: landscape) and (max-height: 500px)');
export const $ = (id) => document.getElementById(id);
export const setText = (id, text) => {
  // Only touch the page when words change, so screen readers aren't spammed.
  if ($(id).textContent !== text) $(id).textContent = text;
};

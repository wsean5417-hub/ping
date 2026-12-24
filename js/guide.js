// Guiding without looking: when to say something, and when to signal that
// you're facing the right way. How it's said is in voice.js.

const SETTLE_MS = 1200; // a turn must last this long, so wobbles aren't read out
const MIN_GAP_MS = 3500;
const PROGRESS_MS = 25000;

/** say(text) returns false if it couldn't be said now, to try again. */
export function createSpokenGuide(say) {
  let waiting = null; // the newest instruction, and since when
  let since = 0;
  let said = null; // { words, metres, at }
  return {
    reset() { waiting = said = null; },
    /** words: what to do. metres and distance: how far, or null if that wouldn't help. */
    update({ words, metres = null, distance = '' }, now = Date.now()) {
      if (words !== waiting) {
        waiting = words;
        since = now;
      }
      const isNew = words !== said?.words;
      if (said && now - said.at < MIN_GAP_MS) return;
      if (isNew) {
        if (said && now - since < SETTLE_MS) return;
      } else {
        if (metres === null || said.metres === null || now - said.at < PROGRESS_MS) return;
        if (Math.abs(metres - said.metres) < Math.max(10, said.metres * 0.1)) return;
      }
      const parts = isNew ? [words, distance] : [distance, words];
      if (say(`${parts.filter(Boolean).join('. ')}.`) !== false) said = { words, metres, at: now };
    },
  };
}

const FACING = 15; // degrees either side
const NOT_FACING = 30;
const SIGNAL_GAP_MS = 1500;

/** Calls signal() each time they turn to face the right way. */
export function createFacingSignal(signal) {
  let facing = false;
  let last = -Infinity;
  return {
    /** relative: degrees to turn, or null if we can't tell. */
    update(relative, now = Date.now()) {
      if (relative === null || Math.abs(relative) > NOT_FACING) facing = false;
      else if (!facing && Math.abs(relative) <= FACING && now - last > SIGNAL_GAP_MS) {
        facing = true;
        last = now;
        signal();
      }
    },
  };
}

// Guiding without looking: when to say something, and when to signal that
// you're facing the right way. How it's said is in voice.js.

const SETTLE_MS = 1200; // a turn must last this long, so wobbles aren't read out
const MIN_GAP_MS = 3500;
const PROGRESS_MS = 25000;
const LONGEST_SILENCE_MS = 90000;
const EXTRA_AGAIN_MS = 180000;

/** say(text) returns false if it couldn't be said now, to try again. */
export function createSpokenGuide(say) {
  let waiting = null; // the newest instruction, and since when
  let since = 0;
  let said = null; // { key, metres, at }
  const extras = new Map(); // when each was last said
  return {
    /** Start afresh, so the next instruction is said straight away. */
    reset() {
      waiting = said = null;
      extras.clear();
    },
    /**
     * Answers whether it was said. words: what to do. key: if the words can change without it being news.
     * metres and distance: how far, or nothing if that wouldn't help.
     * extra: something worth saying once in a while, such as how to turn on the arrow.
     */
    update({ words, key = words, metres = null, distance = '', extra = '' }, now = Date.now()) {
      if (key !== waiting) {
        waiting = key;
        since = now;
      }
      const isExtraNew = extra !== '' && now - (extras.get(extra) ?? -Infinity) >= EXTRA_AGAIN_MS;
      const isNew = key !== said?.key || isExtraNew;
      const quiet = said ? now - said.at : Infinity;
      if (quiet < MIN_GAP_MS) return false;
      if (isNew) {
        if (said && now - since < SETTLE_MS) return false;
      } else {
        const moved = metres !== null && said.metres !== null && Math.abs(metres - said.metres) >= Math.max(10, said.metres * 0.1);
        if (quiet < (moved ? PROGRESS_MS : LONGEST_SILENCE_MS)) return false;
      }
      const parts = isNew ? [words, distance, isExtraNew ? extra : ''] : [distance, words];
      if (say(`${parts.filter(Boolean).join('. ')}.`) === false) return false;
      said = { key, metres, at: now };
      if (isExtraNew) extras.set(extra, now);
      return true;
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

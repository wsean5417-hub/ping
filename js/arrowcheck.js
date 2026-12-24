// Spots a compass that is being fooled by metal or magnets, by comparing it
// with the direction GPS says the person is actually walking.
import { bearingBetween, distanceBetween, wrap180 } from './geo.js';

const WINDOW_MS = 15000; // judge the last 15 seconds of walking
const MIN_SPAN_MS = 8000;
const MIN_SAMPLES = 6;
const WALKING = [0.7, 4]; // metres a second; slower is GPS wobble, faster is a vehicle
const WRONG_DEG = 60;
const RIGHT_DEG = 40;
const FORGET_MS = 60000; // drop an old warning if there's no new evidence

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

export function createArrowCheck() {
  let fixes = [];
  let samples = [];
  let wrong = false;
  let judgedAt = 0;

  /** Direction and speed of travel, worked out if the phone doesn't say. */
  function travel(reading) {
    if (reading.course !== null && reading.speed !== null) return reading;
    const from = fixes[0];
    if (!from) return null;
    const moved = distanceBetween(from, reading);
    const seconds = (reading.at - from.at) / 1000;
    if (moved < Math.max(8, reading.accuracy) || seconds < 3) return null;
    return { course: bearingBetween(from, reading), speed: moved / seconds };
  }

  return {
    /** facing: where the compass says the phone points, from true north. */
    add(reading, facing) {
      const { at } = reading;
      fixes = fixes.filter((f) => at - f.at < 12000);
      const going = reading.accuracy <= 30 ? travel(reading) : null;
      fixes.push(reading);
      samples = samples.filter((s) => at - s.at < WINDOW_MS);
      if (!going || facing === null || going.speed < WALKING[0] || going.speed > WALKING[1]) return;
      samples.push({ at, off: Math.abs(wrap180(facing - going.course)) });

      if (samples.length < MIN_SAMPLES || at - samples[0].at < MIN_SPAN_MS) return;
      const usual = median(samples.map((s) => s.off));
      const mostlyOff = samples.filter((s) => s.off > 45).length >= samples.length * 0.8;
      if (usual > WRONG_DEG && mostlyOff) wrong = true;
      else if (usual < RIGHT_DEG) wrong = false;
      judgedAt = at;
    },
    isWrong: (now = Date.now()) => wrong && now - judgedAt < FORGET_MS,
  };
}

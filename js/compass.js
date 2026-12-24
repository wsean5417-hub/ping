// Which way is the top of the screen pointing?
// iPhones and Androids answer this differently; this file hides that.
import magnetic from '../vendor/magvar.js';
import { distanceBetween, wrap360 } from './geo.js';

const rad = (d) => (d * Math.PI) / 180;
const screenAngle = () => screen.orientation?.angle ?? window.orientation ?? 0;

/**
 * Android gives three rotation angles. Turn them into a heading that works
 * whether the phone is held flat like a tray or upright like a camera.
 */
export function headingFromAngles(alpha, beta, gamma, angle = 0) {
  const [a, b, g, s] = [alpha, beta, gamma, angle].map(rad);
  const [sa, ca, sb, cb, sg, cg] =
    [Math.sin(a), Math.cos(a), Math.sin(b), Math.cos(b), Math.sin(g), Math.cos(g)];

  // Where the phone's axes point, as [east, north, up].
  const right = [ca * cg - sa * sb * sg, sa * cg + ca * sb * sg, -cb * sg];
  const top = [-sa * cb, ca * cb, sb];
  const back = [-(ca * sg + sa * sb * cg), -(sa * sg - ca * sb * cg), -(cb * cg)];

  // "Up the screen", allowing for the phone being turned sideways.
  const up = [0, 1, 2].map((i) => Math.sin(s) * right[i] + Math.cos(s) * top[i]);

  // Held flat: use "up the screen". Held upright: use "out of the back".
  const t = Math.min(1, Math.max(0, (up[2] - 0.7) / 0.25));
  const east = up[0] * (1 - t) + back[0] * t;
  const north = up[1] * (1 - t) + back[1] * t;
  return wrap360((Math.atan2(east, north) * 180) / Math.PI);
}

// Compasses point to magnetic north, which can be over 15° from true north.
let offsetFor = null;
let offset = 0;
export function magneticOffset(here) {
  if (!offsetFor || distanceBetween(offsetFor, here) > 20000) {
    offsetFor = here;
    offset = magnetic.magvar(here.lat, here.lng);
  }
  return offset;
}

/**
 * onHeading(degrees from magnetic north, or null if unknown)
 * onStatus: 'starting' | 'on' | 'shaky' | 'needs-tap' | 'denied' | 'none'
 */
export function createCompass({ onHeading, onStatus }) {
  let status = null;
  let listening = false;
  let asking = false;
  let hasAbsoluteEvents = false;
  let noSignalTimer = null;
  let smoothX = null;
  let smoothY = null;
  let lastAt = 0;

  const setStatus = (next) => {
    if (next !== status) onStatus((status = next));
  };

  function report(heading, shaky) {
    clearTimeout(noSignalTimer);
    // Smooth out jitter. Averaging x and y avoids trouble at 359° -> 0°.
    const now = performance.now();
    const k = smoothX === null ? 1 : 1 - Math.exp(-(now - lastAt) / 150);
    lastAt = now;
    const x = Math.cos(rad(heading));
    const y = Math.sin(rad(heading));
    smoothX = (smoothX ?? x) + (x - (smoothX ?? x)) * k;
    smoothY = (smoothY ?? y) + (y - (smoothY ?? y)) * k;
    onHeading(wrap360((Math.atan2(smoothY, smoothX) * 180) / Math.PI));
    setStatus(shaky ? 'shaky' : 'on');
  }

  function onOrientation(event) {
    // iPhone
    if (typeof event.webkitCompassHeading === 'number') {
      const accuracy = event.webkitCompassAccuracy;
      if (accuracy < 0) {
        clearTimeout(noSignalTimer);
        onHeading(null);
        setStatus('shaky'); // needs calibrating, heading is meaningless
        return;
      }
      report(wrap360(event.webkitCompassHeading + screenAngle()), accuracy > 35);
      return;
    }
    // Android
    if (event.type === 'deviceorientationabsolute') hasAbsoluteEvents = true;
    else if (!event.absolute || hasAbsoluteEvents) return;
    if (event.alpha === null || event.beta === null || event.gamma === null) return;
    report(headingFromAngles(event.alpha, event.beta, event.gamma, screenAngle()), false);
  }

  function listen() {
    if (listening) return;
    listening = true;
    setStatus('starting');
    addEventListener('deviceorientationabsolute', onOrientation);
    addEventListener('deviceorientation', onOrientation);
    noSignalTimer = setTimeout(() => setStatus('none'), 4000);
  }

  return {
    /**
     * iPhones only show the permission question in response to a tap, so call
     * this straight from a button press. Called without one, it reports
     * 'needs-tap' unless permission was already given.
     */
    async start() {
      if (listening || asking) return;
      if (!('DeviceOrientationEvent' in window)) return setStatus('none');
      if (typeof DeviceOrientationEvent.requestPermission !== 'function') return listen();
      asking = true;
      try {
        const answer = await DeviceOrientationEvent.requestPermission();
        if (answer === 'granted') listen();
        else setStatus('denied');
      } catch {
        setStatus('needs-tap');
      } finally {
        asking = false;
      }
    },
  };
}

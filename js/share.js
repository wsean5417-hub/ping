// Turns a spot into a link or a short code, and back again. No server needed.
//
// LINK  .../ping/#spot=1,<lat>,<lng>,<accuracy>,<time>,<message>
// Everything after # stays on the phones: browsers never send it to a website.
// Live shares use #live=... instead: see live.js. Copies of Ping that don't
// know a word say so, instead of guessing.
//
// CODE  six digits, such as 482 915. The world is divided into squares about
// 10 m wide, numbered in repeating blocks of 1000 x 1000 (about 10 km). The
// code is a square's place in its block, and the other phone picks the block
// nearest to itself. So the two phones must be within about 4 km.
import { LIVE_SERVICE } from './live.js';
import { validSpot } from './storage.js';

export const CODE_RANGE_M = 4000;
export const CODE_ACCURACY_M = 50; // worse than this and we don't offer a code
const BLOCK = 1000;
const ROW_DEG = 0.00009; // about 10 m
const ROWS = 180 / ROW_DEG;

const rowOf = (lat) => (lat + 90) / ROW_DEG;
/** Squares around the world at this row. Fewer near the poles; always whole blocks. */
function columnsIn(row) {
  const lat = (row + 0.5) * ROW_DEG - 90;
  return BLOCK * Math.max(1, Math.round((2 * ROWS * Math.cos((lat * Math.PI) / 180)) / BLOCK));
}
const nearest = (part, mine) => part + BLOCK * Math.round((mine - part) / BLOCK);
const threeDigits = (n) => String(n % BLOCK).padStart(3, '0');

export function makeCode({ lat, lng }) {
  const row = Math.min(ROWS - 1, Math.floor(rowOf(lat)));
  const column = Math.floor(((lng + 180) / 360) * columnsIn(row));
  return threeDigits(row) + threeDigits(column);
}

/** Digits only, so "482 915" and "482-915" both work. Null if not six digits. */
export function cleanCode(text) {
  const digits = text.replace(/\D/g, '');
  return digits.length === 6 ? digits : null;
}

/** The spot a code means to someone standing at `here`. */
export function readCode(code, here, now = Date.now()) {
  const row = Math.max(0, Math.min(ROWS - 1, nearest(Number(code.slice(0, 3)), rowOf(here.lat) - 0.5)));
  const columns = columnsIn(row);
  const column = nearest(Number(code.slice(3)), ((here.lng + 180) / 360) * columns - 0.5);
  const lng = ((((column + 0.5) / columns) % 1) + 1) % 1 * 360 - 180;
  return {
    lat: (row + 0.5) * ROW_DEG - 90, lng,
    accuracy: 20, savedAt: now, note: '', via: 'code',
  };
}

export function makeLink(spot, page) {
  const parts = [
    1, spot.lat.toFixed(5), spot.lng.toFixed(5), Math.ceil(spot.accuracy),
    Math.floor(spot.savedAt / 1000).toString(36),
    // Some apps end a link early at these characters, so spell them out.
    encodeURIComponent(spot.note).replace(/[!'()*.~_-]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`),
  ];
  return `${page}#spot=${parts.join(',')}`;
}

/**
 * Reads the part of the address from # on. Anyone can write a link, so nothing
 * in it is trusted. Returns null (not a shared link), { problem: 'broken' },
 * { problem: 'unknown' } (made by a newer Ping), { spot } or { live }.
 */
export function readLink(hash, now = Date.now(), liveWorks = Boolean(LIVE_SERVICE)) {
  const match = /^#([a-z]+)=(.*)$/s.exec(hash);
  if (!match) return null;
  const [, word, rest] = match;
  const [version, ...parts] = rest.split(',');
  if (!(word === 'spot' || (word === 'live' && liveWorks)) || (/^\d+$/.test(version) && version !== '1')) return { problem: 'unknown' };
  if (word === 'live') {
    const [room, key] = parts;
    const ok = version === '1' && [room, key].every((t) => /^[A-Za-z0-9_-]{22}$/.test(t ?? ''));
    return ok ? { live: { room, key } } : { problem: 'broken' };
  }
  const [lat, lng, accuracy, time, note = ''] = parts;
  const decimal = /^-?\d{1,3}(\.\d{1,8})?$/;
  if (version !== '1' || !decimal.test(lat) || !decimal.test(lng) ||
      !/^\d{1,6}$/.test(accuracy) || !/^[0-9a-z]{1,8}$/.test(time)) return { problem: 'broken' };
  try {
    const spot = validSpot({
      lat: Number(lat), lng: Number(lng), accuracy: Number(accuracy),
      // The sender's clock may be a little ahead of ours.
      savedAt: Math.min(now, parseInt(time, 36) * 1000),
      note: decodeURIComponent(note),
    });
    return spot ? { spot: { ...spot, via: 'link' } } : { problem: 'broken' };
  } catch {
    return { problem: 'broken' };
  }
}

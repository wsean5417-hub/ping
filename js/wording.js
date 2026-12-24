// How recent and how long, in words, for places friends send.
import { timeAgo } from './geo.js';

const LIVE_NOW_MS = 50000;

export const isLiveNow = (person) => Date.now() - person.savedAt < LIVE_NOW_MS;

export function friendAge(spot) {
  const ago = timeAgo(spot.savedAt);
  if (spot.via === 'meet') return spot.ended ? 'meeting point, live sharing has ended' : 'meeting point';
  if (spot.via !== 'live') return `${spot.via === 'code' ? 'code entered' : 'sent'} ${ago}`;
  if (spot.ended) return `sharing ended, last seen ${ago}`;
  return Date.now() - spot.savedAt < LIVE_NOW_MS ? 'live now' : `last seen ${ago}`;
}

export const timeLeft = (endsAt) => {
  const minutes = Math.max(1, Math.ceil((endsAt - Date.now()) / 60000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hour${hours === 1 ? '' : 's'}${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
};

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import * as geo from '../js/geo.js';
import { headingFromAngles } from '../js/compass.js';
import magnetic from '../vendor/magvar.js';

const close = (a, b, tol) => assert.ok(Math.abs(geo.wrap180(a - b)) <= tol, `${a} is not ${b} ±${tol}`);

test('distance and bearing', () => {
  const a = { lat: 51.5, lng: -0.12 };
  assert.ok(Math.abs(geo.distanceBetween(a, { lat: 51.501, lng: -0.12 }) - 111.2) < 0.2);
  close(geo.bearingBetween(a, { lat: 51.501, lng: -0.12 }), 0, 0.01);
  close(geo.bearingBetween(a, { lat: 51.5, lng: -0.11 }), 90, 0.01);
  close(geo.bearingBetween(a, { lat: 51.4, lng: -0.12 }), 180, 0.01);
  assert.ok(Math.abs(geo.distanceBetween({ lat: 0, lng: 179.9995 }, { lat: 0, lng: -179.9995 }) - 111.2) < 0.2);
});

test('nearly there uses both GPS errors and does not flicker', () => {
  const range = geo.errorRange({ accuracy: 6 }, { accuracy: 8 });
  assert.equal(range, 10);
  assert.equal(geo.proximity(11, range), 'far');
  assert.equal(geo.proximity(9, range), 'near');
  assert.equal(geo.proximity(12, range, true), 'near');
  assert.equal(geo.proximity(14, range, true), 'far');
  assert.equal(geo.proximity(60, 100), 'vague');
});

test('wording', () => {
  const m = 60000;
  assert.equal(geo.timeAgo(0, 30000), 'just now');
  assert.equal(geo.timeAgo(0, m), '1 minute ago');
  assert.equal(geo.timeAgo(0, 125 * m), '2 hours 5 min ago');
  assert.equal(geo.timeAgo(0, 49 * 60 * m), '2 days ago');
  assert.equal(geo.timeAgo(5000, 0), 'just now');
  assert.equal(geo.turnWords(90), 'Turn right');
  assert.equal(geo.turnWords(350), 'Straight ahead');
  assert.equal(geo.turnWords(200), "It's behind you");
  assert.equal(geo.directionWord(350), 'north');
  assert.equal(geo.formatMetres(1238), '1,240 m');
});

test('floors read naturally', () => {
  assert.equal(geo.floorLabel('3'), 'Floor 3');
  assert.equal(geo.floorLabel('b2'), 'Floor B2');
  assert.equal(geo.floorLabel('Rooftop'), 'Rooftop');
  assert.equal(geo.goToFloor('-1'), 'Go to floor -1');
  assert.equal(geo.goToFloor('Level 4 blue'), 'Go to level 4 blue');
  assert.equal(geo.goToFloor('Rooftop'), 'Go to Rooftop');
});

test('spots saved before notes existed still work', async () => {
  const { validSpot } = await import('../js/storage.js');
  const old = { lat: 1, lng: 2, accuracy: 3, savedAt: 4 };
  assert.deepEqual(validSpot(old), { ...old, floor: '', note: '' });
  assert.equal(validSpot({ ...old, note: { bad: 1 } }).note, '');
  assert.equal(validSpot({ ...old, note: 'x'.repeat(999) }).note.length, 200);
  assert.equal(validSpot({ ...old, lat: 'x' }), null);
});

test('Android heading: flat, tilted, rolled, upright and sideways', () => {
  close(headingFromAngles(0, 0, 0), 0, 0.01);
  close(headingFromAngles(270, 0, 0), 90, 0.01); // alpha counts anticlockwise
  close(headingFromAngles(270, 45, 0), 90, 0.01);
  close(headingFromAngles(270, 80, 0), 90, 0.01);
  close(headingFromAngles(270, 90, 0), 90, 0.01);
  close(headingFromAngles(270, 105, 0), 90, 0.01);
  close(headingFromAngles(270, 0, 25), 90, 0.01);
  close(headingFromAngles(0, 0, 0, 90), 90, 0.01);
});

test('magnetic correction', () => {
  // NOAA: about +19.7° in Auckland, about 1° in London, -13° in New York.
  close(magnetic.magvar(-36.85, 174.76, 0, 2025), 19.7, 1);
  close(magnetic.magvar(51.5, -0.12, 0, 2025), 1, 0.7);
  close(magnetic.magvar(40.71, -74, 0, 2025), -12.6, 1);
});

test('every app file is saved for offline use', () => {
  const sw = readFileSync('sw.js', 'utf8');
  const listed = [...sw.matchAll(/'\.\/([^']+\.\w+)'/g)].map((m) => m[1]);
  for (const f of listed) assert.ok(existsSync(f), `${f} is listed but missing`);
  for (const dir of ['js', 'icons', 'vendor']) {
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.txt')) assert.ok(listed.includes(`${dir}/${f}`), `${dir}/${f} not listed`);
    }
  }
});

test('every famous place has a picture', async () => {
  const { PLACES } = await import('../js/places.js');
  for (const p of PLACES) assert.ok(existsSync(`places/${p.picture}.webp`), p.name);
  assert.equal(readdirSync('places').length, PLACES.length);
});

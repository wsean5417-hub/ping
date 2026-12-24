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
  assert.equal(geo.formatDistance(1238), '1,240 m');
  assert.equal(geo.sayDistance(42.4), '42 metres');
  assert.equal(geo.roughDistance(4000), '4 km');
  geo.setUnits('feet');
  assert.deepEqual([5, 42.4, 200, 400, 1609, 30000].map(geo.formatDistance), ['15 ft', '140 ft', '660 ft', '0.25 miles', '1 mile', '19 miles']);
  assert.equal(geo.sayDistance(200), '660 feet');
  assert.equal(geo.roughDistance(4000), '2.5 miles');
  geo.setUnits('metres');
});

test('spots saved before notes existed still work', async () => {
  const { validSpot } = await import('../js/storage.js');
  const old = { lat: 1, lng: 2, accuracy: 3, savedAt: 4 };
  assert.deepEqual(validSpot(old), { ...old, note: '' });
  assert.deepEqual(validSpot({ ...old, floor: '3', note: 'Code 1' }), { ...old, note: 'Floor 3, Code 1' });
  assert.equal(validSpot({ ...old, floor: 'Rooftop', note: '' }).note, 'Rooftop');
  assert.equal(validSpot({ ...old, note: { bad: 1 } }).note, '');
  assert.equal(validSpot({ ...old, note: 'x'.repeat(999) }).note.length, 200);
  assert.equal(validSpot({ ...old, lat: 'x' }), null);
});

test('wrong-arrow check', async () => {
  const { createArrowCheck } = await import('../js/arrowcheck.js');
  // Walks north for a while, one GPS reading a second.
  const walk = (facing, { speed = 1.3, native = true, seconds = 20, check = createArrowCheck(), start = 0 } = {}) => {
    for (let i = 0; i <= seconds; i++) {
      check.add({
        lat: 51.5 + ((start + i) * speed) / 111195, lng: 0, accuracy: 6, at: (start + i) * 1000,
        course: native ? 0 : null, speed: native ? speed : null,
      }, typeof facing === 'function' ? facing(i) : facing);
    }
    return check;
  };
  const wrong = (check, s = 20) => check.isWrong(s * 1000);
  assert.equal(wrong(walk(10)), false);
  assert.equal(wrong(walk(350)), false);
  assert.equal(wrong(walk(120)), true);
  assert.equal(wrong(walk(120, { native: false })), true, 'works without course from the phone');
  assert.equal(wrong(walk(5, { native: false })), false);
  assert.equal(wrong(walk(120, { seconds: 5 }), 5), false, 'needs time to be sure');
  assert.equal(wrong(walk(120, { speed: 0.2 })), false, 'ignores standing still');
  assert.equal(wrong(walk(120, { speed: 14 })), false, 'ignores vehicles');
  assert.equal(wrong(walk(null)), false, 'no compass, no opinion');
  assert.equal(wrong(walk((i) => (i % 4 ? 5 : 170))), false, 'a glance around is fine');
  const check = walk(120);
  assert.equal(wrong(walk(0, { check, start: 21 }), 41), false, 'clears once it agrees');
  assert.equal(walk(120).isWrong(90000), false, 'old warnings fade');
});

test('codes work anywhere for a friend within range', async () => {
  const { makeCode, readCode, cleanCode } = await import('../js/share.js');
  for (const lat of [0, 0.00001, -33.8568, 51.5, 64.1, -54.8, 78.2]) {
    for (const lng of [-0.00001, 0, 151.2153, -122.4, 179.9999, -179.9999]) {
      for (const [n, e] of [[0, 0], [4000, 0], [-4000, 0], [0, 4000], [0, -4000], [2800, -2800], [-2800, 2800]]) {
        const spot = { lat, lng };
        const here = { lat: lat + n / 111195, lng: geo.wrap180(lng + e / (111195 * Math.cos(lat * Math.PI / 180))) };
        const code = makeCode(spot);
        assert.match(code, /^\d{6}$/);
        const found = readCode(code, here);
        assert.ok(geo.distanceBetween(found, spot) < 8, `${lat},${lng} from ${n},${e}: ${geo.distanceBetween(found, spot)} m out`);
      }
    }
  }
  assert.equal(cleanCode('482 915'), '482915');
  assert.equal(cleanCode('482-915 '), '482915');
  assert.equal(cleanCode('48291'), null);
  assert.equal(cleanCode('4829155'), null);
});

test('links carry a spot safely', async () => {
  const { makeLink, readLink } = await import('../js/share.js');
  const now = 1.8e12;
  const spot = { lat: -33.85678, lng: 151.21531, accuracy: 4.2, savedAt: now - 60000, note: "By Jo's tent (blue), 50% <b>é🎪</b>." };
  const url = makeLink(spot, 'https://example.org/ping/');
  assert.match(url, /^https:\/\/example\.org\/ping\/#spot=[\w.,%-]+$/);
  assert.deepEqual(readLink(new URL(url).hash, now).spot, { ...spot, accuracy: 5, via: 'link' });
  assert.equal(readLink('', now), null);
  assert.equal(readLink('#top', now), null);
  assert.equal(readLink('#party=1,abc', now).problem, 'unknown');
  assert.equal(readLink('#spot=2,abc', now).problem, 'unknown');
  for (const bad of ['1', '1,51.5', '1,99,0,5,abc', '1,51.5,200,5,abc', '1,x,0,5,abc', '1,51.5,0,-5,abc', '1,51.5,0,5,abc,%E0%A4%A', '']) {
    assert.equal(readLink(`#spot=${bad}`, now).problem, 'broken', bad);
  }
  assert.equal(readLink('#spot=1,51.5,0,5,zzzzzzz', now).spot.savedAt, now, 'never from the future');
  assert.equal(readLink(`#spot=1,51.5,0,5,abc,${'x'.repeat(5000)}`, now).spot.note.length, 200);
});

test('live links and scrambled positions', async () => {
  const { newShare, liveLink, shortMeetNote, scramble, unscramble } = await import('../js/live.js');
  const { readLink } = await import('../js/share.js');
  const share = await newShare(60, '🎪'.repeat(100));
  const { hash } = new URL(liveLink(share, 'https://example.org/ping/'));
  assert.deepEqual(readLink(hash, 0, true), { live: { room: share.room, key: share.key } });
  assert.ok(!hash.includes(share.token), 'the link cannot be used to pose as the owner');
  assert.equal(readLink('#live=1,abc', 0, true).problem, 'broken');
  assert.equal(readLink(hash, 0, false).problem, 'unknown');
  const here = { lat: 51.512345, lng: -0.123456, accuracy: 4.2 };
  const extras = { note: share.note, name: 'Ann "A"', age: 90, meet: { lat: -51.512341, lng: -170.123456, note: 'Gate "B"' }, meetSetAt: 7, meetBy: 'Bo' };
  const data = await scramble(share, 'me', here, extras);
  assert.ok(data.length < 600, 'short enough for the service');
  const spot = await unscramble(share, 'me', data, 100000);
  assert.deepEqual([spot.lat, spot.lng, spot.accuracy, spot.savedAt], [51.51235, -0.12346, 5, 10000]);
  assert.deepEqual([spot.name, spot.meet.lat, spot.meet.lng, spot.meet.note, spot.meetSetAt, spot.meetBy], ['Ann "A"', -51.51234, -170.12346, 'Gate "B"', 7, 'Bo']);
  const removed = await unscramble(share, 'me', await scramble(share, 'me', here, { meetSetAt: 8 }), 5);
  assert.deepEqual([removed.meet, removed.meetSetAt], [null, 8]);
  const plain = await unscramble(share, 'me', await scramble(share, 'me', here), 5);
  assert.deepEqual([plain.name, plain.meet, plain.meetSetAt, plain.note, plain.savedAt], ['', null, 0, '', 5]);
  // The longest anyone could type must still fit.
  const long = await newShare(60, '"語'.repeat(50), '"語'.repeat(10));
  const most = { note: long.note, name: long.name, age: 86400, meet: { lat: -51.51234, lng: -170.12346, note: shortMeetNote('"語'.repeat(30)) }, meetSetAt: Date.now(), meetBy: long.name };
  assert.ok((await scramble(long, 'me', { lat: -51.51234, lng: -170.12346, accuracy: 100000 }, most)).length <= 900); // MAX_DATA in server/src/index.js
  assert.equal(await unscramble(share, 'someone else', data, 5), null);
  const other = await newShare(60, '');
  assert.equal(await unscramble({ ...share, key: other.key }, 'me', data, 5), null);
  assert.equal(await unscramble(share, 'me', 'x'.repeat(80), 5), null);
});

test('the middle of a group', async () => {
  const { middleOf } = await import('../js/geo.js');
  assert.deepEqual(middleOf([{ lat: 10, lng: 20 }, { lat: 20, lng: 40 }]), { lat: 15, lng: 30 });
  assert.equal(Math.abs(middleOf([{ lat: 0, lng: 179 }, { lat: 0, lng: -179 }]).lng), 180);
});

test('spoken directions are calm, and repeat only when useful', async () => {
  const { createSpokenGuide, createFacingSignal } = await import('../js/guide.js');
  const said = [];
  let busy = false;
  const guide = createSpokenGuide((t) => !busy && said.push(t) > 0);
  const at = (now, words, metres) => guide.update({ words, metres, distance: `${metres} metres` }, now);
  at(0, 'Turn right', 200);
  at(1000, 'Straight ahead', 200); // too soon
  at(2000, 'Turn right', 199);
  at(5000, 'Straight ahead', 198); // not settled
  at(6300, 'Straight ahead', 197);
  at(20000, 'Straight ahead', 150); // progress, but too soon
  at(32000, 'Straight ahead', 140);
  at(60000, 'Straight ahead', 135); // hardly moved
  busy = true;
  at(70000, 'Turn left', 130);
  at(72000, 'Turn left', 130);
  busy = false;
  at(72500, 'Turn left', 130);
  at(163000, 'Turn left', 130); // never silent for more than 90 seconds
  guide.update({ words: 'Turn left', metres: 130, distance: '130 metres', extra: 'GPS is weak' }, 170000); // news, once
  guide.update({ words: 'Straight ahead', metres: 130, distance: '130 metres', extra: 'GPS is weak' }, 180000);
  guide.update({ words: 'Straight ahead', metres: 130, distance: '130 metres', extra: 'GPS is weak' }, 182000);
  guide.reset();
  at(182100, 'Straight ahead', 900); // a new target, in the same words
  // A warning isn't repeated each time it comes and goes, but does come back later.
  guide.reset();
  const before = said.length;
  const warn = (now, extra) => guide.update({ words: 'Turn left', metres: 130, distance: '130 metres', extra }, now);
  for (let t = 300000; t < 360000; t += 2000) warn(t, (t / 2000) % 2 ? 'GPS is weak' : 'Compass unsure');
  assert.equal(said.slice(before).filter((t) => t.includes('GPS is weak')).length, 1);
  assert.equal(said.slice(before).length, 2);
  warn(700000, 'GPS is weak');
  assert.match(said.pop(), /GPS is weak/);
  said.length = before;
  assert.deepEqual(said, ['Turn right. 200 metres.', 'Straight ahead. 197 metres.', '140 metres. Straight ahead.', 'Turn left. 130 metres.',
    '130 metres. Turn left.', 'Turn left. 130 metres. GPS is weak.', 'Straight ahead. 130 metres.', 'Straight ahead. 900 metres.']);

  let signals = 0;
  const facing = createFacingSignal(() => { signals++; });
  [[90, 0], [10, 100], [20, 200], [5, 300], [40, 400], [3, 500], [3, 1700], [null, 1800], [0, 4000]].forEach(([r, t]) => facing.update(r, t));
  assert.equal(signals, 3);
});

test('text keeps emoji but loses invisible tricks', async () => {
  const { cleanText } = await import('../js/storage.js');
  assert.equal(cleanText('  By the 👨‍👩‍👧 tent 🏴󠁧󠁢󠁥󠁮󠁧󠁿  ', 200), 'By the 👨‍👩‍👧 tent 🏴󠁧󠁢󠁥󠁮󠁧󠁿');
  assert.equal(cleanText('a\u202eb\u200bc\u0007d\ne', 200), 'abc d\ne');
  assert.equal(cleanText('\u200b\u200d\u2066 ', 200), '');
  assert.equal(cleanText('ab🎪', 3), 'ab');
  assert.equal(cleanText('خيمة زرقاء', 200), 'خيمة زرقاء');
});

test('keeps the right map squares around a spot', async () => {
  const { tilesAround } = await import('../js/tiles.js');
  assert.deepEqual(tilesAround({ lat: 51.5, lng: -0.12 }, 0), [[14, 8186, 5448]]);
  assert.ok(tilesAround({ lat: 51.5, lng: -0.12 }, 1000).length <= 9);
  const across = tilesAround({ lat: 0, lng: 180 }, 1000).map(([, x]) => x);
  assert.ok(across.includes(0) && across.includes(16383), 'works across the date line');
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
  for (const dir of ['js', 'js/screens', 'icons', 'vendor']) {
    for (const f of readdirSync(dir)) {
      if (f.includes('.') && !f.endsWith('.txt')) assert.ok(listed.includes(`${dir}/${f}`), `${dir}/${f} not listed`);
    }
  }
});

test('every famous place has a picture', async () => {
  const { PLACES } = await import('../js/places.js');
  for (const p of PLACES) assert.ok(existsSync(`places/${p.picture}.webp`), p.name);
  assert.equal(readdirSync('places').length, PLACES.length);
});

test('time left is in plain words', async () => {
  const { timeLeft } = await import('../js/wording.js');
  const inMinutes = (n) => timeLeft(Date.now() + n * 60000 - 500);
  assert.deepEqual([0, 1, 59, 60, 125].map(inMinutes), ['1 minute', '1 minute', '59 minutes', '1 hour', '2 hours 5 min']);
});

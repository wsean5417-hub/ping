// Runs the real service on this computer and connects pretend phones to it.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const ORIGIN = 'https://wsean5417-hub.github.io';
const PORT = 8790;
const here = (file) => new URL(file, import.meta.url).pathname;
const address = `http://127.0.0.1:${PORT}/`;
let service;

before(async () => {
  // The real settings, minus the speed limit: these tests connect a lot.
  const settings = JSON.parse(readFileSync(here('wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
  delete settings.ratelimits;
  settings.main = '../src/index.js';
  mkdirSync(here('.wrangler'), { recursive: true });
  writeFileSync(here('.wrangler/test.json'), JSON.stringify(settings));
  service = spawn(here('node_modules/.bin/wrangler'), ['dev', '--config', '.wrangler/test.json', '--port', String(PORT), '--ip', '127.0.0.1', '--inspector-port', '0'], {
    cwd: here('.'), stdio: 'ignore', detached: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' },
  });
  for (let i = 0; i < 120; i++) {
    if (await fetch(address).then((r) => r.ok, () => false)) return;
    await wait(250);
  }
  throw new Error('The service did not start');
});
after(() => { process.kill(-service.pid); });

const newToken = () => randomBytes(24).toString('base64url');
const roomOf = (token) => createHash('sha256').update(token).digest().subarray(0, 16).toString('base64url');
const scrambled = (n = 60) => randomBytes(n).toString('base64url');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** A pretend phone. next(kind) waits for the next message of that kind. */
async function phone(room, { origin = ORIGIN } = {}) {
  const socket = new WebSocket(`${address.replace('http', 'ws')}v1/room/${room}`, { headers: { origin } });
  const inbox = [];
  let wake = () => {};
  const closed = new Promise((r) => { socket.onclose = (e) => { r(e.code); wake(); }; });
  socket.onmessage = (e) => { inbox.push(e.data === 'pong' ? { t: 'pong' } : JSON.parse(e.data)); wake(); };
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('refused')); });
  return {
    inbox, closed,
    say: (m) => socket.send(typeof m === 'string' ? m : JSON.stringify(m)),
    close: () => socket.close(),
    async next(kind) {
      for (const end = Date.now() + 3000; Date.now() < end;) {
        const i = inbox.findIndex((m) => m.t === kind);
        if (i >= 0) return inbox.splice(i, 1)[0];
        await Promise.race([new Promise((r) => { wake = r; }), wait(200)]);
      }
      throw new Error(`no '${kind}' message`);
    },
  };
}
async function share(minutes = 15) {
  const token = newToken();
  const room = roomOf(token);
  const owner = await phone(room);
  owner.say({ t: 'join', token, minutes });
  return { token, room, owner, joined: await owner.next('joined') };
}
async function join(room, token) {
  const p = await phone(room);
  p.say({ t: 'join', token });
  return Object.assign(p, { joined: await p.next('joined') });
}

test('a friend sees the owner move, and can share back', async () => {
  const { room, owner, joined } = await share();
  assert.ok(Math.abs(joined.endsAt - joined.now - 15 * 60000) < 1000);
  const first = scrambled();
  owner.say({ t: 'pos', data: first });
  await wait(100);
  const friend = await join(room);
  assert.equal(friend.joined.you, null);
  assert.deepEqual(friend.joined.people.map((p) => [p.data, p.owner]), [[first, true]]);
  await wait(900);
  const second = scrambled();
  owner.say({ t: 'pos', data: second });
  assert.equal((await friend.next('pos')).data, second);

  const back = await join(room, newToken());
  back.say({ t: 'pos', data: scrambled() });
  const seen = await owner.next('pos');
  assert.equal(seen.owner, false);
  assert.equal(seen.id, back.joined.you);
  back.say({ t: 'stop' });
  await back.next('stopped');
  assert.equal((await owner.next('left')).id, back.joined.you);
  assert.equal((await join(room)).joined.people.length, 1, 'nothing kept of someone who stopped');
});

test('last seen position survives losing signal, and the owner can carry on', async () => {
  const { token, room, owner } = await share();
  const data = scrambled();
  owner.say({ t: 'pos', data });
  await wait(100);
  owner.close();
  await owner.closed;
  await wait(200);
  assert.equal((await join(room)).joined.people[0].data, data);
  const again = await join(room, token);
  await wait(900);
  const later = scrambled();
  again.say({ t: 'pos', data: later });
  await wait(100);
  const { people } = (await join(room)).joined;
  assert.deepEqual(people.map((p) => p.data), [later]);
});

test('stopping ends it for everyone, and nobody else can reopen it', async () => {
  const { room, owner } = await share();
  owner.say({ t: 'pos', data: scrambled() });
  const friend = await join(room);
  owner.say({ t: 'stop' });
  await friend.next('ended');
  assert.equal(await friend.closed, 4410);
  for (const message of [{ t: 'join' }, { t: 'join', token: newToken() }, { t: 'join', token: newToken(), minutes: 15 }]) {
    const late = await phone(room);
    late.say(message);
    assert.equal(await late.closed, 4404);
  }
});

test('a friend cannot stop it, or speak for the owner', async () => {
  const { room, owner } = await share();
  const friend = await join(room);
  friend.say({ t: 'pos', data: scrambled() });
  assert.equal(await friend.closed, 4400, 'watching only');
  const other = await join(room, newToken());
  other.say({ t: 'stop' });
  await owner.next('left');
  owner.say('ping');
  await owner.next('pong');
});

test('time runs out by itself', { timeout: 90000 }, async () => {
  const { room, owner } = await share(1);
  owner.say({ t: 'pos', data: scrambled() });
  const friend = await join(room);
  const ended = (async () => { for (;;) { const m = await friend.next('ended').catch(() => null); if (m) return Date.now(); } })();
  const start = Date.now();
  const slow = await phone(room); // connected, but doesn't say anything
  await wait(10500);
  await join(room);
  assert.equal(await slow.closed, 4408, 'too slow, but may try again');
  assert.ok((await ended) - start > 55000);
  const late = await phone(room);
  late.say({ t: 'join' });
  assert.equal(await late.closed, 4404);
});

test('rubbish, floods and strangers are turned away', async () => {
  await assert.rejects(phone(roomOf('x'), { origin: 'https://example.org' }), /refused/);
  assert.equal((await fetch(`${address}v1/room/short`)).status, 404);
  assert.equal((await fetch(`${address}v1/room/${roomOf('x')}`, { headers: { origin: ORIGIN } })).status, 426);
  for (const bad of ['{', 'null', '[]', '"x"', '{}', 'x'.repeat(1100), { t: 'pos', data: scrambled() }, { t: 'stop' }, { t: 'join', token: 'short' }, { t: 'join', token: 5 }]) {
    const p = await phone(roomOf(newToken()));
    p.say(bad);
    assert.equal(await p.closed, 4400, JSON.stringify(bad).slice(0, 40));
  }
  for (const minutes of [0, -1, 241, 1.5, '15']) {
    const token = newToken();
    const p = await phone(roomOf(token));
    p.say({ t: 'join', token, minutes });
    assert.equal(await p.closed, 4400, String(minutes));
  }
  const { room, owner } = await share();
  const friend = await join(room);
  for (let i = 0; i < 50; i++) owner.say({ t: 'pos', data: scrambled() });
  await wait(400);
  assert.equal(friend.inbox.filter((m) => m.t === 'pos').length, 1, 'extra positions are dropped');
  await wait(1000);
  const longest = scrambled(675); // 900 characters
  owner.say({ t: 'pos', data: longest });
  await wait(200);
  assert.equal((await join(room)).joined.people[0].data, longest);
  owner.say({ t: 'pos', data: '<b>not scrambled</b>' });
  assert.equal(await owner.closed, 4400);
});

test('a room has a size limit', async () => {
  const { room, token } = await share();
  const phones = [];
  for (let i = 0; i < 12; i++) phones.push(await join(room));
  const late = await phone(room);
  late.say({ t: 'join' });
  assert.equal(await late.closed, 4409);
  await join(room, token); // but the owner can always get back in
  phones[0].close();
  await phones[0].closed;
  await wait(100);
  await join(room);

  const crowd = await share();
  for (let i = 0; i < 5; i++) {
    const p = await join(crowd.room, newToken());
    p.say({ t: 'pos', data: scrambled() });
  }
  const extra = await phone(crowd.room);
  extra.say({ t: 'join', token: newToken() });
  assert.equal(await extra.closed, 4409, 'six people sharing at most');
});

test('a phone that reconnects replaces its old connection, and a stop leaves nothing', async () => {
  const { room, owner } = await share();
  const token = newToken();
  const old = await join(room, token);
  old.say({ t: 'pos', data: scrambled() });
  await owner.next('pos');
  const again = await join(room, token);
  assert.equal(again.joined.people.length, 1);
  assert.equal(await old.closed, 4412);
  again.say({ t: 'stop' });
  await again.next('stopped');
  await wait(300);
  assert.equal((await join(room)).joined.people.length, 0);
});

test('the owner gets back in however many others are sharing', async () => {
  const { token, room, owner } = await share();
  owner.close(); // before ever sending a position
  await owner.closed;
  for (let i = 0; i < 6; i++) (await join(room, newToken())).say({ t: 'pos', data: scrambled() });
  await wait(200);
  const again = await join(room, token);
  again.say({ t: 'stop' });
  assert.equal(await again.closed, 4410);
});

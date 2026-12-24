// Ping's live sharing service. It passes scrambled positions between phones.
//
// Each share is a "room" (a Cloudflare Durable Object). The room only sees
// scrambled text: the key is in the link, after the #, which never comes here.
// It keeps each person's latest position only, and deletes everything when the
// share is stopped or its time is up.
//
// Phones connect to  wss://<this service>/v1/room/<id>  and send:
//   { t: 'join', token?, minutes? }  token: share; no token: only watch.
//                                    minutes: start a new room (its owner).
//                                    A room's id is the hash of its owner's token,
//                                    so nobody else can start or reopen it.
//   { t: 'pos', data }               my latest position, scrambled
//   { t: 'stop' }                    stop sharing. The owner's stop ends the room.
// and are told:
//   { t: 'joined', you, endsAt, now, people: [{ id, owner, data, at }] }
//   { t: 'pos', id, owner, data, at }   { t: 'left', id }   { t: 'ended' }
//   { t: 'stopped' }   your own stop has been done
import { DurableObject } from 'cloudflare:workers';

const MAX_MINUTES = 240;
const MAX_PHONES = 12; // in one room, besides its owner
const MAX_SOCKETS = 40; // connected to one room, including any still joining
const MAX_SHARERS = 6;
const MAX_DATA = 900; // characters in a scrambled position
const MAX_MESSAGE = MAX_DATA + 100;
const MIN_GAP_MS = 900; // between positions from one phone
const JOIN_WITHIN_MS = 10000;
const SILENT_MS = 150000; // phones say 'ping' every 20 s, less often in the background

// Why a connection was closed. Phones show their own words for these.
const CLOSE = { bad: 4400, notFound: 4404, full: 4409, tooMany: 4429, ended: 4410, replaced: 4412, tryAgain: 4408 };

const ROOM = /^\/v1\/room\/([A-Za-z0-9_-]{22})$/;
const SECRET = /^[A-Za-z0-9_-]{22,64}$/;

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/') return new Response('Ping live sharing is running. Version 3.');
    const room = ROOM.exec(pathname)?.[1];
    if (!room) return new Response('Not found', { status: 404 });
    // Stops other websites using this service. Not a lock: the room id is.
    if (!env.ALLOWED_ORIGINS.split(' ').includes(request.headers.get('origin'))) {
      return new Response('Not allowed', { status: 403 });
    }
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected a WebSocket', { status: 426 });
    }
    if (env.CONNECT_LIMIT) {
      const key = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (!(await env.CONNECT_LIMIT.limit({ key })).success) return new Response('Slow down', { status: 429 });
    }
    return env.ROOM.get(env.ROOM.idFromName(room)).fetch(request);
  },
};

const say = (socket, message) => {
  try { socket.send(JSON.stringify(message)); } catch { /* it has just gone */ }
};
const close = (socket, code) => {
  try { socket.close(code); } catch { /* already closed */ }
};

/** People are known by a hash of their token, never the token itself. */
async function hashOf(token) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return btoa(String.fromCharCode(...new Uint8Array(hash).slice(0, 16)))
    .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

// The room may be put to sleep between messages to save running time. Each
// socket's attachment survives that; ordinary variables here would not.
// Attachment: { since, room } before joining, then { id, owner, data, at }.
export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request) {
    const now = Date.now();
    for (const socket of this.ctx.getWebSockets()) {
      const { since } = socket.deserializeAttachment() ?? {};
      if (since && now - since > JOIN_WITHIN_MS) close(socket, CLOSE.tryAgain);
    }
    const { 0: phone, 1: socket } = new WebSocketPair();
    this.ctx.acceptWebSocket(socket);
    socket.serializeAttachment({ since: now, room: ROOM.exec(new URL(request.url).pathname)[1] });
    if (this.ctx.getWebSockets().length > MAX_SOCKETS) close(socket, CLOSE.full);
    return new Response(null, { status: 101, webSocket: phone });
  }

  async webSocketMessage(socket, text) {
    let message;
    try {
      if (typeof text !== 'string' || text.length > MAX_MESSAGE) throw new Error('size');
      message = JSON.parse(text);
    } catch {
      return close(socket, CLOSE.bad);
    }
    const me = socket.deserializeAttachment();
    const joined = me && !me.since;
    if (message?.t === 'join' && !joined) return this.join(socket, message, me.room);
    if (message?.t === 'pos' && joined && me.id) return this.position(socket, me, message.data);
    if (message?.t === 'stop' && joined && me.id) return this.stop(socket, me);
    return close(socket, CLOSE.bad);
  }

  async join(socket, { token, minutes }, name) {
    if (token !== undefined && !(typeof token === 'string' && SECRET.test(token))) return close(socket, CLOSE.bad);
    const id = token ? await hashOf(token) : null;
    const now = Date.now();
    let room = await this.ctx.storage.get('room');
    if (room && room.endsAt <= now) {
      await this.end();
      room = null;
    }
    if (!room) {
      if (minutes === undefined || id !== name) return close(socket, CLOSE.notFound);
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) return close(socket, CLOSE.bad);
      room = { endsAt: now + minutes * 60000 };
      await this.ctx.storage.put('room', room);
      await this.ctx.storage.setAlarm(room.endsAt);
    }
    const people = await this.people();
    if (id && id !== name && !people.has(id)) {
      const sharing = new Set([...people.keys(), ...this.sockets().map(([, a]) => a.id).filter(Boolean)]);
      sharing.delete(id);
      if (sharing.size >= MAX_SHARERS) return close(socket, CLOSE.full);
    }
    const known = id !== null && (id === name || people.has(id));
    if (!known) {
      const others = this.sockets().filter(([, a]) => !a.owner && !(id && a.id === id));
      // Phones that lost signal leave dead connections. Clear those out first.
      const dead = others.filter(([other, a]) => !a.id && now - this.lastHeard(other, a) > SILENT_MS);
      if (others.length - dead.length >= MAX_PHONES) return close(socket, CLOSE.full);
      if (others.length >= MAX_PHONES) for (const [other] of dead) close(other, CLOSE.tryAgain);
    }
    // One connection each: a phone that lost signal leaves a dead one behind.
    for (const [older, a] of this.sockets()) {
      if (!id || a.id !== id) continue;
      older.serializeAttachment({ id: null, owner: false, data: null, at: 0 }); // so closing it stores nothing
      close(older, CLOSE.replaced);
    }
    // Reconnecting: carry on from this person's last position.
    const last = id ? people.get(id) : null;
    socket.serializeAttachment({ id, owner: id === name, data: last?.data ?? null, at: last?.at ?? 0, joined: now });
    say(socket, { t: 'joined', you: id, endsAt: room.endsAt, now, people: [...people.values()] });
  }

  position(socket, me, data) {
    if (typeof data !== 'string' || data.length > MAX_DATA || !/^[A-Za-z0-9_-]{16,}$/.test(data)) return close(socket, CLOSE.bad);
    const now = Date.now();
    if (now - me.at < MIN_GAP_MS) return; // too soon; another will follow
    socket.serializeAttachment({ ...me, data, at: now });
    this.tell({ t: 'pos', id: me.id, owner: me.owner, data, at: now }, me.id);
  }

  async stop(socket, me) {
    if (me.owner) return this.end();
    await this.ctx.storage.delete(`last:${me.id}`);
    for (const [other, a] of this.sockets()) {
      if (a.id === me.id) other.serializeAttachment({ id: null, owner: false, data: null, at: 0 }); // now only watching
    }
    say(socket, { t: 'stopped' });
    this.tell({ t: 'left', id: me.id });
  }

  /** Someone lost signal or closed Ping. Keep where they were last seen. */
  async webSocketClose(socket, code) {
    const me = socket.deserializeAttachment();
    close(socket, code === 1005 || code === 1006 ? 1000 : code);
    if (!me?.id || !me.data || !(await this.ctx.storage.get('room'))) return;
    const kept = await this.ctx.storage.get(`last:${me.id}`);
    if (!kept || kept.at < me.at) {
      await this.ctx.storage.put(`last:${me.id}`, { id: me.id, owner: me.owner, data: me.data, at: me.at });
    }
  }
  async webSocketError(socket) { await this.webSocketClose(socket, 1011); }

  async alarm() { await this.end(); }

  async end() {
    // Clear first, so the closing sockets can't store anything afterwards.
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.tell({ t: 'ended' });
    for (const socket of this.ctx.getWebSockets()) close(socket, CLOSE.ended);
  }

  lastHeard(socket, { joined = 0 }) {
    return Math.max(joined, this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? 0);
  }

  sockets() {
    return this.ctx.getWebSockets()
      .map((socket) => [socket, socket.deserializeAttachment()])
      .filter(([, a]) => a && !a.since);
  }

  /** Everyone's newest position, whether connected or not. */
  async people() {
    const people = new Map();
    for (const p of (await this.ctx.storage.list({ prefix: 'last:' })).values()) people.set(p.id, p);
    for (const [, { id, owner, data, at }] of this.sockets()) {
      if (id && data && !(people.get(id)?.at > at)) people.set(id, { id, owner, data, at });
    }
    return people;
  }

  tell(message, except) {
    for (const [socket, a] of this.sockets()) if (!except || a.id !== except) say(socket, message);
  }
}

import { frame } from './ws.js';
import { ballsSince, lastSeq } from './matches.js';
import { createBus } from './bus.js';
import { config } from './config.js';

const rooms = new Map(); // matchId -> Set<conn>

/** Send every stored ball each client has not seen yet, in seq order. */
function pump(matchId) {
  const room = rooms.get(matchId);
  if (!room?.size) return;
  let min = Infinity;
  for (const c of room) min = Math.min(min, c.lastSeq);
  const rows = ballsSince(matchId, min);
  if (!rows.length) return;
  const frames = rows.map((b) => [b.seq, frame(JSON.stringify(b))]);
  for (const c of room) {
    for (const [seq, f] of frames) {
      if (seq > c.lastSeq) { c.write(f); c.lastSeq = seq; }
    }
  }
}

function deliver({ matchId, event }) {
  if (!event) return pump(matchId);
  pump(matchId); // keep balls ahead of anything that refers to them
  const f = frame(JSON.stringify(event));
  for (const c of rooms.get(matchId) || []) c.write(f);
}

const bus = createBus(config.redisUrl, deliver);
export const publishBalls = (matchId) => bus.publish({ matchId });
export const publishEvent = (matchId, event) => bus.publish({ matchId, event });
export const busStatus = () => bus.status();

/** Replay then go live. Both happen in one synchronous tick, so no ball can slip between. */
export function join(conn, matchId, since) {
  const latest = lastSeq(matchId);
  // No `since` means live only. A `since` beyond our history (e.g. a reset DB) is clamped.
  conn.lastSeq = since === null ? latest : Math.min(since, latest);
  if (!rooms.has(matchId)) rooms.set(matchId, new Set());
  const room = rooms.get(matchId);
  room.add(conn);
  conn.closeHandlers.push(() => room.delete(conn));
  conn.send({ type: 'hello', matchId, lastSeq: latest });
  for (const b of ballsSince(matchId, conn.lastSeq)) { conn.send(b); conn.lastSeq = b.seq; }
  conn.live = true;
}

// Safety net if a Redis message is lost, and dead-connection cleanup.
setInterval(() => { for (const id of rooms.keys()) pump(id); }, 2000).unref();
setInterval(() => {
  for (const room of rooms.values()) for (const c of room) (c.alive ? c.ping() : c.destroy());
}, 25000).unref();

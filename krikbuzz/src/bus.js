// Fan-out between instances. Without REDIS_URL messages are delivered in-process.
// Speaks just enough of the Redis protocol for AUTH, PUBLISH and SUBSCRIBE.
import net from 'node:net';
import tls from 'node:tls';

const CHANNEL = 'krikbuzz';
const encode = (args) => `*${args.length}\r\n` + args.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join('');

function parse(buf, at = 0) {
  const end = buf.indexOf('\r\n', at);
  if (end < 0) return null;
  const type = String.fromCharCode(buf[at]);
  const line = buf.toString('utf8', at + 1, end);
  let next = end + 2;
  if (type === '+' || type === '-' || type === ':') return [line, next];
  if (type === '$') {
    const n = Number(line);
    if (n < 0) return [null, next];
    if (buf.length < next + n + 2) return null;
    return [buf.toString('utf8', next, next + n), next + n + 2];
  }
  const items = [];
  for (let i = 0; i < Number(line); i++) {
    const r = parse(buf, next);
    if (!r) return null;
    items.push(r[0]);
    next = r[1];
  }
  return [items, next];
}

function connection(url, onReady, onReply) {
  const state = { up: false, socket: null };
  const open = () => {
    const u = new URL(url);
    const opts = { host: u.hostname, port: Number(u.port || 6379), servername: u.hostname };
    const sock = u.protocol === 'rediss:' ? tls.connect(opts) : net.connect(opts);
    let buf = Buffer.alloc(0);
    sock.on(u.protocol === 'rediss:' ? 'secureConnect' : 'connect', () => {
      state.up = true;
      if (u.password) sock.write(encode(['AUTH', ...(u.username ? [decodeURIComponent(u.username)] : []), decodeURIComponent(u.password)]));
      onReady(sock);
    });
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      let r;
      while (buf.length && (r = parse(buf))) { buf = buf.subarray(r[1]); onReply(r[0]); }
    });
    sock.on('error', (e) => console.warn('redis:', e.message));
    sock.on('close', () => { state.up = false; setTimeout(open, 1000).unref(); });
    state.socket = sock;
  };
  open();
  return state;
}

export function createBus(url, deliver) {
  if (!url) return { publish: deliver, status: () => 'local' };
  const sub = connection(url, (s) => s.write(encode(['SUBSCRIBE', CHANNEL])), (reply) => {
    if (Array.isArray(reply) && reply[0] === 'message') deliver(JSON.parse(reply[2]));
  });
  const pub = connection(url, () => {}, () => {});
  return {
    publish(msg) {
      if (pub.up && sub.up) pub.socket.write(encode(['PUBLISH', CHANNEL, JSON.stringify(msg)]));
      else deliver(msg); // Redis down: still serve this instance's fans
    },
    status: () => (pub.up && sub.up ? 'redis' : 'redis-down'),
  };
}

// Minimal RFC 6455 server: text frames out, ping/pong/close in.
import { createHash } from 'node:crypto';

export function frame(text, opcode = 0x1) {
  const data = Buffer.from(text);
  const n = data.length;
  let head;
  if (n < 126) head = Buffer.from([0x80 | opcode, n]);
  else if (n < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(n, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([head, data]);
}

export function accept(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (!key || String(req.headers.upgrade).toLowerCase() !== 'websocket') { socket.destroy(); return null; }
  const hash = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${hash}\r\n\r\n`);
  socket.setNoDelay(true);

  const conn = {
    alive: true,
    closeHandlers: [],
    write(buf) {
      if (socket.destroyed) return;
      // A client that cannot keep up is dropped; it reconnects and replays from its last seq.
      if (socket.writableLength > 2_000_000 && conn.live) return socket.destroy();
      socket.write(buf);
    },
    send(obj) { conn.write(frame(JSON.stringify(obj))); },
    ping() { conn.alive = false; conn.write(frame('', 0x9)); },
    destroy() { socket.destroy(); },
  };

  let buf = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (!(buf[1] & 0x80) || len === 127) return socket.destroy(); // clients must mask; no huge frames
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      if (len > 4096) return socket.destroy();
      if (buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4);
      const payload = Buffer.from(buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      buf = buf.subarray(off + 4 + len);
      conn.alive = true;
      if (opcode === 0x8) { socket.end(frame('', 0x8)); return; }
      if (opcode === 0x9) conn.write(frame(payload, 0xa));
    }
  });
  socket.on('error', () => socket.destroy());
  socket.on('close', () => conn.closeHandlers.forEach((f) => f()));
  return conn;
}

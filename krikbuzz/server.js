import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join as joinPath, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './src/config.js';
import { HttpError } from './src/errors.js';
import { signup, login, requireUser, seedAdmin } from './src/auth.js';
import { seedMatches, getMatch, listMatches, snapshot, ballsSince, predict, myPredictions, leaderboard } from './src/matches.js';
import { join, busStatus } from './src/hub.js';
import { accept } from './src/ws.js';
import { chatHistory, postChat } from './src/chat.js';
import { ask } from './src/ask.js';
import { bowl, startSimulator } from './src/sim.js';
import { llmEnabled } from './src/llm.js';

seedMatches();
seedAdmin();

const publicDir = fileURLToPath(new URL('./public', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    if ((size += c.length) > 10_000) throw new HttpError(413, 'Request too large');
    chunks.push(c);
  }
  if (!size) return {};
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (body && typeof body === 'object') return body;
  } catch { /* handled below */ }
  throw new HttpError(400, 'Body must be a JSON object');
}

const seqParam = (value) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new HttpError(400, 'since must be a non-negative integer');
  return n;
};

const routes = [
  ['GET', /^\/api\/health$/, () => ({ status: 'ok', bus: busStatus(), llm: llmEnabled })],
  ['POST', /^\/api\/auth\/signup$/, async ({ req, res }) => { res.statusCode = 201; return signup(await readBody(req)); }],
  ['POST', /^\/api\/auth\/login$/, async ({ req }) => login(await readBody(req))],
  ['GET', /^\/api\/matches$/, () => ({ matches: listMatches() })],
  ['GET', /^\/api\/matches\/([\w-]+)$/, ({ id }) => snapshot(id)],
  ['GET', /^\/api\/matches\/([\w-]+)\/balls$/, ({ id, url }) => { getMatch(id); return { balls: ballsSince(id, seqParam(url.searchParams.get('since') ?? 0)) }; }],
  ['GET', /^\/api\/matches\/([\w-]+)\/leaderboard$/, ({ id }) => ({ leaderboard: leaderboard(id) })],
  ['GET', /^\/api\/matches\/([\w-]+)\/predictions$/, ({ id, req }) => ({ predictions: myPredictions(requireUser(req), id) })],
  ['POST', /^\/api\/matches\/([\w-]+)\/predictions$/, async ({ id, req, res }) => {
    const user = requireUser(req, 'fan');
    const body = await readBody(req);
    const out = predict(user, id, body);
    res.statusCode = 201;
    return out;
  }],
  ['GET', /^\/api\/matches\/([\w-]+)\/chat$/, ({ id }) => ({ messages: chatHistory(id) })],
  ['POST', /^\/api\/matches\/([\w-]+)\/chat$/, async ({ id, req, res }) => {
    const user = requireUser(req);
    const out = await postChat(user, id, (await readBody(req)).text);
    res.statusCode = 201;
    return out;
  }],
  ['POST', /^\/api\/matches\/([\w-]+)\/ask$/, async ({ id, req }) => { requireUser(req); return ask(id, (await readBody(req)).question); }],
  ['POST', /^\/api\/matches\/([\w-]+)\/simulate$/, async ({ id, req }) => {
    requireUser(req, 'admin');
    getMatch(id);
    const count = Number((await readBody(req)).balls ?? 1);
    if (!Number.isInteger(count) || count < 1 || count > 300) throw new HttpError(400, 'balls must be 1 to 300');
    const balls = [];
    for (let i = 0; i < count; i++) balls.push(bowl(id));
    return { balls };
  }],
];

async function serveStatic(pathname, res) {
  const file = normalize(joinPath(publicDir, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(publicDir + sep)) throw new HttpError(404, 'Not found');
  const data = await readFile(file).catch(() => { throw new HttpError(404, 'Not found'); });
  res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
  res.end(data);
}

const server = http.createServer(async (req, res) => {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'");
  try {
    const url = new URL(req.url, 'http://x');
    if (!url.pathname.startsWith('/api/')) return await serveStatic(url.pathname, res);
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', 'authorization, content-type');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    for (const [method, pattern, handler] of routes) {
      const match = pattern.exec(url.pathname);
      if (!match || method !== req.method) continue;
      const out = await handler({ req, res, url, id: match[1] });
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify(out));
    }
    throw new HttpError(404, 'Not found');
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    if (e.extra?.retryAfter) res.setHeader('retry-after', e.extra.retryAfter);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: status === 500 ? 'Something went wrong' : e.message, ...e.extra }));
  }
});

server.on('upgrade', (req, socket) => {
  socket.on('error', () => {});
  try {
    const url = new URL(req.url, 'http://x');
    const matchId = url.searchParams.get('matchId');
    if (url.pathname !== '/ws' || !matchId) throw new HttpError(404, 'Not found');
    getMatch(matchId);
    const since = url.searchParams.has('since') ? seqParam(url.searchParams.get('since')) : null;
    const conn = accept(req, socket);
    if (conn) join(conn, matchId, since);
  } catch (e) {
    socket.end(`HTTP/1.1 ${e.status || 500} Error\r\nConnection: close\r\n\r\n`);
  }
});

server.listen(config.port, () => {
  console.log(`Krikbuzz Live on http://localhost:${config.port}  (llm: ${llmEnabled ? 'on' : 'off'}, bus: ${config.redisUrl ? 'redis' : 'local'})`);
  startSimulator();
});

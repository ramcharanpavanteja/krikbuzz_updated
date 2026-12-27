import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const tempDb = () => join(mkdtempSync(join(tmpdir(), 'krik-')), 'test.db');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CLEAN = { GEMINI_API_KEY: '', GROQ_API_KEY: '', OPENROUTER_API_KEY: '', LLM_API_KEY: '', LLM_BASE_URL: '', LLM_MODEL: '', REDIS_URL: '' };

export async function startServer(port, env = {}) {
  const proc = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, ...CLEAN, PORT: String(port), DB_PATH: tempDb(), ADMIN_PASSWORD: 'admin-pass-123', AUTO_SIM: 'off', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) return { base, port, stop: () => proc.kill(), log: () => log }; } catch { /* not up yet */ }
    await sleep(50);
  }
  proc.kill();
  throw new Error(`server did not start:\n${log}`);
}

export async function call(base, path, { body, token, method } = {}) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

let n = 0;
export const newFan = async (base) => (await call(base, '/api/auth/signup', { body: { email: `fan${++n}-${Date.now()}@x.io`, password: 'secret12', name: `Fan ${n}` } })).body.token;
export const adminToken = async (base) => (await call(base, '/api/auth/login', { body: { email: 'admin@krikbuzz.local', password: 'admin-pass-123' } })).body.token;

export function listen(server, matchId, since) {
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?matchId=${matchId}${since === undefined ? '' : `&since=${since}`}`);
  const messages = [];
  ws.onmessage = (e) => messages.push(JSON.parse(e.data));
  return {
    ws, messages,
    balls: () => messages.filter((m) => m.type === 'ball'),
    ready: new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; }),
  };
}

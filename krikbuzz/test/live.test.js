// The always-live demo, a lying LLM, and two instances behind Redis.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { startServer, call, newFan, listen, sleep, tempDb } from './helpers.js';

test('demo bowls on its own at least every 3 seconds', async () => {
  const s = await startServer(3202, { AUTO_SIM: 'on' });
  const c = listen(s, 'demo', 0);
  await c.ready;
  await sleep(8500);
  const balls = c.balls();
  assert.ok(balls.length >= 3);
  for (let i = 1; i < balls.length; i++) assert.ok(balls[i].at - balls[i - 1].at <= 3000);
  c.ws.close(); s.stop();
});

test('a slow, hallucinating LLM never delays the feed or invents numbers', async () => {
  const llm = http.createServer((req, res) => {
    setTimeout(() => res.end(JSON.stringify({ choices: [{ message: { content: 'He now has 987 runs!' } }] })), 1500);
  }).listen(3299);
  const s = await startServer(3203, { LLM_BASE_URL: 'http://127.0.0.1:3299', LLM_MODEL: 'fake', AUTO_SIM: 'on' });
  const c = listen(s, 'demo', 0);
  await c.ready;
  await sleep(6000);
  assert.ok(c.balls().length >= 2);
  const { balls } = (await call(s.base, '/api/matches/demo/balls?since=0')).body;
  assert.ok(balls.every((b) => b.commentary && !b.commentary.includes('987')));
  const ans = await call(s.base, '/api/matches/demo/ask', { token: await newFan(s.base), body: { question: 'how tall is the bowler' } });
  assert.equal(ans.body.answerable, false);
  c.ws.close(); s.stop(); llm.close();
});

const hasRedis = spawnSync('redis-server', ['--version']).status === 0;

test('two instances share one match over Redis', { skip: !hasRedis }, async () => {
  const redis = spawn('redis-server', ['--port', '6399', '--save', '', '--appendonly', 'no'], { stdio: 'ignore' });
  await sleep(600);
  const env = { REDIS_URL: 'redis://127.0.0.1:6399', DB_PATH: tempDb(), AUTO_SIM: 'on' };
  const a = await startServer(3204, env);
  const b = await startServer(3205, env);
  try {
    assert.equal((await call(a.base, '/api/health')).body.bus, 'redis');
    const onA = listen(a, 'demo', 0);
    const onB = listen(b, 'demo', 0);
    await Promise.all([onA.ready, onB.ready]);
    await sleep(8000);
    await call(a.base, '/api/matches/demo/chat', { token: await newFan(a.base), body: { text: 'hi from A' } });
    await sleep(300);
    const balls = onB.balls();
    balls.forEach((x, i) => assert.equal(x.seq, i + 1, 'no gaps or duplicates'));
    assert.ok(balls.length >= 3 && balls.length <= 5, `two instances must not double the pace, got ${balls.length}`);
    assert.ok(onB.messages.some((m) => m.type === 'chat' && m.text === 'hi from A'));
    assert.ok(Math.abs(onA.balls().length - balls.length) <= 1);
    onA.ws.close(); onB.ws.close();
  } finally {
    a.stop(); b.stop(); redis.kill();
  }
});

import { q } from './db.js';
import { config } from './config.js';
import { step } from './matches.js';
import { templateLine, enhance } from './commentary.js';
import { publishBalls, publishEvent } from './hub.js';
import { summariseInnings } from './summary.js';

export function bowl(matchId, minGapMs = 0) {
  const out = step(matchId, minGapMs, templateLine);
  if (!out) return null;
  const { ball, scored } = out;
  publishBalls(matchId);
  if (scored) publishEvent(matchId, { type: 'leaderboard' });
  if (ball.inningsOver) summariseInnings(matchId, ball.game, ball.innings).catch((e) => console.warn('summary:', e.message));
  enhance(ball);
  return ball;
}

export function startSimulator() {
  if (!config.autoSim) return;
  const tick = () => {
    for (const { id } of q('SELECT id FROM matches WHERE auto = 1').all()) {
      try { bowl(id, config.ballMs); } catch (e) { console.warn('simulator:', e.message); }
    }
  };
  tick();
  setInterval(tick, 200);
}

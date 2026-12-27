import { q, tx } from './db.js';
import { config } from './config.js';
import { HttpError } from './errors.js';
import { newInnings, nextBall, openOver, scoreOf, scorecard, pointsFor, BUCKETS, OVERS } from './engine.js';

export function seedMatches() {
  const add = q('INSERT OR IGNORE INTO matches (id, title, team_a, team_b, auto) VALUES (?,?,?,?,?)');
  add.run('demo', 'KPL Demo: Mavericks v Chargers (always live)', 'Mumbai Mavericks', 'Chennai Chargers', 1);
  add.run('practice', 'Practice match (admin driven)', 'Chennai Chargers', 'Mumbai Mavericks', 0);
}

export function getMatch(id) {
  const m = q('SELECT * FROM matches WHERE id = ?').get(id);
  if (!m) throw new HttpError(404, 'Match not found');
  return { ...m, state: m.state ? JSON.parse(m.state) : null };
}

export const toBall = (row) => ({
  type: 'ball', seq: row.seq, matchId: row.match_id, ...JSON.parse(row.data), commentary: row.commentary,
});

export const ballsSince = (matchId, since, limit = -1) =>
  q('SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq LIMIT ?').all(matchId, since, limit).map(toBall);

export const lastSeq = (matchId) => q('SELECT COALESCE(MAX(seq),0) s FROM balls WHERE match_id = ?').get(matchId).s;

export const inningsBalls = (matchId, game, innings) =>
  q('SELECT * FROM balls WHERE match_id = ? AND game = ? AND innings = ? ORDER BY seq').all(matchId, game, innings).map(toBall);

export function listMatches() {
  return q('SELECT id FROM matches ORDER BY auto DESC, id').all().map(({ id }) => {
    const m = getMatch(id);
    const status = m.auto && config.autoSim ? 'live' : !m.state ? 'upcoming' : m.state.result ? 'completed' : 'live';
    return { id: m.id, title: m.title, teams: [m.team_a, m.team_b], status, score: m.state ? scoreOf(m.state) : null };
  });
}

export function snapshot(id) {
  const m = getMatch(id);
  const s = m.state;
  const card = s ? scorecard(inningsBalls(id, s.game, s.innings)) : null;
  const seq = lastSeq(id);
  const summary = q('SELECT * FROM summaries WHERE match_id = ? ORDER BY game DESC, innings DESC LIMIT 1').get(id);
  return {
    match: { id: m.id, title: m.title, teams: [m.team_a, m.team_b], overs: OVERS },
    score: s ? scoreOf(s) : null,
    scorecard: card,
    open: openOver(s),
    lastSeq: seq,
    balls: ballsSince(id, Math.max(0, seq - 30)),
    summary: summary ? { ...summary, highlights: JSON.parse(summary.highlights) } : null,
  };
}

/**
 * Bowl one delivery. Everything (ball, match state, prediction scoring) commits in one
 * transaction. With minGapMs set, the call is a no-op if a ball was bowled too recently,
 * so several instances can tick the same match without doubling its pace.
 */
export function step(matchId, minGapMs, lineFor) {
  return tx(() => {
    const m = getMatch(matchId);
    let s = m.state;
    const now = Date.now();
    if (s && now - s.lastAt < minGapMs) return null;
    if (!s) s = newInnings(m, 1, 1);
    else if (s.inningsOver) s = s.innings === 1 ? newInnings(m, s.game, 2, s.runs + 1) : newInnings(m, s.game + 1, 1);

    const { ball, state } = nextBall(s);
    state.lastAt = now;
    ball.open = openOver(state);
    ball.at = now;
    const seq = lastSeq(matchId) + 1;
    const commentary = lineFor(ball);
    q('INSERT INTO balls (match_id, seq, game, innings, over, data, commentary) VALUES (?,?,?,?,?,?,?)')
      .run(matchId, seq, ball.game, ball.innings, ball.over, JSON.stringify(ball), commentary);
    q('UPDATE matches SET state = ? WHERE id = ?').run(JSON.stringify(state), matchId);

    let scored = false;
    if (ball.overComplete || ball.inningsOver) {
      const runs = inningsBalls(matchId, ball.game, ball.innings).filter((b) => b.over === ball.over).reduce((n, b) => n + b.runs.total, 0);
      const pending = q("SELECT id, bucket FROM predictions WHERE match_id=? AND game=? AND innings=? AND over=? AND status='pending'")
        .all(matchId, ball.game, ball.innings, ball.over);
      for (const p of pending) {
        q("UPDATE predictions SET status='scored', points=?, over_runs=? WHERE id=?").run(pointsFor(p.bucket, runs), runs, p.id);
      }
      scored = pending.length > 0;
    }
    if (ball.inningsOver) {
      // Overs that will now never be bowled score nothing.
      q("UPDATE predictions SET status='void' WHERE match_id=? AND game=? AND innings=? AND status='pending'").run(matchId, ball.game, ball.innings);
    }
    return { ball: { type: 'ball', seq, matchId, ...ball, commentary }, scored };
  });
}

export function predict(user, matchId, body = {}) {
  const innings = Number(body.innings);
  const over = Number(body.over);
  const { bucket } = body;
  if (![1, 2].includes(innings) || !Number.isInteger(over) || over < 1 || over > OVERS) throw new HttpError(400, `innings must be 1 or 2 and over 1 to ${OVERS}`);
  if (!BUCKETS.includes(bucket)) throw new HttpError(400, `bucket must be one of ${BUCKETS.join(', ')}`);
  return tx(() => {
    const open = openOver(getMatch(matchId).state);
    const key = (game) => q('SELECT * FROM predictions WHERE user_id=? AND match_id=? AND game=? AND innings=? AND over=?').get(user.id, matchId, game, innings, over);
    if (innings !== open.innings || over !== open.over) {
      throw new HttpError(409, `Predictions are locked for that over. Open now: innings ${open.innings}, over ${open.over}`, { open });
    }
    if (key(open.game)) throw new HttpError(409, 'You already predicted this over', { open });
    q('INSERT INTO predictions (user_id, match_id, game, innings, over, bucket) VALUES (?,?,?,?,?,?)').run(user.id, matchId, open.game, innings, over, bucket);
    return { prediction: key(open.game) };
  });
}

export const myPredictions = (user, matchId) =>
  q('SELECT game, innings, over, bucket, status, points, over_runs AS overRuns FROM predictions WHERE user_id=? AND match_id=? ORDER BY id DESC LIMIT 20').all(user.id, matchId);

export function leaderboard(matchId) {
  getMatch(matchId);
  return q(`SELECT u.id AS userId, u.name, SUM(p.points) AS points, COUNT(*) AS predictions, SUM(p.points = 10) AS exact
            FROM predictions p JOIN users u ON u.id = p.user_id WHERE p.match_id = ?
            GROUP BY u.id ORDER BY points DESC, exact DESC, predictions ASC, u.id LIMIT 100`)
    .all(matchId).map((r, i) => ({ rank: i + 1, ...r }));
}

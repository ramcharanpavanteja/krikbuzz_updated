import { q, tx } from './db.js';
import { getMatch } from './matches.js';
import { isAbusive } from './moderation.js';
import { publishEvent } from './hub.js';
import { HttpError } from './errors.js';

export const chatHistory = (matchId) => {
  getMatch(matchId);
  return q('SELECT id, user_id AS userId, name, text, at FROM chat WHERE match_id = ? ORDER BY id DESC LIMIT 50').all(matchId).reverse();
};

export async function postChat(user, matchId, text) {
  getMatch(matchId);
  text = typeof text === 'string' ? text.trim() : '';
  if (!text || text.length > 280) throw new HttpError(400, 'Message must be 1 to 280 characters');
  // Counted in the database so the limit holds across instances. Blocked messages count too.
  tx(() => {
    const now = Date.now();
    q('DELETE FROM chat_attempts WHERE at <= ?').run(now - 10_000);
    const r = q('SELECT COUNT(*) n, MIN(at) first FROM chat_attempts WHERE user_id = ? AND match_id = ?').get(user.id, matchId);
    if (r.n >= 5) {
      const retryAfter = Math.ceil((r.first + 10_000 - now) / 1000);
      throw new HttpError(429, `Slow down: 5 messages per 10 seconds. Try again in ${retryAfter}s`, { retryAfter });
    }
    q('INSERT INTO chat_attempts VALUES (?,?,?)').run(user.id, matchId, now);
  });
  if (await isAbusive(text)) throw new HttpError(422, 'Message blocked: keep it respectful');
  const at = Date.now();
  const { lastInsertRowid } = q('INSERT INTO chat (match_id, user_id, name, text, at) VALUES (?,?,?,?,?)').run(matchId, user.id, user.name, text, at);
  const message = { id: Number(lastInsertRowid), userId: user.id, name: user.name, text, at };
  publishEvent(matchId, { type: 'chat', ...message });
  return { message };
}

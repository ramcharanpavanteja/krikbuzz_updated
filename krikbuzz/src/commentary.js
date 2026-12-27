import { q } from './db.js';
import { complete, llmEnabled, numbersGrounded } from './llm.js';
import { publishEvent } from './hub.js';

const choose = (list, n) => list[n % list.length];

/** Deterministic line built from one ball. Every ball gets this immediately. */
export function templateLine(b) {
  const { striker: s, bowler: w, runs } = b;
  if (b.wicket) {
    const how = { bowled: 'bowled', caught: 'caught', lbw: 'leg before', 'run out': 'run out' }[b.wicket.type];
    return `OUT! ${b.wicket.playerOut} is ${how}${b.wicket.type === 'run out' ? '' : ` off ${w}`}.`;
  }
  if (b.extraType === 'wide') return `Wide from ${w}, that strays past ${s}.`;
  if (b.extraType === 'noball') return `No-ball by ${w}${runs.bat ? `, and ${s} takes ${runs.bat} off it too` : ''}.`;
  if (b.extraType === 'legbye') return `Off the pads of ${s}, they pick up a leg bye.`;
  if (runs.bat === 6) return choose([`SIX! ${s} launches ${w} into the stands.`, `${s} goes big against ${w} — that's six!`], b.at);
  if (runs.bat === 4) return choose([`FOUR! ${s} finds the gap off ${w}.`, `Cracked away by ${s}, four runs.`], b.at);
  if (runs.bat === 0) return choose([`Dot ball. ${w} keeps ${s} quiet.`, `No run, good length from ${w}.`], b.at);
  return `${s} works ${w} away for ${runs.bat === 1 ? 'a single' : `${runs.bat} runs`}.`;
}

const facts = (b) => ({
  batter: b.striker, bowler: b.bowler, runsOffBat: b.runs.bat, extras: b.runs.extras,
  extraType: b.extraType, wicket: b.wicket, over: b.over, ball: b.ball,
});

export function validLine(line, b) {
  if (!line || line.length > 160 || line.includes('\n')) return false;
  if (!numbersGrounded(line, JSON.stringify(facts(b)))) return false;
  if (/\bsix\b/i.test(line) && b.runs.bat !== 6) return false;
  if (/\bfour\b/i.test(line) && b.runs.bat !== 4) return false;
  if (!b.wicket && /\b(out!|wicket|bowled him|caught)/i.test(line)) return false;
  return true;
}

const queue = [];
let active = 0;

/** Fire-and-forget upgrade of the template line by the LLM. Never delays the ball. */
export function enhance(ball) {
  if (!llmEnabled) return;
  queue.push(ball);
  if (queue.length > 10) queue.shift(); // stale balls keep their template line
  drain();
}

async function drain() {
  if (active >= 2 || !queue.length) return;
  active++;
  const b = queue.shift();
  try {
    const line = await complete(
      'You are a cricket commentator. Write ONE short, lively line (under 20 words) about this delivery. Use only the facts given. Do not mention scores, totals or any number not in the data. Reply with the line only.',
      JSON.stringify(facts(b)),
    );
    if (validLine(line, b)) {
      q('UPDATE balls SET commentary = ? WHERE match_id = ? AND seq = ?').run(line, b.matchId, b.seq);
      publishEvent(b.matchId, { type: 'commentary', seq: b.seq, commentary: line });
    }
  } catch (e) {
    console.warn('commentary:', e.message);
  } finally {
    active--;
    drain();
  }
}

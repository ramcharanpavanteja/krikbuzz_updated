import { q } from './db.js';
import { scorecard, oversText } from './engine.js';
import { inningsBalls } from './matches.js';
import { complete, parseJson, numbersGrounded } from './llm.js';
import { publishEvent } from './hub.js';

export function templateSummary(balls) {
  const card = scorecard(balls);
  const end = balls.at(-1).score;
  const top = [...card.batting].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
  const best = [...card.bowling].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
  const overs = new Map();
  for (const b of balls) overs.set(b.over, (overs.get(b.over) || 0) + b.runs.total);
  const [bigOver, bigRuns] = [...overs].sort((a, b) => b[1] - a[1])[0];
  return {
    headline: `${end.battingTeam} finish on ${end.runs}/${end.wickets} in ${oversText(end.legalBalls)} overs${end.result ? `. ${end.result}` : ''}`,
    highlights: [
      `${top.name} top-scored with ${top.runs} off ${top.balls} balls.`,
      `${best.name} led the bowling with ${best.wickets}/${best.runs} in ${best.overs} overs.`,
      `Over ${bigOver} was the biggest, bringing ${bigRuns} runs.`,
    ],
  };
}

export async function summariseInnings(matchId, game, innings) {
  const save = (s) => {
    q('INSERT OR REPLACE INTO summaries VALUES (?,?,?,?,?)').run(matchId, game, innings, s.headline, JSON.stringify(s.highlights));
    publishEvent(matchId, { type: 'summary', game, innings, ...s });
  };
  const base = templateSummary(inningsBalls(matchId, game, innings));
  save(base);
  const facts = JSON.stringify(base);
  const out = parseJson(await complete(
    'Rewrite this cricket innings summary in a lively style. Keep every fact and number unchanged and add none. Reply only with JSON {"headline": string, "highlights": [3 strings]}.',
    facts, { timeoutMs: 8000 },
  ));
  const ok = typeof out?.headline === 'string' && out.highlights?.length === 3
    && out.highlights.every((h) => typeof h === 'string')
    && numbersGrounded([out.headline, ...out.highlights].join(' '), facts);
  if (ok) save({ headline: out.headline, highlights: out.highlights });
}

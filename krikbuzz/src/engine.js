// Pure cricket logic: no database, no network.
export const OVERS = 20;

export const TEAMS = {
  'Mumbai Mavericks': ['Arjun Mehta', 'Rohan Iyer', 'Kabir Shah', 'Dev Malhotra', 'Ishan Rao', 'Vikram Nair', 'Sameer Khan', 'Nikhil Joshi', 'Aditya Kulkarni', 'Farhan Ali', 'Manav Gill'],
  'Chennai Chargers': ['Karthik Raman', 'Suresh Pillai', 'Anirudh Menon', 'Pranav Reddy', 'Harish Kumar', 'Imran Sheikh', 'Varun Das', 'Tejas Bhat', 'Gautam Sen', 'Ravi Shankar', 'Ashwin George'],
};
const bowlersOf = (team) => TEAMS[team].slice(6);

export function newInnings(match, game, innings, target = null) {
  const [bat, bowl] = innings === 1 ? [match.team_a, match.team_b] : [match.team_b, match.team_a];
  return {
    game, innings, battingTeam: bat, bowlingTeam: bowl, target,
    runs: 0, wickets: 0, legalBalls: 0, over: 0, inningsOver: false, result: null,
    striker: 0, nonStriker: 1, nextBatter: 2, thisOver: [], lastAt: 0,
  };
}

function pick(rnd) {
  const table = [['dot', 33], ['1', 33], ['2', 8], ['3', 1], ['4', 11], ['6', 6], ['W', 4.5], ['wd', 2.5], ['nb', 0.7], ['lb', 1.3]];
  let r = rnd() * table.reduce((s, [, w]) => s + w, 0);
  for (const [k, w] of table) if ((r -= w) < 0) return k;
  return 'dot';
}

/** Produce the next delivery. Returns { ball, state }; the input state is not modified. */
export function nextBall(prev, rnd = Math.random) {
  const s = structuredClone(prev);
  const bat = TEAMS[s.battingTeam];
  const bowlers = bowlersOf(s.bowlingTeam);
  const overIndex = Math.floor(s.legalBalls / 6);
  if (s.over !== overIndex + 1) s.thisOver = [];
  s.over = overIndex + 1;

  const kind = pick(rnd);
  const runs = { bat: 0, extras: 0, total: 0 };
  let extraType = null;
  let wicket = null;
  if (kind === 'wd') { extraType = 'wide'; runs.extras = 1; }
  else if (kind === 'nb') { extraType = 'noball'; runs.extras = 1; runs.bat = [0, 1, 4][Math.floor(rnd() * 3)]; }
  else if (kind === 'lb') { extraType = 'legbye'; runs.extras = 1; }
  else if (kind === 'W') {
    const type = ['bowled', 'caught', 'lbw', 'run out'][Math.floor(rnd() * 4)];
    wicket = { type, playerOut: bat[s.striker] };
  } else if (kind !== 'dot') runs.bat = Number(kind);
  runs.total = runs.bat + runs.extras;

  const legal = extraType !== 'wide' && extraType !== 'noball';
  const bowler = bowlers[overIndex % bowlers.length];
  const striker = bat[s.striker];
  const nonStriker = bat[s.nonStriker];

  s.runs += runs.total;
  if (legal) s.legalBalls += 1;
  const ballInOver = s.legalBalls - overIndex * 6; // legal balls bowled in this over so far

  if (wicket) {
    s.wickets += 1;
    if (s.wickets < 10) s.striker = s.nextBatter++;
  }
  const ran = extraType === 'legbye' ? runs.extras : runs.bat;
  if (ran % 2 === 1) [s.striker, s.nonStriker] = [s.nonStriker, s.striker];
  const overComplete = legal && s.legalBalls % 6 === 0;
  if (overComplete) [s.striker, s.nonStriker] = [s.nonStriker, s.striker];

  const chased = s.target !== null && s.runs >= s.target;
  s.inningsOver = s.wickets >= 10 || s.legalBalls >= OVERS * 6 || chased;
  if (s.inningsOver && s.innings === 2) {
    if (chased) s.result = `${s.battingTeam} won by ${10 - s.wickets} wickets`;
    else if (s.runs === s.target - 1) s.result = 'Match tied';
    else s.result = `${s.bowlingTeam} won by ${s.target - 1 - s.runs} runs`;
  }

  s.thisOver.push(wicket ? 'W' : extraType === 'wide' ? 'Wd' : extraType === 'noball' ? `Nb${runs.bat || ''}` : extraType === 'legbye' ? `Lb${runs.extras}` : String(runs.total));

  const ball = {
    game: s.game, innings: s.innings, over: s.over, ball: ballInOver,
    battingTeam: s.battingTeam, bowlingTeam: s.bowlingTeam,
    striker, nonStriker, bowler, runs, extraType, legal, wicket,
    overComplete, inningsOver: s.inningsOver,
    score: scoreOf(s),
  };
  return { ball, state: s };
}

export const oversText = (legal) => `${Math.floor(legal / 6)}.${legal % 6}`;

export function scoreOf(s) {
  const left = OVERS * 6 - s.legalBalls;
  const need = s.target === null ? null : Math.max(0, s.target - s.runs);
  return {
    game: s.game, innings: s.innings, battingTeam: s.battingTeam, bowlingTeam: s.bowlingTeam,
    runs: s.runs, wickets: s.wickets, overs: oversText(s.legalBalls), legalBalls: s.legalBalls,
    runRate: s.legalBalls ? Number(((s.runs * 6) / s.legalBalls).toFixed(2)) : 0,
    target: s.target, need, ballsLeft: left,
    requiredRate: need && left && !s.inningsOver ? Number(((need * 6) / left).toFixed(2)) : null,
    striker: TEAMS[s.battingTeam][s.striker], nonStriker: TEAMS[s.battingTeam][s.nonStriker],
    thisOver: s.thisOver, inningsOver: s.inningsOver, result: s.result,
  };
}

/** The only over fans may predict: the next one that has not started. */
export function openOver(s) {
  if (!s) return { game: 1, innings: 1, over: 1 };
  if (s.inningsOver) return s.innings === 1 ? { game: s.game, innings: 2, over: 1 } : { game: s.game + 1, innings: 1, over: 1 };
  if (s.over < OVERS) return { game: s.game, innings: s.innings, over: s.over + 1 };
  return s.innings === 1 ? { game: s.game, innings: 2, over: 1 } : { game: s.game + 1, innings: 1, over: 1 };
}

export const BUCKETS = ['0-5', '6-10', '11+'];
export const bucketOf = (runs) => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');
export function pointsFor(predicted, runs) {
  const gap = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(bucketOf(runs)));
  return gap === 0 ? 10 : gap === 1 ? 3 : 0;
}

/** Batting and bowling figures for one innings, computed only from its deliveries. */
export function scorecard(balls) {
  const bat = new Map();
  const bowl = new Map();
  const batter = (n) => bat.get(n) || bat.set(n, { name: n, runs: 0, balls: 0, fours: 0, sixes: 0, out: null }).get(n);
  let extras = 0;
  for (const b of balls) {
    const s = batter(b.striker);
    batter(b.nonStriker);
    s.runs += b.runs.bat;
    if (b.extraType !== 'wide') s.balls += 1;
    if (b.runs.bat === 4) s.fours += 1;
    if (b.runs.bat === 6) s.sixes += 1;
    if (b.wicket) batter(b.wicket.playerOut).out = b.wicket.type;
    extras += b.runs.extras;
    const w = bowl.get(b.bowler) || bowl.set(b.bowler, { name: b.bowler, legalBalls: 0, runs: 0, wickets: 0 }).get(b.bowler);
    if (b.legal) w.legalBalls += 1;
    w.runs += b.runs.bat + (b.extraType === 'wide' || b.extraType === 'noball' ? b.runs.extras : 0);
    if (b.wicket && b.wicket.type !== 'run out') w.wickets += 1;
  }
  return {
    batting: [...bat.values()],
    bowling: [...bowl.values()].map((w) => ({ ...w, overs: oversText(w.legalBalls) })),
    extras,
  };
}

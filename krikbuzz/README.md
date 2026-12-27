# Krikbuzz Live

A real-time cricket match centre: live scoreboard, ball-by-ball feed, over predictions, leaderboard, moderated fan chat, "Ask the match", and AI commentary and innings summaries.

## Run it

Needs Node 22.13 or newer. There is nothing to install.

    ADMIN_PASSWORD=choose-one node server.js      # http://localhost:3000
    npm test                                      # contract and behaviour tests
    npm run load -- 1000                          # with the server running

Settings are listed in `.env.example`. To load a `.env` file: `node --env-file=.env server.js`.

Add `GEMINI_API_KEY`, `GROQ_API_KEY` or `OPENROUTER_API_KEY` to turn the LLM on. Without a key the app is fully usable: commentary and summaries come from templates, moderation from rules, and Ask from its rule router.

Two instances: `docker compose up --build` (ports 3000 and 3001), or start two processes with the same `DB_PATH` and `REDIS_URL` and different `PORT`.

## Architecture

    browser ── HTTP ──> server.js ──> SQLite (users, balls, predictions, chat)
       ^                   │
       └──── WebSocket ── hub <── Redis pub/sub ──> other instances
                           ^
              simulator ───┘  ──> LLM (async, optional)

| File | Job |
|---|---|
| `src/engine.js` | Cricket rules and prediction points (pure functions) |
| `src/matches.js` | Storing balls, locking and scoring predictions, leaderboard |
| `src/hub.js`, `ws.js`, `bus.js` | WebSocket fan-out, replay, Redis pub/sub |
| `src/ask.js` | "Ask the match" |
| `src/commentary.js`, `moderation.js`, `summary.js`, `llm.js` | AI features and their fallbacks |
| `public/` | Mobile-first web client, plain JavaScript, no build step |

## Design decisions

- **No lost or repeated balls.** The database is the source of truth. A socket is sent every stored ball after its last `seq`; Redis messages only say "there is something new".
- **One ball, one transaction.** The delivery, match state and prediction scoring commit together, so a prediction cannot slip in after an over has started.
- **Instances need no leader.** Each ticks the simulator, and the transaction refuses a ball that comes too soon. If one dies, another carries on.
- **AI never blocks the feed.** Each ball is published with a template line. An LLM line replaces it later if it passes checks (no numbers or outcomes absent from the ball).
- **Ask never lets the model write a number.** Rules (or the LLM) only choose which question was asked. The server computes the answer from stored balls, or refuses.

## API notes

Choices made where the brief left room:

- `over` is 1-based. Only the next over that has not started is open; other overs return 409 with the open one.
- "3 for the next one" is read as either neighbouring bucket.
- Predictions on overs that are never bowled are void. Only fans can predict.
- `seq` keeps rising across innings and looping matches; `game` counts the loops.
- WebSocket without `since` is live only; `since=0` replays everything.
- Other WebSocket message types: `hello`, `chat`, `commentary`, `leaderboard`, `summary`.
- `POST /simulate` takes `{ "balls": 1-300 }`. Match `practice` moves only this way.
- Extra routes: `GET /api/matches/:id` (snapshot), `GET .../chat`, `GET .../predictions`.

## Limits

- SQLite is shared by instances on **one host only**. For several hosts, move `src/db.js` and the queries to Postgres.
- Load was tested on one small machine over localhost. It does not show "millions"; that needs many hub instances behind a load balancer.
- The WebSocket server is a small hand-written one, to keep the project free of dependencies. `ws` is the usual choice for production.
- No HTTPS (use a reverse proxy), login throttling or data pruning. A demo match adds about 35,000 balls a day.
- Rule-based moderation is a short English and Hinglish word list; the LLM adds coverage.
- Ask understands a fixed set of question types about the current match.

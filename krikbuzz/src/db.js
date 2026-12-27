import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from './config.js';

mkdirSync(dirname(config.dbPath), { recursive: true });
export const db = new DatabaseSync(config.dbPath);
db.exec(`
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
    hash TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('fan','admin')), created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS matches (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, team_a TEXT NOT NULL, team_b TEXT NOT NULL,
    auto INTEGER NOT NULL, state TEXT);
  CREATE TABLE IF NOT EXISTS balls (
    match_id TEXT NOT NULL, seq INTEGER NOT NULL, game INTEGER NOT NULL, innings INTEGER NOT NULL,
    over INTEGER NOT NULL, data TEXT NOT NULL, commentary TEXT, PRIMARY KEY (match_id, seq));
  CREATE INDEX IF NOT EXISTS balls_over ON balls (match_id, game, innings, over);
  CREATE TABLE IF NOT EXISTS predictions (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, match_id TEXT NOT NULL, game INTEGER NOT NULL,
    innings INTEGER NOT NULL, over INTEGER NOT NULL, bucket TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', points INTEGER NOT NULL DEFAULT 0, over_runs INTEGER,
    UNIQUE (user_id, match_id, game, innings, over));
  CREATE TABLE IF NOT EXISTS chat (
    id INTEGER PRIMARY KEY, match_id TEXT NOT NULL, user_id INTEGER NOT NULL, name TEXT NOT NULL,
    text TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS chat_attempts (user_id INTEGER NOT NULL, match_id TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS chat_attempts_i ON chat_attempts (user_id, match_id, at);
  CREATE TABLE IF NOT EXISTS summaries (
    match_id TEXT NOT NULL, game INTEGER NOT NULL, innings INTEGER NOT NULL,
    headline TEXT NOT NULL, highlights TEXT NOT NULL, PRIMARY KEY (match_id, game, innings));
`);

const cache = new Map();
export const q = (sql) => {
  if (!cache.has(sql)) cache.set(sql, db.prepare(sql));
  return cache.get(sql);
};

/** Write transaction. BEGIN IMMEDIATE takes the write lock, so it is atomic across instances. */
export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

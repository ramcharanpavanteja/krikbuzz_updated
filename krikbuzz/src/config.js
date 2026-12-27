const env = process.env;
export const config = {
  port: Number(env.PORT || 3000),
  dbPath: env.DB_PATH || 'data/krikbuzz.db',
  // The spec needs at least one ball every 3 s, so the interval is capped below that.
  ballMs: Math.min(Number(env.BALL_MS || 2500), 2800),
  autoSim: env.AUTO_SIM !== 'off',
  redisUrl: env.REDIS_URL || '',
  jwtSecret: env.JWT_SECRET || '',
  adminEmail: (env.ADMIN_EMAIL || 'admin@krikbuzz.local').toLowerCase(),
  adminPassword: env.ADMIN_PASSWORD || '',
};

import type { Context, Hono } from 'hono';
import type { HostedConfig } from '../config';
import { connectPg, migrate, type Db } from './db';
import { createAuthRoutes, authenticate as authenticateRequest } from './routes';
import { deleteExpiredSessions, type SessionUser } from './sessions';
import { deleteStaleAttempts } from './throttle';
import { aiUsageToday, reserveAiRequest, type AiAllowance } from './usage';

/** What the rest of the server sees of accounts: sessions, the daily AI cap, and a liveness check. */
export interface Auth {
  db: Db;
  routes: Hono;
  authenticate(c: Context): Promise<(SessionUser & { renewCookie?: string }) | null>;
  reserveAi(userId: string): Promise<AiAllowance>;
  aiUsage(userId: string): Promise<AiAllowance>;
  ping(): Promise<void>;
  /** Hourly cleanup of expired sessions and old throttle rows. Returns a stop function. */
  startMaintenance(): () => void;
  close(): Promise<void>;
}

/** Connects to Postgres (unless a Db is given, as tests do) and applies pending migrations. */
export async function createAuth(config: HostedConfig, existing?: Db): Promise<Auth> {
  const db = existing ?? (await connectPg(config.databaseUrl));
  const applied = await migrate(db);
  if (applied.length) console.log(`applied migrations: ${applied.join(', ')}`);
  const deps = { db, config };
  return {
    db,
    routes: createAuthRoutes(deps),
    authenticate: (c) => authenticateRequest(deps, c),
    reserveAi: (userId) => reserveAiRequest(db, userId, config.aiDailyLimit),
    aiUsage: (userId) => aiUsageToday(db, userId, config.aiDailyLimit),
    ping: async () => void (await db.query('select 1')),
    startMaintenance() {
      const run = () => void Promise.all([deleteExpiredSessions(db), deleteStaleAttempts(db)]).catch((e) => console.error('maintenance failed:', e.message));
      run();
      const t = setInterval(run, 3600_000);
      t.unref();
      return () => clearInterval(t);
    },
    close: () => db.close(),
  };
}

export type { SessionUser, AiAllowance };
export { connectPg, connectPglite, migrate } from './db';

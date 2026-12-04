import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from '../../node/paths';

/** The few things the auth code needs from Postgres. Real Postgres (`pg`) in production, PGlite in tests. */
export interface Queryable {
  query<T = Record<string, any>>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number }>;
  /** Several statements at once (migrations). No parameters. */
  exec(sql: string): Promise<void>;
}
export interface Db extends Queryable {
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export async function connectPg(connectionString: string): Promise<Db> {
  const { Pool } = (await import('pg')).default;
  const pool = new Pool({ connectionString, max: 10, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 10_000 });
  pool.on('error', (e) => console.error('postgres pool error:', e.message));
  const run = (q: { query: Function }): Queryable => ({
    query: (async (sql: string, params?: unknown[]) => {
      const r = await q.query(sql, params);
      return { rows: r.rows, rowCount: r.rowCount ?? r.rows.length };
    }) as Queryable['query'],
    exec: async (sql) => void (await q.query(sql)),
  });
  return {
    ...run(pool),
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const out = await fn(run(client));
        await client.query('commit');
        return out;
      } catch (e) {
        await client.query('rollback').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

/** In-process Postgres for tests (real Postgres SQL, no server). */
export async function connectPglite(dataDir?: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = dataDir ? new PGlite(dataDir) : new PGlite();
  await pg.waitReady;
  const wrap = (q: { query: Function; exec: Function }): Queryable => ({
    query: (async (sql: string, params?: unknown[]) => {
      const r = await q.query(sql, params);
      return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length };
    }) as Queryable['query'],
    exec: async (sql) => void (await q.exec(sql)),
  });
  return {
    ...wrap(pg),
    transaction: (fn) => pg.transaction((tx) => fn(wrap(tx))),
    close: () => pg.close(),
  };
}

const MIGRATIONS_DIR = path.join(REPO_ROOT, 'migrations');

/** Applies pending migrations in one transaction, under an advisory lock so two instances cannot race. */
export async function migrate(db: Db, dir = MIGRATIONS_DIR): Promise<string[]> {
  const files = fs.readdirSync(dir).filter((f) => /^\d+_.+\.sql$/.test(f)).sort();
  return db.transaction(async (tx) => {
    await tx.query('select pg_advisory_xact_lock(727274)');
    await tx.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
    const done = new Set((await tx.query<{ name: string }>('select name from schema_migrations')).rows.map((r) => r.name));
    const applied: string[] = [];
    for (const f of files) {
      if (done.has(f)) continue;
      await tx.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
      await tx.query('insert into schema_migrations (name) values ($1)', [f]);
      applied.push(f);
    }
    return applied;
  });
}

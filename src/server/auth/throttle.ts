import type { Queryable } from './db';

/** Fixed-window counters in Postgres, so limits survive restarts and need no extra service. */
export interface Hit {
  ok: boolean;
  /** Seconds until the window resets (meaningful when `ok` is false). */
  retryAfterSec: number;
}

/** Counts this attempt and says whether it is within `limit` per `windowSec`. */
export async function hit(db: Queryable, key: string, limit: number, windowSec: number): Promise<Hit> {
  const { rows } = await db.query<{ count: number; left: number }>(
    `insert into auth_attempts (key, count, window_start) values ($1, 1, now())
     on conflict (key) do update set
       count = case when auth_attempts.window_start < now() - make_interval(secs => $2) then 1 else auth_attempts.count + 1 end,
       window_start = case when auth_attempts.window_start < now() - make_interval(secs => $2) then now() else auth_attempts.window_start end
     returning count, extract(epoch from (window_start + make_interval(secs => $2) - now()))::int as left`,
    [key, windowSec],
  );
  const r = rows[0]!;
  return { ok: r.count <= limit, retryAfterSec: Math.max(1, r.left) };
}

export const forget = (db: Queryable, key: string) => db.query('delete from auth_attempts where key = $1', [key]);
export const deleteStaleAttempts = (db: Queryable) => db.query("delete from auth_attempts where window_start < now() - interval '1 day'");

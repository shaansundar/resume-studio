import type { Queryable } from './db';

/** The daily AI cap: one counter per user per UTC day. */
export interface AiAllowance {
  ok: boolean;
  used: number;
  limit: number;
  /** Next UTC midnight, when the counter starts again. */
  resetsAt: string;
}

const nextUtcMidnight = (): string => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString();
};

/** Counts one AI request against today's cap. Atomic: two requests cannot both take the last slot. */
export async function reserveAiRequest(db: Queryable, userId: string, limit: number): Promise<AiAllowance> {
  if (limit <= 0) return { ok: false, used: 0, limit, resetsAt: nextUtcMidnight() };
  const { rows } = await db.query<{ requests: number }>(
    `insert into ai_usage (user_id, day, requests) values ($1, (now() at time zone 'utc')::date, 1)
     on conflict (user_id, day) do update set requests = ai_usage.requests + 1 where ai_usage.requests < $2
     returning requests`,
    [userId, limit],
  );
  if (rows[0]) return { ok: true, used: rows[0].requests, limit, resetsAt: nextUtcMidnight() };
  return { ok: false, used: limit, limit, resetsAt: nextUtcMidnight() };
}

export async function aiUsageToday(db: Queryable, userId: string, limit: number): Promise<AiAllowance> {
  const { rows } = await db.query<{ requests: number }>("select requests from ai_usage where user_id = $1 and day = (now() at time zone 'utc')::date", [userId]);
  const used = rows[0]?.requests ?? 0;
  return { ok: used < limit, used, limit, resetsAt: nextUtcMidnight() };
}

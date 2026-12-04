import crypto from 'node:crypto';
import type { Queryable } from './db';

/**
 * Sessions: an opaque random token in an HttpOnly cookie. Only its SHA-256 is stored, so a database
 * leak does not hand out sessions. Expiry slides: a session in use keeps living, an idle one dies.
 */
export interface SessionUser {
  id: string;
  email: string;
  sessionHash: string;
}

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** How often an active session's expiry is pushed forward (avoids a write on every request). */
const TOUCH_AFTER_MS = 60 * 60 * 1000;

export async function createSession(db: Queryable, userId: string, days: number, userAgent?: string): Promise<{ token: string; maxAgeSec: number }> {
  const token = crypto.randomBytes(32).toString('base64url');
  const maxAgeSec = days * 86400;
  await db.query('insert into sessions (token_hash, user_id, expires_at, user_agent) values ($1, $2, now() + make_interval(secs => $3), $4)', [
    sha256(token),
    userId,
    maxAgeSec,
    userAgent?.slice(0, 200) ?? null,
  ]);
  return { token, maxAgeSec };
}

export async function lookupSession(db: Queryable, token: string, days: number): Promise<(SessionUser & { renewed: boolean }) | null> {
  const hash = sha256(token);
  const { rows } = await db.query<{ id: string; email: string; last_seen_at: Date }>(
    `select u.id, u.email, s.last_seen_at
       from sessions s join users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now() and not u.disabled`,
    [hash],
  );
  const row = rows[0];
  if (!row) return null;
  let renewed = false;
  if (Date.now() - new Date(row.last_seen_at).getTime() > TOUCH_AFTER_MS) {
    await db.query('update sessions set last_seen_at = now(), expires_at = now() + make_interval(secs => $2) where token_hash = $1', [hash, days * 86400]);
    renewed = true;
  }
  return { id: row.id, email: row.email, sessionHash: hash, renewed };
}

export const deleteSessionByToken = (db: Queryable, token: string) => db.query('delete from sessions where token_hash = $1', [sha256(token)]);
export const deleteUserSessions = (db: Queryable, userId: string, exceptHash?: string) =>
  db.query('delete from sessions where user_id = $1 and ($2::text is null or token_hash <> $2)', [userId, exceptHash ?? null]);
export const deleteExpiredSessions = (db: Queryable) => db.query('delete from sessions where expires_at <= now()');

// ---- cookie ------------------------------------------------------------------------------

/** `__Host-` pins the cookie to this exact host over https (no Domain, Path=/, Secure). */
export const cookieName = (secure: boolean) => (secure ? '__Host-rs_session' : 'rs_session');

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

export function sessionCookie(token: string, maxAgeSec: number, secure: boolean): string {
  return `${cookieName(secure)}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}

export function clearedCookie(secure: boolean): string {
  return `${cookieName(secure)}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

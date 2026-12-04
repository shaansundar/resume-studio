import crypto from 'node:crypto';
import fs from 'node:fs';
import { Hono, type Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import { z } from 'zod';
import { runAsUser, userHome } from '../../node/paths';
import { seedIfEmpty } from '../../node/store';
import type { HostedConfig } from '../config';
import type { Db } from './db';
import { checkPasswordPolicy, hashPassword, isEmail, needsRehash, normalizeEmail, PASSWORD_MAX, spendTimeLikeAVerify, verifyPassword } from './password';
import { clearedCookie, cookieName, createSession, deleteSessionByToken, deleteUserSessions, lookupSession, readCookie, sessionCookie, type SessionUser } from './sessions';
import { forget, hit } from './throttle';
import { EmailTakenError, createUser, deleteUserRow, findUserByEmail, findUserById, setPasswordHash, touchLogin } from './users';

export type AuthDeps = { db: Db; config: HostedConfig };

export const isSecure = (c: Context): boolean => {
  const proto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim();
  return proto === 'https' || new URL(c.req.url).protocol === 'https:';
};

/** The client address: `hops` entries from the right of X-Forwarded-For (Railway appends the real peer), else the socket. */
export function clientIp(c: Context, hops: number): string {
  const xff = c.req.header('x-forwarded-for')?.split(',').map((s) => s.trim()).filter(Boolean) ?? [];
  if (hops > 0 && xff.length >= hops) return xff[xff.length - hops]!;
  try {
    return getConnInfo(c).remote.address ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

const safeEqual = (a: string, b: string): boolean => {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
};

const Credentials = z.object({ email: z.string().max(320), password: z.string().max(PASSWORD_MAX * 2) });

const fail = (c: Context, status: 400 | 401 | 403 | 409 | 429, error: string, message: string, headers?: Record<string, string>) => {
  for (const [k, v] of Object.entries(headers ?? {})) c.header(k, v);
  return c.json({ error, message }, status);
};

const minutes = (sec: number) => Math.max(1, Math.ceil(sec / 60));

/** Resolves the signed-in user from the cookie, or null. `renewCookie` is set when the session's expiry slid forward. */
export async function authenticate(deps: AuthDeps, c: Context): Promise<(SessionUser & { renewCookie?: string }) | null> {
  const secure = isSecure(c);
  const token = readCookie(c.req.header('cookie'), cookieName(secure));
  if (!token) return null;
  const s = await lookupSession(deps.db, token, deps.config.sessionDays);
  if (!s) return null;
  return { id: s.id, email: s.email, sessionHash: s.sessionHash, renewCookie: s.renewed ? sessionCookie(token, deps.config.sessionDays * 86400, secure) : undefined };
}

export function createAuthRoutes(deps: AuthDeps): Hono {
  const { db, config } = deps;
  const app = new Hono();

  const startSession = async (c: Context, userId: string) => {
    const { token, maxAgeSec } = await createSession(db, userId, config.sessionDays, c.req.header('user-agent'));
    c.header('Set-Cookie', sessionCookie(token, maxAgeSec, isSecure(c)));
  };

  app.post('/signup', async (c) => {
    const ip = clientIp(c, config.trustProxyHops);
    const gate = await hit(db, `signup:ip:${ip}`, 10, 3600);
    if (!gate.ok) return fail(c, 429, 'throttled', `Too many sign-up attempts. Try again in ${minutes(gate.retryAfterSec)} minutes.`, { 'Retry-After': String(gate.retryAfterSec) });

    const body = Credentials.extend({ inviteCode: z.string().max(200) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return fail(c, 400, 'invalid', 'Enter an email, a password and the invite code.');
    const email = normalizeEmail(body.data.email);
    if (!isEmail(email)) return fail(c, 400, 'invalid-email', 'That does not look like an email address.');
    const policy = checkPasswordPolicy(body.data.password);
    if (policy) return fail(c, 400, 'weak-password', policy);
    if (!safeEqual(body.data.inviteCode.trim(), config.inviteCode)) return fail(c, 403, 'invite', 'That invite code is not valid.');

    const id = crypto.randomUUID();
    try {
      await createUser(db, id, email, await hashPassword(body.data.password));
    } catch (e) {
      if (e instanceof EmailTakenError) return fail(c, 409, 'email-taken', 'An account with that email already exists. Sign in instead.');
      throw e;
    }
    runAsUser(id, () => seedIfEmpty()); // the sample resume, so the first screen is not empty
    await startSession(c, id);
    return c.json({ user: { id, email } }, 201);
  });

  app.post('/login', async (c) => {
    const ip = clientIp(c, config.trustProxyHops);
    const body = Credentials.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return fail(c, 400, 'invalid', 'Enter your email and password.');
    const email = normalizeEmail(body.data.email);

    const byIp = await hit(db, `login:ip:${ip}`, 30, 900);
    const byEmail = await hit(db, `login:email:${email}`, 10, 900);
    if (!byIp.ok || !byEmail.ok) {
      const wait = Math.max(byIp.ok ? 0 : byIp.retryAfterSec, byEmail.ok ? 0 : byEmail.retryAfterSec);
      return fail(c, 429, 'throttled', `Too many attempts. Try again in ${minutes(wait)} minutes.`, { 'Retry-After': String(wait) });
    }

    const user = await findUserByEmail(db, email);
    const good = user && !user.disabled ? await verifyPassword(body.data.password, user.password_hash) : (await spendTimeLikeAVerify(body.data.password), false);
    if (!user || !good) return fail(c, 401, 'invalid-credentials', 'That email and password do not match.');

    await forget(db, `login:email:${email}`);
    await touchLogin(db, user.id);
    if (needsRehash(user.password_hash)) await setPasswordHash(db, user.id, await hashPassword(body.data.password));
    await startSession(c, user.id);
    return c.json({ user: { id: user.id, email: user.email } });
  });

  app.post('/logout', async (c) => {
    const secure = isSecure(c);
    const token = readCookie(c.req.header('cookie'), cookieName(secure));
    if (token) await deleteSessionByToken(db, token);
    c.header('Set-Cookie', clearedCookie(secure));
    return c.json({ ok: true });
  });

  app.post('/password', async (c) => {
    const me = await authenticate(deps, c);
    if (!me) return fail(c, 401, 'unauthenticated', 'Sign in first.');
    const body = z.object({ current: z.string().max(PASSWORD_MAX * 2), next: z.string().max(PASSWORD_MAX * 2) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return fail(c, 400, 'invalid', 'Enter your current and your new password.');
    const gate = await hit(db, `password:user:${me.id}`, 10, 900);
    if (!gate.ok) return fail(c, 429, 'throttled', `Too many attempts. Try again in ${minutes(gate.retryAfterSec)} minutes.`, { 'Retry-After': String(gate.retryAfterSec) });
    const user = await findUserById(db, me.id);
    if (!user || !(await verifyPassword(body.data.current, user.password_hash))) return fail(c, 401, 'invalid-credentials', 'Your current password is not right.');
    const policy = checkPasswordPolicy(body.data.next);
    if (policy) return fail(c, 400, 'weak-password', policy);
    await setPasswordHash(db, me.id, await hashPassword(body.data.next));
    await deleteUserSessions(db, me.id, me.sessionHash); // every other device is signed out
    return c.json({ ok: true });
  });

  app.delete('/account', async (c) => {
    const me = await authenticate(deps, c);
    if (!me) return fail(c, 401, 'unauthenticated', 'Sign in first.');
    const body = z.object({ password: z.string().max(PASSWORD_MAX * 2) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return fail(c, 400, 'invalid', 'Enter your password to delete the account.');
    const gate = await hit(db, `password:user:${me.id}`, 10, 900);
    if (!gate.ok) return fail(c, 429, 'throttled', `Too many attempts. Try again in ${minutes(gate.retryAfterSec)} minutes.`, { 'Retry-After': String(gate.retryAfterSec) });
    const user = await findUserById(db, me.id);
    if (!user || !(await verifyPassword(body.data.password, user.password_hash))) return fail(c, 401, 'invalid-credentials', 'That password is not right.');
    await deleteUserRow(db, me.id);
    fs.rmSync(userHome(me.id), { recursive: true, force: true });
    c.header('Set-Cookie', clearedCookie(isSecure(c)));
    return c.json({ ok: true });
  });

  return app;
}

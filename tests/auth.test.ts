import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword, needsRehash, verifyPassword } from '../src/server/auth/password';
import { userHome } from '../src/node/paths';
import { INVITE, PASSWORD, bootHosted, type Hosted } from './hosted-helpers';

let h: Hosted;
beforeAll(async () => {
  h = await bootHosted();
});
afterAll(async () => {
  await h.close();
});

const count = async (sql: string, ...p: unknown[]) => Number((await h.auth.db.query<{ n: string }>(sql, p)).rows[0]!.n);

describe('passwords', () => {
  it('hashes with scrypt, verifies, rejects wrong input, and notices outdated parameters', async () => {
    const hash = await hashPassword('a long enough password');
    expect(hash.startsWith('scrypt$32768$8$3$')).toBe(true);
    expect(await verifyPassword('a long enough password', hash)).toBe(true);
    expect(await verifyPassword('a long enough passwore', hash)).toBe(false);
    expect(await verifyPassword('x'.repeat(500), hash)).toBe(false);
    expect(needsRehash(hash)).toBe(false);
    expect(needsRehash(hash.replace('$32768$', '$16384$'))).toBe(true);
    expect(await verifyPassword('anything', 'not-a-hash')).toBe(false);
  });

  it('salts every hash differently', async () => {
    expect(await hashPassword('same password here')).not.toBe(await hashPassword('same password here'));
  });
});

describe('sign-up', () => {
  it('needs the invite code, a valid email and a long enough password', async () => {
    const c = h.client();
    expect((await c.signup('a@example.com', PASSWORD, 'wrong-code')).status).toBe(403);
    expect((await c.signup('a@example.com', PASSWORD, '')).status).toBe(403);
    expect((await c.signup('not-an-email', PASSWORD)).status).toBe(400);
    const weak = await c.signup('a@example.com', 'short');
    expect(weak.status).toBe(400);
    expect(weak.json.error).toBe('weak-password');
    expect(await count('select count(*) as n from users')).toBe(0);
  });

  it('creates the account, a private folder with the sample resume, and a hardened session cookie', async () => {
    const c = h.client();
    const res = await c.signup('First.User@Example.com');
    expect(res.status).toBe(201);
    expect(res.json.user.email).toBe('first.user@example.com'); // stored lower-case
    const setCookie = ([] as string[]).concat(res.headers['set-cookie'] ?? []).join('\n');
    expect(setCookie).toMatch(/^__Host-rs_session=/);
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/Secure/);
    expect(setCookie).toMatch(/SameSite=Lax/);
    expect(setCookie).toMatch(/Path=\//);
    expect(setCookie).not.toMatch(/Domain=/);
    const home = userHome(res.json.user.id);
    expect(fs.existsSync(path.join(home, 'resumes'))).toBe(true);
    const state = await c.req('GET', '/api/state');
    expect(state.status).toBe(200);
    expect(state.json.resumes).toHaveLength(1); // the sample
    expect(state.json.home).toBeUndefined(); // no server path leaks
  });

  it('stores only a hash of the session token and never the plain password', async () => {
    const c = h.client();
    await c.signup('hash.check@example.com');
    const token = decodeURIComponent(c.cookies.get('__Host-rs_session')!);
    const rows = (await h.auth.db.query<{ token_hash: string }>('select token_hash from sessions')).rows;
    expect(rows.some((r) => r.token_hash === token)).toBe(false);
    const u = (await h.auth.db.query<{ password_hash: string }>("select password_hash from users where email = 'hash.check@example.com'")).rows[0]!;
    expect(u.password_hash).not.toContain(PASSWORD);
    expect(u.password_hash.startsWith('scrypt$')).toBe(true);
  });

  it('refuses a second account for the same email, whatever the case', async () => {
    await h.client().signup('dupe@example.com');
    const again = await h.client().signup('DUPE@example.com');
    expect(again.status).toBe(409);
  });
});

describe('sign-in and sessions', () => {
  it('rejects /api without a session, and /me says who you are', async () => {
    const anon = h.client();
    expect((await anon.req('GET', '/api/state')).status).toBe(401);
    expect((await anon.req('GET', '/api/auth/me')).json).toEqual({ mode: 'hosted', user: null });
    await anon.signup('me@example.com');
    const me = await anon.req('GET', '/api/auth/me');
    expect(me.json.user.email).toBe('me@example.com');
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    await h.client().signup('exists@example.com');
    const a = await h.client().login('exists@example.com', 'definitely not it');
    const b = await h.client().login('nobody@example.com', 'definitely not it');
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.json).toEqual(b.json);
  });

  it('signs in on another device and signs out cleanly', async () => {
    await h.client().signup('device@example.com');
    const phone = h.client();
    expect((await phone.login('DEVICE@example.com')).status).toBe(200);
    expect((await phone.req('GET', '/api/state')).status).toBe(200);
    const out = await phone.req('POST', '/api/auth/logout');
    expect(out.status).toBe(200);
    expect((await phone.req('GET', '/api/state')).status).toBe(401);
  });

  it('a logged-out cookie stays dead even if replayed', async () => {
    const c = h.client();
    await c.signup('replay@example.com');
    const stolen = c.cookies.get('__Host-rs_session')!;
    await c.req('POST', '/api/auth/logout');
    const thief = h.client();
    thief.cookies.set('__Host-rs_session', stolen);
    expect((await thief.req('GET', '/api/state')).status).toBe(401);
  });

  it('ignores a plain-named cookie over https, and an unknown token', async () => {
    const c = h.client();
    await c.signup('cookies@example.com');
    const token = c.cookies.get('__Host-rs_session')!;
    const other = h.client();
    other.cookies.set('rs_session', token); // wrong name for a secure request
    expect((await other.req('GET', '/api/state')).status).toBe(401);
    other.cookies.set('__Host-rs_session', 'x'.repeat(43));
    expect((await other.req('GET', '/api/state')).status).toBe(401);
  });

  it('expires idle sessions and slides active ones forward', async () => {
    const c = h.client();
    const r = await c.signup('expiry@example.com');
    const id = r.json.user.id;
    await h.auth.db.query("update sessions set last_seen_at = now() - interval '2 hours', expires_at = now() + interval '1 day' where user_id = $1", [id]);
    const touched = await c.req('GET', '/api/state');
    expect(touched.status).toBe(200);
    expect(([] as string[]).concat(touched.headers['set-cookie'] ?? []).join('')).toMatch(/Max-Age=2592000/); // 30 days, renewed
    await h.auth.db.query("update sessions set expires_at = now() - interval '1 minute' where user_id = $1", [id]);
    expect((await c.req('GET', '/api/state')).status).toBe(401);
  });

  it('refuses a disabled account, even with a live session', async () => {
    const c = h.client();
    const r = await c.signup('disabled@example.com');
    await h.auth.db.query('update users set disabled = true where id = $1', [r.json.user.id]);
    expect((await c.req('GET', '/api/state')).status).toBe(401);
    expect((await h.client().login('disabled@example.com')).status).toBe(401);
  });
});

describe('throttling', () => {
  it('locks an email out after repeated wrong passwords, and says when to retry', async () => {
    await h.client().signup('throttle@example.com');
    let last = await h.client().login('throttle@example.com', 'wrong password 0');
    for (let i = 1; i < 12; i++) last = await h.client().login('throttle@example.com', `wrong password ${i}`);
    expect(last.status).toBe(429);
    expect(Number(last.headers['retry-after'])).toBeGreaterThan(0);
    // even the right password waits
    expect((await h.client().login('throttle@example.com')).status).toBe(429);
  });

  it('limits sign-up attempts per address', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await h.req('POST', '/api/auth/signup', {
        body: { email: `spray${i}@example.com`, password: PASSWORD, inviteCode: 'wrong-code' },
        headers: { origin: 'https://resume.test', 'x-forwarded-proto': 'https', 'x-forwarded-for': '198.51.100.9' },
      });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 403)).toBe(true);
    expect(statuses.slice(10).every((s) => s === 429)).toBe(true);
  });
});

describe('password change and account deletion', () => {
  it('changing the password signs every other device out', async () => {
    const laptop = h.client();
    await laptop.signup('change@example.com');
    const phone = h.client();
    await phone.login('change@example.com');
    expect((await laptop.req('POST', '/api/auth/password', { current: 'wrong wrong wrong', next: 'a brand new password' })).status).toBe(401);
    expect((await laptop.req('POST', '/api/auth/password', { current: PASSWORD, next: 'short' })).status).toBe(400);
    expect((await laptop.req('POST', '/api/auth/password', { current: PASSWORD, next: 'a brand new password' })).status).toBe(200);
    expect((await laptop.req('GET', '/api/state')).status).toBe(200);
    expect((await phone.req('GET', '/api/state')).status).toBe(401);
    expect((await h.client().login('change@example.com', PASSWORD)).status).toBe(401);
    expect((await h.client().login('change@example.com', 'a brand new password')).status).toBe(200);
  });

  it('deleting the account removes the rows and the folder, and needs the password', async () => {
    const c = h.client();
    const r = await c.signup('bye@example.com');
    const home = userHome(r.json.user.id);
    expect(fs.existsSync(home)).toBe(true);
    expect((await c.req('DELETE', '/api/auth/account', { password: 'nope nope nope' })).status).toBe(401);
    expect(fs.existsSync(home)).toBe(true);
    expect((await c.req('DELETE', '/api/auth/account', { password: PASSWORD })).status).toBe(200);
    expect(fs.existsSync(home)).toBe(false);
    expect(await count("select count(*) as n from users where email = 'bye@example.com'")).toBe(0);
    expect(await count('select count(*) as n from sessions where user_id = $1', r.json.user.id)).toBe(0);
    expect((await c.req('GET', '/api/state')).status).toBe(401);
  });
});

describe('invite code', () => {
  it('is compared in full, not by prefix or case', async () => {
    const c = h.client();
    expect((await c.signup('inv1@example.com', PASSWORD, INVITE.slice(0, -1))).status).toBe(403);
    expect((await c.signup('inv2@example.com', PASSWORD, INVITE.toUpperCase())).status).toBe(403);
    expect((await c.signup('inv3@example.com', PASSWORD, `  ${INVITE}  `)).status).toBe(201); // surrounding spaces from a paste are fine
  });
});

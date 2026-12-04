import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AdminError, adminCreate, adminList, adminResetPassword, adminSetDisabled } from '../src/server/auth/admin';
import { dataRoot, userHome } from '../src/node/paths';
import { bootHosted, PASSWORD, type Hosted } from './hosted-helpers';

let h: Hosted;
beforeAll(async () => {
  h = await bootHosted();
});
afterAll(async () => {
  await h.close();
});

describe('operator account commands', () => {
  it('creates an account with a random password that works once, with the sample resume ready', async () => {
    const made = await adminCreate(h.auth.db, '  New.Person@Example.com ');
    expect(made.email).toBe('new.person@example.com');
    expect(made.password.length).toBeGreaterThanOrEqual(20);
    expect(fs.existsSync(path.join(userHome(made.id), 'resumes'))).toBe(true);
    const c = h.client();
    expect((await c.login(made.email, made.password)).status).toBe(200);
    expect((await c.req('GET', '/api/state')).json.resumes.length).toBeGreaterThan(0);
    await expect(adminCreate(h.auth.db, 'new.person@example.com')).rejects.toBeInstanceOf(AdminError);
    await expect(adminCreate(h.auth.db, 'not-an-email')).rejects.toBeInstanceOf(AdminError);
  });

  it('hands what a root shell creates to the data folder\'s owner, so the app can still write to it', async () => {
    const root = vi.spyOn(process, 'getuid').mockReturnValue(0); // as `railway ssh` would be; chown to the same owner is allowed for anyone
    try {
      const made = await adminCreate(h.auth.db, 'made.by.root@example.com');
      const want = fs.statSync(dataRoot());
      const walk = (p: string): string[] => [p, ...(fs.statSync(p).isDirectory() ? fs.readdirSync(p).flatMap((f) => walk(path.join(p, f))) : [])];
      const files = walk(userHome(made.id));
      expect(files.length).toBeGreaterThan(2);
      for (const f of files) expect([fs.lstatSync(f).uid, fs.lstatSync(f).gid]).toEqual([want.uid, want.gid]);
    } finally {
      root.mockRestore();
    }
  });

  it('resets a password: the old one stops working and every session ends', async () => {
    const c = h.client();
    expect((await c.signup('forgetful@example.com')).status).toBe(201);
    expect((await c.req('GET', '/api/state')).status).toBe(200);
    const r = await adminResetPassword(h.auth.db, 'Forgetful@example.com');
    expect((await c.req('GET', '/api/state')).status).toBe(401); // the session is gone
    expect((await h.client().login('forgetful@example.com', PASSWORD)).status).toBe(401);
    expect((await h.client().login('forgetful@example.com', r.password)).status).toBe(200);
    await expect(adminResetPassword(h.auth.db, 'nobody@example.com')).rejects.toThrow(/No account/);
  });

  it('disables and re-enables an account without deleting anything', async () => {
    const c = h.client();
    const id = (await c.signup('blocked@example.com')).json.user.id;
    await c.req('POST', '/api/resumes', { title: 'Keep me' });
    await adminSetDisabled(h.auth.db, 'blocked@example.com', true);
    expect((await c.req('GET', '/api/state')).status).toBe(401);
    expect((await h.client().login('blocked@example.com')).status).toBe(401);
    expect(fs.existsSync(userHome(id))).toBe(true);
    expect((await adminList(h.auth.db)).find((u) => u.email === 'blocked@example.com')?.disabled).toBe(true);
    await adminSetDisabled(h.auth.db, 'blocked@example.com', false);
    const again = h.client();
    expect((await again.login('blocked@example.com')).status).toBe(200);
    expect((await again.req('GET', '/api/state')).json.resumes.some((r: any) => r.title === 'Keep me')).toBe(true);
  });
});

describe('the command line', () => {
  const run = (args: string[], env: Record<string, string | undefined> = {}) =>
    spawnSync('node', ['bin/resume.mjs', ...args], { encoding: 'utf8', env: { ...process.env, RESUME_MODE: undefined, DATABASE_URL: undefined, ...env } });

  it('refuses account commands outside hosted mode, and without a database', () => {
    const a = run(['user', 'list']);
    expect(a.status).toBe(1);
    expect(a.stderr).toMatch(/RESUME_MODE=hosted/);
    const b = run(['user', 'list'], { RESUME_MODE: 'hosted' });
    expect(b.status).toBe(1);
    expect(b.stderr).toMatch(/DATABASE_URL/);
  });

  it('does not take a password on the command line', () => {
    const r = run(['user', 'create', 'x@example.com', 'hunter2hunter2'], { RESUME_MODE: 'hosted', DATABASE_URL: 'postgres://nowhere' });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/too many arguments/i);
  });

  it('opencode check needs the key', () => {
    const r = run(['opencode', 'check'], { OPENCODE_API_KEY: undefined });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/OPENCODE_API_KEY/);
  });
});

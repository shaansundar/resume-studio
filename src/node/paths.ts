import { AsyncLocalStorage } from 'node:async_hooks';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isHosted } from './mode';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Repo root (where `designs/` and `docs/` live). */
export const REPO_ROOT = path.resolve(here, '../..');
export const BUILTIN_DESIGNS_DIR = path.join(REPO_ROOT, 'designs');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isUserId = (s: unknown): s is string => typeof s === 'string' && UUID_RE.test(s);

const users = new AsyncLocalStorage<{ userId: string }>();

/**
 * Hosted mode: everything under `resumeHome()` belongs to one signed-in user. The auth middleware
 * wraps each request in this, and `resumeHome()` refuses to answer outside it, so a code path that
 * forgot the user fails closed instead of reading another user's folder.
 */
export function runAsUser<T>(userId: string, fn: () => T): T {
  if (!isUserId(userId)) throw new Error('Invalid user id.');
  return users.run({ userId }, fn);
}

export const currentUserId = (): string | undefined => users.getStore()?.userId;

/** Hosted mode: the volume that holds every user's folder. */
export function dataRoot(): string {
  const dir = process.env.RESUME_DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH;
  if (!dir) throw new Error('Hosted mode needs RESUME_DATA_DIR (or a Railway volume, which sets RAILWAY_VOLUME_MOUNT_PATH).');
  return path.resolve(dir);
}

/** A user's folder, by id. Used by the account code that works across users (create, delete). */
export function userHome(userId: string): string {
  if (!isUserId(userId)) throw new Error('Invalid user id.');
  return path.join(dataRoot(), 'users', userId);
}

/**
 * Where the signed-in user's resumes and designs live.
 * Local: RESUME_HOME, else ~/Resumes. Hosted: <data root>/users/<user id>, and only inside `runAsUser`.
 */
export function resumeHome(): string {
  if (isHosted()) {
    const userId = currentUserId();
    if (!userId) throw new Error('No signed-in user: refusing to resolve a data folder in hosted mode.');
    return userHome(userId);
  }
  const env = process.env.RESUME_HOME;
  if (env) return path.resolve(env.replace(/^~(?=$|\/)/, os.homedir()));
  return path.join(os.homedir(), 'Resumes');
}

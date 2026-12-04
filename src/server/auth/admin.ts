import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataRoot, runAsUser, userHome } from '../../node/paths';
import { seedIfEmpty } from '../../node/store';
import type { Db } from './db';
import { checkPasswordPolicy, hashPassword, isEmail, normalizeEmail } from './password';
import { deleteUserSessions } from './sessions';
import { EmailTakenError, createUser, findUserByEmail, listUsers, setDisabled, setPasswordHash } from './users';

/**
 * Operator actions on accounts, used by `resume user ...` (run it inside the service, for example with `railway ssh`).
 * No password ever travels in a command line or a shell history: these make a random one and print it once.
 */

export class AdminError extends Error {}

/** 24 URL-safe characters, well past the 10 the sign-up form asks for. */
export const temporaryPassword = () => crypto.randomBytes(18).toString('base64url');

/**
 * The service runs as an unprivileged user, but a shell opened with `railway ssh` is root. Files made from that shell would
 * belong to root and the app could not write to them, so a root run hands what it created to the data folder's owner.
 */
function inheritOwner(dir: string, like: string) {
  if (process.getuid?.() !== 0) return;
  const { uid, gid } = fs.statSync(like);
  const walk = (p: string) => {
    fs.lchownSync(p, uid, gid);
    if (fs.lstatSync(p).isDirectory()) for (const f of fs.readdirSync(p)) walk(path.join(p, f));
  };
  walk(dir);
}

async function must(db: Db, rawEmail: string) {
  const user = await findUserByEmail(db, normalizeEmail(rawEmail));
  if (!user) throw new AdminError(`No account for ${normalizeEmail(rawEmail)}.`);
  return user;
}

export async function adminList(db: Db) {
  return listUsers(db);
}

export async function adminCreate(db: Db, rawEmail: string): Promise<{ id: string; email: string; password: string }> {
  const email = normalizeEmail(rawEmail);
  if (!isEmail(email)) throw new AdminError('That does not look like an email address.');
  const password = temporaryPassword();
  const policy = checkPasswordPolicy(password);
  if (policy) throw new AdminError(policy);
  const id = crypto.randomUUID();
  try {
    await createUser(db, id, email, await hashPassword(password));
  } catch (e) {
    if (e instanceof EmailTakenError) throw new AdminError(`An account for ${email} already exists.`);
    throw e;
  }
  runAsUser(id, () => seedIfEmpty());
  inheritOwner(userHome(id), dataRoot());
  return { id, email, password };
}

/** A new random password, and every session of that person ends. */
export async function adminResetPassword(db: Db, rawEmail: string): Promise<{ email: string; password: string }> {
  const user = await must(db, rawEmail);
  const password = temporaryPassword();
  await setPasswordHash(db, user.id, await hashPassword(password));
  await deleteUserSessions(db, user.id);
  return { email: user.email, password };
}

/** A disabled account cannot sign in, and its sessions end now. Nothing is deleted. */
export async function adminSetDisabled(db: Db, rawEmail: string, disabled: boolean): Promise<{ email: string }> {
  const user = await must(db, rawEmail);
  await setDisabled(db, user.id, disabled);
  if (disabled) await deleteUserSessions(db, user.id);
  return { email: user.email };
}

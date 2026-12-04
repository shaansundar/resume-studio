import fs from 'node:fs';
import path from 'node:path';
import { dataRoot, isUserId, resumeHome } from './paths';

/** Bytes under a folder (files only; symlinks are not followed). */
export function dirBytes(dir: string): number {
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += dirBytes(p);
    else if (e.isFile()) total += fs.statSync(p).size;
  }
  return total;
}

export interface StorageUse {
  resumes: number;
  /** Resumes, designs, history and settings. The trash does not count: it empties itself. */
  bytes: number;
}

/** The signed-in user's footprint (hosted quotas). */
export function userStorage(): StorageUse {
  const home = resumeHome();
  let resumes = 0;
  try {
    resumes = fs.readdirSync(path.join(home, 'resumes'), { withFileTypes: true }).filter((e) => e.isDirectory()).length;
  } catch {
    /* none yet */
  }
  let bytes = 0;
  for (const part of ['resumes', 'designs']) bytes += dirBytes(path.join(home, part));
  try {
    bytes += fs.statSync(path.join(home, 'settings.json')).size;
  } catch {
    /* none yet */
  }
  return { resumes, bytes };
}

/** Deleted resumes sit in each user's `.trash` for a while, then go for good. Returns how many were removed. */
export function purgeOldTrash(days: number, now = Date.now()): number {
  const usersDir = path.join(dataRoot(), 'users');
  let removed = 0;
  let users: string[];
  try {
    users = fs.readdirSync(usersDir);
  } catch {
    return 0;
  }
  for (const u of users) {
    if (!isUserId(u)) continue;
    const trash = path.join(usersDir, u, '.trash');
    let items: string[];
    try {
      items = fs.readdirSync(trash);
    } catch {
      continue;
    }
    for (const item of items) {
      const p = path.join(trash, item);
      try {
        if (now - fs.statSync(p).mtimeMs > days * 86400_000) {
          fs.rmSync(p, { recursive: true, force: true });
          removed++;
        }
      } catch {
        /* gone already */
      }
    }
  }
  return removed;
}

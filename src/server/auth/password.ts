import crypto from 'node:crypto';

/**
 * Passwords: scrypt from node:crypto (no native module to build in the image), at OWASP's
 * N=2^15, r=8, p=3 minimum. The parameters live in the hash string, so they can be raised later and
 * old hashes are upgraded the next time that person signs in.
 */
const PARAMS = { N: 2 ** 15, r: 8, p: 3 };
const KEYLEN = 32;
const MAXMEM = 128 * 1024 * 1024;

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128; // bounds the work a single request can ask for

/** Hashing is CPU-heavy and runs on the libuv pool. Few at a time, so sign-in floods cannot starve the server. */
const MAX_PARALLEL = 2;
let running = 0;
const queue: Array<() => void> = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= MAX_PARALLEL) await new Promise<void>((r) => queue.push(r));
  else running++;
  try {
    return await fn();
  } finally {
    const next = queue.shift();
    if (next) next();
    else running--;
  }
}

const derive = (password: string, salt: Buffer, N: number, r: number, p: number): Promise<Buffer> =>
  slot(
    () =>
      new Promise((resolve, reject) =>
        crypto.scrypt(password.normalize('NFKC'), salt, KEYLEN, { N, r, p, maxmem: MAXMEM }, (err, key) => (err ? reject(err) : resolve(key))),
      ),
  );

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await derive(password, salt, PARAMS.N, PARAMS.r, PARAMS.p);
  return ['scrypt', PARAMS.N, PARAMS.r, PARAMS.p, salt.toString('base64'), key.toString('base64')].join('$');
}

function parse(hash: string) {
  const [alg, N, r, p, salt, key] = hash.split('$');
  if (alg !== 'scrypt' || !N || !r || !p || !salt || !key) return null;
  const nums = [N, r, p].map(Number);
  if (nums.some((n) => !Number.isInteger(n) || n <= 0)) return null;
  return { N: nums[0]!, r: nums[1]!, p: nums[2]!, salt: Buffer.from(salt, 'base64'), key: Buffer.from(key, 'base64') };
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  const h = parse(hash);
  if (!h || password.length > PASSWORD_MAX) return false;
  const key = await derive(password, h.salt, h.N, h.r, h.p);
  return key.length === h.key.length && crypto.timingSafeEqual(key, h.key);
}

export function needsRehash(hash: string): boolean {
  const h = parse(hash);
  return !h || h.N !== PARAMS.N || h.r !== PARAMS.r || h.p !== PARAMS.p;
}

/** Unknown email and wrong password must cost the same, so timing does not reveal which emails exist. */
let dummy: Promise<string> | undefined;
export async function spendTimeLikeAVerify(password: string): Promise<void> {
  dummy ??= hashPassword(crypto.randomBytes(16).toString('hex'));
  await verifyPassword(password, await dummy);
}

export function checkPasswordPolicy(password: string): string | null {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  return null;
}

export const normalizeEmail = (email: string): string => email.trim().toLowerCase();
export const isEmail = (email: string): boolean => email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);

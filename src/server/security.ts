import crypto from 'node:crypto';

/**
 * The server spawns `claude` and writes under ~/Resumes, and any web page you visit can send requests
 * to localhost (DNS rebinding also defeats loopback-only binding). Three layers:
 *  1. Host must be exactly 127.0.0.1:<port> or localhost:<port>  (blocks DNS rebinding)
 *  2. Origin, when sent, must be one of those origins            (blocks cross-site requests)
 *  3. /api needs the per-launch token embedded in the served page (blocks anything that never loaded the page)
 *
 * Hosted mode keeps layers 1 and 2 against the public hostnames (and requires an Origin on every
 * state-changing request), and replaces layer 3 with a signed-in session (see ./auth).
 */
export interface Guard {
  token: string;
  checkHost(host: string | undefined): boolean;
  /** `method` matters in hosted mode: a request that changes state must say where it came from. */
  checkOrigin(origin: string | undefined, method?: string): boolean;
  checkToken(t: string | null | undefined): boolean;
}

export function createGuard(port: number, token = crypto.randomBytes(24).toString('hex')): Guard {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
  const tokenBuf = Buffer.from(token);
  return {
    token,
    checkHost: (host) => !!host && hosts.has(host.toLowerCase()),
    checkOrigin: (origin) => origin === undefined || origins.has(origin),
    checkToken: (t) => {
      if (!t) return false;
      const b = Buffer.from(t);
      return b.length === tokenBuf.length && crypto.timingSafeEqual(b, tokenBuf);
    },
  };
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const isLoopback = (host: string) => /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host);

/** Hosts Railway sends health checks from. They may reach `/health` and nothing else. */
export const HEALTHCHECK_HOST = 'healthcheck.railway.app';

/** Hosted guard: the public hostnames only, https origins (http only for loopback hosts, for local trials). */
export function createHostedGuard(allowedHosts: string[]): Guard {
  const hosts = new Set(allowedHosts.map((h) => h.toLowerCase()));
  const origins = new Set(allowedHosts.flatMap((h) => [`https://${h.toLowerCase()}`, ...(isLoopback(h) ? [`http://${h.toLowerCase()}`] : [])]));
  return {
    token: '',
    checkHost: (host) => !!host && hosts.has(host.toLowerCase()),
    checkOrigin: (origin, method = 'GET') => (origin === undefined ? SAFE_METHODS.has(method.toUpperCase()) : origins.has(origin)),
    checkToken: () => true, // sessions do this job
  };
}

/** The Host a health probe may use: Railway's probe host, or one of ours (a manual curl against the public domain). */
export const isHealthHost = (host: string | undefined, guard: Guard): boolean =>
  !!host && (host.toLowerCase() === HEALTHCHECK_HOST || guard.checkHost(host));

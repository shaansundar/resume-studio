import type { Handler, Hono, MiddlewareHandler } from 'hono';
import { runAsUser } from '../node/paths';
import { userStorage } from '../node/storage';
import { getResume } from '../node/store';
import type { FsEvent } from '../node/watch';
import type { Auth } from './auth';
import type { HostedConfig } from './config';

export interface HostedDeps {
  auth: Auth;
  config: HostedConfig;
  publish(userId: string, e: FsEvent): void;
}

export type AppVariables = { user: { id: string; email: string } };

/** Features that only make sense on one person's own machine. Hosted mode answers as if they do not exist. */
export const localOnly: Handler = (c) => c.json({ error: 'not-found', message: 'Not available here.' }, 404);

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** The signed-in user for the rest of the request: every `resumeHome()` call below this resolves to their folder. */
export function sessionMiddleware(auth: Auth): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (c, next) => {
    const me = await auth.authenticate(c);
    if (!me) return c.json({ error: 'unauthenticated', message: 'Sign in to continue.' }, 401);
    if (me.renewCookie) c.header('Set-Cookie', me.renewCookie);
    c.set('user', { id: me.id, email: me.email });
    return runAsUser(me.id, () => next());
  };
}

/** Per-user limits on how much a person can store. Deleting is always allowed, so a full account can free space. */
export function quotaMiddleware(config: HostedConfig): MiddlewareHandler {
  return async (c, next) => {
    const path = new URL(c.req.url).pathname;
    if (MUTATING.has(c.req.method) && c.req.method !== 'DELETE' && /^\/api\/(resumes|designs)/.test(path)) {
      const use = userStorage();
      const creates = c.req.method === 'POST' && /^\/api\/resumes(?:\/[^/]+\/fork)?$/.test(path);
      if (creates && use.resumes >= config.maxResumes) {
        return c.json({ error: 'quota', message: `You have reached the limit of ${config.maxResumes} resumes. Delete one to make room.` }, 413);
      }
      if (use.bytes >= config.maxUserBytes) {
        return c.json({ error: 'quota', message: `Your storage is full (${Math.round(config.maxUserBytes / 1024 / 1024)} MB). Delete a resume or old designs to make room.` }, 413);
      }
    }
    await next();
  };
}

const RESUME_PATH = /^\/api\/resumes\/([a-z0-9][a-z0-9-]{0,80})(?:\/(edit|versions\/[^/]+\/restore))?$/;
const DESIGN_PATH = /^\/api\/designs\/([a-z0-9][a-z0-9-]{0,48})$/;

/**
 * Tells this user's other tabs what changed. The server is the only writer in hosted mode, so it reports its
 * own writes (the local watcher does the same job from the file system).
 */
export function publishMiddleware(publish: HostedDeps['publish']): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (c, next) => {
    await next();
    if (!MUTATING.has(c.req.method) || c.res.status >= 400) return;
    const userId = c.get('user')?.id;
    if (!userId) return;
    const path = new URL(c.req.url).pathname;
    try {
      if (c.req.method === 'POST' && (path === '/api/resumes' || /^\/api\/resumes\/[^/]+\/fork$/.test(path))) return publish(userId, { kind: 'library' });
      const r = RESUME_PATH.exec(path);
      if (r && (c.req.method === 'DELETE' || c.req.method === 'PUT' || c.req.method === 'POST')) {
        const slug = r[1]!;
        if (c.req.method === 'DELETE') {
          publish(userId, { kind: 'resume', slug, hash: null });
          return publish(userId, { kind: 'library' });
        }
        if (c.req.method === 'POST' && !r[2]) return; // fork, snapshots, cover letters: the resume itself did not change
        return publish(userId, { kind: 'resume', slug, hash: getResume(slug).hash });
      }
      const d = DESIGN_PATH.exec(path);
      if (d) publish(userId, { kind: 'design', id: d[1]! });
    } catch {
      /* the write succeeded; a missed live update is not worth failing the request */
    }
  };
}

export function applyHosted(app: Hono<{ Variables: AppVariables }>, hosted: HostedDeps): void {
  app.use('/api/*', sessionMiddleware(hosted.auth));
  app.use('/api/*', quotaMiddleware(hosted.config));
  app.use('/api/*', publishMiddleware(hosted.publish));
}

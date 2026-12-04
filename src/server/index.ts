import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { getRequestListener } from '@hono/node-server';
import { isHosted } from '../node/mode';
import { REPO_ROOT, dataRoot } from '../node/paths';
import { closeBrowser } from '../node/chrome';
import { purgeOldTrash } from '../node/storage';
import { ensureHome, seedIfEmpty } from '../node/store';
import { watchFiles } from '../node/watch';
import { createApp } from './app';
import { createAuth, type Auth } from './auth';
import { loadHostedConfig, type HostedConfig } from './config';
import { EventHub, LOCAL_KEY } from './events';
import { createGuard, createHostedGuard, isHealthHost, type Guard } from './security';

export const DEFAULT_PORT = 8891;
const WEB_DIST = path.join(REPO_ROOT, 'dist', 'web');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.json': 'application/json', '.map': 'application/json',
};

/** The token reaches the page as a global; the page sends it back on every /api call. (Local mode only: hosted mode uses sessions.) */
const injectToken = (html: string, token: string) => html.replace('</head>', `<script>window.__RS__=${JSON.stringify({ token })}</script></head>`);

/** `'sha256-…'` source for each inline script in the built page, so the CSP can say `script-src 'self'` and still allow them. */
export function inlineScriptHashes(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    out.push(`'sha256-${crypto.createHash('sha256').update(m[1]!).digest('base64')}'`);
  }
  return out;
}

/** The page loads only from its own origin. Inline styles stay allowed (CodeMirror and the preview frame write style elements). */
export function hostedCsp(scriptHashes: string[]): string {
  return [
    "default-src 'self'",
    `script-src 'self' ${scriptHashes.join(' ')}`.trim(),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ');
}

export interface RunningServer {
  url: string;
  port: number;
  /** Per-launch API token (local mode: in-process callers and tests; browsers get it from the served page). Empty in hosted mode. */
  token: string;
  close(): Promise<void>;
}

export interface StartOptions {
  port?: number;
  dev?: boolean;
  host?: string;
  /** Hosted mode reads these from the environment; tests inject their own. */
  hosted?: { config?: HostedConfig; auth?: Auth };
}

export async function startServer(opts: StartOptions = {}): Promise<RunningServer> {
  const hostedMode = isHosted();
  if (hostedMode && opts.dev) throw new Error('Dev mode is for local use; it cannot run in hosted mode.');
  const config = hostedMode ? (opts.hosted?.config ?? loadHostedConfig()) : null;
  const port = opts.port ?? config?.port ?? Number(process.env.RESUME_PORT ?? DEFAULT_PORT);
  const host = opts.host ?? config?.host ?? '127.0.0.1';
  const hub = new EventHub();

  let auth: Auth | undefined;
  let stopWatch = () => {};
  let stopMaintenance = () => {};
  if (config) {
    auth = opts.hosted?.auth ?? (await createAuth(config));
    fs.mkdirSync(path.join(dataRoot(), 'users'), { recursive: true });
    const stopAuthMaintenance = auth.startMaintenance();
    const trashDays = Number(process.env.TRASH_DAYS ?? 14);
    const purge = () => void Promise.resolve().then(() => purgeOldTrash(trashDays)).catch((e) => console.error('trash purge failed:', e.message));
    purge();
    const t = setInterval(purge, 3600_000);
    t.unref();
    stopMaintenance = () => (stopAuthMaintenance(), clearInterval(t));
  } else {
    ensureHome();
    seedIfEmpty();
    stopWatch = watchFiles((e) => hub.publish(LOCAL_KEY, e));
  }

  const guard: Guard = config ? createHostedGuard(config.allowedHosts) : createGuard(port);
  const app = createApp({
    guard,
    dev: opts.dev,
    subscribe: (key, fn) => hub.subscribe(key, fn),
    hosted: config && auth ? { auth, config, publish: (userId, e) => hub.publish(userId, e) } : undefined,
  });
  const honoListener = getRequestListener(app.fetch);

  let vite: import('vite').ViteDevServer | null = null;
  let csp = '';
  if (opts.dev) {
    const { createServer } = await import('vite');
    vite = await createServer({
      configFile: path.join(REPO_ROOT, 'vite.config.ts'),
      appType: 'custom',
      server: { middlewareMode: true, hmr: { port: port + 1 } },
      plugins: [{ name: 'rs-token', transformIndexHtml: (html) => injectToken(html, guard.token) }],
    });
  } else if (!fs.existsSync(path.join(WEB_DIST, 'index.html'))) {
    console.error('The web app is not built yet. Run `pnpm build:web` (or use `pnpm dev`).');
  } else if (config) {
    csp = hostedCsp(inlineScriptHashes(fs.readFileSync(path.join(WEB_DIST, 'index.html'), 'utf8')));
  }
  if (config && !csp) csp = hostedCsp([]);

  const isApiPath = (p: string) => p.startsWith('/api/') || p.startsWith('/fonts') || p === '/render-bundle.js' || p === '/preview-frame';

  function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string) {
    let rel: string;
    try {
      rel = path.normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '');
    } catch {
      return void (res.statusCode = 400, res.end());
    }
    let file = path.join(WEB_DIST, rel);
    if (!file.startsWith(WEB_DIST)) return void (res.statusCode = 403, res.end());
    const exists = fs.existsSync(file) && fs.statSync(file).isFile();
    if (!exists) file = path.join(WEB_DIST, 'index.html'); // SPA fallback
    if (!fs.existsSync(file)) return void (res.statusCode = 503, res.end('Web app not built. Run `pnpm build:web`.'));
    const ext = path.extname(file);
    res.setHeader('Content-Type', MIME[ext] ?? 'application/octet-stream');
    if (path.basename(file) === 'index.html') {
      res.setHeader('Cache-Control', 'no-store');
      const html = fs.readFileSync(file, 'utf8');
      res.end(config ? html : injectToken(html, guard.token));
    } else {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      fs.createReadStream(file).pipe(res);
    }
  }

  function setHostedHeaders(req: http.IncomingMessage, res: http.ServerResponse) {
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (String(req.headers['x-forwarded-proto']).split(',')[0]?.trim() === 'https') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  }

  /** Liveness for the platform: the database answers and the volume is writable. Reveals nothing else. */
  async function health(res: http.ServerResponse) {
    const checks: Record<string, boolean> = {};
    if (auth) {
      checks.database = await Promise.race([auth.ping().then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 3000))]).catch(() => false);
      try {
        fs.accessSync(path.join(dataRoot(), 'users'), fs.constants.W_OK);
        checks.volume = true;
      } catch {
        checks.volume = false;
      }
    }
    const ok = Object.values(checks).every(Boolean);
    res.statusCode = ok ? 200 : 503;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify({ ok, ...checks }));
  }

  const server = http.createServer(async (req, res) => {
    if (config) setHostedHeaders(req, res);
    const pathname = new URL(req.url ?? '/', 'http://x').pathname;
    // The health probe comes from the platform's own host; it may reach /health and nothing else.
    if (pathname === '/health') {
      if (!isHealthHost(req.headers.host, guard)) return void (res.statusCode = 403, res.end('Forbidden'));
      return void (await health(res));
    }
    // layers 1 + 2 apply to every request, including the page itself (DNS rebinding)
    if (!guard.checkHost(req.headers.host) || !guard.checkOrigin(req.headers.origin, req.method)) {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'text/plain');
      return void res.end('Forbidden');
    }
    if (isApiPath(pathname)) return void honoListener(req, res);
    if (vite) {
      return void vite.middlewares(req, res, async () => {
        try {
          const raw = fs.readFileSync(path.join(REPO_ROOT, 'web', 'index.html'), 'utf8');
          const html = await vite!.transformIndexHtml(req.url ?? '/', raw);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(html);
        } catch (e) {
          res.statusCode = 500;
          res.end(String(e));
        }
      });
    }
    serveStatic(req, res, pathname);
  });
  if (config) {
    // Longer than the platform proxy's idle timeout, or it reuses a connection we just closed.
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 66_000;
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    token: guard.token,
    async close() {
      stopWatch();
      stopMaintenance();
      await vite?.close();
      // Live-update streams never end by themselves, so a restart would wait on them forever.
      const closed = new Promise<void>((r) => server.close(() => r()));
      server.closeIdleConnections();
      const force = setTimeout(() => server.closeAllConnections(), 2000);
      await closed;
      clearTimeout(force);
      await auth?.close();
      await closeBrowser();
    },
  };
}

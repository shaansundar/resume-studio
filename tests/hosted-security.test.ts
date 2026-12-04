import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../src/node/paths';
import { closeBrowser } from '../src/node/chrome';
import { hostedCsp, inlineScriptHashes } from '../src/server';
import { createHostedGuard } from '../src/server/security';
import { loadHostedConfig, ConfigError } from '../src/server/config';
import { PUBLIC_HOST, bootHosted, type Client, type Hosted } from './hosted-helpers';

let h: Hosted;
let user: Client;
const base = { 'x-forwarded-proto': 'https' };

beforeAll(async () => {
  h = await bootHosted();
  user = h.client();
  await user.signup('sec@example.com');
});
afterAll(async () => {
  await h.close();
  await closeBrowser();
});

describe('Host and Origin', () => {
  it('serves only the public hostnames, to everyone, including the page itself', async () => {
    for (const p of ['/', '/api/state', '/api/auth/me', '/fonts.css', '/preview-frame', '/render-bundle.js']) {
      const res = await h.req('GET', p, { headers: { host: 'evil.example', ...base } });
      expect(res.status, p).toBe(403);
    }
    expect((await h.req('GET', '/api/auth/me', { headers: base })).status).toBe(200);
    expect((await h.req('GET', '/', { headers: { host: PUBLIC_HOST.toUpperCase(), ...base } })).status).not.toBe(403);
  });

  it('rejects a foreign Origin on any method, and a missing one on anything that changes state', async () => {
    expect((await user.req('GET', '/api/state', undefined, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await user.req('POST', '/api/resumes', { title: 'x' }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await user.req('POST', '/api/resumes', { title: 'x' }, { origin: `http://${PUBLIC_HOST}` })).status).toBe(403); // http is not our origin
    // cookie present, but no Origin (e.g. a script or an old form post): refused
    const cookie = [...user.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const noOrigin = await h.req('POST', '/api/resumes', { body: { title: 'x' }, headers: { ...base, cookie } });
    expect(noOrigin.status).toBe(403);
    // reading without an Origin is how a browser loads a page: allowed
    const read = await h.req('GET', '/api/state', { headers: { ...base, cookie } });
    expect(read.status).toBe(200);
  });

  it('does not accept the local-mode token as a login', async () => {
    const anon = h.client();
    const res = await anon.req('GET', '/api/state', undefined, { 'x-rs-token': 'anything' });
    expect(res.status).toBe(401);
    expect((await anon.req('GET', '/api/events?t=anything')).status).toBe(401);
  });
});

describe('health probe', () => {
  it('answers Railway’s probe host on /health only', async () => {
    const ok = await h.req('GET', '/health', { headers: { host: 'healthcheck.railway.app' } });
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual({ ok: true, database: true, volume: true });
    for (const p of ['/', '/api/state', '/api/auth/me', '/preview-frame', '/fonts.css']) {
      expect((await h.req('GET', p, { headers: { host: 'healthcheck.railway.app' } })).status, p).toBe(403);
    }
    expect((await h.req('GET', '/health', { headers: { host: PUBLIC_HOST } })).status).toBe(200);
    expect((await h.req('GET', '/health', { headers: { host: 'evil.example' } })).status).toBe(403);
  });

  it('reports 503 when the database is down', async () => {
    const real = h.auth.ping;
    h.auth.ping = async () => {
      throw new Error('down');
    };
    try {
      const res = await h.req('GET', '/health', { headers: { host: 'healthcheck.railway.app' } });
      expect(res.status).toBe(503);
      expect(res.json.database).toBe(false);
    } finally {
      h.auth.ping = real;
    }
  });
});

describe('response headers and the page', () => {
  it('sets a strict content policy, no sniffing, no foreign framing, and HSTS behind https', async () => {
    const res = await h.req('GET', '/', { headers: base });
    const csp = String(res.headers['content-security-policy']);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'self'");
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['strict-transport-security']).toMatch(/max-age=\d+/);
    const plain = await h.req('GET', '/');
    expect(plain.headers['strict-transport-security']).toBeUndefined(); // not over https: no HSTS
  });

  it('carries the same policy on API and frame responses', async () => {
    const api = await user.req('GET', '/api/state');
    expect(api.headers['content-security-policy']).toContain("default-src 'self'");
    const frame = await h.req('GET', '/preview-frame', { headers: base });
    expect(frame.status).toBe(200);
    expect(frame.headers['content-security-policy']).toContain("frame-ancestors 'self'");
  });

  it('serves the built page without the local API token, and allows exactly its inline scripts', async () => {
    const built = path.join(REPO_ROOT, 'dist', 'web', 'index.html');
    if (!fs.existsSync(built)) return; // run `pnpm build:web` to cover this
    const res = await h.req('GET', '/some/deep/link', { headers: base }); // SPA fallback
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('__RS__');
    const hashes = inlineScriptHashes(res.text);
    expect(hashes.length).toBeGreaterThan(0); // the theme script
    for (const hash of hashes) expect(String(res.headers['content-security-policy'])).toContain(hash);
    expect(hostedCsp(hashes)).toContain(hashes[0]!);
  });

  it('keeps the export report header small enough for a proxy', async () => {
    const slug = (await user.req('GET', '/api/state')).json.resumes[0].slug;
    const res = await user.req('POST', `/api/export/${slug}/pdf?force=1`);
    expect(res.status).toBe(200);
    expect(res.text.startsWith('%PDF')).toBe(true);
    const report = String(res.headers['x-rs-report']);
    expect(report.length).toBeGreaterThan(10);
    expect(report.length).toBeLessThan(6500);
    expect(JSON.parse(Buffer.from(report, 'base64').toString()).pass).toBeDefined();
  });
});

describe('startup configuration', () => {
  const good = { RAILWAY_PUBLIC_DOMAIN: 'app.up.railway.app', DATABASE_URL: 'postgres://x', OPENCODE_API_KEY: 'k', SIGNUP_INVITE_CODE: 'long-enough-code', RESUME_DATA_DIR: '/tmp/x' };

  it('reads a complete environment', () => {
    const c = loadHostedConfig({ ...good, PORT: '8080', TRUST_PROXY_HOPS: '2', AI_DAILY_LIMIT_PER_USER: '7' });
    expect(c.port).toBe(8080);
    expect(c.host).toBe('0.0.0.0');
    expect(c.allowedHosts).toEqual(['app.up.railway.app']);
    expect(c.trustProxyHops).toBe(2);
    expect(c.aiDailyLimit).toBe(7);
  });

  it('merges every configured hostname and strips schemes and paths', () => {
    const c = loadHostedConfig({ ...good, RESUME_PUBLIC_HOST: 'https://resume.example.com/', RESUME_ALLOWED_HOSTS: 'Alt.Example.com, localhost:8891' });
    expect(c.allowedHosts).toEqual(['app.up.railway.app', 'resume.example.com', 'alt.example.com', 'localhost:8891']);
  });

  it('refuses to start without the database, the API key, an invite code, a volume or a host, and names all of them', () => {
    try {
      loadHostedConfig({});
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      const msg = (e as Error).message;
      for (const word of ['public host', 'DATABASE_URL', 'OPENCODE_API_KEY', 'SIGNUP_INVITE_CODE', 'RAILWAY_VOLUME_MOUNT_PATH']) expect(msg).toContain(word);
    }
    expect(() => loadHostedConfig({ ...good, SIGNUP_INVITE_CODE: 'short' })).toThrow(/SIGNUP_INVITE_CODE/);
    expect(loadHostedConfig({ ...good, RESUME_DATA_DIR: undefined, RAILWAY_VOLUME_MOUNT_PATH: '/data' }).allowedHosts).toHaveLength(1); // a Railway volume is enough
  });
});

describe('the hosted guard on its own', () => {
  it('allows https origins of the allowed hosts, and http only for loopback trials', () => {
    const g = createHostedGuard(['app.example.com', 'localhost:8891']);
    expect(g.checkOrigin('https://app.example.com', 'POST')).toBe(true);
    expect(g.checkOrigin('http://app.example.com', 'POST')).toBe(false);
    expect(g.checkOrigin('http://localhost:8891', 'POST')).toBe(true);
    expect(g.checkOrigin(undefined, 'GET')).toBe(true);
    expect(g.checkOrigin(undefined, 'PUT')).toBe(false);
    expect(g.checkOrigin('null', 'GET')).toBe(false);
    expect(g.checkHost('app.example.com.evil.test')).toBe(false);
  });
});

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { connectPglite, createAuth, type Auth } from '../src/server/auth';
import type { HostedConfig } from '../src/server/config';
import { startServer, type RunningServer } from '../src/server';

export const PUBLIC_HOST = 'resume.test';
export const INVITE = 'let-me-in-please';
export const PASSWORD = 'correct horse battery';

export interface Hosted {
  srv: RunningServer;
  /** The port it listens on. A browser can reach it at http://localhost:<port> (allowed as a host). */
  port: number;
  auth: Auth;
  config: HostedConfig;
  dataDir: string;
  /** A browser-like client: keeps its own cookies. */
  client(ip?: string): Client;
  /** A bare request with an explicit Host header and no cookies. */
  req(method: string, path: string, opts?: { body?: unknown; headers?: Record<string, string> }): Promise<Res>;
  close(): Promise<void>;
}

export interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  json: any;
}

export interface Client {
  req(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Res>;
  signup(email: string, password?: string, invite?: string): Promise<Res>;
  login(email: string, password?: string): Promise<Res>;
  cookies: Map<string, string>;
  /** Open the live-update stream; returns what has arrived so far and a way to stop. */
  events(): Promise<{ received: string[]; close(): void; ready: Promise<void> }>;
}

export async function bootHosted(overrides: Partial<HostedConfig> = {}): Promise<Hosted> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-hosted-'));
  process.env.RESUME_MODE = 'hosted';
  process.env.RESUME_DATA_DIR = dataDir;
  const port = 20_000 + Math.floor(Math.random() * 5000);
  const config: HostedConfig = {
    port: 0,
    host: '127.0.0.1',
    allowedHosts: [PUBLIC_HOST, `localhost:${port}`],
    databaseUrl: 'pglite',
    opencodeApiKey: 'test-key',
    inviteCode: INVITE,
    trustProxyHops: 1,
    aiDailyLimit: 100,
    maxResumes: 50,
    maxUserBytes: 25 * 1024 * 1024,
    sessionDays: 30,
    ...overrides,
  };
  const db = await connectPglite();
  const auth = await createAuth(config, db);
  const srv = await startServer({ port, hosted: { config, auth } });

  const raw = (method: string, p: string, opts: { body?: unknown; headers?: Record<string, string> } = {}): Promise<Res> =>
    new Promise((resolve, reject) => {
      const data = opts.body === undefined ? undefined : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
      const r = http.request(
        { host: '127.0.0.1', port, method, path: p, headers: { host: PUBLIC_HOST, ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}), ...opts.headers } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let json: any;
            try {
              json = JSON.parse(text);
            } catch {
              /* not json */
            }
            resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
          });
        },
      );
      r.on('error', reject);
      if (data) r.write(data);
      r.end();
    });

  let nextIp = 1;
  const client = (ip = `10.${(nextIp >> 8) & 255}.${nextIp++ & 255}.1`): Client => {
    const cookies = new Map<string, string>();
    const jar = () => [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const absorb = (res: Res) => {
      for (const line of ([] as string[]).concat(res.headers['set-cookie'] ?? [])) {
        const [pair, ...attrs] = line.split(';');
        const i = pair!.indexOf('=');
        const name = pair!.slice(0, i);
        const value = pair!.slice(i + 1);
        if (attrs.some((a) => /^\s*max-age=0\s*$/i.test(a)) || value === '') cookies.delete(name);
        else cookies.set(name, value);
      }
    };
    const base = { 'x-forwarded-proto': 'https', 'x-forwarded-for': ip, origin: `https://${PUBLIC_HOST}` };
    const c: Client = {
      cookies,
      async req(method, p, body, headers) {
        const res = await raw(method, p, { body, headers: { ...base, ...(cookies.size ? { cookie: jar() } : {}), ...headers } });
        absorb(res);
        return res;
      },
      signup: (email, password = PASSWORD, invite = INVITE) => c.req('POST', '/api/auth/signup', { email, password, inviteCode: invite }),
      login: (email, password = PASSWORD) => c.req('POST', '/api/auth/login', { email, password }),
      events() {
        return new Promise((resolve, reject) => {
          const received: string[] = [];
          let markReady!: () => void;
          const ready = new Promise<void>((r) => (markReady = r));
          const r = http.request(
            { host: '127.0.0.1', port, method: 'GET', path: '/api/events', headers: { host: PUBLIC_HOST, ...base, cookie: jar() } },
            (res) => {
              res.setEncoding('utf8');
              res.on('data', (d: string) => {
                received.push(d);
                if (d.includes('event: hello')) markReady();
              });
              resolve({ received, close: () => r.destroy(), ready });
            },
          );
          r.on('error', (e) => (r.destroyed ? undefined : reject(e)));
          r.end();
        });
      },
    };
    return c;
  };

  return {
    srv,
    port,
    auth,
    config,
    dataDir,
    client,
    req: raw,
    async close() {
      await srv.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

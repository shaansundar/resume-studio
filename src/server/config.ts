/** Everything hosted mode reads from the environment, validated once at startup. */
export interface HostedConfig {
  port: number;
  host: string;
  /** Hostnames the app answers to (with a port when it is not the default). */
  allowedHosts: string[];
  databaseUrl: string;
  opencodeApiKey: string;
  /** Registration needs this code. */
  inviteCode: string;
  /** Proxies in front of the app; the client IP is that many entries from the right of X-Forwarded-For. */
  trustProxyHops: number;
  aiDailyLimit: number;
  maxResumes: number;
  maxUserBytes: number;
  /** Session length, in days. */
  sessionDays: number;
}

export class ConfigError extends Error {
  constructor(public problems: string[]) {
    super(`Hosted mode is not configured:\n- ${problems.join('\n- ')}`);
    this.name = 'ConfigError';
  }
}

const int = (v: string | undefined, fallback: number, min = 0): number => {
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : fallback;
};

const hostList = (v: string | undefined): string[] =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .filter(Boolean);

/** Reads and checks the hosted configuration. Throws one ConfigError that names everything that is missing. */
export function loadHostedConfig(env: NodeJS.ProcessEnv = process.env): HostedConfig {
  const problems: string[] = [];
  const allowedHosts = [...new Set([...hostList(env.RAILWAY_PUBLIC_DOMAIN), ...hostList(env.RESUME_PUBLIC_HOST), ...hostList(env.RESUME_ALLOWED_HOSTS)])];
  if (!allowedHosts.length) problems.push('No public host: set RAILWAY_PUBLIC_DOMAIN (Railway does) or RESUME_PUBLIC_HOST / RESUME_ALLOWED_HOSTS.');
  if (!env.DATABASE_URL) problems.push('DATABASE_URL is missing (reference the Railway Postgres service).');
  if (!env.OPENCODE_API_KEY) problems.push('OPENCODE_API_KEY is missing (the AI features have no other provider in hosted mode).');
  if (!env.SIGNUP_INVITE_CODE || env.SIGNUP_INVITE_CODE.length < 8) problems.push('SIGNUP_INVITE_CODE must be set, at least 8 characters.');
  if (!env.RESUME_DATA_DIR && !env.RAILWAY_VOLUME_MOUNT_PATH) {
    problems.push('No data folder: attach a Railway volume (it sets RAILWAY_VOLUME_MOUNT_PATH) or set RESUME_DATA_DIR.');
  }
  if (problems.length) throw new ConfigError(problems);
  return {
    port: int(env.PORT ?? env.RESUME_PORT, 8891, 1),
    host: env.RESUME_HOST || '0.0.0.0',
    allowedHosts,
    databaseUrl: env.DATABASE_URL!,
    opencodeApiKey: env.OPENCODE_API_KEY!,
    inviteCode: env.SIGNUP_INVITE_CODE!,
    trustProxyHops: int(env.TRUST_PROXY_HOPS, 1),
    aiDailyLimit: int(env.AI_DAILY_LIMIT_PER_USER, 100),
    maxResumes: int(env.MAX_RESUMES_PER_USER, 50, 1),
    maxUserBytes: int(env.MAX_USER_BYTES, 25 * 1024 * 1024, 1024),
    sessionDays: int(env.SESSION_DAYS, 30, 1),
  };
}

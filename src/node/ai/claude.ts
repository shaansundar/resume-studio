import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CHOICES, ModelChoiceSchema, type ModelChoice } from '../../core/ai-models';
import { isHosted } from '../mode';
import { resumeHome } from '../paths';

/**
 * The AI runs on the user's own Claude Code login: no API key. One process per request, isolated from this
 * machine's config (measured in docs/decisions.md): --safe-mode (no hooks, MCP servers, CLAUDE.md or skills),
 * --tools "" (the model can only return text), a neutral working directory, the prompt on stdin.
 */

export type Lane = 'fast' | 'deep';

export class AiError extends Error {
  constructor(
    message: string,
    public code: 'not-found' | 'failed' | 'timeout' | 'aborted' | 'bad-output' | 'busy',
  ) {
    super(message);
    this.name = 'AiError';
  }
}

/** Which backend runs the Copilot. `claude` is Claude Code, `agy` is Antigravity (see agy.ts), `opencode` is the OpenCode HTTP API (see opencode.ts; the only one in hosted mode). */
export type Provider = 'claude' | 'agy' | 'opencode';
export const PROVIDERS: readonly Provider[] = ['claude', 'agy', 'opencode'];

export interface AiSettings {
  provider: Provider;
  /** Claude Code models. The LinkedIn page reader always uses `fastModel`: it needs Claude in Chrome whatever the provider is. */
  fastModel: string;
  deepModel: string;
  /** Antigravity models. */
  agyFastModel: string;
  agyDeepModel: string;
  /** OpenCode: a model from the catalog (src/core/ai-models.ts) and an effort level it accepts, per lane. */
  opencodeFast: ModelChoice;
  opencodeDeep: ModelChoice;
}
export const DEFAULT_AI_SETTINGS: AiSettings = {
  provider: 'claude',
  fastModel: 'haiku',
  deepModel: 'opus',
  agyFastModel: 'gemini-4-hydrogen-low',
  agyDeepModel: 'gemini-4-carbon-low', // measured: tailoring 21 s; carbon-medium took 112 s, hydrogen-medium 30 s
  opencodeFast: DEFAULT_CHOICES.fast,
  opencodeDeep: DEFAULT_CHOICES.deep,
};
/** A model id or alias. It must not start with "-", or a hand-edited settings file could pass a flag in its place. */
export const MODEL_ID = /^[A-Za-z0-9][\w.\-\[\]]{0,79}$/;

const settingsFile = () => path.join(resumeHome(), 'settings.json');

export function readSettings(): { ai: AiSettings } {
  const ai: AiSettings = { ...DEFAULT_AI_SETTINGS };
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')).ai ?? {};
    if (PROVIDERS.includes(raw.provider)) ai.provider = raw.provider;
    for (const k of ['fastModel', 'deepModel', 'agyFastModel', 'agyDeepModel'] as const) if (typeof raw[k] === 'string' && MODEL_ID.test(raw[k])) ai[k] = raw[k];
    for (const k of ['opencodeFast', 'opencodeDeep'] as const) {
      const choice = ModelChoiceSchema.safeParse(raw[k]); // a hand-edited file cannot name a model outside the catalog
      if (choice.success) ai[k] = choice.data;
    }
  } catch {
    /* missing or unreadable: defaults */
  }
  if (isHosted()) ai.provider = 'opencode'; // hosted mode has no other backend, whatever the file says
  return { ai };
}

export function writeSettings(s: { ai: Partial<AiSettings> }): { ai: AiSettings } {
  const next = { ai: { ...readSettings().ai, ...s.ai } };
  fs.mkdirSync(resumeHome(), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(next, null, 2));
  return next;
}

let neutralCwd: string | null = null;
export const cwd = () => (neutralCwd ??= fs.mkdtempSync(path.join(os.tmpdir(), 'resume-studio-ai-')));

export const bin = () => process.env.CLAUDE_BIN || 'claude';

export interface RunOptions {
  system: string;
  prompt: string;
  lane: Lane;
  schema: object;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface RunResult<T> {
  data: T;
  ms: number;
  costUsd?: number;
}

/** Run one structured request. The model's reply is validated against `schema` by the CLI itself. */
export function runClaudeJson<T>(o: RunOptions): Promise<RunResult<T>> {
  const settings = readSettings().ai;
  const model = o.lane === 'deep' ? settings.deepModel : settings.fastModel;
  const args = ['-p', '--safe-mode', '--tools', '', '--no-session-persistence', '--system-prompt', o.system, '--model', model, '--output-format', 'json', '--json-schema', JSON.stringify(o.schema)];
  const timeout = o.timeoutMs ?? (o.lane === 'deep' ? 300_000 : 120_000);
  const started = Date.now();

  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) return reject(new AiError('Cancelled.', 'aborted'));
    const child = spawn(bin(), args, { cwd: cwd(), stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
    let out = '';
    let err = '';
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      done(() => reject(new AiError(`The AI took longer than ${Math.round(timeout / 1000)} seconds. Try again, or switch to a faster model in settings.`, 'timeout')));
    }, timeout);
    const onAbort = () => {
      child.kill('SIGTERM');
      done(() => reject(new AiError('Cancelled.', 'aborted')));
    };
    o.signal?.addEventListener('abort', onAbort);

    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e: NodeJS.ErrnoException) =>
      done(() => reject(e.code === 'ENOENT' ? new AiError('Claude Code is not installed or not on PATH. Install it and sign in once by running `claude`, or set CLAUDE_BIN.', 'not-found') : new AiError(e.message, 'failed'))),
    );
    child.on('close', (code) =>
      done(() => {
        let parsed: any;
        try {
          parsed = JSON.parse(out);
        } catch {
          return reject(new AiError(err.trim().split('\n').slice(-3).join(' ') || `claude exited with code ${code} and no JSON output.`, 'failed'));
        }
        if (parsed.is_error || (code !== 0 && parsed.structured_output === undefined)) {
          const msg = String(parsed.result ?? err ?? 'The AI request failed.').slice(0, 400);
          return reject(new AiError(/log(?:ged)? ?in|sign ?in|auth|credential/i.test(msg) ? `${msg} (run \`claude\` once in a terminal to sign in)` : msg, 'failed'));
        }
        let data = parsed.structured_output;
        if (data === undefined && typeof parsed.result === 'string') {
          try {
            data = JSON.parse(parsed.result);
          } catch {
            return reject(new AiError('The AI answered, but not in the expected format. Try again.', 'bad-output'));
          }
        }
        if (data === undefined) return reject(new AiError('The AI returned no result.', 'bad-output'));
        resolve({ data: data as T, ms: Date.now() - started, costUsd: parsed.total_cost_usd });
      }),
    );
    child.stdin.on('error', () => {});
    child.stdin.end(o.prompt);
  });
}

/** Is the CLI there? Used to show a friendly setup message instead of a failed request. */
export function claudeStatus(): Promise<{ available: boolean; version?: string; error?: string }> {
  return new Promise((resolve) => {
    const child = spawn(bin(), ['--version'], { cwd: cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('error', () => resolve({ available: false, error: 'Claude Code is not installed or not on PATH.' }));
    child.on('close', (code) => resolve(code === 0 ? { available: true, version: out.trim() } : { available: false, error: 'Claude Code did not respond.' }));
  });
}

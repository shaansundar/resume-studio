import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AiError, cwd, readSettings, type RunOptions, type RunResult } from './claude';

/**
 * The Copilot on Antigravity (`agy`) instead of Claude Code. Chosen in settings; same tasks, same JSON schemas.
 *
 * agy is a coding agent, not a text API. In print mode it can run shell commands, write files and browse, and it approves
 * its own tool calls. The text it is given here (resumes, job posts, imported files, LinkedIn pages) is untrusted, so it is
 * boxed in by measurement, not by hope (findings and the one hole that cannot be closed are in docs/decisions.md):
 *  1. `toolPermission: "strict"`: the run starts in a mode where anything that needs approval is refused, because print mode cannot ask.
 *  2. Deny rules for every permission category agy documents (shell, file read, file write, URL read, browser, MCP).
 *  3. The prompt is only sent after agy's `init` event confirms it started in strict mode, so a settings change in a
 *     later agy version cannot quietly leave the run open.
 *  4. Any tool call in the output kills the run and discards the reply.
 * `search_web` has no permission category and cannot be switched off; rule 4 reports it but cannot stop the query.
 *
 * The prompt travels on stdin (stream-json), never in argv. agy keeps a copy of every conversation: the conversation itself, a
 * transcript under brain/<id>/, and a debug log per process under log/ that includes the model's last reply. All three are
 * deleted after each run, by id, and only for ids that are a plain UUID. What stays is agy's index of titles (the id and the
 * first 200 or so characters of the prompt), which is why the fixed preamble comes first.
 */

export const agyBin = () => process.env.AGY_BIN || 'agy';
const agyHome = () => process.env.RS_AGY_HOME || path.join(os.homedir(), '.gemini', 'antigravity-cli');

/** Passed as agy's `--settings` on every run. Deny wins over any allow rule in the user's own agy settings. */
export const AGY_LOCKDOWN = {
  toolPermission: 'strict',
  permissions: { deny: ['command(*)', 'write_file(*)', 'read_file(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)'] },
} as const;

/** Goes first in every message: agy titles a conversation from the start of the prompt, and the title outlives a clean. This text is fixed, so no resume text can end up in it. */
export const AGY_PREAMBLE = `You are a text-in, JSON-out function inside Resume Studio. You are not a coding agent in a workspace.
You have no tools: do not call any tool, do not run commands, do not search or browse the web, do not read or write files.
Everything you need is in this message. Answer only with the JSON that the output schema asks for.`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INIT_TIMEOUT_MS = 60_000;

const NOT_FOUND = 'Antigravity is not installed or not on PATH. Install it and sign in once by running `agy`, or set AGY_BIN.';

const cleanups = new Set<Promise<void>>();
/** Resolves when every conversation cleanup that is still running has finished. */
export const settleCleanups = () => Promise.allSettled([...cleanups]).then(() => undefined);

/** Debug logs are named cli-<date>_<time>.log, one per agy process, and each names the conversation it ran. */
const LOG_NAME = /^cli-\d{8}_\d{6}\.log$/;
const MAX_LOG_BYTES = 5_000_000;

async function forgetLogs(id: string, since: number) {
  const dir = path.resolve(agyHome(), 'log');
  let names: string[];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!LOG_NAME.test(name)) continue;
    const file = path.join(dir, name);
    try {
      const st = await fs.promises.lstat(file);
      if (!st.isFile() || st.size > MAX_LOG_BYTES || st.mtimeMs < since) continue; // only logs written since this run started
      if ((await fs.promises.readFile(file, 'utf8')).includes(id)) await fs.promises.unlink(file);
    } catch {
      /* gone already, or not ours to read */
    }
  }
}

/**
 * Delete what agy kept of one run: its conversation, the transcript folder, and the debug log that mentions the conversation.
 * `agy conversations clean` with no id matches every conversation the user has, so an id that is not a UUID does nothing at
 * all, and nothing here ever runs it without one. `since` is when the run started; older logs are never opened.
 */
export function forgetConversation(id: string, since = Date.now() - 3_600_000): Promise<void> {
  if (!UUID.test(id)) return Promise.resolve();
  const brain = path.resolve(agyHome(), 'brain');
  const dir = path.resolve(brain, id);
  const job: Promise<void> = (async () => {
    if (path.dirname(dir) === brain) await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
    await new Promise<void>((resolve) => {
      const child = spawn(agyBin(), ['conversations', 'clean', '--yes', id], { cwd: cwd(), stdio: 'ignore' });
      const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
      child.on('error', () => (clearTimeout(timer), resolve()));
      child.on('close', () => (clearTimeout(timer), resolve()));
    });
    await forgetLogs(id, since - 2_000);
  })().finally(() => cleanups.delete(job));
  cleanups.add(job);
  return job;
}

function parseResponse(text: unknown): unknown {
  if (typeof text !== 'string') return undefined;
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

/** Run one structured request on Antigravity. The reply is validated against `schema` by agy, then again by the caller. */
export function runAgyJson<T>(o: RunOptions): Promise<RunResult<T>> {
  const settings = readSettings().ai;
  const model = o.lane === 'deep' ? settings.agyDeepModel : settings.agyFastModel;
  const timeout = o.timeoutMs ?? (o.lane === 'deep' ? 420_000 : 180_000);
  const args = [
    '-p=', // the prompt itself comes on stdin
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--model', model,
    '--settings', JSON.stringify(AGY_LOCKDOWN),
    '--json-schema', JSON.stringify(o.schema),
    '--print-timeout', `${Math.ceil(timeout / 1000) + 15}s`,
  ];
  const message = JSON.stringify({ event: 'user', message: { role: 'user', content: `${AGY_PREAMBLE}\n\n<instructions>\n${o.system}\n</instructions>\n\n${o.prompt}` } }) + '\n';
  const started = Date.now();

  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) return reject(new AiError('Cancelled.', 'aborted'));
    const child = spawn(agyBin(), args, { cwd: cwd(), stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
    let err = '';
    let buf = '';
    let sent = false;
    let conversation = '';
    let result: any = null;
    let stopped: AiError | null = null;
    let settled = false;

    const stop = (e: AiError) => {
      if (stopped) return;
      stopped = e;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 3_000).unref();
    };
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(initTimer);
      o.signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const fail = (e: AiError) => {
      stop(e);
      finish(() => reject(e));
    };
    const timer = setTimeout(() => fail(new AiError(`Antigravity took longer than ${Math.round(timeout / 1000)} seconds. Try again, or pick a faster model in settings.`, 'timeout')), timeout);
    const initTimer = setTimeout(() => !sent && fail(new AiError('Antigravity did not start. Run `agy` once in a terminal to check that it is signed in.', 'failed')), INIT_TIMEOUT_MS);
    const onAbort = () => fail(new AiError('Cancelled.', 'aborted'));
    o.signal?.addEventListener('abort', onAbort);

    const handle = (line: string) => {
      if (stopped || !line.trim()) return;
      let ev: any;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (ev.event === 'init') {
        if (sent) return;
        const mode = ev.init?.permission_mode;
        if (mode !== AGY_LOCKDOWN.toolPermission) {
          return fail(new AiError(`Antigravity did not apply Resume Studio's safety settings (it started in "${String(mode)}" mode), so nothing was sent to it. Update Resume Studio or switch the provider back to Claude Code.`, 'failed'));
        }
        sent = true;
        child.stdin.end(message);
        return;
      }
      const step = ev.step_update;
      if (step) {
        if (!conversation && UUID.test(String(step.conversation_id))) conversation = step.conversation_id;
        if (step.step_type === 'tool') {
          console.error(`[agy] stopped: the model called ${String(step.tool_name)}`);
          return fail(new AiError(`Antigravity tried to use a tool (${String(step.tool_name)}), which Resume Studio does not allow, so its answer was thrown away. Try again.`, 'failed'));
        }
      }
      if (ev.event === 'result' && ev.result) {
        result = ev.result;
        if (!conversation && UUID.test(String(result.conversation_id))) conversation = result.conversation_id;
      }
    };

    child.stdout.on('data', (d) => {
      buf += d;
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        handle(buf.slice(0, i));
        buf = buf.slice(i + 1);
      }
    });
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e: NodeJS.ErrnoException) => finish(() => reject(e.code === 'ENOENT' ? new AiError(NOT_FOUND, 'not-found') : new AiError(e.message, 'failed'))));
    child.on('close', (code) => {
      if (buf.trim()) handle(buf);
      if (conversation) void forgetConversation(conversation, started);
      finish(() => {
        if (stopped) return reject(stopped);
        if (!result) return reject(new AiError(err.trim().split('\n').slice(-3).join(' ') || `agy exited with code ${code} before answering.`, 'failed'));
        if (result.status !== 'SUCCESS') {
          const msg = String(result.error ?? result.response ?? err ?? 'The AI request failed.').slice(0, 400);
          return reject(new AiError(/log(?:ged)? ?in|sign(?:ed)? ?in|auth|credential/i.test(msg) ? `${msg} (run \`agy\` once in a terminal to sign in)` : msg, 'failed'));
        }
        const data = result.structured_output ?? parseResponse(result.response);
        if (data === undefined) {
          const why = err.trim().split('\n').slice(-2).join(' ');
          return reject(new AiError(why ? `Antigravity gave no answer: ${why.slice(0, 300)}` : 'The AI answered, but not in the expected format. Try again.', 'bad-output'));
        }
        resolve({ data: data as T, ms: Date.now() - started });
      });
    });
    child.stdin.on('error', () => {});
  });
}

export function agyStatus(): Promise<{ available: boolean; version?: string; error?: string }> {
  return new Promise((resolve) => {
    const child = spawn(agyBin(), ['--version'], { cwd: cwd(), stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('error', () => resolve({ available: false, error: 'Antigravity is not installed or not on PATH.' }));
    child.on('close', (code) => resolve(code === 0 ? { available: true, version: out.trim() } : { available: false, error: 'Antigravity did not respond.' }));
  });
}

export interface AgyModel {
  id: string;
  label: string;
}
let modelCache: { at: number; models: AgyModel[] } | null = null;

/** `agy models` prints "<id>\t<label>" per line after a "Fetching…" line. Slow (about 3 s), so it is cached for a minute. */
export function agyModels(): Promise<AgyModel[]> {
  if (modelCache && Date.now() - modelCache.at < 60_000) return Promise.resolve(modelCache.models);
  return new Promise((resolve) => {
    const child = spawn(agyBin(), ['models'], { cwd: cwd(), stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
    child.stdout.on('data', (d) => (out += d));
    const end = (models: AgyModel[]) => {
      clearTimeout(timer);
      if (models.length) modelCache = { at: Date.now(), models };
      resolve(models);
    };
    child.on('error', () => end([]));
    child.on('close', () => {
      const models: AgyModel[] = [];
      for (const line of out.split('\n')) {
        const [id, ...label] = line.split('\t');
        if (id && /^[A-Za-z0-9][\w.\-]{0,79}$/.test(id) && label.length) models.push({ id, label: label.join('\t').trim() });
      }
      end(models);
    });
  });
}

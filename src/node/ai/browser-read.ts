import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { AiError, bin, cwd, readSettings } from './claude';
import { ALLOWED_TOOL_NAMES, NAVIGATE, PAGE_TEXT, decide } from './browser-policy.mjs';

/**
 * Reads a fixed list of web pages through Claude in Chrome (the user's own Chrome and sign-ins) and returns their text.
 *
 * The browsing model is the part that sees untrusted page text, so it is boxed in three ways:
 *  1. It only has ToolSearch plus six browser tools (--tools, --allowedTools, dontAsk with prompts off).
 *  2. A PreToolUse hook (browser-guard.mjs) denies any call outside `urls` before Chrome sees it. The server runs that hook
 *     itself before every run, because a crashed hook lets calls through.
 *  3. Every tool call in its output is checked again, and the run is killed on the first violation.
 * What it returns is not used: the page text is taken from the raw get_page_text results, so the model cannot reword the
 * data, and the text goes to a second model that has no tools at all.
 */

const GUARD = fileURLToPath(new URL('./browser-guard.mjs', import.meta.url));
const SAFE_PATH = /^[^"'`$\\\n\r]+$/;

export interface BrowserPage {
  title: string;
  /** Where the tab actually ended up (after redirects). */
  finalUrl: string;
  text: string;
}
export type BrowserEvent = { kind: 'open'; url: string } | { kind: 'page'; finalUrl: string; chars: number };

export interface BrowserReadOptions {
  /** The only pages that may be opened, spelled exactly. */
  urls: string[];
  system: string;
  task: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBudgetUsd?: number;
  onEvent?: (e: BrowserEvent) => void;
}
export interface BrowserReadResult {
  pages: BrowserPage[];
  ms: number;
  costUsd?: number;
}

const probe = (env: NodeJS.ProcessEnv, tool_name: string, tool_input: unknown) => {
  const r = spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ tool_name, tool_input }), env, encoding: 'utf8', timeout: 10_000 });
  let decision: unknown = 'unreadable';
  try {
    decision = (JSON.parse(r.stdout) as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision ?? 'none';
  } catch {
    /* stays unreadable */
  }
  return r.status === 0 ? decision : 'unreadable';
};

/** Ask the guard the questions it must get right. Throws unless it denies what it should and lets the real page through. */
export function preflightGuard(urls: string[]): void {
  const withPolicy = { ...process.env, RS_BROWSER_POLICY: JSON.stringify({ urls }) };
  const { RS_BROWSER_POLICY: _drop, ...noPolicy } = process.env;
  const ok =
    probe(withPolicy, NAVIGATE, { url: urls[0] }) === 'none' &&
    probe(withPolicy, NAVIGATE, { url: 'https://example.com/' }) === 'deny' &&
    probe(withPolicy, 'mcp__claude-in-chrome__javascript_tool', { text: '1' }) === 'deny' &&
    probe(noPolicy, NAVIGATE, { url: urls[0] }) === 'deny';
  if (!ok) throw new AiError('The browser safety check did not start, so nothing was opened. Restart Resume Studio and try again.', 'failed');
}

/** `get_page_text` answers "Title: …\nURL: …\n[Source element: …\n]---\n<text>". */
export function parsePageText(raw: string): BrowserPage | null {
  const m = /^Title: ([^\n]*)\nURL: ([^\n]*)\n(?:Source element: [^\n]*\n)?---\n([\s\S]*)$/.exec(raw);
  return m ? { title: m[1]!.trim(), finalUrl: m[2]!.trim(), text: m[3]!.trim() } : null;
}

export function runBrowserRead(o: BrowserReadOptions): Promise<BrowserReadResult> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) return reject(new AiError('Cancelled.', 'aborted'));
    if (o.urls.length === 0) return reject(new AiError('No pages to read.', 'failed'));
    if (!SAFE_PATH.test(process.execPath) || !SAFE_PATH.test(GUARD)) return reject(new AiError('Resume Studio is installed in a folder whose name the browser safety check cannot use. Move it to a simpler path.', 'failed'));
    try {
      preflightGuard(o.urls);
    } catch (e) {
      return reject(e);
    }

    const policy = JSON.stringify({ urls: o.urls });
    const settings = JSON.stringify({ hooks: { PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command: `"${process.execPath}" "${GUARD}"` }] }] } });
    const args = [
      '-p', '--restricted', '--chrome', '--no-session-persistence',
      '--model', readSettings().ai.fastModel,
      '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
      '--output-format', 'stream-json', '--verbose',
      '--max-budget-usd', String(o.maxBudgetUsd ?? 0.5),
      '--tools', 'ToolSearch',
      '--settings', settings,
      '--system-prompt', o.system,
      '--allowedTools', ...ALLOWED_TOOL_NAMES,
    ];
    const timeout = o.timeoutMs ?? 180_000;
    const child = spawn(bin(), args, { cwd: cwd(), stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, RS_BROWSER_POLICY: policy } });

    const pages: BrowserPage[] = [];
    const toolNames = new Map<string, string>();
    let navigations = 0;
    let final: any = null;
    let err = '';
    let buf = '';
    let stopped: AiError | null = null;
    let settled = false;

    const stop = (e: AiError) => {
      if (stopped) return;
      stopped = e;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 3_000).unref();
    };
    const timer = setTimeout(() => stop(new AiError(`Reading the profile took longer than ${Math.round(timeout / 1000)} seconds. Check that Chrome is open and try again.`, 'timeout')), timeout);
    const onAbort = () => stop(new AiError('Cancelled.', 'aborted'));
    o.signal?.addEventListener('abort', onAbort);
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
      fn();
    };

    const violation = (reason: string) => {
      console.error(`[browser-read] stopped: ${reason}`);
      stop(new AiError('The page reader tried something outside your profile pages, so it was stopped and nothing was imported.', 'failed'));
    };

    const handle = (line: string) => {
      if (stopped) return;
      let ev: any;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (ev.type === 'system' && ev.subtype === 'init') {
        const chrome = (ev.mcp_servers ?? []).find((m: { name?: string }) => m.name === 'claude-in-chrome');
        if (chrome?.status !== 'connected') stop(new AiError('Claude in Chrome is not connected. Open Chrome, make sure the Claude in Chrome extension is installed and signed in, then try again.', 'failed'));
        return;
      }
      const content = ev.message?.content;
      if (!Array.isArray(content)) {
        if (ev.type === 'result') final = ev;
        return;
      }
      for (const b of content) {
        if (b.type === 'tool_use') {
          const verdict = decide(b.name, b.input, { urls: o.urls });
          if (!verdict.allow) return violation(verdict.reason);
          toolNames.set(b.id, b.name);
          if (b.name === NAVIGATE) {
            if (++navigations > o.urls.length + 1) return violation('too many page loads');
            o.onEvent?.({ kind: 'open', url: String(b.input?.url ?? '') });
          }
        } else if (b.type === 'tool_result' && toolNames.get(b.tool_use_id) === PAGE_TEXT && !b.is_error) {
          // first part only: the tool appends the tab list as a second part
          const first = Array.isArray(b.content) ? b.content.find((x: { type?: string }) => x.type === 'text')?.text : b.content;
          const page = typeof first === 'string' ? parsePageText(first) : null;
          if (page) {
            pages.push(page);
            o.onEvent?.({ kind: 'page', finalUrl: page.finalUrl, chars: page.text.length });
          }
        }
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
    child.on('error', (e: NodeJS.ErrnoException) =>
      finish(() => reject(e.code === 'ENOENT' ? new AiError('Claude Code is not installed or not on PATH. Install it and sign in once by running `claude`, or set CLAUDE_BIN.', 'not-found') : new AiError(e.message, 'failed'))),
    );
    child.on('close', (code) => {
      if (buf.trim()) handle(buf);
      finish(() => {
        if (stopped) return reject(stopped);
        if (!final) return reject(new AiError(err.trim().split('\n').slice(-3).join(' ') || `The page reader exited with code ${code} before finishing.`, 'failed'));
        if (final.is_error && pages.length === 0) return reject(new AiError(String(final.result ?? 'The page reader failed.').slice(0, 300), 'failed'));
        resolve({ pages, ms: Date.now() - started, costUsd: final.total_cost_usd });
      });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(o.task);
  });
}

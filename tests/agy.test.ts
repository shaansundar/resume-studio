import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AGY_LOCKDOWN, AGY_PREAMBLE, agyModels, agyStatus, forgetConversation, runAgyJson, settleCleanups } from '../src/node/ai/agy';
import { AiError, readSettings, writeSettings } from '../src/node/ai/claude';
import { runAiJson } from '../src/node/ai/provider';
import { proposeEdits } from '../src/node/ai/tasks';
import { SAMPLE_RESUME_MD } from '../src/core/samples';

const FAKE_AGY = path.resolve('tests/fixtures/fake-agy.mjs');
const FAKE_CLAUDE = path.resolve('tests/fixtures/fake-claude.mjs');
const KEYS = ['AGY_BIN', 'RS_AGY_HOME', 'FAKE_AGY_LOG', 'FAKE_AGY_QUEUE', 'FAKE_AGY_ANSWER', 'FAKE_AGY_MODE', 'FAKE_AGY_TOOL', 'FAKE_AGY_HANG', 'FAKE_AGY_FAIL', 'FAKE_AGY_TEXT', 'CLAUDE_BIN', 'FAKE_CLAUDE_QUEUE', 'FAKE_CLAUDE_LOG'];

let dir: string;
let home: string;
let queue: string;
let log: string;
let claudeLog: string;

type Entry = { kind: 'run' | 'conversations'; args: string[]; cwd: string; conversation?: string; message?: { event: string; message: { role: string; content: string } } };
const entries = () => fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Entry);
const runs = () => entries().filter((e) => e.kind === 'run');
const cleans = () => entries().filter((e) => e.kind === 'conversations');
const claudeCalls = () => fs.readFileSync(claudeLog, 'utf8').trim().split('\n').filter(Boolean).length;
const enqueue = (...a: unknown[]) => fs.writeFileSync(queue, JSON.stringify(a));
const flag = (args: string[], name: string) => args[args.indexOf(name) + 1]!;
const brainDirs = () => (fs.existsSync(path.join(home, 'brain')) ? fs.readdirSync(path.join(home, 'brain')) : []);
const waitFor = async (ok: () => boolean, ms = 6000) => {
  for (const t = Date.now(); !ok() && Date.now() - t < ms; ) await new Promise((r) => setTimeout(r, 50));
  await settleCleanups();
};
const use = (provider: 'claude' | 'agy') => writeSettings({ ai: { provider } });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-agy-test-'));
  home = path.join(dir, 'agy-home');
  queue = path.join(dir, 'queue.json');
  log = path.join(dir, 'agy.log');
  claudeLog = path.join(dir, 'claude.log');
  fs.writeFileSync(log, '');
  fs.writeFileSync(claudeLog, '');
  process.env.RESUME_HOME = dir;
  process.env.AGY_BIN = FAKE_AGY;
  process.env.RS_AGY_HOME = home;
  process.env.FAKE_AGY_LOG = log;
  process.env.FAKE_AGY_QUEUE = queue;
  process.env.CLAUDE_BIN = FAKE_CLAUDE;
  process.env.FAKE_CLAUDE_QUEUE = path.join(dir, 'claude-queue.json');
  process.env.FAKE_CLAUDE_LOG = claudeLog;
  for (const k of ['FAKE_AGY_ANSWER', 'FAKE_AGY_MODE', 'FAKE_AGY_TOOL', 'FAKE_AGY_HANG', 'FAKE_AGY_FAIL', 'FAKE_AGY_TEXT']) delete process.env[k];
});
afterEach(async () => {
  await settleCleanups();
  for (const k of KEYS) delete process.env[k];
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('agy settings', () => {
  it('default to Claude Code, keep each provider\'s models apart, and drop values that are not model ids', () => {
    expect(readSettings().ai).toMatchObject({ provider: 'claude', fastModel: 'haiku', deepModel: 'opus', agyFastModel: expect.any(String), agyDeepModel: expect.any(String) });
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ ai: { provider: 'rm -rf', fastModel: '--dangerously-skip-permissions', agyDeepModel: 'gemini-4-carbon-high', deepModel: 42 } }));
    expect(readSettings().ai).toMatchObject({ provider: 'claude', fastModel: 'haiku', deepModel: 'opus', agyDeepModel: 'gemini-4-carbon-high' });
  });

  it('write only what changed and survive a restart', () => {
    writeSettings({ ai: { provider: 'agy', agyFastModel: 'gemini-4-neon-low' } });
    expect(readSettings().ai).toMatchObject({ provider: 'agy', agyFastModel: 'gemini-4-neon-low', fastModel: 'haiku' });
  });
});

describe('agy bridge', () => {
  it('locks the agent down and sends the prompt on stdin only', async () => {
    enqueue({ ok: true });
    const secret = 'my salary is "$250k", $(touch pwned) and `backticks`';
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } } };
    const r = await runAgyJson<{ ok: boolean }>({ system: 'SYS RULES', prompt: secret, lane: 'fast', schema });
    expect(r.data).toEqual({ ok: true });
    const [c] = runs();
    expect(c!.args).toEqual(expect.arrayContaining(['-p=', '--input-format', 'stream-json', '--output-format', 'stream-json']));
    expect(flag(c!.args, '--model')).toBe('gemini-4-hydrogen-low');
    expect(JSON.parse(flag(c!.args, '--json-schema'))).toEqual(schema);
    // strict mode plus a deny rule for every category agy documents
    expect(JSON.parse(flag(c!.args, '--settings'))).toEqual(AGY_LOCKDOWN);
    expect(AGY_LOCKDOWN.toolPermission).toBe('strict');
    expect(AGY_LOCKDOWN.permissions.deny).toEqual(expect.arrayContaining(['command(*)', 'write_file(*)', 'read_file(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)']));
    expect(c!.args).not.toContain('--dangerously-skip-permissions');
    // the resume text is never an argument (it would show in `ps`), and the run is not in this repo
    expect(c!.args.join(' ')).not.toContain('salary');
    expect(c!.args.join(' ')).not.toContain('SYS RULES');
    expect(c!.message!.event).toBe('user');
    expect(c!.message!.message.role).toBe('user');
    expect(c!.message!.message.content).toContain(secret);
    expect(c!.message!.message.content).toContain('SYS RULES');
    expect(c!.message!.message.content).toMatch(/no tools/i);
    expect(fs.realpathSync(c!.cwd)).not.toBe(fs.realpathSync(process.cwd()));
  });

  it('uses the deep model for the deep lane and the models from settings', async () => {
    writeSettings({ ai: { agyDeepModel: 'claude-opus-5-5-high' } });
    enqueue({ a: 1 }, { a: 2 });
    await runAgyJson({ system: 's', prompt: 'p', lane: 'deep', schema: {} });
    await runAgyJson({ system: 's', prompt: 'p', lane: 'fast', schema: {} });
    expect(runs().map((c) => flag(c.args, '--model'))).toEqual(['claude-opus-5-5-high', 'gemini-4-hydrogen-low']);
  });

  it('reads the answer from the text reply when there is no structured output, fences included', async () => {
    process.env.FAKE_AGY_TEXT = '```json\n{"reply":"hi","ops":[]}\n```';
    const r = await runAgyJson<{ reply: string }>({ system: 's', prompt: 'p', lane: 'fast', schema: {} });
    expect(r.data).toEqual({ reply: 'hi', ops: [] });
    process.env.FAKE_AGY_TEXT = 'Sure! Here is your edit.';
    await expect(runAgyJson({ system: 's', prompt: 'p', lane: 'fast', schema: {} })).rejects.toMatchObject({ code: 'bad-output' });
  });

  it('does not send the prompt when agy did not start in strict mode', async () => {
    process.env.FAKE_AGY_MODE = 'always-proceed';
    enqueue({ ok: true });
    const err = await runAgyJson({ system: 's', prompt: 'private resume text', lane: 'fast', schema: {} }).catch((e) => e);
    expect(err).toBeInstanceOf(AiError);
    expect(err.message).toContain('safety settings');
    expect(err.message).toContain('always-proceed');
    expect(runs()).toHaveLength(0); // the fake only logs a run after it has read a prompt
  });

  it('throws the answer away and stops when the model calls any tool', async () => {
    process.env.FAKE_AGY_TOOL = 'search_web';
    enqueue({ reply: 'looks fine', ops: [] });
    const t = Date.now();
    const err = await runAgyJson({ system: 's', prompt: 'p', lane: 'fast', schema: {} }).catch((e) => e);
    expect(err).toBeInstanceOf(AiError);
    expect(err.message).toContain('search_web');
    expect(err.code).toBe('failed');
    expect(Date.now() - t).toBeLessThan(2500);
    expect(JSON.parse(fs.readFileSync(queue, 'utf8'))).toHaveLength(1); // never got as far as answering
  });

  it('surfaces a failed run, with a sign-in hint for auth errors', async () => {
    process.env.FAKE_AGY_FAIL = 'You are not signed in';
    const err = await runAgyJson({ system: 's', prompt: 'p', lane: 'fast', schema: {} }).catch((e) => e);
    expect(err).toBeInstanceOf(AiError);
    expect(err.message).toContain('not signed in');
    expect(err.message).toContain('run `agy`');
  });

  it('explains a missing CLI', async () => {
    process.env.AGY_BIN = path.join(dir, 'no-such-agy');
    await expect(runAgyJson({ system: 's', prompt: 'p', lane: 'fast', schema: {} })).rejects.toMatchObject({ code: 'not-found', message: expect.stringContaining('Antigravity is not installed') });
    expect(await agyStatus()).toMatchObject({ available: false });
  });

  it('reports its version and lists models', async () => {
    expect(await agyStatus()).toEqual({ available: true, version: '1.5.23-fake' });
    const models = await agyModels();
    expect(models.map((m) => m.id)).toEqual(['gemini-4-hydrogen-low', 'gemini-4-carbon-medium', 'claude-sonnet-5-5-low']);
    expect(models[0]).toEqual({ id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' });
  });

  it('times out and kills a stuck run, and still forgets its conversation', async () => {
    process.env.FAKE_AGY_HANG = '1';
    const t = Date.now();
    await expect(runAgyJson({ system: 's', prompt: 'p', lane: 'fast', schema: {}, timeoutMs: 600 })).rejects.toMatchObject({ code: 'timeout' });
    expect(Date.now() - t).toBeLessThan(2500);
    await waitFor(() => cleans().length === 1); // after the process is gone, its close handler forgets the conversation
    expect(cleans()).toHaveLength(1);
  }, 15_000);

  it('can be cancelled, before or during a run', async () => {
    process.env.FAKE_AGY_HANG = '1';
    const ctl = new AbortController();
    const p = runAgyJson({ system: 's', prompt: 'p', lane: 'fast', schema: {}, signal: ctl.signal });
    setTimeout(() => ctl.abort(), 300);
    await expect(p).rejects.toMatchObject({ code: 'aborted', message: 'Cancelled.' });
    await expect(runAgyJson({ system: 's', prompt: 'p', lane: 'fast', schema: {}, signal: ctl.signal })).rejects.toMatchObject({ code: 'aborted' });
    await waitFor(() => cleans().length === 1); // the killed run's conversation is forgotten before the next test starts
  });
});

describe('agy keeps nothing', () => {
  it('deletes the conversation and its transcript after a run, by its own id', async () => {
    enqueue({ ok: true });
    fs.mkdirSync(path.join(home, 'brain', 'someone-elses-session'), { recursive: true });
    await runAgyJson({ system: 's', prompt: 'my private resume', lane: 'fast', schema: {} });
    await settleCleanups();
    const id = runs()[0]!.conversation!;
    expect(cleans()).toEqual([expect.objectContaining({ args: ['conversations', 'clean', '--yes', id] })]);
    expect(brainDirs()).toEqual(['someone-elses-session']); // the transcript with the resume is gone, the other folder is untouched
  });

  it('deletes the debug log that names the conversation, and only that one', async () => {
    enqueue({ ok: true });
    const logs = path.join(home, 'log');
    fs.mkdirSync(logs, { recursive: true });
    const unrelated = path.join(logs, 'cli-20261203_000001.log'); // another agy process, written during this test
    const notALog = path.join(logs, 'notes.txt');
    fs.writeFileSync(unrelated, 'I1203 server.go] conversation 11111111-1111-4111-8111-111111111111\n');
    await runAgyJson({ system: 's', prompt: 'my private resume', lane: 'fast', schema: {} });
    await settleCleanups();
    const id = runs()[0]!.conversation!;
    fs.writeFileSync(notALog, id); // a file that mentions the id but is not a cli log
    await forgetConversation(id);
    expect(fs.readdirSync(logs).sort()).toEqual(['cli-20261203_000001.log', 'notes.txt']);
  });

  it('never opens logs written before the run started', async () => {
    const logs = path.join(home, 'log');
    fs.mkdirSync(logs, { recursive: true });
    const id = '2ce1d6ac-5a1a-411a-acab-7fde2892e160';
    const old = path.join(logs, 'cli-20261101_000000.log');
    fs.writeFileSync(old, `conversation ${id}`);
    fs.utimesSync(old, new Date(Date.now() - 86_400_000), new Date(Date.now() - 86_400_000));
    await forgetConversation(id, Date.now());
    expect(fs.existsSync(old)).toBe(true);
  });

  it('puts only the fixed preamble where agy builds its conversation title from', async () => {
    enqueue({ ok: true });
    await runAgyJson({ system: 'short system', prompt: 'Jane Doe, jane@example.com, 12 Elm Street', lane: 'fast', schema: {} });
    const content = runs()[0]!.message!.message.content;
    expect(AGY_PREAMBLE.length).toBeGreaterThan(250);
    expect(content.slice(0, 250)).toBe(AGY_PREAMBLE.slice(0, 250));
    expect(content.slice(0, AGY_PREAMBLE.length)).not.toContain('Jane');
  });

  it('also cleans up after a run that was refused', async () => {
    process.env.FAKE_AGY_TOOL = 'run_command';
    await runAgyJson({ system: 's', prompt: 'p', lane: 'fast', schema: {} }).catch(() => {});
    await waitFor(() => cleans().length === 1);
    expect(cleans()).toHaveLength(1);
    expect(brainDirs()).toEqual([]);
  });

  it('never runs `agy conversations clean` without a valid id: with none it would match every conversation', async () => {
    fs.mkdirSync(path.join(home, 'brain', 'decoy'), { recursive: true });
    for (const bad of ['', ' ', '*', '..', '../decoy', 'decoy', '--dry-run', '2ce1d6ac-5a1a-411a-acab-7fde2892e16', '2ce1d6ac-5a1a-411a-acab-7fde2892e160/../..', 'ZZZZZZZZ-5a1a-411a-acab-7fde2892e160']) await forgetConversation(bad);
    await settleCleanups();
    expect(cleans()).toHaveLength(0);
    expect(brainDirs()).toEqual(['decoy']);
    await forgetConversation('2ce1d6ac-5a1a-411a-acab-7fde2892e160');
    expect(cleans()).toHaveLength(1);
  });
});

describe('the provider switch', () => {
  it('sends tasks to Claude Code by default and to Antigravity when chosen', async () => {
    fs.writeFileSync(process.env.FAKE_CLAUDE_QUEUE!, JSON.stringify([{ from: 'claude' }]));
    enqueue({ from: 'agy' });
    expect((await runAiJson<{ from: string }>({ system: 's', prompt: 'p', lane: 'fast', schema: {} })).data.from).toBe('claude');
    expect(runs()).toHaveLength(0);
    use('agy');
    expect((await runAiJson<{ from: string }>({ system: 's', prompt: 'p', lane: 'fast', schema: {} })).data.from).toBe('agy');
    expect(claudeCalls()).toBe(1);
    expect(runs()).toHaveLength(1);
  });

  it('runs the real Copilot task unchanged on Antigravity', async () => {
    use('agy');
    const line = '- Cut cloud spend by 31% by right-sizing Kubernetes workloads and moving batch jobs to spot capacity.';
    expect(SAMPLE_RESUME_MD).toContain(line);
    enqueue({ reply: 'Tightened it.', ops: [{ op: 'replace', find: line, replace: '- Cut cloud spend 31% by right-sizing Kubernetes and using spot capacity for batch jobs.' }] });
    const p = await proposeEdits({ markdown: SAMPLE_RESUME_MD, instruction: 'tighten this bullet' });
    expect(p.ops).toHaveLength(1);
    expect(p.warnings).toEqual([]);
    const [c] = runs();
    expect(c!.message!.message.content).toContain('NEVER invent'); // the honesty rules travel with the prompt
    expect(c!.message!.message.content).toContain('<request>\ntighten this bullet');
    expect(claudeCalls()).toBe(0);
  });
});

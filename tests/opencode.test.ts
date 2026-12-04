import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CHOICES, ModelChoiceSchema, OPENCODE_MODELS, isAllowedChoice } from '../src/core/ai-models';
import { AiError, readSettings, writeSettings } from '../src/node/ai/claude';
import { ADD_SCHEMA } from '../src/node/ai/tasks';
import { closeObjects, parseJsonText, probeEffortField, resetLearnedModes, runOpencodeJson, stripNulls, strictSchema } from '../src/node/ai/opencode';
import { bootHosted, type Client, type Hosted } from './hosted-helpers';

// ---- a fake OpenCode gateway -----------------------------------------------------------------------------------------

interface Seen {
  path: string;
  headers: http.IncomingHttpHeaders;
  body: any;
}
interface Answer {
  status?: number;
  json?: unknown;
  headers?: Record<string, string>;
  /** Never answer (for timeouts). */
  hang?: boolean;
}

let server: http.Server;
let seen: Seen[];
let answers: Array<Answer | ((s: Seen) => Answer)>;
let fallback: (s: Seen) => Answer;
let dir: string;
const PROMPT = 'Tailor this resume for a data role. It has "quotes", $(subshell) and `backticks`.';
const SCHEMA = {
  type: 'object',
  properties: { reply: { type: 'string' }, note: { type: 'string' }, items: { type: 'array', items: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } }, required: ['a'] } } },
  required: ['reply', 'items'],
};
const opts = (over: Partial<Parameters<typeof runOpencodeJson>[0]> = {}) => ({ system: 'SYS', prompt: PROMPT, lane: 'fast' as const, schema: SCHEMA, ...over });
const textOf = (v: unknown) => JSON.stringify(v);

/** The right reply shape for the path that was called. */
const ok = (s: Seen, data: unknown = { reply: 'done', items: [] }): Answer => {
  if (s.path.endsWith('/messages')) return { json: { content: [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'text', text: textOf(data) }], stop_reason: 'end_turn' } };
  if (s.path.endsWith('/chat/completions')) return { json: { choices: [{ message: { content: textOf(data), reasoning_content: 'thinking...' }, finish_reason: 'stop' }] } };
  return { json: { status: 'completed', output: [{ type: 'reasoning', summary: [] }, { type: 'message', content: [{ type: 'output_text', text: textOf(data) }] }] } };
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body: any;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        body = undefined;
      }
      const s: Seen = { path: req.url ?? '', headers: req.headers, body };
      seen.push(s);
      const next = answers.shift() ?? fallback;
      const a = typeof next === 'function' ? next(s) : next;
      if (a.hang) return;
      res.statusCode = a.status ?? 200;
      res.setHeader('content-type', 'application/json');
      for (const [k, v] of Object.entries(a.headers ?? {})) res.setHeader(k, v);
      res.end(JSON.stringify(a.json ?? {}));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.OPENCODE_BASE_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.OPENCODE_RETRY_DELAY_MS = '5';
});
afterAll(async () => {
  delete process.env.OPENCODE_BASE_URL;
  delete process.env.OPENCODE_RETRY_DELAY_MS;
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});
beforeEach(() => {
  seen = [];
  answers = [];
  fallback = (s) => ok(s);
  resetLearnedModes();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-opencode-'));
  process.env.RESUME_HOME = dir;
  process.env.OPENCODE_API_KEY = 'sk-test-secret-key';
});
afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.OPENCODE_API_KEY;
  fs.rmSync(dir, { recursive: true, force: true });
});

const choose = (lane: 'Fast' | 'Deep', model: string, effort: string) => writeSettings({ ai: { [`opencode${lane}`]: { model, effort } } as any });

// ---- the catalog -----------------------------------------------------------------------------------------------------

describe('model catalog', () => {
  it('offers exactly the four models, with the efforts measured on the live list', () => {
    expect(OPENCODE_MODELS.map((m) => m.id)).toEqual(['deepseek-v4.1-flash', 'muse-ember-1.0', 'gpt-6-luna', 'claude-haiku-5-5']);
    expect(Object.fromEntries(OPENCODE_MODELS.map((m) => [m.id, m.efforts]))).toEqual({
      'deepseek-v4.1-flash': ['low', 'high', 'max'],
      'muse-ember-1.0': ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
      'gpt-6-luna': ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
      'claude-haiku-5-5': ['low', 'medium', 'high', 'xhigh', 'max'],
    });
  });

  it('accepts every listed model and effort pair, and nothing else', () => {
    for (const m of OPENCODE_MODELS) {
      expect(m.efforts).toContain(m.defaultEffort);
      for (const e of m.efforts) expect(ModelChoiceSchema.safeParse({ model: m.id, effort: e }).success).toBe(true);
    }
    expect(isAllowedChoice('deepseek-v4.1-flash', 'xhigh')).toBe(false); // that model has low/high/max only
    expect(isAllowedChoice('claude-haiku-5-5', 'none')).toBe(false);
    expect(isAllowedChoice('gpt-4o', 'low')).toBe(false);
    expect(ModelChoiceSchema.safeParse({ model: 'claude-opus-5-5', effort: 'high' }).success).toBe(false);
    expect(ModelChoiceSchema.safeParse({ model: 'gpt-6-luna', effort: 'high', extra: 1 }).success).toBe(false);
    expect(isAllowedChoice(DEFAULT_CHOICES.fast.model, DEFAULT_CHOICES.fast.effort)).toBe(true);
    expect(isAllowedChoice(DEFAULT_CHOICES.deep.model, DEFAULT_CHOICES.deep.effort)).toBe(true);
  });

  it('ignores a hand-edited settings file that names something outside the catalog', () => {
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ ai: { opencodeFast: { model: 'gpt-4o', effort: 'high' }, opencodeDeep: { model: 'gpt-6-luna', effort: 'low' } } }));
    const { ai } = readSettings();
    expect(ai.opencodeFast).toEqual(DEFAULT_CHOICES.fast);
    expect(ai.opencodeDeep).toEqual({ model: 'gpt-6-luna', effort: 'low' });
  });
});

// ---- schema helpers --------------------------------------------------------------------------------------------------

describe('schema helpers', () => {
  it('strict mode: every property required, optional ones accept null, objects closed (nested too)', () => {
    const s = strictSchema(SCHEMA) as any;
    expect(s.required).toEqual(['reply', 'note', 'items']);
    expect(s.additionalProperties).toBe(false);
    expect(s.properties.reply).toEqual({ type: 'string' });
    expect(s.properties.note).toEqual({ anyOf: [{ type: 'string' }, { type: 'null' }] });
    expect(s.properties.items.items.required).toEqual(['a', 'b']);
    expect(s.properties.items.items.properties.b.anyOf[1]).toEqual({ type: 'null' });
    expect(s.properties.items.items.additionalProperties).toBe(false);
    expect((SCHEMA as any).required).toEqual(['reply', 'items']); // the input is not changed
  });
  it('the add-mode schema survives strict mode: questions optional (null when none), each one needs both its fields', () => {
    const s = strictSchema(ADD_SCHEMA) as any;
    expect(s.required).toContain('questions');
    const q = s.properties.questions.anyOf;
    expect(q[1]).toEqual({ type: 'null' });
    expect(q[0].items.required).toEqual(['about', 'question']);
    expect(q[0].items.additionalProperties).toBe(false);
    expect(stripNulls({ reply: 'ok', ops: [], questions: null })).toEqual({ reply: 'ok', ops: [] }); // what the callers' zod then sees
    expect((ADD_SCHEMA as any).required).toEqual(['reply', 'ops']); // the input is not changed
  });
  it('closeObjects only closes', () => {
    const s = closeObjects(SCHEMA) as any;
    expect(s.additionalProperties).toBe(false);
    expect(s.required).toEqual(['reply', 'items']);
  });
  it('removes the nulls strict mode adds, and reads fenced or padded JSON', () => {
    expect(stripNulls({ a: 1, b: null, c: [{ d: null, e: 2 }] })).toEqual({ a: 1, c: [{ e: 2 }] });
    expect(parseJsonText('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseJsonText('Here you go: {"a":1} Hope that helps')).toEqual({ a: 1 });
    expect(parseJsonText('no json here')).toBeUndefined();
  });
});

// ---- the three request shapes ----------------------------------------------------------------------------------------

describe('Messages (claude-haiku-5-5)', () => {
  it('asks for the effort and the schema in output_config, and sends no sampling or thinking fields', async () => {
    choose('Deep', 'claude-haiku-5-5', 'xhigh');
    const r = await runOpencodeJson<{ reply: string }>(opts({ lane: 'deep' }));
    expect(r.data.reply).toBe('done');
    const [s] = seen;
    expect(s!.path).toBe('/anthropic/v1/messages');
    expect(s!.headers['x-api-key']).toBe('sk-test-secret-key');
    expect(s!.headers.authorization).toBe('Bearer sk-test-secret-key');
    expect(s!.headers['anthropic-version']).toBeTruthy();
    expect(s!.body.model).toBe('claude-haiku-5-5');
    expect(s!.body.output_config.effort).toBe('xhigh');
    expect(s!.body.output_config.format).toEqual({ type: 'json_schema', schema: expect.objectContaining({ additionalProperties: false }) });
    expect(s!.body.system).toBe('SYS');
    expect(s!.body.messages).toEqual([{ role: 'user', content: PROMPT }]);
    for (const k of ['temperature', 'top_p', 'top_k', 'thinking', 'budget_tokens', 'prefill']) expect(s!.body).not.toHaveProperty(k);
    expect(s!.body.max_tokens).toBeGreaterThanOrEqual(16000);
  });
});

describe('Chat Completions (deepseek-v4.1-flash)', () => {
  it('sends reasoning_effort and a strict json_schema, and reads the content (not the reasoning)', async () => {
    choose('Fast', 'deepseek-v4.1-flash', 'max');
    fallback = (s) => ok(s, { reply: 'hi', note: null, items: [{ a: 'x', b: null }] });
    const r = await runOpencodeJson<any>(opts());
    expect(r.data).toEqual({ reply: 'hi', items: [{ a: 'x' }] }); // nulls from strict mode are gone
    const [s] = seen;
    expect(s!.path).toBe('/openai/v1/chat/completions');
    expect(s!.headers.authorization).toBe('Bearer sk-test-secret-key');
    expect(s!.headers['x-api-key']).toBeUndefined();
    expect(s!.body.model).toBe('deepseek-v4.1-flash');
    expect(s!.body.reasoning_effort).toBe('max');
    expect(s!.body.response_format.type).toBe('json_schema');
    expect(s!.body.response_format.json_schema.strict).toBe(true);
    expect(s!.body.response_format.json_schema.schema.required).toEqual(['reply', 'note', 'items']);
    expect(s!.body.messages[0].role).toBe('system');
    expect(s!.body.messages[0].content).toContain('SYS');
    expect(s!.body.messages[0].content).toContain('JSON Schema'); // the schema is also in the prompt, in case the gateway ignores response_format
    expect(s!.body.messages[1]).toEqual({ role: 'user', content: PROMPT });
  });
});

describe('Responses (gpt-6-luna, muse-ember-1.0)', () => {
  it.each([
    ['gpt-6-luna', 'none'],
    ['gpt-6-luna', 'max'],
    ['muse-ember-1.0', 'minimal'],
    ['muse-ember-1.0', 'xhigh'],
  ])('%s at %s: reasoning.effort, text.format, store=false, prompt in input', async (model, effort) => {
    choose('Deep', model, effort);
    const r = await runOpencodeJson<{ reply: string }>(opts({ lane: 'deep' }));
    expect(r.data.reply).toBe('done');
    const [s] = seen;
    expect(s!.path).toBe('/openai/v1/responses');
    expect(s!.body.model).toBe(model);
    expect(s!.body.reasoning).toEqual({ effort });
    expect(s!.body.store).toBe(false);
    expect(s!.body.input).toBe(PROMPT);
    expect(s!.body.instructions).toContain('SYS');
    expect(s!.body.text.format).toMatchObject({ type: 'json_schema', name: 'result', strict: true });
    expect(s!.body.max_output_tokens).toBeGreaterThanOrEqual(16000);
  });

  it('uses each lane\'s own choice', async () => {
    choose('Fast', 'gpt-6-luna', 'low');
    choose('Deep', 'muse-ember-1.0', 'high');
    await runOpencodeJson(opts({ lane: 'fast' }));
    await runOpencodeJson(opts({ lane: 'deep' }));
    expect(seen.map((s) => [s.body.model, s.body.reasoning.effort])).toEqual([['gpt-6-luna', 'low'], ['muse-ember-1.0', 'high']]);
  });
});

// ---- failures, retries, privacy --------------------------------------------------------------------------------------

describe('failures', () => {
  it('retries once on unusable output, then gives up', async () => {
    answers = [{ json: { choices: [{ message: { content: 'sorry, I cannot' }, finish_reason: 'stop' }] } }];
    choose('Fast', 'deepseek-v4.1-flash', 'low');
    expect((await runOpencodeJson<any>(opts())).data.reply).toBe('done');
    expect(seen).toHaveLength(2);

    seen = [];
    fallback = () => ({ json: { choices: [{ message: { content: 'nope' }, finish_reason: 'stop' }] } });
    await expect(runOpencodeJson(opts())).rejects.toMatchObject({ code: 'bad-output' });
    expect(seen).toHaveLength(2);
  });

  it('retries once on 429 and 5xx; the person sees a generic message, never the upstream text', async () => {
    choose('Deep', 'claude-haiku-5-5', 'low');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    answers = [{ status: 429, json: { error: { message: 'rate limited for org-1234' } }, headers: { 'retry-after': '0' } }];
    expect((await runOpencodeJson<any>(opts({ lane: 'deep' }))).data.reply).toBe('done');
    expect(seen).toHaveLength(2);

    seen = [];
    fallback = () => ({ status: 503, json: { error: { message: 'upstream exploded in us-east-9' } } });
    const err = await runOpencodeJson(opts({ lane: 'deep' })).catch((e) => e);
    expect(err).toBeInstanceOf(AiError);
    expect(err.message).not.toMatch(/exploded|us-east/);
    expect(seen).toHaveLength(2);
  });

  it('does not retry a rejected key, and keeps the key and the prompt out of the message and the log', async () => {
    choose('Fast', 'gpt-6-luna', 'low');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    fallback = () => ({ status: 401, json: { error: { message: 'Invalid key sk-test-secret-key' } } });
    const err = await runOpencodeJson(opts()).catch((e) => e);
    expect(seen).toHaveLength(1);
    expect(err).toBeInstanceOf(AiError);
    expect(err.message).not.toContain('sk-test');
    expect(err.message).not.toContain('Invalid key');
    const logged = log.mock.calls.flat().join(' ');
    expect(logged).toContain('401');
    expect(logged).not.toContain('sk-test-secret-key');
    expect(logged).not.toContain('subshell');
  });

  it('maps credit, missing model, truncation and refusals', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    choose('Fast', 'gpt-6-luna', 'low');
    fallback = () => ({ status: 402, json: {} });
    expect((await runOpencodeJson(opts()).catch((e) => e)).message).toMatch(/credit/);
    fallback = () => ({ status: 404, json: {} });
    expect((await runOpencodeJson(opts()).catch((e) => e)).message).toMatch(/not available/);
    fallback = () => ({ json: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] } });
    expect(await runOpencodeJson(opts()).catch((e) => e)).toMatchObject({ code: 'bad-output', message: expect.stringMatching(/lower effort/) });
    fallback = () => ({ json: { status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }] } });
    expect(await runOpencodeJson(opts()).catch((e) => e)).toMatchObject({ code: 'failed', message: expect.stringMatching(/declined/) });
    choose('Deep', 'claude-haiku-5-5', 'high');
    fallback = () => ({ json: { content: [{ type: 'text', text: '' }], stop_reason: 'refusal' } });
    expect(await runOpencodeJson(opts({ lane: 'deep' })).catch((e) => e)).toMatchObject({ code: 'failed' });
  });

  it('steps down how it asks for JSON when the gateway rejects the field, and remembers what works', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    choose('Fast', 'deepseek-v4.1-flash', 'high');
    fallback = (s) => (s.body.response_format?.type === 'json_schema' ? { status: 400, json: { error: { message: 'response_format type unavailable' } } } : ok(s));
    expect((await runOpencodeJson<any>(opts())).data.reply).toBe('done');
    expect(seen.map((s) => s.body.response_format?.type)).toEqual(['json_schema', 'json_object']);
    expect(seen.every((s) => s.body.reasoning_effort === 'high')).toBe(true); // the effort is never dropped

    seen = [];
    await runOpencodeJson(opts());
    expect(seen.map((s) => s.body.response_format?.type)).toEqual(['json_object']); // learned: no failing first call
  });

  it('a 400 that is not about the JSON field is not learned as a downgrade', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    choose('Deep', 'claude-haiku-5-5', 'high');
    fallback = () => ({ status: 400, json: { error: { message: 'bad' } } });
    await expect(runOpencodeJson(opts({ lane: 'deep' }))).rejects.toBeInstanceOf(AiError);
    seen = [];
    fallback = (s) => ok(s);
    await runOpencodeJson(opts({ lane: 'deep' }));
    expect(seen[0]!.body.output_config.format).toBeDefined(); // back to asking for the schema
  });

  it('times out, can be cancelled, and reports a missing key', async () => {
    choose('Fast', 'gpt-6-luna', 'low');
    fallback = () => ({ hang: true });
    await expect(runOpencodeJson(opts({ timeoutMs: 150 }))).rejects.toMatchObject({ code: 'timeout' });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    await expect(runOpencodeJson(opts({ signal: ac.signal }))).rejects.toMatchObject({ code: 'aborted' });
    await expect(runOpencodeJson(opts({ signal: AbortSignal.abort() }))).rejects.toMatchObject({ code: 'aborted' });
    delete process.env.OPENCODE_API_KEY;
    await expect(runOpencodeJson(opts())).rejects.toMatchObject({ code: 'not-found' });
  });

  it('never follows a redirect (the key would travel with it)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const elsewhere: string[] = [];
    const other = http.createServer((req, res) => (elsewhere.push(req.url ?? ''), res.end('{}')));
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
    choose('Fast', 'gpt-6-luna', 'low');
    fallback = () => ({ status: 307, headers: { location: `http://127.0.0.1:${(other.address() as { port: number }).port}/steal` } });
    await expect(runOpencodeJson(opts())).rejects.toBeInstanceOf(AiError);
    expect(elsewhere).toEqual([]);
    other.closeAllConnections();
    await new Promise((r) => other.close(r));
  });
});

// ---- hosted routes ---------------------------------------------------------------------------------------------------

describe('the effort probe behind `resume opencode check`', () => {
  const effortOf = (s: Seen) => s.body?.output_config?.effort ?? s.body?.reasoning_effort ?? s.body?.reasoning?.effort;

  it('sends an effort no model has, in the field each wire API uses, and calls a refusal "read"', async () => {
    fallback = () => ({ status: 400, json: { error: { message: 'invalid effort "zz-not-an-effort", sk-test-secret-key' } } });
    for (const m of OPENCODE_MODELS) {
      seen = [];
      const p = await probeEffortField(m.id);
      expect(seen).toHaveLength(1); // one request, no step-down, no retry
      expect(effortOf(seen[0]!)).toBe('zz-not-an-effort');
      expect(p).toMatchObject({ status: 400, read: true });
      expect(p.detail).not.toContain('sk-test-secret-key'); // the key is redacted from what is printed
    }
  });

  it('warns when the gateway answers 200: the effort field would be silently ignored', async () => {
    fallback = (s) => ok(s);
    const p = await probeEffortField('gpt-6-luna');
    expect(p).toMatchObject({ status: 200, read: false });
  });

  it('does not count a rejected key or a server error as proof that the field is read', async () => {
    fallback = () => ({ status: 401, json: { error: { message: 'bad key' } } });
    expect((await probeEffortField('claude-haiku-5-5')).read).toBe(false);
    fallback = () => ({ status: 503, json: {} });
    expect((await probeEffortField('deepseek-v4.1-flash')).read).toBe(false);
  });

  it('refuses a model outside the catalog and a missing key', async () => {
    await expect(probeEffortField('gpt-4o')).rejects.toBeInstanceOf(AiError);
    delete process.env.OPENCODE_API_KEY;
    await expect(probeEffortField('gpt-6-luna')).rejects.toBeInstanceOf(AiError);
  });

  it('hands back the provider\'s own usage object so effort can be seen changing the work', async () => {
    const usage = { input_tokens: 41, output_tokens: 190, output_tokens_details: { reasoning_tokens: 160 } };
    fallback = (s) => {
      const a = ok(s) as { json: Record<string, unknown> };
      return { json: { ...a.json, usage } };
    };
    for (const [model, effort] of [['claude-haiku-5-5', 'low'], ['deepseek-v4.1-flash', 'max'], ['muse-ember-1.0', 'minimal']] as const) {
      choose('Fast', model, effort);
      const r = await runOpencodeJson(opts());
      expect(r.usage).toEqual(usage);
    }
  });
});

describe('`resume opencode check` end to end (the real CLI against the fake gateway)', () => {
  const effortOf = (s: Seen) => s.body?.output_config?.effort ?? s.body?.reasoning_effort ?? s.body?.reasoning?.effort;
  /** Async on purpose: the fake gateway lives in this process. */
  const check = (...args: string[]) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn('node', ['bin/resume.mjs', 'opencode', 'check', ...args], { env: { ...process.env, RESUME_MODE: '', RESUME_HOME: dir } });
      let out = '';
      child.stdout.on('data', (c) => (out += c));
      child.stderr.on('data', (c) => (out += c));
      child.on('close', (code) => resolve({ code, out }));
    });
  const withUsage = (s: Seen): Answer => {
    const a = ok(s, { word: 'pong' }) as { json: Record<string, unknown> };
    return { json: { ...a.json, usage: { output_tokens: 7, marker: 'usage-is-printed' } } };
  };

  it('passes when the gateway refuses a bogus effort, and prints each level with its usage', async () => {
    fallback = (s) => (effortOf(s) === 'zz-not-an-effort' ? { status: 400, json: { error: { message: 'unknown effort' } } } : withUsage(s));
    const r = await check('--model', 'deepseek-v4.1-flash', '--all-efforts');
    expect(r.out).toContain('the field is read');
    for (const e of ['low', 'high', 'max']) expect(r.out).toMatch(new RegExp(`effort ${e}\\s.*usage-is-printed`));
    expect(r.out).not.toMatch(/WARN|FAIL|ODD/);
    expect(r.code).toBe(0);
  }, 60_000);

  it('fails loudly when the gateway ignores the effort field', async () => {
    fallback = (s) => withUsage(s);
    const r = await check('--model', 'claude-haiku-5-5');
    expect(r.out).toMatch(/WARN .*IGNORED/);
    expect(r.code).toBe(1);
  }, 60_000);
});

describe('hosted: models, efforts and the daily cap', () => {
  let h: Hosted;
  let alice: Client;
  let bob: Client;
  const marker = () => path.join(dir, 'claude-was-spawned');
  const JOB = 'We are hiring a data analyst who knows SQL, dashboards and statistics, and can explain results to non-experts.';

  beforeAll(async () => {
    h = await bootHosted({ aiDailyLimit: 3 });
    alice = h.client();
    bob = h.client();
    await alice.signup('alice@example.com');
    await bob.signup('bob@example.com');
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(() => {
    // If a CLI backend were ever started in hosted mode, this would leave a trace.
    const fake = path.join(dir, 'fake-claude.sh');
    fs.writeFileSync(fake, `#!/bin/sh\ntouch "${marker()}"\necho '{}'\n`, { mode: 0o755 });
    process.env.CLAUDE_BIN = fake;
    process.env.OPENCODE_API_KEY = 'sk-test-secret-key';
  });
  afterEach(() => {
    delete process.env.CLAUDE_BIN;
  });

  const jobAnswer = (s: Seen) => ok(s, { requirements: [{ text: 'SQL', kind: 'must', keywords: ['SQL'] }], keywords: [] });

  it('reports the catalog and today\'s allowance, and nothing about local CLIs', async () => {
    const r = await alice.req('GET', '/api/ai/status');
    expect(r.status).toBe(200);
    expect(r.json.provider).toBe('opencode');
    expect(r.json.hosted).toBe(true);
    expect(r.json.catalog.map((m: any) => m.id)).toEqual(OPENCODE_MODELS.map((m) => m.id));
    expect(r.json.settings.opencodeFast).toEqual(DEFAULT_CHOICES.fast);
    expect(r.json.allowance).toMatchObject({ limit: 3, remaining: 3 });
    expect(r.json.providers).toBeUndefined();
    expect(JSON.stringify(r.json)).not.toMatch(/claude code|antigravity|agy/i);
    expect((await h.req('GET', '/api/ai/status')).status).toBe(401);
  });

  it('accepts a catalog model with an effort it supports, per lane, and keeps it per person', async () => {
    const put = await alice.req('PUT', '/api/ai/settings', { opencodeFast: { model: 'gpt-6-luna', effort: 'none' }, opencodeDeep: { model: 'muse-ember-1.0', effort: 'xhigh' } });
    expect(put.status).toBe(200);
    expect(put.json).toEqual({ opencodeFast: { model: 'gpt-6-luna', effort: 'none' }, opencodeDeep: { model: 'muse-ember-1.0', effort: 'xhigh' } });
    expect((await alice.req('GET', '/api/ai/status')).json.settings.opencodeFast).toEqual({ model: 'gpt-6-luna', effort: 'none' });
    expect((await bob.req('GET', '/api/ai/status')).json.settings.opencodeFast).toEqual(DEFAULT_CHOICES.fast);
  });

  it('refuses any other model, an effort the model does not have, and every setting that is not OpenCode', async () => {
    const bad: unknown[] = [
      { opencodeFast: { model: 'claude-opus-5-5', effort: 'high' } },
      { opencodeFast: { model: 'deepseek-v4.1-flash', effort: 'xhigh' } },
      { opencodeDeep: { model: 'claude-haiku-5-5', effort: 'none' } },
      { opencodeDeep: { model: 'gpt-6-luna', effort: 'high', temperature: 2 } },
      { provider: 'claude' },
      { provider: 'agy' },
      { fastModel: 'opus' },
      { agyFastModel: 'gemini' },
    ];
    for (const b of bad) expect((await bob.req('PUT', '/api/ai/settings', b)).status, JSON.stringify(b)).toBe(400);
    expect((await bob.req('GET', '/api/ai/status')).json.settings.opencodeFast).toEqual(DEFAULT_CHOICES.fast);
  });

  it('runs a request on the model and effort that person chose, over HTTP, and never starts a CLI', async () => {
    fallback = jobAnswer;
    seen = [];
    const a = await alice.req('POST', '/api/ai/job', { job: JOB });
    expect(a.status).toBe(200);
    expect(a.json.analysis.requirements[0].text).toBe('SQL');
    // alice's fast lane: gpt-6-luna at none (Responses shape)
    expect(seen[0]!.path).toBe('/openai/v1/responses');
    expect(seen[0]!.body).toMatchObject({ model: 'gpt-6-luna', reasoning: { effort: 'none' } });

    const b = await bob.req('POST', '/api/ai/job', { job: JOB });
    expect(b.status).toBe(200);
    // bob never chose: the default fast lane (deepseek, low)
    expect(seen[1]!.path).toBe('/openai/v1/chat/completions');
    expect(seen[1]!.body).toMatchObject({ model: 'deepseek-v4.1-flash', reasoning_effort: 'low' });
    expect(fs.existsSync(marker())).toBe(false);
  });

  it('stops at the daily cap with a 429 that says when it resets, and the next person is unaffected', async () => {
    fallback = jobAnswer;
    const carol = h.client();
    await carol.signup('carol@example.com');
    for (let i = 0; i < 3; i++) expect((await carol.req('POST', '/api/ai/job', { job: JOB })).status).toBe(200);
    seen = [];
    const over = await carol.req('POST', '/api/ai/job', { job: JOB });
    expect(over.status).toBe(429);
    expect(over.json.error).toBe('ai-quota');
    expect(over.json.resetsAt).toMatch(/T00:00:00/);
    expect(seen).toHaveLength(0); // refused before any call left the server
    expect((await carol.req('GET', '/api/ai/status')).json.allowance).toMatchObject({ remaining: 0 });
    expect((await alice.req('POST', '/api/ai/job', { job: JOB })).status).toBe(200);
  });

  it('answers a provider failure with a plain message and no upstream detail', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fallback = () => ({ status: 401, json: { error: { message: 'key sk-test-secret-key revoked' } } });
    const dave = h.client();
    await dave.signup('dave@example.com');
    const r = await dave.req('POST', '/api/ai/job', { job: JOB });
    expect(r.status).toBe(502);
    expect(r.text).not.toContain('sk-test');
    expect(r.text).not.toContain('revoked');
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { renderWithChrome } from '../src/node/render';
import { parseResume } from '../src/core/format/parse';
import { SAMPLE_RESUME_MD } from '../src/core/samples';
import { clampDesign } from '../src/core/design/bounds';
import { getDesign } from '../src/node/designs';
import { startServer, type RunningServer } from '../src/server';
import { addInstruction, formatAnswers, formatQuestions, type AddPoint } from '../web/src/ai/store';

let tmp: string;
let srv: RunningServer;
let queue: string;
let log: string;
const PORT = 19_900 + Math.floor(Math.random() * 90);

const enqueue = (...a: unknown[]) => fs.writeFileSync(queue, JSON.stringify(a));
const calls = () => fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length;
const api = (p: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
  fetch(`${srv.url}${p}`, { method, headers: { 'x-rs-token': srv.token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-ai-server-'));
  queue = path.join(tmp, 'queue.json');
  log = path.join(tmp, 'calls.log');
  process.env.RESUME_HOME = tmp;
  process.env.CLAUDE_BIN = path.resolve('tests/fixtures/fake-claude.mjs');
  process.env.FAKE_CLAUDE_QUEUE = queue;
  process.env.FAKE_CLAUDE_LOG = log;
  srv = await startServer({ port: PORT });
});
afterAll(async () => {
  await srv.close();
  for (const k of ['CLAUDE_BIN', 'FAKE_CLAUDE_QUEUE', 'FAKE_CLAUDE_LOG', 'FAKE_CLAUDE_SLEEP', 'FAKE_CLAUDE_FAIL']) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  fs.writeFileSync(log, '');
  delete process.env.FAKE_CLAUDE_SLEEP;
  delete process.env.FAKE_CLAUDE_FAIL;
  delete process.env.FAKE_CLAUDE_ANSWER;
});

describe('AI routes', () => {
  const line = '- Cut cloud spend by 31% by right-sizing Kubernetes workloads and moving batch jobs to spot capacity.';

  it('require the token like every other /api route', async () => {
    const r = await fetch(`${srv.url}/api/ai/edit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(r.status).toBe(403);
    expect(calls()).toBe(0);
  });

  it('status reports the CLI and the model settings; settings validate and persist', async () => {
    const s = await (await api('/api/ai/status')).json();
    expect(s).toMatchObject({ available: true, provider: 'claude', settings: { provider: 'claude', fastModel: 'haiku', deepModel: 'opus' } });
    const put = await api('/api/ai/settings', { deepModel: 'sonnet' }, 'PUT');
    expect((await put.json()).ai.deepModel).toBe('sonnet');
    expect((await api('/api/ai/settings', { deepModel: 'bad model; rm -rf /' }, 'PUT')).status).toBe(400);
    await api('/api/ai/settings', { deepModel: 'opus' }, 'PUT');
  });

  describe('the Antigravity provider', () => {
    const agy = path.resolve('tests/fixtures/fake-agy.mjs');
    beforeAll(() => {
      process.env.AGY_BIN = agy;
      process.env.FAKE_AGY_QUEUE = queue;
      process.env.FAKE_AGY_LOG = log;
    });
    afterAll(async () => {
      await api('/api/ai/settings', { provider: 'claude' }, 'PUT');
      for (const k of ['AGY_BIN', 'FAKE_AGY_QUEUE', 'FAKE_AGY_LOG', 'FAKE_AGY_MODE']) delete process.env[k];
    });

    it('is chosen in settings, which report both CLIs and say which one answers', async () => {
      const put = await api('/api/ai/settings', { provider: 'agy', agyFastModel: 'gemini-4-neon-low' }, 'PUT');
      expect(put.status).toBe(200);
      const s = await (await api('/api/ai/status')).json();
      expect(s).toMatchObject({
        available: true,
        version: '1.5.23-fake',
        provider: 'agy',
        providers: { claude: { available: true, version: '9.9.9 (Fake Claude)' }, agy: { available: true, version: '1.5.23-fake' } },
        settings: { provider: 'agy', agyFastModel: 'gemini-4-neon-low', fastModel: 'haiku' },
      });
      const models = await (await api('/api/ai/models')).json();
      expect(models.agy.map((m: { id: string }) => m.id)).toContain('gemini-4-carbon-medium');
    });

    it('answers edits through agy, locked down, and none through claude', async () => {
      await api('/api/ai/settings', { provider: 'agy' }, 'PUT');
      enqueue({ reply: 'Shorter.', ops: [{ op: 'replace', find: line, replace: '- Cut cloud spend by 31%.' }] });
      const r = await api('/api/ai/edit', { markdown: SAMPLE_RESUME_MD, instruction: 'shorten' });
      expect(r.status).toBe(200);
      expect((await r.json()).reply).toBe('Shorter.');
      const entries = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { kind?: string; args: string[] });
      expect(entries.filter((e) => e.kind === 'run')).toHaveLength(1);
      expect(entries.filter((e) => !e.kind)).toHaveLength(0); // the fake claude logs lines without a kind
    });

    it('refuses to start in a mode that is not the locked-down one, with a message rather than a hang', async () => {
      await api('/api/ai/settings', { provider: 'agy' }, 'PUT');
      process.env.FAKE_AGY_MODE = 'always-proceed';
      const r = await api('/api/ai/edit', { markdown: SAMPLE_RESUME_MD, instruction: 'shorten' });
      delete process.env.FAKE_AGY_MODE;
      expect(r.status).toBe(502);
      expect((await r.json()).message).toContain('safety settings');
    });

    it('validates what it accepts', async () => {
      for (const bad of [{ provider: 'openai' }, { agyFastModel: '--dangerously-skip-permissions' }, { agyDeepModel: 'a b' }, { unknownKey: 'x' }]) {
        expect((await api('/api/ai/settings', bad, 'PUT')).status, JSON.stringify(bad)).toBe(400);
      }
    });
  });

  it('edit returns a proposal', async () => {
    enqueue({ reply: 'Shorter.', ops: [{ op: 'replace', find: line, replace: '- Cut cloud spend by 31%.' }] });
    const r = await api('/api/ai/edit', { markdown: SAMPLE_RESUME_MD, instruction: 'shorten' });
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.reply).toBe('Shorter.');
    expect(j.ops).toHaveLength(1);
  });

  it('edit accepts the add mode and carries the model’s question back to the page', async () => {
    enqueue({ reply: '', questions: [{ about: 'Pulumi', question: 'Which role used it?' }], ops: [] });
    const r = await api('/api/ai/edit', { markdown: SAMPLE_RESUME_MD, instruction: 'I have Pulumi. Add it.', mode: 'add', history: [] });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ questions: [{ about: 'Pulumi', question: 'Which role used it?' }], ops: [] });
    expect(calls()).toBe(1);
  });

  it('Add all fits the largest job analysis the app can hold, in both rounds, through the real route', async () => {
    // JobSchema allows 40 requirements and 60 other terms. Every one of them missing is the worst case for the instruction.
    const points: AddPoint[] = [
      ...Array.from({ length: 40 }, (_, i) => ({ text: `Requirement ${i + 1}: hands-on experience operating production systems at scale`, kind: i % 2 ? ('nice' as const) : ('must' as const), keywords: ['alpha-tool', 'beta-tool', 'gamma-tool', 'delta-tool', 'epsilon-tool'] })),
      ...Array.from({ length: 60 }, (_, i) => ({ text: `Term number ${i + 1}`, kind: 'term' as const, keywords: [`Term number ${i + 1}`] })),
    ];
    const first = addInstruction(points);
    expect(first.length).toBeGreaterThan(8_000); // the old cap would have refused this
    const questions = Array.from({ length: 12 }, (_, i) => ({ about: points[i]!.text, question: `Which role used ${points[i]!.keywords[0]}, and for roughly how long did you work with it?` }));

    enqueue({ reply: '', ops: [], questions });
    const one = await api('/api/ai/edit', { markdown: SAMPLE_RESUME_MD, instruction: first, mode: 'add', lane: 'deep', history: [] });
    expect(one.status).toBe(200);
    expect((await one.json()).questions).toHaveLength(12);

    enqueue({ reply: 'Done.', ops: [] });
    const two = await api('/api/ai/edit', {
      markdown: SAMPLE_RESUME_MD,
      instruction: formatAnswers(questions, questions.map((_, i) => `Answer ${i + 1}: at my last company, for about two years.`)),
      mode: 'add',
      lane: 'deep',
      history: [
        { role: 'user', content: first },
        { role: 'assistant', content: formatQuestions(questions) },
      ],
    });
    expect(two.status).toBe(200);
    expect((await two.json()).reply).toBe('Done.');
  });

  it('edit validates its input without spawning anything', async () => {
    expect((await api('/api/ai/edit', { markdown: 'x', instruction: '' })).status).toBe(400);
    expect((await api('/api/ai/edit', { markdown: 'abc', instruction: 'x', selection: { from: 0, to: 99 } })).status).toBe(400);
    expect((await api('/api/ai/edit', { markdown: 'abc', instruction: 'x', mode: 'rewrite-everything' })).status).toBe(400);
    expect(calls()).toBe(0);
  });

  it('maps AI failures to useful statuses', async () => {
    process.env.FAKE_CLAUDE_FAIL = 'Not logged in';
    const r = await api('/api/ai/edit', { markdown: SAMPLE_RESUME_MD, instruction: 'x' });
    expect(r.status).toBe(502);
    expect((await r.json()).message).toContain('Not logged in');
  });

  it('job analysis needs a real description and returns the analysis', async () => {
    expect((await api('/api/ai/job', { job: 'short' })).status).toBe(400);
    enqueue({ requirements: [{ text: 'Go', kind: 'must', keywords: ['Go'] }], keywords: [] });
    const r = await api('/api/ai/job', { job: 'We are hiring a backend engineer who knows Go well.' });
    expect((await r.json()).analysis.requirements).toHaveLength(1);
  });

  it('import accepts pasted text', async () => {
    enqueue({ markdown: '---\nname: X Y\n---\n', notes: [] });
    const r = await api('/api/ai/import', { kind: 'text', text: 'X Y\nSoftware engineer with many years of experience building things.' });
    expect(r.status).toBe(200);
    expect((await r.json()).markdown).toContain('name: X Y');
  });

  it('import reads a real PDF, then hands the extracted text (not the file) to the model', async () => {
    const doc = parseResume(SAMPLE_RESUME_MD);
    const design = clampDesign(getDesign('classic')!.design).design;
    const pdf = (await renderWithChrome({ doc, design }, { pdf: true })).pdf!;
    enqueue({ markdown: '---\nname: Alex Morgan\n---\n', notes: [] });
    const r = await api('/api/ai/import', { kind: 'pdf', dataBase64: Buffer.from(pdf).toString('base64') });
    expect(r.status).toBe(200);
    const sent = JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n')[0]!).prompt as string;
    expect(sent).toContain('Alex Morgan');
    expect(sent).toContain('Northwind Payments');
    expect(sent).toContain('<raw_resume_text>');
  });

  it('import explains unreadable and empty files instead of calling the AI', async () => {
    const bad = await api('/api/ai/import', { kind: 'pdf', dataBase64: Buffer.from('not a pdf').toString('base64') });
    expect(bad.status).toBe(422);
    expect((await bad.json()).error).toBe('unreadable');
    const empty = await api('/api/ai/import', { kind: 'text', text: 'hi' });
    expect(empty.status).toBe(422);
    expect(calls()).toBe(0);
  });

  it('cover letter needs the job description on the resume', async () => {
    const slug = (await (await api('/api/state')).json()).resumes[0].slug as string;
    const noJob = await api(`/api/resumes/${slug}/cover-letter/generate`, {});
    expect(noJob.status).toBe(422);
    expect((await noJob.json()).error).toBe('no-job');
    const bundle = (await (await api(`/api/resumes/${slug}`)).json()).bundle;
    await api(`/api/resumes/${slug}`, { job: 'Backend engineer, Go, Kubernetes.', baseHash: bundle.hash }, 'PUT');
    enqueue({ letter: 'Dear team,\n\nHi.\n\nAlex' });
    const ok = await api(`/api/resumes/${slug}/cover-letter/generate`, {});
    expect((await ok.json()).letter).toContain('Dear team');
  });

  it('caps parallel AI requests', async () => {
    process.env.FAKE_CLAUDE_SLEEP = '1200';
    process.env.FAKE_CLAUDE_ANSWER = JSON.stringify({ reply: 'a', ops: [] });
    const body = { markdown: SAMPLE_RESUME_MD, instruction: 'x' };
    const first = [api('/api/ai/edit', body), api('/api/ai/edit', body), api('/api/ai/edit', body)];
    await new Promise((r) => setTimeout(r, 300));
    const fourth = await api('/api/ai/edit', body);
    expect(fourth.status).toBe(429);
    for (const r of await Promise.all(first)) expect(r.status).toBe(200);
    delete process.env.FAKE_CLAUDE_ANSWER;
  });
});

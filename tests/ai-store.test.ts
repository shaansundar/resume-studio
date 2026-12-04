import { describe, expect, it, vi } from 'vitest';
import { SAMPLE_RESUME_MD } from '../src/core/samples';
import { ApiError } from '../web/src/api';
import { matchScore } from '../src/core/match';
import { coverageAfter, createAiStore, formatAnswers, formatQuestions, hashText, hunkBody, liveMatch, missingPoints, type AiDeps } from '../web/src/ai/store';
import type { Notice } from '../web/src/store';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const A = '- Mentored five engineers; two were promoted to senior within two years.';
const B = '- Cut cloud spend by 31% by right-sizing Kubernetes workloads and moving batch jobs to spot capacity.';

function setup(opts: { reply?: any; delay?: number } = {}) {
  let md = SAMPLE_RESUME_MD;
  let job = 'We need a Go engineer with Kubernetes experience.';
  let coverLetter = '';
  let slug: string | null = 'ada';
  let sample = false;
  const newBlank = vi.fn(async () => {
    md = '---\nname: Your Name\n---\n\n## Summary\n\n';
  });
  const applied: Array<{ md: string; origin: string }> = [];
  const notices: Notice[] = [];
  const store: Record<string, string> = {};
  const calls: any[] = [];
  const events: string[] = [];
  const aiEdit = vi.fn(async (body: any, signal?: AbortSignal) => {
    calls.push(body);
    if (opts.delay) {
      await new Promise<void>((res, rej) => {
        const t = setTimeout(res, opts.delay);
        signal?.addEventListener('abort', () => { clearTimeout(t); rej(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
      });
    }
    const r = typeof opts.reply === 'function' ? opts.reply(body) : opts.reply;
    return r ?? { reply: 'ok', ops: [], warnings: [], dropped: [], ms: 1 };
  });
  const deps: AiDeps = {
    api: {
      aiStatus: async () => ({ available: true, provider: 'claude' as const, providers: { claude: { available: true }, agy: { available: false } }, settings: { provider: 'claude' as const, fastModel: 'haiku', deepModel: 'opus', agyFastModel: 'gemini-4-hydrogen-low', agyDeepModel: 'gemini-4-carbon-medium' } }),
      aiEdit,
      aiJob: vi.fn(async () => ({ analysis: { requirements: [{ text: 'Go', kind: 'must' as const, keywords: ['Go'] }], keywords: ['Terraform'] } })),
      aiCoverLetter: vi.fn(async () => ({ letter: 'Dear team' })),
      snapshot: vi.fn(async () => (events.push('snapshot'), { version: null })),
    } as any,
    editor: {
      get markdown() { return md; },
      applyExternal(next, _m, origin) { events.push('apply'); applied.push({ md: next, origin }); md = next; },
    },
    app: () => ({ slug, job, coverLetter, isSample: sample, newBlankResume: newBlank, saveNow: async () => void events.push('save'), undo: () => events.push('undo') as unknown as void, setCoverLetter: (t: string) => (coverLetter = t) }),
    notify: (n) => notices.push(n),
    storage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => void (store[k] = v) },
  };
  const ai = createAiStore(deps);
  return { ai, deps, applied, notices, calls, events, aiEdit, store, newBlank, setSample: (b: boolean) => (sample = b), edit: (t: string) => (md = t), get md() { return md; }, setSlug: (s: string | null) => (slug = s), setJob: (j: string) => (job = j), get coverLetter() { return coverLetter; }, setLetter: (t: string) => (coverLetter = t) };
}

const proposal = (...ops: any[]) => ({ reply: 'Done.', ops, warnings: [], dropped: [], ms: 5 });
const rep = (find: string, replace: string) => ({ op: 'replace', find, replace });

describe('chat and proposals', () => {
  it('sends the document, job and recent history, and turns ops into reviewable hunks', async () => {
    const t = setup({ reply: proposal(rep(A, '- Mentored five engineers.'), rep(B, '- Cut cloud spend by 31%.')) });
    await t.ai.getState().send('shorten these');
    const [msg, answer] = [t.ai.getState().messages[0]!, t.ai.getState().messages[1]!];
    expect(msg).toMatchObject({ role: 'user', text: 'shorten these' });
    expect(t.calls[0]).toMatchObject({ markdown: SAMPLE_RESUME_MD, instruction: 'shorten these', job: 'We need a Go engineer with Kubernetes experience.', mode: 'chat' });
    expect(answer.proposal!.hunks.map((h) => [h.status, h.before, h.after])).toEqual([
      ['pending', A, '- Mentored five engineers.'],
      ['pending', B, '- Cut cloud spend by 31%.'],
    ]);
    expect(t.ai.getState().busy).toBe(false);
    // nothing is applied until the user accepts
    expect(t.applied).toEqual([]);
  });

  it('passes earlier turns as history (not inline or failed ones)', async () => {
    const t = setup({ reply: { reply: 'It is concise already.', ops: [], warnings: [], dropped: [], ms: 1 } });
    await t.ai.getState().send('is it concise?');
    await t.ai.getState().send('and the summary?');
    expect(t.calls[1].history).toEqual([
      { role: 'user', content: 'is it concise?' },
      { role: 'assistant', content: 'It is concise already.' },
    ]);
  });

  it('accepting hunks applies them in ONE editor transaction tagged "ai", after saving and snapshotting', async () => {
    const t = setup({ reply: proposal(rep(A, '- Mentored five engineers.'), rep(B, '- Cut cloud spend by 31%.')) });
    await t.ai.getState().send('shorten');
    const id = t.ai.getState().messages[1]!.id;
    await t.ai.getState().acceptHunks(id, [0, 1]);
    expect(t.applied).toHaveLength(1);
    expect(t.applied[0]!.origin).toBe('ai');
    expect(t.applied[0]!.md).toContain('- Mentored five engineers.\n');
    expect(t.applied[0]!.md).toContain('- Cut cloud spend by 31%.\n');
    expect(t.applied[0]!.md).not.toContain('moving batch jobs');
    expect(t.events).toEqual(['save', 'snapshot', 'apply']);
    expect(t.deps.api.snapshot).toHaveBeenCalledWith('ada', 'Before AI edit', 'ai');
    expect(t.ai.getState().messages[1]!.proposal!.hunks.every((h) => h.status === 'accepted')).toBe(true);
    expect(t.notices.at(-1)).toMatchObject({ kind: 'success', message: 'Applied 2 changes.', action: { label: 'Undo' } });
    t.notices.at(-1)!.action!.run();
    expect(t.events.at(-1)).toBe('undo');
  });

  it('accepts one hunk at a time; the other stays pending and still applies later', async () => {
    const t = setup({ reply: proposal(rep(A, '- Mentored five engineers.'), rep(B, '- Cut cloud spend by 31%.')) });
    await t.ai.getState().send('shorten');
    const id = t.ai.getState().messages[1]!.id;
    await t.ai.getState().acceptHunks(id, [1]);
    expect(t.md).toContain(A);
    expect(t.md).toContain('- Cut cloud spend by 31%.');
    expect(t.ai.getState().messages[1]!.proposal!.hunks.map((h) => h.status)).toEqual(['pending', 'accepted']);
    await t.ai.getState().acceptHunks(id, [0]);
    expect(t.md).toContain('- Mentored five engineers.\n');
    expect(t.applied).toHaveLength(2);
  });

  it('rejecting changes nothing in the document', async () => {
    const t = setup({ reply: proposal(rep(A, 'x')) });
    await t.ai.getState().send('shorten');
    const id = t.ai.getState().messages[1]!.id;
    t.ai.getState().rejectHunks(id, [0]);
    expect(t.ai.getState().messages[1]!.proposal!.hunks[0]!.status).toBe('rejected');
    await t.ai.getState().acceptHunks(id, [0]); // already decided: no-op
    expect(t.applied).toEqual([]);
  });

  it('matches anchors against the CURRENT text, so edits made while the AI worked do not break it', async () => {
    const t = setup({ reply: proposal(rep(A, '- Mentored five engineers.')) });
    await t.ai.getState().send('shorten');
    t.edit(t.md.replace('# Alex Morgan', '# Alex Q. Morgan').replace('name: Alex Morgan', 'name: Alex Q. Morgan'));
    await t.ai.getState().acceptHunks(t.ai.getState().messages[1]!.id, [0]);
    expect(t.applied).toHaveLength(1);
    expect(t.md).toContain('Alex Q. Morgan');
    expect(t.md).toContain('- Mentored five engineers.\n');
  });

  it('marks a hunk stale, without touching the document, when its text was changed meanwhile', async () => {
    const t = setup({ reply: proposal(rep(A, '- Mentored five engineers.')) });
    await t.ai.getState().send('shorten');
    t.edit(t.md.replace('two were promoted', 'three were promoted'));
    const before = t.md;
    await t.ai.getState().acceptHunks(t.ai.getState().messages[1]!.id, [0]);
    expect(t.md).toBe(before);
    expect(t.applied).toEqual([]);
    expect(t.ai.getState().messages[1]!.proposal!.hunks[0]!.status).toBe('stale');
    expect(t.notices.at(-1)).toMatchObject({ kind: 'error' });
  });

  it('shows numbers the guard flagged on the hunk', async () => {
    const t = setup({ reply: { reply: 'r', ops: [rep(B, '- Cut cloud spend by 62%.')], warnings: [{ opIndex: 0, message: '“62%” is not in your resume or your request. Check it is true.' }], dropped: [], ms: 1 } });
    await t.ai.getState().send('punch up');
    expect(t.ai.getState().messages[1]!.proposal!.hunks[0]!.warning).toContain('62%');
  });

  it('describes inserts by their anchor line', async () => {
    const t = setup({ reply: proposal({ op: 'insert_after', find: A, text: '\n- Ran incident reviews.' }) });
    await t.ai.getState().send('add');
    const h = t.ai.getState().messages[1]!.proposal!.hunks[0]!;
    expect(h).toMatchObject({ op: 'insert_after', before: '', after: '\n- Ran incident reviews.', anchor: A });
  });
});

describe('failure, cancel and retry', () => {
  it('shows the server message on the answer and retries the same question', async () => {
    const t = setup();
    t.aiEdit.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 502, body: { message: 'Not logged in' } }));
    await t.ai.getState().send('shorten');
    const failed = t.ai.getState().messages[1]!;
    expect(failed.pending).toBe(false);
    expect(failed.error).toBeTruthy();
    await t.ai.getState().retry(failed.id);
    expect(t.ai.getState().messages).toHaveLength(2); // old pair replaced, not duplicated
    expect(t.calls.at(-1)!.instruction).toBe('shorten');
    expect(t.ai.getState().messages[1]!.error).toBeUndefined();
  });

  it('cancel aborts the request and removes the half-finished exchange', async () => {
    const t = setup({ delay: 500 });
    const p = t.ai.getState().send('shorten');
    await sleep(20);
    expect(t.ai.getState().busy).toBe(true);
    t.ai.getState().cancel();
    await p;
    expect(t.ai.getState().busy).toBe(false);
    expect(t.ai.getState().messages).toEqual([]);
  });

  it('allows one request at a time', async () => {
    const t = setup({ delay: 100 });
    const a = t.ai.getState().send('one');
    await t.ai.getState().send('two'); // ignored
    await a;
    expect(t.calls).toHaveLength(1);
  });
});

describe('inline actions', () => {
  it('send the selection, pin the popover to it, and unpin once every hunk is decided', async () => {
    const from = SAMPLE_RESUME_MD.indexOf(A);
    const t = setup({ reply: proposal(rep(A, '- Mentored five engineers.')) });
    await t.ai.getState().send('Tighten this', { mode: 'inline', selection: { from, to: from + A.length }, lane: 'fast' });
    expect(t.calls[0]).toMatchObject({ mode: 'inline', selection: { from, to: from + A.length }, lane: 'fast' });
    const id = t.ai.getState().messages[1]!.id;
    expect(t.ai.getState().inline).toEqual({ messageId: id, from, to: from + A.length });
    await t.ai.getState().acceptHunks(id, [0]);
    expect(t.ai.getState().inline).toBeNull();
  });

  it('dismissing while it is still thinking cancels the request', async () => {
    const t = setup({ delay: 500 });
    const p = t.ai.getState().send('Tighten this', { mode: 'inline', selection: { from: 0, to: 5 } });
    await sleep(20);
    t.ai.getState().dismissInline();
    await p;
    expect(t.ai.getState().inline).toBeNull();
    expect(t.ai.getState().messages).toEqual([]);
  });
});

describe('interview mode', () => {
  it('applies what the user said straight away (no snapshot spam) and keeps asking', async () => {
    const t = setup({ reply: { reply: 'Where did you work before that?', ops: [rep(A, A + ' Taught juniors.')], warnings: [], dropped: [], ms: 1 } });
    await t.ai.getState().startInterview();
    expect(t.applied).toHaveLength(1);
    expect(t.events).toEqual(['apply']);
    expect(t.ai.getState().messages[1]!.text).toBe('Where did you work before that?');
    expect(t.notices).toEqual([]);
  });

  it('does NOT auto-apply an edit the number guard flagged', async () => {
    const t = setup({ reply: { reply: 'q', ops: [rep(A, '- Mentored 40 engineers.')], warnings: [{ opIndex: 0, message: 'check' }], dropped: [], ms: 1 } });
    await t.ai.getState().startInterview();
    expect(t.applied).toEqual([]);
    expect(t.ai.getState().messages[1]!.proposal!.hunks[0]!.status).toBe('pending');
  });
});

describe('job analysis', () => {
  it('analyses, caches per resume, and restores the cache when switching back', async () => {
    const t = setup();
    await t.ai.getState().analyzeJob();
    const j = t.ai.getState().job;
    expect(j.analysis!.requirements).toHaveLength(1);
    expect(j.forText).toBe(hashText('We need a Go engineer with Kubernetes experience.'));
    t.ai.getState().loadJobFor('other');
    expect(t.ai.getState().job.analysis).toBeNull();
    t.ai.getState().loadJobFor('ada');
    expect(t.ai.getState().job.analysis!.keywords).toEqual(['Terraform']);
  });

  it('refuses to analyse a job description that is too short', async () => {
    const t = setup();
    t.setJob('Go dev');
    await t.ai.getState().analyzeJob();
    expect(t.deps.api.aiJob).not.toHaveBeenCalled();
  });

  it('liveMatch re-scores as the resume text changes', async () => {
    const t = setup();
    await t.ai.getState().analyzeJob();
    const a = t.ai.getState().job.analysis!;
    expect(liveMatch(SAMPLE_RESUME_MD, a)!.score).toBe(100); // the sample mentions Go
    expect(liveMatch('Nothing relevant here.', a)!.score).toBe(0);
    expect(liveMatch('x', null)).toBeNull();
  });

  it('tailoring uses the deep lane', async () => {
    const t = setup();
    await t.ai.getState().tailor();
    expect(t.calls[0]).toMatchObject({ mode: 'tailor', lane: 'deep' });
    expect(t.calls[0].instruction).toContain('Do not claim anything');
  });
});

describe('cover letter', () => {
  it('saves first, writes the letter into the document, and offers undo when it replaced text', async () => {
    const t = setup();
    t.setLetter('My old letter');
    await t.ai.getState().writeCoverLetter();
    expect(t.events[0]).toBe('save');
    expect(t.coverLetter).toBe('Dear team');
    t.notices.at(-1)!.action!.run();
    expect(t.coverLetter).toBe('My old letter');
  });
});

describe('switching resumes', () => {
  it('reset clears the conversation and any pending request', async () => {
    const t = setup({ delay: 500 });
    const p = t.ai.getState().send('x');
    await sleep(20);
    t.ai.getState().reset();
    await p;
    expect(t.ai.getState().messages).toEqual([]);
    expect(t.ai.getState().busy).toBe(false);
  });
});


describe('LinkedIn in the Copilot', () => {
  const URL_ = 'https://www.linkedin.com/in/jane-doe/';
  const BLANK = '---\nname: Your Name\n---\n\n## Summary\n\n';
  const steps = (...states: string[]) => ['Profile', 'Experience', 'Education'].map((label, i) => ({ label, state: states[i] ?? 'pending' }));
  const status = (state: 'running' | 'done' | 'error', st: string[], extra: object = {}) => ({ id: 'job1', state, steps: steps(...st), ...extra }) as any;

  function withLinkedIn(polls: any[], opts: Parameters<typeof setup>[0] = {}) {
    const t = setup(opts);
    let n = 0;
    const api = {
      linkedinStart: vi.fn(async (_url: string) => status('running', [])),
      linkedinStatus: vi.fn(async (_id: string) => polls[Math.min(n++, polls.length - 1)]), // the last answer repeats
      linkedinCancel: vi.fn(async (_id: string) => ({ ok: true as const })),
    };
    Object.assign(t.deps.api, api);
    t.deps.sleep = async () => {};
    return { ...t, ...api };
  }

  it('reads the profile, shows each page as it goes, then asks the editor to build the resume from it', async () => {
    const t = withLinkedIn([status('running', ['done', 'running']), status('done', ['done', 'done', 'skipped'], { chars: 4000, warning: 'Some pages needed a sign-in.' })], { reply: proposal({ op: 'insert_after', find: '## Summary', text: '\n\nBuilds payment systems.' }) });
    t.edit(BLANK);
    const seen: string[] = [];
    const un = t.ai.subscribe((s) => {
      const p = s.messages.at(-1)?.progress;
      if (p) seen.push(`${p.phase}:${p.steps.map((x) => x.state[0]).join('')}`);
    });
    await t.ai.getState().send(URL_);
    un();

    expect(t.linkedinStart).toHaveBeenCalledWith(URL_);
    expect(t.linkedinStatus).toHaveBeenCalledTimes(2);
    expect(seen.some((x) => x.startsWith('reading:dr'))).toBe(true); // Profile done, Experience running
    expect(seen.at(-1)!.startsWith('writing:')).toBe(true);

    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]).toMatchObject({ sourceId: 'job1', lane: 'deep', mode: 'chat', markdown: BLANK });
    expect(t.calls[0].instruction).toMatch(/^Build my resume from the LinkedIn profile text/);
    expect(t.calls[0].instruction).not.toContain('linkedin.com'); // the link is not part of what the model is asked

    const m = t.ai.getState().messages;
    expect(m[0]).toMatchObject({ role: 'user', text: URL_ });
    expect(m[1]!.pending).toBe(false);
    expect(m[1]!.progress).toBeUndefined();
    expect(m[1]!.text).toContain('Some pages needed a sign-in.');
    expect(m[1]!.proposal?.hunks).toHaveLength(1);
    expect(t.ai.getState().busy).toBe(false);
  });

  it('compares instead of building when the resume already has content, and keeps what the user typed', async () => {
    const t = withLinkedIn([status('done', ['done'])]);
    await t.ai.getState().send(`linkedin.com/in/jane-doe`);
    expect(t.calls[0].instruction).toMatch(/^Compare my resume with the LinkedIn profile text/);

    await t.ai.getState().send(`Only add the certifications from (${URL_}) please`);
    expect(t.calls[1].instruction).toBe('Only add the certifications from please\n\nThe source material is the LinkedIn profile text.');
  });

  it('runs a link sent in Interview mode as an ordinary edit: nothing is applied until the user accepts', async () => {
    const t = withLinkedIn([status('done', ['done'])], { reply: proposal({ op: 'insert_after', find: '## Summary', text: '\n\nBuilds payment systems.' }) });
    t.edit(BLANK);
    t.ai.getState().setMode('interview');
    await t.ai.getState().send(URL_);
    expect(t.calls[0].mode).toBe('chat');
    expect(t.applied).toHaveLength(0);
    const m = t.ai.getState().messages[1]!;
    expect(m.kind).toBe('chat');
    expect(m.proposal!.hunks.map((h) => h.status)).toEqual(['pending']);
    expect(m.retry?.mode).toBe('chat');
  });

  it('never merges a profile into the sample: it starts a blank resume first, says so, and then builds', async () => {
    const t = withLinkedIn([status('done', ['done'])]);
    t.setSample(true);
    await t.ai.getState().send(URL_);
    expect(t.newBlank).toHaveBeenCalledTimes(1);
    expect(t.newBlank.mock.invocationCallOrder[0]).toBeLessThan(t.linkedinStart.mock.invocationCallOrder[0]!);
    expect(t.calls[0].markdown).toBe(BLANK);
    expect(t.calls[0].instruction).toMatch(/^Build my resume from the LinkedIn profile text/);
    const m = t.ai.getState().messages;
    expect(m).toHaveLength(2); // the conversation was not wiped by the new resume
    expect(m[1]!.text).toContain('the sample stays as it was');
  });

  it('leaves a resume that is not the sample where it is', async () => {
    const t = withLinkedIn([status('done', ['done'])]);
    await t.ai.getState().send(URL_);
    expect(t.newBlank).not.toHaveBeenCalled();
    expect(t.calls[0].markdown).toBe(SAMPLE_RESUME_MD);
  });

  it('stops without reading anything if the new resume cannot be created', async () => {
    const t = withLinkedIn([status('done', ['done'])]);
    t.setSample(true);
    t.newBlank.mockRejectedValueOnce(new Error('Could not create the resume.'));
    await t.ai.getState().send(URL_);
    expect(t.linkedinStart).not.toHaveBeenCalled();
    expect(t.calls).toHaveLength(0);
    expect(t.ai.getState().messages).toHaveLength(0);
    expect(t.notices.at(-1)).toMatchObject({ kind: 'error', message: 'Could not create the resume.' });
    expect(t.ai.getState().busy).toBe(false);
  });

  it('shows the server message when the read fails, offers a retry, and never calls the editor', async () => {
    const t = withLinkedIn([status('error', ['skipped'], { error: 'LinkedIn asked for a sign-in. Sign in to LinkedIn in Chrome yourself, then try again.' })]);
    await t.ai.getState().send(URL_);
    expect(t.calls).toHaveLength(0);
    const a = t.ai.getState().messages[1]!;
    expect(a.error).toMatch(/Sign in to LinkedIn in Chrome yourself/);
    expect(a.retry?.instruction).toBe(URL_);
    expect(a.progress).toBeUndefined();
    expect(t.ai.getState().busy).toBe(false);
  });

  it('shows a refusal from the server (not a profile link, busy) as it is', async () => {
    const t = withLinkedIn([]);
    t.linkedinStart.mockRejectedValueOnce(new ApiError(429, { message: 'A LinkedIn profile is already being read. Wait for it to finish.' }));
    await t.ai.getState().send(URL_);
    expect(t.ai.getState().messages[1]!.error).toBe('A LinkedIn profile is already being read. Wait for it to finish.');
    expect(t.calls).toHaveLength(0);
  });

  it('stops the read on the server when the user cancels, and leaves no trace in the chat', async () => {
    const t = withLinkedIn([status('running', ['running'])]);
    t.deps.sleep = () => new Promise((r) => setTimeout(r, 20));
    const run = t.ai.getState().send(URL_);
    await sleep(60);
    t.ai.getState().cancel();
    await run;
    expect(t.linkedinCancel).toHaveBeenCalledWith('job1');
    expect(t.calls).toHaveLength(0);
    expect(t.ai.getState().messages).toHaveLength(0);
    expect(t.ai.getState().busy).toBe(false);
  });

  it('also stops it when Stop is pressed while the start request is still in flight', async () => {
    const t = withLinkedIn([]);
    t.linkedinStart.mockImplementationOnce(async () => {
      await sleep(30);
      return status('running', []);
    });
    const run = t.ai.getState().send(URL_);
    await sleep(5);
    t.ai.getState().cancel();
    await run;
    expect(t.linkedinCancel).toHaveBeenCalledWith('job1');
    expect(t.linkedinStatus).not.toHaveBeenCalled();
    expect(t.calls).toHaveLength(0);
    expect(t.ai.getState().messages).toHaveLength(0);
  });

  it('does not touch the browser for ordinary messages or for selection edits that mention a link', async () => {
    const t = withLinkedIn([status('done', ['done'])]);
    await t.ai.getState().send('make this shorter');
    await t.ai.getState().send(`rewrite this like ${URL_}`, { mode: 'inline', selection: { from: 0, to: 10 } });
    await t.ai.getState().send('see https://example.com/in/jane-doe');
    expect(t.linkedinStart).not.toHaveBeenCalled();
    expect(t.calls).toHaveLength(3);
    expect(t.calls.every((c: any) => c.sourceId === undefined)).toBe(true);
  });
});

describe('add a point (+)', () => {
  const INFRA = '- **Infrastructure:** Kubernetes, Terraform, AWS, PostgreSQL, Kafka';
  const requirement = { text: 'Infrastructure as code with Pulumi', kind: 'must' as const, keywords: ['Pulumi'] };
  const analysis = { requirements: [requirement], keywords: [] as string[] };
  const point = { text: requirement.text, kind: requirement.kind, keywords: requirement.keywords };
  const withAnalysis = (t: ReturnType<typeof setup>) => t.ai.setState({ job: { analysis, forText: 'x', busy: false, error: null } });
  const addsPulumi = proposal(rep(INFRA, `${INFRA}, Pulumi`));
  const question = { reply: '', questions: [{ about: 'Pulumi', question: 'Which role used it?' }], ops: [], warnings: [], dropped: [], ms: 1 };

  it('asks in the user’s voice with the exact spellings, shows the proposal in the dialog, and applies nothing yet', async () => {
    const t = setup({ reply: addsPulumi });
    withAnalysis(t);
    await t.ai.getState().send('hello'); // an unrelated chat turn
    await t.ai.getState().startAdd(point);
    const call = t.calls.at(-1);
    expect(call).toMatchObject({ mode: 'add' });
    expect(call.instruction).toContain('I genuinely have this');
    expect(call.instruction).toContain('“Pulumi”');
    expect(call.history).toEqual([]); // the model sees this point's thread only
    expect(t.ai.getState().add).toMatchObject({ phase: 'review', points: [point] });
    expect(t.ai.getState().messages.at(-2)).toMatchObject({ role: 'user', kind: 'add', text: 'Add “Infrastructure as code with Pulumi” to my resume' });
    expect(t.applied).toEqual([]);
  });

  it('accepting applies the proposal as one undo step, closes the dialog, and the live match now covers the point', async () => {
    const t = setup({ reply: addsPulumi });
    withAnalysis(t);
    expect(liveMatch(t.md, analysis)!.score).toBe(0);
    await t.ai.getState().startAdd(point);
    await t.ai.getState().acceptAdd();
    expect(t.ai.getState().add).toBeNull();
    expect(t.applied).toHaveLength(1);
    expect(t.applied[0]!.origin).toBe('ai');
    expect(t.events).toEqual(['save', 'snapshot', 'apply']);
    expect(liveMatch(t.md, analysis)!.score).toBe(100);
    expect(t.notices).toHaveLength(1); // one toast, not the generic "Applied." as well
    expect(t.notices[0]).toMatchObject({ kind: 'success', message: 'Added “Infrastructure as code with Pulumi”. Match 0% → 100%.', action: { label: 'Undo' } });
    t.notices[0]!.action!.run();
    expect(t.events.at(-1)).toBe('undo');
  });

  it('says so when the edit does not make the match checker count the point', async () => {
    const t = setup({ reply: proposal(rep(INFRA, `${INFRA}, infrastructure automation`)) });
    withAnalysis(t);
    await t.ai.getState().startAdd(point);
    await t.ai.getState().acceptAdd();
    expect(t.notices.at(-1)).toMatchObject({ kind: 'info' });
    expect(t.notices.at(-1)!.message).toContain('does not count');
  });

  it('a missing term counts as covered once the resume text contains it', async () => {
    const term = { text: 'Pulumi', kind: 'term' as const, keywords: ['Pulumi'] };
    const t = setup({ reply: addsPulumi });
    t.ai.setState({ job: { analysis: { requirements: [], keywords: ['Pulumi'] }, forText: 'x', busy: false, error: null } });
    await t.ai.getState().startAdd(term);
    expect(t.calls[0].instruction).toContain('the term “Pulumi”');
    await t.ai.getState().acceptAdd();
    expect(t.notices.at(-1)).toMatchObject({ kind: 'success', message: 'Added “Pulumi”.' }); // terms do not move the score
  });

  it('can ask a question, takes the answer, and then proposes; the model gets the question and the original ask as history', async () => {
    let n = 0;
    const t = setup({ reply: () => (n++ === 0 ? question : addsPulumi) });
    withAnalysis(t);
    await t.ai.getState().startAdd(point);
    expect(t.ai.getState().add).toMatchObject({ phase: 'question' });
    const asked = t.ai.getState().messages.at(-1)!;
    expect(asked).toMatchObject({ role: 'assistant', asks: true, text: 'Which role used it?' });
    expect(t.ai.getState().add!.messageId).toBe(asked.id);

    await t.ai.getState().answerAdd('  At Northwind, for two years.  ');
    expect(t.calls[1]).toMatchObject({ mode: 'add', instruction: 'At Northwind, for two years.' });
    expect(t.calls[1].history).toEqual([
      { role: 'user', content: expect.stringContaining('I genuinely have this') }, // what was asked, not the short label
      { role: 'assistant', content: 'Which role used it?' },
    ]);
    expect(t.ai.getState().add).toMatchObject({ phase: 'review' });
  });

  it('keeps what someone was typing in the Copilot, and never reads a LinkedIn link inside a job point', async () => {
    const t = setup({ reply: addsPulumi });
    withAnalysis(t);
    t.ai.getState().setDraft('half-typed thought');
    await t.ai.getState().startAdd({ ...point, text: 'Public profile such as https://www.linkedin.com/in/someone' });
    expect(t.ai.getState().draft).toBe('half-typed thought');
    expect(t.ai.getState().add).toMatchObject({ phase: 'review' }); // no LinkedIn read was attempted
  });

  it('stop before any question closes the dialog and leaves no trace; after a question it returns to the question', async () => {
    const t = setup({ delay: 80, reply: () => question });
    withAnalysis(t);
    const first = t.ai.getState().startAdd(point);
    await sleep(15);
    expect(t.ai.getState().add).toMatchObject({ phase: 'working' });
    t.ai.getState().stopAdd();
    await first;
    expect(t.ai.getState().add).toBeNull();
    expect(t.ai.getState().messages).toEqual([]);
    expect(t.ai.getState().busy).toBe(false);

    await t.ai.getState().startAdd(point);
    expect(t.ai.getState().add).toMatchObject({ phase: 'question' });
    const second = t.ai.getState().answerAdd('At Northwind');
    await sleep(15);
    t.ai.getState().stopAdd();
    await second;
    expect(t.ai.getState().add).toMatchObject({ phase: 'question' });
    expect(t.ai.getState().messages).toHaveLength(2); // the first ask and its question; the half-finished answer is gone
  });

  it('closing while it works cancels the request; closing a proposal leaves it pending in the Copilot', async () => {
    const t = setup({ delay: 60, reply: addsPulumi });
    withAnalysis(t);
    const run = t.ai.getState().startAdd(point);
    await sleep(15);
    t.ai.getState().closeAdd();
    await run;
    expect(t.ai.getState().add).toBeNull();
    expect(t.ai.getState().messages).toEqual([]);

    await t.ai.getState().startAdd(point);
    t.ai.getState().closeAdd();
    expect(t.ai.getState().add).toBeNull();
    expect(t.ai.getState().messages.at(-1)!.proposal!.hunks[0]!.status).toBe('pending');
    expect(t.applied).toEqual([]);
  });

  it('discard dismisses the proposal and applies nothing', async () => {
    const t = setup({ reply: addsPulumi });
    withAnalysis(t);
    await t.ai.getState().startAdd(point);
    t.ai.getState().discardAdd();
    expect(t.ai.getState().add).toBeNull();
    expect(t.ai.getState().messages.at(-1)!.proposal!.hunks[0]!.status).toBe('rejected');
    expect(t.applied).toEqual([]);
  });

  it('a failed request shows the error in the dialog and "try again" replaces the failed pair', async () => {
    const t = setup({ reply: addsPulumi });
    withAnalysis(t);
    t.aiEdit.mockRejectedValueOnce(new ApiError(502, { message: 'Not logged in' }));
    await t.ai.getState().startAdd(point);
    expect(t.ai.getState().add).toMatchObject({ phase: 'error', error: 'Not logged in' });
    await t.ai.getState().retryAdd();
    expect(t.ai.getState().add).toMatchObject({ phase: 'review' });
    expect(t.ai.getState().messages).toHaveLength(2);
    expect(t.calls.at(-1)).toMatchObject({ mode: 'add' });
    expect(t.calls.at(-1).instruction).toContain('I genuinely have this'); // the retry asks the same thing
    expect(t.ai.getState().messages[0]!.text).toBe('Add “Infrastructure as code with Pulumi” to my resume');
  });

  it('when the text changed under the proposal, the dialog says so and nothing is applied', async () => {
    const t = setup({ reply: addsPulumi });
    withAnalysis(t);
    await t.ai.getState().startAdd(point);
    t.edit(t.md.replace('PostgreSQL', 'Postgres')); // the line the proposal anchors to no longer reads the same
    await t.ai.getState().acceptAdd();
    expect(t.applied).toEqual([]);
    expect(t.ai.getState().add).toMatchObject({ phase: 'error', error: expect.stringContaining('changed') });
    expect(t.notices).toEqual([]); // the dialog reports it, not a toast behind it
  });

  it('shows the model’s explanation when there is nothing to change', async () => {
    const t = setup({ reply: { reply: 'Your Skills line already lists it.', ops: [], warnings: [], dropped: [], ms: 1 } });
    withAnalysis(t);
    await t.ai.getState().startAdd(point);
    expect(t.ai.getState().add).toMatchObject({ phase: 'nothing' });
    expect(t.ai.getState().messages.at(-1)!.text).toBe('Your Skills line already lists it.');
  });

  it('is closed when the conversation is reset (the resume changed)', async () => {
    const t = setup({ reply: addsPulumi });
    withAnalysis(t);
    await t.ai.getState().startAdd(point);
    t.ai.getState().reset();
    expect(t.ai.getState().add).toBeNull();
  });

  describe('Add all', () => {
    const rust = { text: 'Experience with Rust', kind: 'nice' as const, keywords: ['Rust'] };
    const grpc = { text: 'gRPC', kind: 'term' as const, keywords: ['gRPC'] };
    const LANGS = '- **Languages:** Go, Python, TypeScript, SQL';
    const all = [point, rust, grpc];
    const bigAnalysis = { requirements: [requirement, { text: rust.text, kind: rust.kind, keywords: rust.keywords }], keywords: ['gRPC'] };
    const withBig = (t: ReturnType<typeof setup>) => t.ai.setState({ job: { analysis: bigAnalysis, forText: 'x', busy: false, error: null } });
    const twoHunks = proposal(rep(INFRA, `${INFRA}, Pulumi`), rep(LANGS, `${LANGS}, Rust`));

    it('asks about every point in one request, on the deep model, and labels the chat turn', async () => {
      const t = setup({ reply: proposal(rep(INFRA, `${INFRA}, Pulumi, gRPC`)) });
      withBig(t);
      await t.ai.getState().startAddAll(all);
      expect(t.calls[0]).toMatchObject({ mode: 'add', lane: 'deep' });
      const ask = t.calls[0].instruction as string;
      expect(ask).toContain('these 3 points');
      expect(ask).toContain('1. The requirement “Infrastructure as code with Pulumi”. Write it using one of these exact spellings');
      expect(ask).toContain('2. The requirement “Experience with Rust” (nice to have).');
      expect(ask).toContain('3. The term “gRPC”.');
      expect(ask).toContain('into one edit');
      expect(t.ai.getState().messages[0]!.text).toBe('Add all 3 points to my resume');
      expect(t.ai.getState().add).toMatchObject({ phase: 'review', points: all, lane: 'deep' });
    });

    it('a single point stays on the fast model', async () => {
      const t = setup({ reply: addsPulumi });
      withAnalysis(t);
      await t.ai.getState().startAddAll([point]);
      expect(t.calls[0].lane).toBeUndefined();
    });

    it('can ask about several points; the answers go back as one numbered message on the same lane, and the model sees both sides', async () => {
      const qs = [{ about: 'Pulumi', question: 'Which role used it?' }, { about: 'Rust', question: 'At work or on your own?' }];
      let n = 0;
      const t = setup({ reply: () => (n++ === 0 ? { reply: '', questions: qs, ops: [], warnings: [], dropped: [], ms: 1 } : twoHunks) });
      withBig(t);
      await t.ai.getState().startAddAll(all);
      const asked = t.ai.getState().messages.at(-1)!;
      expect(t.ai.getState().add).toMatchObject({ phase: 'question' });
      expect(asked.questions).toEqual(qs);
      expect(asked.text).toBe('1. (Pulumi) Which role used it?\n2. (Rust) At work or on your own?');

      await t.ai.getState().answerAdd(formatAnswers(qs, ['At Northwind', '']));
      expect(t.calls[1]).toMatchObject({ mode: 'add', lane: 'deep' }); // not dropped back to fast
      expect(t.calls[1].instruction).toBe('1. At Northwind\n2. Skip this one: make your best attempt with what you know, and use a visible [placeholder] for anything I have not told you.');
      expect(t.calls[1].history.map((h: any) => h.content)).toEqual([expect.stringContaining('these 3 points'), asked.text]);
      expect(t.ai.getState().add).toMatchObject({ phase: 'review' });
    });

    it('accepting applies every change in ONE editor transaction, so one undo reverts all of them', async () => {
      const t = setup({ reply: twoHunks });
      withBig(t);
      await t.ai.getState().startAddAll([point, rust]);
      await t.ai.getState().acceptAdd([0, 1]);
      expect(t.applied).toHaveLength(1);
      expect(t.md).toContain(', Pulumi');
      expect(t.md).toContain(', Rust');
      expect(t.events).toEqual(['save', 'snapshot', 'apply']);
      expect(t.notices).toHaveLength(1);
      expect(t.notices[0]).toMatchObject({ kind: 'success', message: 'Added all 2 points. Match 0% → 100%.', action: { label: 'Undo' } });
    });

    it('with some changes switched off, applies only the others, dismisses the rest, and says which point is still not counted', async () => {
      const t = setup({ reply: twoHunks });
      withBig(t);
      await t.ai.getState().startAddAll([point, rust]);
      await t.ai.getState().acceptAdd([0]);
      expect(t.md).toContain(', Pulumi');
      expect(t.md).not.toContain(', Rust');
      expect(t.ai.getState().messages.at(-1)!.proposal!.hunks.map((h) => h.status)).toEqual(['accepted', 'rejected']);
      expect(t.notices.at(-1)).toMatchObject({ kind: 'info' });
      expect(t.notices.at(-1)!.message).toContain('does not count “Experience with Rust”');
      expect(t.ai.getState().add).toBeNull();
    });

    it('with every change switched off, it is a discard', async () => {
      const t = setup({ reply: twoHunks });
      withBig(t);
      await t.ai.getState().startAddAll([point, rust]);
      await t.ai.getState().acceptAdd([]);
      expect(t.applied).toEqual([]);
      expect(t.ai.getState().add).toBeNull();
      expect(t.ai.getState().messages.at(-1)!.proposal!.hunks.map((h) => h.status)).toEqual(['rejected', 'rejected']);
    });
  });

  describe('editing a recommendation', () => {
    const id = () => t.ai.getState().messages.at(-1)!.id;
    const hunk = (i = 0) => t.ai.getState().messages.at(-1)!.proposal!.hunks[i]!;
    const ops = () => t.ai.getState().messages.at(-1)!.proposal!.ops;
    let t: ReturnType<typeof setup>;

    it('applies the person’s wording, not the model’s: the hunk and the op both change', async () => {
      t = setup({ reply: addsPulumi });
      withAnalysis(t);
      await t.ai.getState().startAdd(point);
      const mine = '- **Infrastructure:** Kubernetes, Terraform, Pulumi, AWS, PostgreSQL, Kafka';
      t.ai.getState().editHunk(id(), 0, mine);
      expect(hunk().after).toBe(mine);
      expect(hunk().proposed).toBe(`${INFRA}, Pulumi`); // the model's text is kept, for reset
      expect((ops()[0] as any).replace).toBe(mine);
      await t.ai.getState().acceptAdd([0]);
      expect(t.md).toContain(mine);
      expect(t.md).not.toContain(`${INFRA}, Pulumi`);
    });

    it('keeps the newlines around an inserted bullet out of the edit, so the bullet cannot be glued to the line before', async () => {
      t = setup({ reply: proposal({ op: 'insert_after', find: A, text: '\n- Ran incident reviews with Pulumi.' }) });
      withAnalysis(t);
      await t.ai.getState().startAdd(point);
      expect(hunkBody(hunk())).toBe('- Ran incident reviews with Pulumi.');
      t.ai.getState().editHunk(id(), 0, '- Ran Pulumi game days.');
      expect(hunk().after).toBe('\n- Ran Pulumi game days.');
      expect((ops()[0] as any).text).toBe('\n- Ran Pulumi game days.');
      await t.ai.getState().acceptAdd([0]);
      expect(t.md).toContain(`${A}\n- Ran Pulumi game days.`);
    });

    it('resetting gives back the model’s text and its warning', async () => {
      t = setup({ reply: { reply: 'r', ops: [rep(B, '- Cut cloud spend by 62%.')], warnings: [{ opIndex: 0, message: '“62%” is not in your resume or your request. Check it is true.' }], dropped: [], ms: 1 } });
      withAnalysis(t);
      await t.ai.getState().startAdd(point);
      t.ai.getState().editHunk(id(), 0, '- Cut cloud spend a lot.');
      t.ai.getState().editHunk(id(), 0, hunkBody({ after: hunk().proposed, proposed: hunk().proposed }));
      expect(hunk().after).toBe('- Cut cloud spend by 62%.');
      expect(hunk().warning).toContain('62%');
    });

    it('a number the model invented stays flagged if it survives the edit; one the person types is theirs', async () => {
      t = setup({ reply: { reply: 'r', ops: [rep(B, '- Cut cloud spend by 62%.')], warnings: [{ opIndex: 0, message: '“62%” is not in your resume or your request. Check it is true.' }], dropped: [], ms: 1 } });
      withAnalysis(t);
      await t.ai.getState().startAdd(point);
      t.ai.getState().editHunk(id(), 0, '- Cut cloud spend by 62% across all clusters.'); // edited elsewhere, 62% still there
      expect(hunk().warning).toContain('62%');
      t.ai.getState().editHunk(id(), 0, '- Cut cloud spend by 40%.'); // their own figure
      expect(hunk().warning).toBeUndefined();
    });

    it('cannot edit a deletion, or a change that was already decided', async () => {
      t = setup({ reply: proposal({ op: 'delete', find: A }) });
      withAnalysis(t);
      await t.ai.getState().startAdd(point);
      t.ai.getState().editHunk(id(), 0, 'x');
      expect(hunk().after).toBe('');
      t.ai.getState().rejectHunks(id(), [0]);
      t.ai.getState().editHunk(id(), 0, 'x');
      expect(hunk().after).toBe('');
    });
  });

  it('missingPoints lists the unmet requirements and then the missing terms; coverageAfter shows what a change would cover', () => {
    const job = { requirements: [requirement, { text: 'Kubernetes in production', kind: 'must' as const, keywords: ['Kubernetes'] }], keywords: ['gRPC', 'Terraform'] };
    const m = matchScore(SAMPLE_RESUME_MD, job);
    expect(missingPoints(m)).toEqual([point, { text: 'gRPC', kind: 'term', keywords: ['gRPC'] }]);
    const gRPC = missingPoints(m)[1]!;
    expect(coverageAfter(SAMPLE_RESUME_MD, [], job, [point, gRPC])!.map((c) => c.covered)).toEqual([false, false]);
    expect(coverageAfter(SAMPLE_RESUME_MD, [rep(INFRA, `${INFRA}, Pulumi`) as any], job, [point, gRPC])!.map((c) => c.covered)).toEqual([true, false]);
    expect(coverageAfter(SAMPLE_RESUME_MD, [], null, [point])).toBeNull();
  });

  it('formats questions and answers for one point or several', () => {
    expect(formatQuestions([{ about: 'Pulumi', question: 'Which role?' }])).toBe('Which role?');
    expect(formatQuestions([{ about: 'Pulumi', question: 'Which role?' }, { about: '', question: 'Why?' }])).toBe('1. (Pulumi) Which role?\n2. Why?');
    expect(formatAnswers([{ about: '', question: 'q' }], ['  At Northwind '])).toBe('At Northwind');
    expect(formatAnswers([{ about: '', question: 'q' }], [])).toContain('Skip this one');
  });

  it('does not start while another request is running', async () => {
    const t = setup({ delay: 80 });
    withAnalysis(t);
    const chat = t.ai.getState().send('one');
    await t.ai.getState().startAdd(point);
    await chat;
    expect(t.calls).toHaveLength(1);
    expect(t.ai.getState().add).toBeNull();
  });
});

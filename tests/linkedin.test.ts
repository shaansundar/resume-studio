import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classifyLanding, findLinkedInUrl, linkedInPages, parseLinkedInProfile, withoutLinkedInUrl } from '../src/core/linkedin';
import { ALLOWED_TOOL_NAMES, decide, normalizeUrl } from '../src/node/ai/browser-policy.mjs';
import { parsePageText, preflightGuard, runBrowserRead } from '../src/node/ai/browser-read';
import { LinkedInJobs, compileProfile, type Reader } from '../src/node/ai/linkedin';

const CH = 'mcp__claude-in-chrome__';
const GUARD = fileURLToPath(new URL('../src/node/ai/browser-guard.mjs', import.meta.url));
const profile = parseLinkedInProfile('https://www.linkedin.com/in/jane-doe/')!;
const PAGES = linkedInPages(profile);
const URLS = PAGES.map((p) => p.url);

describe('parseLinkedInProfile', () => {
  it('accepts the shapes people paste and returns one canonical link', () => {
    for (const s of [
      'https://www.linkedin.com/in/jane-doe/',
      'https://www.linkedin.com/in/jane-doe',
      'linkedin.com/in/jane-doe',
      'www.linkedin.com/in/jane-doe/details/experience/',
      'http://in.linkedin.com/in/jane-doe/?utm_source=share&utm_medium=member_ios',
    ]) {
      expect(parseLinkedInProfile(s), s).toEqual({ slug: 'jane-doe', url: 'https://www.linkedin.com/in/jane-doe/' });
    }
    expect(parseLinkedInProfile('https://www.linkedin.com/in/Jane-Doe/')?.url).toBe('https://www.linkedin.com/in/Jane-Doe/');
    expect(parseLinkedInProfile('https://www.linkedin.com/in/%E5%BC%A0-wei-123/')?.slug).toBe('%E5%BC%A0-wei-123');
  });

  it('rejects everything that is not a plain profile link', () => {
    for (const s of [
      '',
      'jane-doe',
      'https://evil.com/in/jane-doe/',
      'https://linkedin.com.evil.com/in/jane-doe/',
      'https://notlinkedin.com/in/jane-doe/',
      'https://www.linkedin.com/company/acme/',
      'https://www.linkedin.com/in/',
      'https://www.linkedin.com/in/ab',
      'https://www.linkedin.com/feed/',
      'https://www.linkedin.com/redir/redirect?url=https%3A%2F%2Fevil.com',
      'https://user:pw@www.linkedin.com/in/jane-doe/',
      'https://www.linkedin.com:8443/in/jane-doe/',
      'ftp://www.linkedin.com/in/jane-doe/',
      'javascript:alert(1)',
      'https://www.linkedin.com/in/jane doe',
      'https://www.linkedin.com/in/jane<script>',
      'https://www.linkedin.com/in/jane%2F..%2Fadmin',
      'https://www.linkedin.com/in/%ZZ-bad',
    ]) {
      expect(parseLinkedInProfile(s), s).toBeNull();
    }
  });

  it('finds the link inside a message and removes it again', () => {
    const t = 'Build my resume from https://www.linkedin.com/in/jane-doe/.';
    const hit = findLinkedInUrl(t)!;
    expect(hit.profile.slug).toBe('jane-doe');
    expect(hit.raw).toBe('https://www.linkedin.com/in/jane-doe/');
    expect(withoutLinkedInUrl(t, hit.raw)).toBe('Build my resume from.');
    expect(findLinkedInUrl('see (linkedin.com/in/jane-doe) please')?.profile.slug).toBe('jane-doe');
    expect(findLinkedInUrl('https://example.com/in/jane-doe')).toBeNull();
    expect(withoutLinkedInUrl('https://www.linkedin.com/in/jane-doe/', 'https://www.linkedin.com/in/jane-doe/')).toBe('');
  });

  it('lists the profile and its detail pages and nothing else', () => {
    expect(URLS).toEqual([
      'https://www.linkedin.com/in/jane-doe/',
      'https://www.linkedin.com/in/jane-doe/details/experience/',
      'https://www.linkedin.com/in/jane-doe/details/education/',
      'https://www.linkedin.com/in/jane-doe/details/skills/',
      'https://www.linkedin.com/in/jane-doe/details/certifications/',
      'https://www.linkedin.com/in/jane-doe/details/projects/',
    ]);
  });
});

describe('classifyLanding', () => {
  it('tells a profile from a sign-in wall from somewhere else', () => {
    expect(classifyLanding('https://www.linkedin.com/in/jane-doe/', profile)).toBe('profile');
    expect(classifyLanding('https://www.linkedin.com/in/JANE-DOE/details/skills/', profile)).toBe('profile');
    for (const u of ['https://www.linkedin.com/authwall?trk=x', 'https://www.linkedin.com/login', 'https://www.linkedin.com/uas/login?session_redirect=x', 'https://www.linkedin.com/checkpoint/challenge/abc']) {
      expect(classifyLanding(u, profile), u).toBe('sign-in');
    }
    for (const u of ['https://www.linkedin.com/feed/', 'https://www.linkedin.com/in/someone-else/', 'https://linkedin.com.evil.com/in/jane-doe/', 'not a url', 'https://example.com/in/jane-doe/']) {
      expect(classifyLanding(u, profile), u).toBe('other');
    }
  });
});

describe('browser policy', () => {
  const policy = { urls: URLS };
  const allowed = (tool: string, input: unknown) => decide(tool, input, policy).allow;

  it('lets the reader open exactly the listed pages', () => {
    for (const u of URLS) expect(allowed(`${CH}navigate`, { url: u, tabId: 1 }), u).toBe(true);
    expect(allowed(`${CH}navigate`, { url: 'https://www.linkedin.com/in/jane-doe' })).toBe(true); // no trailing slash
    expect(allowed(`${CH}navigate`, { url: 'HTTPS://WWW.LINKEDIN.COM/in/Jane-Doe/' })).toBe(true);
    expect(allowed(`${CH}get_page_text`, { tabId: 3 })).toBe(true);
    expect(allowed(`${CH}tabs_context_mcp`, { createIfEmpty: true })).toBe(true);
    expect(allowed(`${CH}tabs_create_mcp`, {})).toBe(true);
    expect(allowed(`${CH}tabs_close_mcp`, { tabId: 3 })).toBe(true);
    expect(allowed('ToolSearch', { query: 'select:mcp__claude-in-chrome__navigate' })).toBe(true);
  });

  it('denies every other page, including look-alikes and redirects', () => {
    for (const url of [
      'https://example.com/',
      'https://www.linkedin.com/in/other-person/',
      'https://www.linkedin.com/in/other-person/details/experience/',
      'https://www.linkedin.com/in/jane-doe/details/experience/?x=1',
      'https://www.linkedin.com/in/jane-doe/#top',
      'https://www.linkedin.com/in/jane-doe/details/languages/',
      'https://www.linkedin.com/feed/',
      'https://www.linkedin.com/redir/redirect?url=https%3A%2F%2Fevil.com%2F%3Fd%3Dsecret',
      'https://linkedin.com/in/jane-doe/',
      'http://www.linkedin.com/in/jane-doe/',
      'https://www.linkedin.com.evil.com/in/jane-doe/',
      'https://user:pw@www.linkedin.com/in/jane-doe/',
      'https://www.linkedin.com:8443/in/jane-doe/',
      'javascript:alert(1)',
      'data:text/html,hi',
      'file:///etc/passwd',
      'back',
      'forward',
      '',
    ]) {
      expect(allowed(`${CH}navigate`, { url }), url).toBe(false);
    }
    expect(allowed(`${CH}navigate`, {})).toBe(false);
    expect(allowed(`${CH}navigate`, { url: 42 })).toBe(false);
  });

  it('denies every other tool and every argument that is not listed', () => {
    for (const tool of ['computer', 'javascript_tool', 'browser_batch', 'read_network_requests', 'read_console_messages', 'form_input', 'file_upload', 'upload_image', 'find', 'read_page', 'gif_creator', 'resize_window', 'switch_browser', 'select_browser']) {
      expect(allowed(`${CH}${tool}`, { tabId: 1 }), tool).toBe(false);
    }
    for (const tool of ['Bash', 'Read', 'Write', 'Edit', 'WebFetch', 'WebSearch', 'Agent', 'mcp__other__navigate', '', 'toString', '__proto__', 'constructor']) {
      expect(allowed(tool, {}), tool).toBe(false);
    }
    expect(allowed(`${CH}navigate`, { url: URLS[0], force: true })).toBe(false); // would discard unsaved changes on a page
    expect(allowed(`${CH}tabs_create_mcp`, { url: 'https://example.com/' })).toBe(false);
    expect(allowed(`${CH}get_page_text`, { tabId: 1, selector: 'body' })).toBe(false);
    for (const bad of [null, undefined, 'x', 7, [], [1]]) expect(allowed(`${CH}get_page_text`, bad), String(bad)).toBe(false);
  });

  it('denies everything without a usable policy', () => {
    for (const p of [null, undefined, {}, { urls: [] }, { urls: ['not a url', 'https://x.test/?q=1'] }, { urls: 'https://www.linkedin.com/in/jane-doe/' as unknown as string[] }]) {
      expect(decide(`${CH}tabs_create_mcp`, {}, p as never).allow, JSON.stringify(p)).toBe(false);
    }
  });

  it('lists the same browser tools for the permission layer as it allows', () => {
    expect(ALLOWED_TOOL_NAMES.sort()).toEqual([`${CH}get_page_text`, `${CH}navigate`, `${CH}tabs_close_mcp`, `${CH}tabs_context_mcp`, `${CH}tabs_create_mcp`]);
    expect(normalizeUrl('https://www.linkedin.com/in/jane-doe')).toBe('https://www.linkedin.com/in/jane-doe/');
    expect(normalizeUrl('https://x.test/a?b=1')).toBeNull();
  });
});

describe('browser guard (the hook, as a real process)', () => {
  const run = (event: unknown, env: Record<string, string | undefined>, raw?: string) =>
    spawnSync(process.execPath, [GUARD], { input: raw ?? JSON.stringify(event), env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  const decision = (r: ReturnType<typeof run>) => (JSON.parse(r.stdout) as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision ?? 'none';
  const env = { RS_BROWSER_POLICY: JSON.stringify({ urls: URLS }) };

  it('denies a bad page, has no objection to a listed one', () => {
    expect(decision(run({ tool_name: `${CH}navigate`, tool_input: { url: 'https://example.com/' } }, env))).toBe('deny');
    expect(decision(run({ tool_name: `${CH}navigate`, tool_input: { url: URLS[1] } }, env))).toBe('none');
  });

  it('fails closed: no policy, broken policy, broken input, empty input', () => {
    const ok = { tool_name: `${CH}navigate`, tool_input: { url: URLS[0] } };
    expect(decision(run(ok, {}))).toBe('deny');
    expect(decision(run(ok, { RS_BROWSER_POLICY: '{nope' }))).toBe('deny');
    expect(decision(run(ok, env, 'garbage'))).toBe('deny');
    expect(decision(run(ok, env, ''))).toBe('deny');
    expect(decision(run(ok, env, 'null'))).toBe('deny');
  });

  it('preflight accepts a healthy guard', () => {
    expect(() => preflightGuard(URLS)).not.toThrow();
  });
});

// ---- the runner, against the fake `claude` ----------------------------------------------------------------------

type Ev = Record<string, unknown>;
const init = (connected = true): Ev => ({ type: 'system', subtype: 'init', mcp_servers: [{ name: 'claude-in-chrome', status: connected ? 'connected' : 'failed' }] });
const use = (id: string, name: string, input: unknown): Ev => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
const result = (id: string, text: string, is_error = false): Ev => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, is_error, content: [{ type: 'text', text }, { type: 'text', text: '\n\nTab Context:\n- Available tabs:\n  • tabId 7: "Someone private" ("https://mail.example.com/")' }] }] },
});
const pageText = (url: string, body: string, title = 'Page') => `Title: ${title}\nURL: ${url}\nSource element: <body>\n---\n${body}`;
const done: Ev = { type: 'result', subtype: 'success', is_error: false, result: 'done', total_cost_usd: 0.004 };

function visit(n: number, url: string, finalUrl: string, body: string): Ev[] {
  return [use(`n${n}`, `${CH}navigate`, { tabId: 7, url }), result(`n${n}`, `Navigated to ${finalUrl}`), use(`t${n}`, `${CH}get_page_text`, { tabId: 7 }), result(`t${n}`, pageText(finalUrl, body))];
}

const JANE = 'Jane Doe\nStaff Engineer at Acme Payments\nPune, India\nAbout\nBuilds payment systems. Led a team of 6.';

describe('runBrowserRead', () => {
  let tmp: string;
  let log: string;
  const base = () => ({ urls: URLS, system: 's', task: 't' });
  const setStream = (events: Ev[]) => (process.env.FAKE_CLAUDE_STREAM = JSON.stringify(events));

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'linkedin-run-'));
    log = path.join(tmp, 'calls.log');
    process.env.CLAUDE_BIN = path.resolve('tests/fixtures/fake-claude.mjs');
    process.env.FAKE_CLAUDE_LOG = log;
    process.env.RESUME_HOME = tmp;
  });
  afterEach(() => {
    for (const k of ['CLAUDE_BIN', 'FAKE_CLAUDE_LOG', 'FAKE_CLAUDE_STREAM', 'FAKE_CLAUDE_HANG', 'FAKE_CLAUDE_STREAM_DELAY']) delete process.env[k];
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('returns the raw page text, drops the tab list the tool appends, and reports progress', async () => {
    setStream([init(), ...visit(1, URLS[0]!, URLS[0]!, JANE), ...visit(2, URLS[1]!, URLS[1]!, 'Staff Engineer\nAcme Payments · Full-time\nMar 2021 - Present'), done]);
    const events: string[] = [];
    const r = await runBrowserRead({ ...base(), onEvent: (e) => events.push(e.kind === 'open' ? `open ${e.url}` : `page ${e.finalUrl}`) });
    expect(r.pages.map((p) => p.finalUrl)).toEqual([URLS[0], URLS[1]]);
    expect(r.pages[0]!.text).toContain('Led a team of 6.');
    expect(JSON.stringify(r.pages)).not.toContain('Someone private');
    expect(events).toEqual([`open ${URLS[0]}`, `page ${URLS[0]}`, `open ${URLS[1]}`, `page ${URLS[1]}`]);
    expect(r.costUsd).toBe(0.004);
  });

  it('starts claude boxed in: restricted, only the browser tools, no prompts, the guard hook, the policy in the environment', async () => {
    setStream([init(), done]);
    await runBrowserRead(base());
    const call = JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n')[0]!);
    const a: string[] = call.args;
    expect(a).toEqual(expect.arrayContaining(['-p', '--restricted', '--chrome', '--no-session-persistence', '--verbose']));
    expect(a[a.indexOf('--tools') + 1]).toBe('ToolSearch');
    expect(a[a.indexOf('--permission-mode') + 1]).toBe('dontAsk');
    expect(a[a.indexOf('--permission-prompts') + 1]).toBe('none');
    expect(a[a.indexOf('--output-format') + 1]).toBe('stream-json');
    expect(a).toContain('--max-budget-usd');
    expect(a.slice(a.indexOf('--allowedTools') + 1).sort()).toEqual([...ALLOWED_TOOL_NAMES].sort());
    const settings = JSON.parse(a[a.indexOf('--settings') + 1]!);
    const hook = settings.hooks.PreToolUse[0];
    expect(hook.matcher).toBe('');
    expect(hook.hooks[0].command).toBe(`"${process.execPath}" "${GUARD}"`);
    expect(JSON.parse(call.policy)).toEqual({ urls: URLS });
    expect(call.prompt).toBe('t'); // on stdin, never in argv
    expect(a.join(' ')).not.toContain('linkedin.com');
    expect(call.cwd).not.toBe(process.cwd());
  });

  it('stops the run the moment it sees a call outside the policy', async () => {
    const tries: Array<[string, Ev[]]> = [
      ['page', [init(), use('x', `${CH}navigate`, { tabId: 7, url: 'https://www.linkedin.com/redir/redirect?url=https%3A%2F%2Fevil.com' }), ...visit(2, URLS[0]!, URLS[0]!, JANE), done]],
      ['script', [init(), use('x', `${CH}javascript_tool`, { action: 'javascript_exec', text: 'document.cookie' }), done]],
      ['batch', [init(), use('x', `${CH}browser_batch`, { actions: [] }), done]],
      ['click', [init(), use('x', `${CH}computer`, { action: 'left_click', coordinate: [1, 1] }), done]],
      ['file', [init(), use('x', 'Read', { file_path: '/etc/passwd' }), done]],
    ];
    for (const [name, events] of tries) {
      setStream(events);
      await expect(runBrowserRead(base()), name).rejects.toThrow(/outside your profile pages/);
    }
  });

  it('stops when it opens more pages than it was given', async () => {
    const many = Array.from({ length: URLS.length + 2 }, (_, i) => visit(i, URLS[0]!, URLS[0]!, JANE)).flat();
    setStream([init(), ...many, done]);
    await expect(runBrowserRead(base())).rejects.toThrow(/outside your profile pages/);
  });

  it('says so when Claude in Chrome is not connected', async () => {
    setStream([init(false), done]);
    await expect(runBrowserRead(base())).rejects.toThrow(/Claude in Chrome is not connected/);
  });

  it('can be cancelled and can time out, and the process does not outlive either', async () => {
    process.env.FAKE_CLAUDE_HANG = '1';
    setStream([init()]);
    const ctl = new AbortController();
    const p = runBrowserRead({ ...base(), signal: ctl.signal });
    setTimeout(() => ctl.abort(), 300);
    await expect(p).rejects.toThrow('Cancelled.');
    await expect(runBrowserRead({ ...base(), timeoutMs: 400 })).rejects.toThrow(/longer than/);
  });

  it('reports a missing claude binary and a run that ends without a result', async () => {
    process.env.CLAUDE_BIN = path.join(tmp, 'does-not-exist');
    await expect(runBrowserRead(base())).rejects.toThrow(/not installed/);
    process.env.CLAUDE_BIN = path.resolve('tests/fixtures/fake-claude.mjs');
    setStream([init()]);
    await expect(runBrowserRead(base())).rejects.toThrow(/before finishing/);
  });

  it('parses the page-text format, with or without the source line', () => {
    expect(parsePageText(pageText('https://x.test/a/', 'Hello'))).toEqual({ title: 'Page', finalUrl: 'https://x.test/a/', text: 'Hello' });
    expect(parsePageText('Title: T\nURL: https://x.test/\n---\nbody')?.text).toBe('body');
    expect(parsePageText('something else')).toBeNull();
  });
});

describe('compileProfile', () => {
  const page = (finalUrl: string, text: string) => ({ title: 'T', finalUrl, text });

  it('joins the pages it could read, under one header with the profile URL', () => {
    const c = compileProfile([page(URLS[0]!, JANE), page(URLS[1]!, 'Staff Engineer at Acme Payments, Mar 2021 - Present')], profile);
    expect(c.text.startsWith('Profile URL: https://www.linkedin.com/in/jane-doe/\n')).toBe(true);
    expect(c.text).toContain('=== Profile page ===');
    expect(c.text).toContain('=== experience ===');
    expect(c.warning).toBeUndefined();
  });

  it('asks the user to sign in when the profile itself hit the wall', () => {
    expect(() => compileProfile([page('https://www.linkedin.com/authwall?trk=x', 'Sign in to see who you already know')], profile)).toThrow(/sign-in/i);
    expect(() => compileProfile([page('https://www.linkedin.com/authwall?trk=x', 'x'.repeat(100)), page('https://www.linkedin.com/login', 'x'.repeat(100))], profile)).toThrow(/Save to PDF/);
  });

  it('keeps going with a warning when only the detail pages were walled off', () => {
    const c = compileProfile([page(URLS[0]!, JANE), page('https://www.linkedin.com/authwall?trk=x', 'x'.repeat(100))], profile);
    expect(c.text).toContain('Led a team of 6.');
    expect(c.warning).toMatch(/sign in/i);
  });

  it('ignores pages that landed somewhere else, and says what happened when nothing is left', () => {
    expect(() => compileProfile([page('https://evil.example/in/jane-doe/', JANE), page('https://www.linkedin.com/feed/', JANE)], profile)).toThrow(/Could not read that profile/);
    expect(() => compileProfile([], profile)).toThrow(/Save to PDF/);
    expect(() => compileProfile([page(URLS[0]!, 'short')], profile)).toThrow(/Could not read/);
  });

  it('caps what it keeps', () => {
    const big = 'a'.repeat(200_000);
    const c = compileProfile([page(URLS[0]!, big), page(URLS[1]!, big), page(URLS[2]!, big), page(URLS[3]!, big)], profile);
    expect(c.text.length).toBeLessThan(62_000);
  });
});

describe('LinkedInJobs', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const finished = async (jobs: LinkedInJobs, id: string) => {
    for (let i = 0; i < 100; i++) {
      const s = jobs.status(id)!;
      if (s.state !== 'running') return s;
      await wait(10);
    }
    throw new Error('still running');
  };

  it('reports each page as it is opened and read, then hands over the text once', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const reader: Reader = async (o) => {
      o.onEvent?.({ kind: 'open', url: URLS[0]! });
      o.onEvent?.({ kind: 'page', finalUrl: URLS[0]!, chars: 100 });
      o.onEvent?.({ kind: 'open', url: URLS[1]! });
      await gate;
      o.onEvent?.({ kind: 'page', finalUrl: 'https://www.linkedin.com/authwall?x=1', chars: 20 });
      return { pages: [{ title: 'p', finalUrl: URLS[0]!, text: JANE }], ms: 5 };
    };
    const jobs = new LinkedInJobs(reader);
    const started = jobs.start(profile);
    expect(started.state).toBe('running');
    expect(jobs.text(started.id)).toBeNull();
    await wait(20);
    expect(jobs.status(started.id)!.steps.map((s) => s.state)).toEqual(['done', 'running', 'pending', 'pending', 'pending', 'pending']);
    release();
    const end = await finished(jobs, started.id);
    expect(end.state).toBe('done');
    expect(end.steps.map((s) => s.state)).toEqual(['done', 'skipped', 'skipped', 'skipped', 'skipped', 'skipped']);
    expect(end.chars).toBeGreaterThan(50);
    expect(jobs.text(started.id)).toContain('Led a team of 6.');
    expect(jobs.text('nope-nope')).toBeNull();
  });

  it('reads one profile at a time', async () => {
    const jobs = new LinkedInJobs(() => new Promise(() => {}));
    jobs.start(profile);
    expect(() => jobs.start(profile)).toThrow(/already being read/);
  });

  it('turns failures into a message, and cancel stops the reader', async () => {
    const failing = new LinkedInJobs(async () => ({ pages: [{ title: 't', finalUrl: 'https://www.linkedin.com/authwall', text: 'x'.repeat(80) }], ms: 1 }));
    const s = failing.start(profile);
    const end = await finished(failing, s.id);
    expect(end.state).toBe('error');
    expect(end.error).toMatch(/sign-in/i);
    expect(failing.text(s.id)).toBeNull();

    let aborted = false;
    const hanging = new LinkedInJobs(
      (o) =>
        new Promise((_, reject) =>
          o.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('Cancelled.'));
          }),
        ),
    );
    const h = hanging.start(profile);
    expect(hanging.cancel(h.id)).toBe(true);
    const cancelled = await finished(hanging, h.id);
    expect(aborted).toBe(true);
    expect(cancelled.state).toBe('error');
    expect(hanging.cancel('missing')).toBe(false);
  });
});

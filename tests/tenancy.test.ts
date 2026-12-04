import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SAMPLE_RESUME_MD } from '../src/core/samples';
import { currentUserId, resumeHome, runAsUser, userHome } from '../src/node/paths';
import { listResumes } from '../src/node/store';
import { bootHosted, type Client, type Hosted } from './hosted-helpers';

let h: Hosted;
let alice: Client;
let bob: Client;
let aliceId: string;
let bobId: string;
let aliceSlug: string;

const md = (name: string) => SAMPLE_RESUME_MD.replace('Alex Morgan', name);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  h = await bootHosted();
  alice = h.client();
  bob = h.client();
  aliceId = (await alice.signup('alice@example.com')).json.user.id;
  bobId = (await bob.signup('bob@example.com')).json.user.id;
  const made = await alice.req('POST', '/api/resumes', { title: 'Secret plan', markdown: md('Alice Private') });
  aliceSlug = made.json.bundle.slug;
});
afterAll(async () => {
  await h.close();
});

describe('one folder per user', () => {
  it('keeps each person under their own id, never their email', () => {
    expect(fs.existsSync(path.join(userHome(aliceId), 'resumes', aliceSlug, 'resume.md'))).toBe(true);
    expect(fs.existsSync(path.join(userHome(bobId), 'resumes', aliceSlug))).toBe(false);
    const dirs = fs.readdirSync(path.join(h.dataDir, 'users'));
    expect(dirs.sort()).toEqual([aliceId, bobId].sort());
  });

  it('refuses to resolve a folder with no signed-in user (fails closed)', () => {
    expect(currentUserId()).toBeUndefined();
    expect(() => resumeHome()).toThrow(/No signed-in user/);
    expect(() => listResumes()).toThrow(/No signed-in user/);
  });

  it('only accepts real user ids as a path component', () => {
    for (const bad of ['../etc', '../../', 'x', '', aliceId + '/..', aliceId.toUpperCase().replace(/-/g, '')]) {
      expect(() => runAsUser(bad, () => resumeHome()), bad).toThrow();
    }
    expect(runAsUser(aliceId, () => resumeHome())).toBe(userHome(aliceId));
  });

  it('scopes context to the call, even across awaits and interleaved users', async () => {
    const seen: string[] = [];
    await Promise.all([
      runAsUser(aliceId, async () => {
        await wait(15);
        seen.push(`a:${resumeHome().endsWith(aliceId)}`);
      }),
      runAsUser(bobId, async () => {
        await wait(5);
        seen.push(`b:${resumeHome().endsWith(bobId)}`);
      }),
    ]);
    expect(seen.sort()).toEqual(['a:true', 'b:true']);
  });
});

describe('one user cannot reach another’s resumes', () => {
  it('lists only your own', async () => {
    const a = (await alice.req('GET', '/api/state')).json;
    const b = (await bob.req('GET', '/api/state')).json;
    expect(a.resumes.map((r: any) => r.slug)).toContain(aliceSlug);
    expect(b.resumes.map((r: any) => r.slug)).not.toContain(aliceSlug);
    expect(JSON.stringify(b)).not.toContain('Alice Private');
  });

  it('answers 404 to every route that names someone else’s slug', async () => {
    const s = aliceSlug;
    const probes: Array<[string, string, unknown?]> = [
      ['GET', `/api/resumes/${s}`],
      ['PUT', `/api/resumes/${s}`, { markdown: 'overwritten by bob' }],
      ['DELETE', `/api/resumes/${s}`],
      ['POST', `/api/resumes/${s}/fork`, { title: 'stolen' }],
      ['POST', `/api/resumes/${s}/edit`, { ops: [{ op: 'insert_after', find: 'Alice Private', text: ' x' }] }],
      ['GET', `/api/resumes/${s}/versions`],
      ['POST', `/api/resumes/${s}/versions`, { name: 'x' }],
      ['POST', `/api/resumes/${s}/lint`, {}],
      ['POST', `/api/resumes/${s}/ats`],
      ['POST', `/api/export/${s}/md`],
      ['POST', `/api/export/${s}/pdf`],
      ['POST', `/api/resumes/${s}/cover-letter/generate`, {}],
    ];
    for (const [method, url, body] of probes) {
      const res = await bob.req(method, url, body);
      // Listing the history of a slug that is not in your own folder is an empty list, as it always was: nothing of Alice's.
      if (method === 'GET' && url.endsWith('/versions')) expect(res.json).toEqual({ versions: [] });
      else expect(res.status, `${method} ${url}`).toBe(404);
    }
    // and nothing of Alice's changed
    const mine = (await alice.req('GET', `/api/resumes/${s}`)).json.bundle;
    expect(mine.markdown).toContain('Alice Private');
  });

  it('gives a second person who picks the same title their own copy', async () => {
    const made = await bob.req('POST', '/api/resumes', { title: 'Secret plan', markdown: md('Bob Public') });
    expect(made.status).toBe(201);
    expect(made.json.bundle.slug).toBe(aliceSlug); // same slug, different folder
    expect((await alice.req('GET', `/api/resumes/${aliceSlug}`)).json.bundle.markdown).toContain('Alice Private');
    expect((await bob.req('GET', `/api/resumes/${aliceSlug}`)).json.bundle.markdown).toContain('Bob Public');
  });
});

describe('designs are per user', () => {
  it('keeps a saved design private and unusable by others', async () => {
    const saved = await alice.req('PUT', '/api/designs/alice-look', { design: { colors: { accent: '#aa3300' } } });
    expect(saved.status).toBe(200);
    const aList = (await alice.req('GET', '/api/designs')).json.designs.map((d: any) => d.id);
    const bList = (await bob.req('GET', '/api/designs')).json.designs.map((d: any) => d.id);
    expect(aList).toContain('alice-look');
    expect(bList).not.toContain('alice-look');
    expect(bList).toContain('classic'); // built-ins are shared
    expect((await bob.req('DELETE', '/api/designs/alice-look')).status).toBe(404);
    expect((await alice.req('GET', '/api/designs')).json.designs.map((d: any) => d.id)).toContain('alice-look');
  });

  it('rejects unsafe design CSS from a signed-in user', async () => {
    const res = await alice.req('PUT', '/api/designs/bad-css', { design: { extraCss: '</style><script>alert(1)</script>' } });
    expect(res.status).toBe(400);
    const res2 = await alice.req('PUT', `/api/resumes/${aliceSlug}`, { meta: { designOverrides: { extraCss: '.x{background:url(http://169.254.169.254/)}' } } });
    expect(res2.status).toBe(400);
  });
});

describe('live updates stay with their owner', () => {
  it('delivers a user’s own saves to their streams and none of them to anyone else', async () => {
    const a = await alice.events();
    const b = await bob.events();
    await Promise.all([a.ready, b.ready]);

    const bobSlug = (await bob.req('POST', '/api/resumes', { title: 'Bob only thing', markdown: md('Bob Only') })).json.bundle.slug;
    const got = await bob.req('GET', `/api/resumes/${bobSlug}`);
    await bob.req('PUT', `/api/resumes/${bobSlug}`, { markdown: md('Bob Edited'), baseHash: got.json.bundle.hash });
    await wait(150);
    expect(b.received.join('')).toContain(bobSlug);
    expect(a.received.join('')).not.toContain(bobSlug);

    const ag = await alice.req('GET', `/api/resumes/${aliceSlug}`);
    await alice.req('PUT', `/api/resumes/${aliceSlug}`, { markdown: md('Alice Edited'), baseHash: ag.json.bundle.hash });
    await wait(150);
    expect(a.received.join('')).toContain(`"slug":"${aliceSlug}"`);
    expect(b.received.join('')).not.toContain('Alice');
    a.close();
    b.close();
  });

  it('sends a second tab of the same user the same events', async () => {
    const tab1 = await alice.events();
    const tab2 = await alice.events();
    await Promise.all([tab1.ready, tab2.ready]);
    await alice.req('POST', '/api/resumes', { title: 'Tab test', markdown: md('Tab Test') });
    await wait(150);
    expect(tab1.received.join('')).toContain('event: library');
    expect(tab2.received.join('')).toContain('event: library');
    tab1.close();
    tab2.close();
  });
});

describe('features that need a local machine are off', () => {
  it('answers 404 for the LinkedIn reader and the agy model list', async () => {
    expect((await alice.req('POST', '/api/ai/linkedin', { url: 'https://www.linkedin.com/in/someone' })).status).toBe(404);
    expect((await alice.req('GET', '/api/ai/linkedin/abc123')).status).toBe(404);
    expect((await alice.req('GET', '/api/ai/models')).status).toBe(404);
  });
});

describe('quotas', () => {
  it('stops creating resumes at the limit but always lets people delete', async () => {
    const small = await bootHosted({ maxResumes: 2 });
    try {
      const c = small.client();
      await c.signup('quota@example.com'); // the sample is resume 1
      expect((await c.req('POST', '/api/resumes', { title: 'Second', markdown: md('Second') })).status).toBe(201);
      const third = await c.req('POST', '/api/resumes', { title: 'Third', markdown: md('Third') });
      expect(third.status).toBe(413);
      expect(third.json.error).toBe('quota');
      const fork = await c.req('POST', '/api/resumes/second/fork', { title: 'Fork' });
      expect(fork.status).toBe(413);
      expect((await c.req('DELETE', '/api/resumes/second')).status).toBe(200);
      expect((await c.req('POST', '/api/resumes', { title: 'Third', markdown: md('Third') })).status).toBe(201);
    } finally {
      await small.close();
    }
  });

  it('stops writing when the storage cap is hit, and allows deleting to get back under it', async () => {
    const tiny = await bootHosted({ maxUserBytes: 200 });
    try {
      const c = tiny.client();
      await c.signup('bytes@example.com'); // the sample alone is bigger than the cap
      const blocked = await c.req('POST', '/api/resumes', { title: 'More', markdown: md('More') });
      expect(blocked.status).toBe(413);
      const slug = (await c.req('GET', '/api/state')).json.resumes[0].slug;
      expect((await c.req('PUT', `/api/resumes/${slug}`, { markdown: 'x'.repeat(100) })).status).toBe(413);
      expect((await c.req('DELETE', `/api/resumes/${slug}`)).status).toBe(200);
    } finally {
      await tiny.close();
    }
  });
});

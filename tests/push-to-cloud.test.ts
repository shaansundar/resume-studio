import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeBrowser } from '../src/node/chrome';
import { pushToCloud, readLocal, stripEscapes } from '../scripts/push-to-cloud';
import { PASSWORD, bootHosted, type Client, type Hosted } from './hosted-helpers';

/** Copying a local Resume Studio folder into a hosted account, against a real hosted server (PGlite, no Postgres needed). */

let h: Hosted;
let user: Client;
let home: string;
const EMAIL = 'push@example.com';
const lines: string[] = [];
const base = () => `http://localhost:${h.port}`;
const run = (over: Partial<Parameters<typeof pushToCloud>[0]> = {}) => pushToCloud({ base: base(), email: EMAIL, password: PASSWORD, home, log: (l) => lines.push(l), ...over });

const MASTER = '---\nname: Pat Lee\nheadline: Engineer\n---\n\n## Summary\n\nBuilds things.\n';
const VARIANT = '---\nname: Pat Lee\nheadline: Platform engineer\n---\n\n## Summary\n\nBuilds platforms.\n';

function write(rel: string, content: string) {
  const f = path.join(home, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, content);
}

beforeAll(async () => {
  h = await bootHosted();
  user = h.client();
  expect((await user.signup(EMAIL)).status).toBe(201);
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-push-'));
  write('resumes/master/resume.md', MASTER);
  write('resumes/master/meta.json', JSON.stringify({ title: 'Master', designId: 'modern', designOverrides: { colors: { accent: '#1a4d8f' } }, elementOverrides: {} }));
  write('resumes/for-acme/resume.md', VARIANT);
  write('resumes/for-acme/meta.json', JSON.stringify({ title: 'For Acme', designId: 'classic', designOverrides: {}, elementOverrides: {}, parentSlug: 'master' }));
  write('resumes/for-acme/job.md', 'Acme wants a platform engineer.');
  write('resumes/for-acme/cover-letter.md', 'Dear Acme,');
  write('resumes/plain/resume.md', MASTER);
  write('resumes/plain/meta.json', JSON.stringify({ title: 'Plain', designId: 'executive', designOverrides: {}, elementOverrides: {} }));
  write('resumes/not-a-resume/notes.txt', 'no resume.md here');
  write('designs/mine/design.json', JSON.stringify({ name: 'Mine' }));
  write('settings.json', JSON.stringify({ ai: { provider: 'claude' } }));
});
afterAll(async () => {
  fs.rmSync(home, { recursive: true, force: true });
  await h.close();
  await closeBrowser();
});

describe('reading the local folder', () => {
  it('finds the resumes and designs, masters first, and ignores folders without a resume', () => {
    const l = readLocal(home);
    expect(l.resumes.map((r) => r.slug)).toEqual(['master', 'plain', 'for-acme']);
    expect(l.designs.map((d) => d.id)).toEqual(['mine']);
    expect(l.resumes[2]).toMatchObject({ title: 'For Acme', job: 'Acme wants a platform engineer.', coverLetter: 'Dear Acme,' });
  });

  it('an empty or missing folder is nothing to copy, not an error', () => {
    expect(readLocal(path.join(home, 'nope'))).toEqual({ resumes: [], designs: [] });
  });
});

describe('copying to a hosted account', () => {
  it('a dry run touches nothing, not even the network', async () => {
    const r = await pushToCloud({ base: 'http://127.0.0.1:1', email: EMAIL, password: '', home, dryRun: true });
    expect(r).toEqual({ created: [], skipped: [], failed: [], designs: [] });
  });

  it('refuses a wrong password and copies nothing', async () => {
    await expect(run({ password: 'not the password at all' })).rejects.toThrow(/does not know that email and password/);
    const state = await user.req('GET', '/api/state');
    expect(state.json.resumes.map((x: { title: string }) => x.title)).not.toContain('Master');
  });

  it('copies each resume with its design, tweaks, job, cover letter and link to its master', async () => {
    const r = await run();
    expect(r.failed).toEqual([]);
    expect(r.created).toEqual(['Master', 'Plain', 'For Acme']);
    expect(r.designs).toEqual(['mine']);

    const state = await user.req('GET', '/api/state');
    const byTitle = new Map<string, { slug: string }>(state.json.resumes.map((x: { slug: string; title: string }) => [x.title, x]));
    const master = (await user.req('GET', `/api/resumes/${byTitle.get('Master')!.slug}`)).json.bundle;
    const acme = (await user.req('GET', `/api/resumes/${byTitle.get('For Acme')!.slug}`)).json.bundle;

    expect(master.markdown).toBe(MASTER);
    expect(master.meta.designId).toBe('modern');
    expect(master.meta.designOverrides).toEqual({ colors: { accent: '#1a4d8f' } });
    const plain = (await user.req('GET', `/api/resumes/${byTitle.get('Plain')!.slug}`)).json.bundle;
    expect(plain.meta.designId).toBe('executive'); // no tweaks, so no second save: the design chosen at creation stands
    expect(acme.markdown).toBe(VARIANT);
    expect(acme.job).toBe('Acme wants a platform engineer.');
    expect(acme.coverLetter).toBe('Dear Acme,');
    expect(acme.meta.parentSlug).toBe(master.slug);
    expect(state.json.designs.map((d: { id: string }) => d.id)).toContain('mine');
  });

  it('running it again changes nothing: everything is skipped', async () => {
    const before = (await user.req('GET', '/api/state')).json.resumes.length;
    const r = await run();
    expect(r).toMatchObject({ created: [], skipped: ['Master', 'Plain', 'For Acme'], failed: [] });
    expect((await user.req('GET', '/api/state')).json.resumes.length).toBe(before);
  });

  it('never sends settings.json or anything outside the resumes and designs', async () => {
    expect(lines.join('\n')).not.toMatch(/settings|provider|password/i);
  });

  it('reports a resume the site refuses and carries on with the rest', async () => {
    write('resumes/too-big/resume.md', 'x'.repeat(600_000));
    write('resumes/too-big/meta.json', JSON.stringify({ title: 'Too big' }));
    write('resumes/small/resume.md', MASTER);
    write('resumes/small/meta.json', JSON.stringify({ title: 'Small one' }));
    const r = await run();
    expect(r.failed.map((f) => f.title)).toEqual(['Too big']);
    expect(r.created).toEqual(['Small one']);
  });
});

describe('what the password prompt reads', () => {
  it('drops the markers a terminal puts around pasted text, and arrow-key sequences', () => {
    expect(stripEscapes('\u001b[200~correct horse\u001b[201~')).toBe('correct horse');
    expect(stripEscapes('ab\u001b[Acd\u001b[1;5Cef')).toBe('abcdef');
  });

  it('leaves every character a person can type, brackets and tildes included', () => {
    const pw = 'P@ss w0rd![200~"\'$HOME\\é%^&*()~[A';
    expect(stripEscapes(pw)).toBe(pw);
  });
});

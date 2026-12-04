import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SAMPLE_RESUME_MD } from '../src/core/samples';
import {
  ConflictError, createResume, deleteResume, editResume, forkVariant, getResume, getVersion, listResumes,
  listVersions, resolveDesign, restoreVersion, saveResume, seedIfEmpty, snapshot,
} from '../src/node/store';

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-store-'));
  process.env.RESUME_HOME = tmp;
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('store', () => {
  it('seeds a sample on first run, once', () => {
    expect(seedIfEmpty()).not.toBeNull();
    expect(seedIfEmpty()).toBeNull();
    expect(listResumes()).toHaveLength(1);
  });

  it('creates, reads and lists with unique slugs', () => {
    const a = createResume({ title: 'Backend Role', markdown: SAMPLE_RESUME_MD });
    const b = createResume({ title: 'Backend Role', markdown: SAMPLE_RESUME_MD });
    expect(a.slug).toBe('backend-role');
    expect(b.slug).toBe('backend-role-2');
    expect(getResume(a.slug).markdown).toBe(SAMPLE_RESUME_MD);
    expect(listResumes().map((r) => r.slug)).toContain('backend-role-2');
  });

  it('rejects path traversal and bad ids', () => {
    expect(() => getResume('../etc')).toThrow();
    expect(() => getResume('a/b')).toThrow();
    expect(() => getResume('..')).toThrow();
  });

  it('refuses a stale-hash save (the app never silently clobbers an external edit)', () => {
    const a = createResume({ title: 'Conflict Test', markdown: SAMPLE_RESUME_MD });
    const readerHash = a.hash;
    saveResume(a.slug, { markdown: SAMPLE_RESUME_MD + '\n- changed by Claude Code\n' }); // external writer
    expect(() => saveResume(a.slug, { markdown: 'mine' }, { baseHash: readerHash })).toThrow(ConflictError);
    const ok = saveResume(a.slug, { markdown: 'mine' }, { baseHash: getResume(a.slug).hash });
    expect(ok.markdown).toBe('mine');
  });

  it('keeps history, supports named snapshots and restore', () => {
    const a = createResume({ title: 'History Test', markdown: 'v1' });
    snapshot(a.slug, 'named', 'before tailoring');
    saveResume(a.slug, { markdown: 'v2' }, { snapshot: 'ai' });
    saveResume(a.slug, { markdown: 'v3' });
    const versions = listVersions(a.slug);
    expect(versions.map((v) => v.reason)).toContain('named');
    expect(versions.map((v) => v.reason)).toContain('ai');
    const named = versions.find((v) => v.reason === 'named')!;
    expect(getVersion(a.slug, named.id).markdown).toBe('v1');
    restoreVersion(a.slug, named.id);
    expect(getResume(a.slug).markdown).toBe('v1');
  });

  it('forks a per-job variant that remembers its parent and job', () => {
    const master = createResume({ title: 'Master', markdown: SAMPLE_RESUME_MD });
    const v = forkVariant(master.slug, { title: 'Acme - Staff Engineer', job: 'We need a Go engineer.' });
    expect(v.meta.parentSlug).toBe('master');
    expect(v.job).toContain('Go engineer');
    expect(v.markdown).toBe(SAMPLE_RESUME_MD);
    const grandchild = forkVariant(v.slug, { title: 'Acme v2' });
    expect(grandchild.meta.parentSlug).toBe('master'); // always points at the master
  });

  it('applies anchored edits atomically and snapshots as "ai"', () => {
    const a = createResume({ title: 'Edit Test', markdown: SAMPLE_RESUME_MD });
    const bad = editResume(a.slug, [{ op: 'replace', find: 'does not exist', replace: 'x' }]);
    expect(bad.result.ok).toBe(false);
    expect(getResume(a.slug).markdown).toBe(SAMPLE_RESUME_MD);
    const good = editResume(a.slug, [{ op: 'replace', find: 'Mentored five engineers', replace: 'Mentored six engineers' }]);
    expect(good.result.ok).toBe(true);
    expect(getResume(a.slug).markdown).toContain('Mentored six engineers');
    expect(listVersions(a.slug).some((v) => v.reason === 'ai')).toBe(true);
  });

  it('resolves design overrides on top of the chosen design and clamps to ATS bounds', () => {
    const a = createResume({ title: 'Design Test', markdown: SAMPLE_RESUME_MD, designId: 'compact' });
    const saved = saveResume(a.slug, { meta: { designOverrides: { sizes: { body: 9 }, page: { margins: { left: 1 } } } } });
    const { design } = resolveDesign(saved);
    expect(design.sizes.body).toBe(9.5); // clamped up from 9
    expect(design.page.margins.left).toBe(1);
    expect(design.fonts.body).toBe('carlito'); // from the compact design
  });

  it('drops invalid overrides instead of crashing (meta.json may be hand-edited)', () => {
    const a = createResume({ title: 'Bad Override', markdown: SAMPLE_RESUME_MD });
    const saved = saveResume(a.slug, { meta: { designOverrides: { sizes: { body: 2 }, fonts: { body: 'comic-sans' }, page: { margins: { left: 1.2 } } } } });
    const { design, dropped } = resolveDesign(saved);
    expect(dropped.sort()).toEqual(['fonts.body', 'sizes.body']);
    expect(design.page.margins.left).toBe(1.2); // the valid one survives
  });

  it('moves deleted resumes to .trash', () => {
    const a = createResume({ title: 'Delete Me', markdown: 'x' });
    deleteResume(a.slug);
    expect(listResumes().some((r) => r.slug === a.slug)).toBe(false);
    expect(fs.readdirSync(path.join(tmp, '.trash')).some((n) => n.startsWith('delete-me'))).toBe(true);
  });
});

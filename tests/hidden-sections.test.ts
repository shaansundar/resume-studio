import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mammoth from 'mammoth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { forOutput } from '../src/core/clean';
import { lintResume } from '../src/core/ats/lint';
import { expectedLines } from '../src/core/ats/expected';
import { DEFAULT_DESIGN } from '../src/core/design/schema';
import { toJsonResume } from '../src/core/export/jsonresume';
import { toPlainText } from '../src/core/export/text';
import { parseResume } from '../src/core/format/parse';
import { applyChanges, removeSection, renameHiddenSection, setHeaderLinks, setSectionHeading, setSectionHidden, swapRanges, withoutHiddenSections } from '../src/core/patch';
import { visibleDoc } from '../src/core/visibility';
import { atsCheckDocx, atsCheckPdf } from '../src/node/ats';
import { closeBrowser } from '../src/node/chrome';
import { buildDocx } from '../src/node/docx';
import { exportResume } from '../src/node/export';
import { extractPdfText } from '../src/node/extract';
import { renderWithChrome } from '../src/node/render';
import { createResume } from '../src/node/store';

/** Hiding a section keeps it in the file and takes it off every page, file and check that a reader or an ATS sees. */

const MD = `---
name: Pat Lee
headline: Platform engineer
email: pat@example.com
hidden:
  - Projects
  - side   gigs
---

## Summary

Builds reliable platforms.

## Experience

### Acme — Engineer
*2020 – 2024 | Remote*

- Cut costs by 30%.

## Projects

### Zebra Tracker — Maintainer

- Wrote the ZEBRAPROJECT notes.

## Side Gigs

- Walked dogs for DOGGIGMONEY.

## Education

### State University — B.S. Computer Science
`;

const doc = parseResume(MD);
const run = (md: string, changes: ReturnType<typeof setSectionHidden>) => applyChanges(md, changes);
const names = (d = doc) => d.sections.map((s) => s.heading);

afterAll(closeBrowser);

describe('reading the hidden list', () => {
  it('flags the sections it names, whatever the case or spacing, and nothing else', () => {
    expect(doc.sections.filter((s) => s.hidden).map((s) => s.heading)).toEqual(['Projects', 'Side Gigs']);
    expect(names()).toEqual(['Summary', 'Experience', 'Projects', 'Side Gigs', 'Education']); // all still in the document
    expect(doc.sections.find((s) => s.heading === 'Summary')).not.toHaveProperty('hidden'); // not even `hidden: false`
  });

  it('a document with no list has no flagged section and keeps its shape', () => {
    const plain = parseResume(MD.replace(/hidden:\n {2}- Projects\n {2}- side {3}gigs\n/, ''));
    expect(plain.sections.some((s) => s.hidden)).toBe(false);
    expect(visibleDoc(plain)).toBe(plain); // the same object: nothing was copied
  });

  it('accepts a single name, and ignores anything that is not a name', () => {
    expect(parseResume(MD.replace(/hidden:\n {2}- Projects\n {2}- side {3}gigs\n/, 'hidden: Projects\n')).sections.filter((s) => s.hidden).map((s) => s.heading)).toEqual(['Projects']);
    for (const junk of ['hidden: 5\n', 'hidden: [1, true, {a: b}]\n', 'hidden: []\n', 'hidden:\n']) {
      expect(parseResume(MD.replace(/hidden:\n {2}- Projects\n {2}- side {3}gigs\n/, junk)).sections.some((s) => s.hidden), junk).toBe(false);
    }
  });

  it('the visible document leaves the others untouched, and is safe to apply twice', () => {
    const v = visibleDoc(doc);
    expect(v.sections.map((s) => s.heading)).toEqual(['Summary', 'Experience', 'Education']);
    expect(visibleDoc(v)).toBe(v);
    expect(doc.sections).toHaveLength(5); // the original is not changed
  });
});

describe('hiding and showing a section in the markdown', () => {
  const plain = MD.replace(/hidden:\n {2}- Projects\n {2}- side {3}gigs\n/, '');

  it('hiding adds the name to the header list and touches nothing else', () => {
    const next = run(plain, setSectionHidden(plain, parseResume(plain), 'Projects', true));
    expect(next).toBe(plain.replace('email: pat@example.com\n', 'email: pat@example.com\nhidden:\n  - Projects\n'));
    expect(parseResume(next).sections.find((s) => s.heading === 'Projects')?.hidden).toBe(true);
  });

  it('showing removes the name, and the whole key when it was the last', () => {
    const one = run(plain, setSectionHidden(plain, parseResume(plain), 'Projects', true));
    expect(run(one, setSectionHidden(one, parseResume(one), 'projects', false))).toBe(plain);
    const two = run(MD, setSectionHidden(MD, doc, 'Projects', false));
    expect(parseResume(two).sections.filter((s) => s.hidden).map((s) => s.heading)).toEqual(['Side Gigs']);
    expect(two).toContain('hidden:\n  - side   gigs'); // the other name keeps its own spelling
  });

  it('asking for what is already true writes nothing', () => {
    expect(setSectionHidden(MD, doc, 'Projects', true)).toEqual([]);
    expect(setSectionHidden(MD, doc, 'PROJECTS', true)).toEqual([]);
    expect(setSectionHidden(plain, parseResume(plain), 'Projects', false)).toEqual([]);
    expect(setSectionHidden(plain, parseResume(plain), '   ', true)).toEqual([]);
  });

  it('works on a document with no header block at all', () => {
    const bare = '# Pat Lee\n\n## Projects\n\n- A thing.\n';
    const next = run(bare, setSectionHidden(bare, parseResume(bare), 'Projects', true));
    expect(next.startsWith('---\nhidden:\n  - Projects\n---\n')).toBe(true);
    expect(parseResume(next).sections[0]!.hidden).toBe(true);
    expect(parseResume(next).header.name).toBe('Pat Lee');
  });

  it('keeps the other header keys, their order and a comment', () => {
    const md = '---\n# who\nname: Pat Lee\nlinks:\n  - url: https://a.example\nemail: p@e.co\n---\n\n## Projects\n\n- x\n';
    const next = run(md, setSectionHidden(md, parseResume(md), 'Projects', true));
    expect(next).toBe('---\n# who\nname: Pat Lee\nlinks:\n  - url: https://a.example\nemail: p@e.co\nhidden:\n  - Projects\n---\n\n## Projects\n\n- x\n');
    expect(run(md, setHeaderLinks(md, [{ url: 'https://b.example' }]))).toContain('https://b.example'); // the shared list editor still serves links
  });

  it('moving a section does not change whether it is hidden', () => {
    const [projects, side] = [doc.sections[2]!, doc.sections[3]!];
    const swapped = parseResume(applyChanges(MD, swapRanges(MD, projects.fullSrc, side.fullSrc)));
    expect(swapped.sections.map((s) => [s.heading, !!s.hidden])).toEqual([['Summary', false], ['Experience', false], ['Side Gigs', true], ['Projects', true], ['Education', false]]);
  });

  it('renaming a hidden section keeps it hidden', () => {
    const projects = doc.sections[2]!;
    const next = applyChanges(MD, [...setSectionHeading(MD, projects, 'Selected Work'), ...renameHiddenSection(MD, doc, 'Projects', 'Selected Work')]);
    const after = parseResume(next);
    expect(after.sections.filter((s) => s.hidden).map((s) => s.heading)).toEqual(['Selected Work', 'Side Gigs']);
    // without the second half the rename would quietly put it back on the resume
    expect(parseResume(applyChanges(MD, setSectionHeading(MD, projects, 'Selected Work'))).sections.find((s) => s.heading === 'Selected Work')?.hidden).toBeUndefined();
  });

  it('renaming a visible section leaves the list alone', () => {
    expect(renameHiddenSection(MD, doc, 'Summary', 'Profile')).toEqual([]);
  });

  it('removing a hidden section removes its name too, so a new section of that name is not born hidden', () => {
    const next = applyChanges(MD, removeSection(MD, doc, doc.sections[2]!));
    const after = parseResume(next);
    expect(names(after)).toEqual(['Summary', 'Experience', 'Side Gigs', 'Education']);
    expect(next).not.toContain('- Projects');
    expect(after.sections.filter((s) => s.hidden).map((s) => s.heading)).toEqual(['Side Gigs']);
  });

  it('removing one of two sections with the same name does not unhide the other', () => {
    const twin = MD.replace('## Education', '## Projects\n\n- again\n\n## Education');
    const d = parseResume(twin);
    expect(d.sections.filter((s) => s.hidden)).toHaveLength(3);
    const after = parseResume(applyChanges(twin, removeSection(twin, d, d.sections[2]!)));
    expect(after.sections.filter((s) => s.heading === 'Projects').every((s) => s.hidden)).toBe(true);
  });
});

describe('what a reader gets', () => {
  const design = DEFAULT_DESIGN;
  const secret = ['ZEBRAPROJECT', 'Zebra Tracker', 'DOGGIGMONEY', 'Side Gigs'];
  const shown = ['Builds reliable platforms', 'Acme', 'Cut costs by 30%', 'State University'];
  const hasNone = (text: string) => secret.filter((t) => text.includes(t));
  const hasAll = (text: string) => shown.filter((t) => !text.includes(t));

  it('plain text and JSON Resume leave the hidden sections out', () => {
    const txt = toPlainText(doc);
    expect(hasNone(txt)).toEqual([]);
    expect(hasAll(txt)).toEqual([]);
    const json = JSON.stringify(toJsonResume(doc));
    expect(hasNone(json)).toEqual([]);
    expect(json).toContain('Acme');
  });

  it('the text an ATS should find is the visible text', () => {
    const expected = expectedLines(doc, design).join('\n');
    expect(hasNone(expected)).toEqual([]);
    expect(hasAll(expected)).toEqual([]);
  });

  it('forOutput is what every output starts from', () => {
    expect(forOutput(doc).sections.map((s) => s.heading)).toEqual(['Summary', 'Experience', 'Education']);
  });

  it('a placeholder in a hidden section does not block export, one in a visible section does', () => {
    const blocked = (md: string) => lintResume(parseResume(md), design).filter((f) => f.severity === 'error').length;
    const withPlaceholder = (where: string) => MD.replace(where, `${where} [X%]`);
    expect(blocked(MD)).toBe(0);
    expect(blocked(withPlaceholder('Wrote the ZEBRAPROJECT notes.'))).toBe(0); // hidden
    expect(blocked(withPlaceholder('Cut costs by 30%.'))).toBeGreaterThan(0); // visible
  });

  it('a Word file leaves them out, and the ATS check against it passes', async () => {
    const docx = await buildDocx(doc, design);
    const text = (await mammoth.extractRawText({ buffer: docx })).value;
    expect(hasNone(text)).toEqual([]);
    expect(hasAll(text)).toEqual([]);
    const report = await atsCheckDocx(docx, doc, design);
    expect(report.findings.map((f) => f.message)).toEqual([]);
    expect(report.pass).toBe(true);
  });

  it('a PDF from real Chrome leaves them out, and the ATS round-trip passes', async () => {
    const out = await renderWithChrome({ doc, design }, { pdf: true });
    const text = (await extractPdfText(out.pdf!)).text;
    expect(hasNone(text)).toEqual([]);
    expect(hasAll(text)).toEqual([]);
    const report = await atsCheckPdf(out.pdf!, doc, design);
    expect(report.findings.map((f) => f.message)).toEqual([]);
    expect(report.pass).toBe(true);
  }, 60_000);

  it('the page layout shows the same sections, so preview and PDF cannot disagree', async () => {
    const withAll = await renderWithChrome({ doc: parseResume(MD.replace(/hidden:[\s\S]*?\n---/, '---')), design }, { html: true });
    const hidden = await renderWithChrome({ doc, design }, { html: true });
    expect(withAll.html).toContain('ZEBRAPROJECT');
    expect(hidden.html).not.toContain('ZEBRAPROJECT');
    expect(hidden.html).not.toContain('DOGGIGMONEY');
    expect(hidden.html).toContain('State University');
  }, 60_000);
});

describe('the markdown export', () => {
  let home: string;
  beforeAll(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-hidden-'));
    process.env.RESUME_HOME = home;
  });
  afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

  it('is the file without the hidden sections and without the list that hid them', async () => {
    const b = createResume({ title: 'Hidden test', markdown: MD });
    const out = (await exportResume(b.slug, 'md')).data.toString();
    expect(hasLeak(out)).toEqual([]);
    expect(out).not.toContain('hidden:');
    const reparsed = parseResume(out);
    expect(names(reparsed)).toEqual(['Summary', 'Experience', 'Education']);
    expect(reparsed.header.name).toBe('Pat Lee');
    expect(fs.readFileSync(path.join(home, 'resumes', b.slug, 'resume.md'), 'utf8')).toBe(MD); // the file itself is untouched
  });

  it('is exactly the file when nothing is hidden', () => {
    const plain = MD.replace(/hidden:\n {2}- Projects\n {2}- side {3}gigs\n/, '');
    expect(withoutHiddenSections(plain)).toBe(plain);
  });

  it('drops a list that names nothing, without cutting anything', () => {
    const stale = MD.replace(/hidden:\n {2}- Projects\n {2}- side {3}gigs\n/, 'hidden:\n  - Nothing Here\n');
    const out = withoutHiddenSections(stale);
    expect(out).not.toContain('hidden:');
    expect(names(parseResume(out))).toEqual(names(doc));
  });

  it('exports of the other formats for the same resume also leave them out', async () => {
    const b = createResume({ title: 'Hidden test two', markdown: MD });
    for (const fmt of ['txt', 'json'] as const) {
      const out = (await exportResume(b.slug, fmt)).data.toString();
      expect(hasLeak(out), fmt).toEqual([]);
    }
  });
});

function hasLeak(text: string) {
  return ['ZEBRAPROJECT', 'Zebra Tracker', 'DOGGIGMONEY', 'Side Gigs'].filter((t) => text.includes(t));
}

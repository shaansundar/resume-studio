import { describe, expect, it } from 'vitest';
import { parseResume, detectKind } from '../src/core/format/parse';
import { inlineToText } from '../src/core/format/text';
import { SAMPLE_CV_MD, SAMPLE_RESUME_MD } from '../src/core/samples';
import type { Entry, Section } from '../src/core/model';

const entries = (s: Section) => s.items.filter((i): i is Entry => i.type === 'entry');

describe('parseResume: sample resume', () => {
  const doc = parseResume(SAMPLE_RESUME_MD);

  it('reads the header from frontmatter in key order', () => {
    expect(doc.header.name).toBe('Alex Morgan');
    expect(doc.header.headline).toBe('Senior Software Engineer');
    expect(doc.header.contact.map((c) => c.kind)).toEqual(['location', 'email', 'phone', 'link', 'link']);
    const gh = doc.header.contact.find((c) => c.label === 'GitHub')!;
    expect(gh.value).toBe('github.com/alexmorgan');
    expect(gh.url).toBe('https://github.com/alexmorgan');
  });

  it('finds sections with kinds and stable ids', () => {
    expect(doc.sections.map((s) => [s.id, s.kind])).toEqual([
      ['summary', 'summary'],
      ['experience', 'experience'],
      ['education', 'education'],
      ['skills', 'skills'],
      ['projects', 'projects'],
    ]);
  });

  it('splits entry titles, meta line and bullets', () => {
    const exp = doc.sections.find((s) => s.id === 'experience')!;
    const [first, second] = entries(exp);
    expect(inlineToText(first!.title)).toBe('Northwind Payments');
    expect(inlineToText(first!.subtitle)).toBe('Senior Software Engineer');
    expect(first!.dates).toBe('Mar 2021 – Present');
    expect(first!.location).toBe('Austin, TX (Remote)');
    expect(first!.id).toBe('experience/northwind-payments-senior-software-engineer');
    const list = first!.blocks[0]!;
    expect(list.type).toBe('bullets');
    expect(list.type === 'bullets' && list.items).toHaveLength(4);
    expect(second!.dates).toBe('Jun 2017 – Feb 2021');
  });

  it('turns a labelled list into skill groups', () => {
    const skills = doc.sections.find((s) => s.id === 'skills')!;
    const block = skills.items[0]!;
    expect(block.type).toBe('skills');
    if (block.type !== 'skills') return;
    expect(block.groups.map((g) => g.label)).toEqual(['Languages', 'Infrastructure', 'Practices']);
    expect(inlineToText(block.groups[0]!.items)).toBe('Go, Python, TypeScript, SQL');
  });

  it('keeps source ranges that point back into the markdown', () => {
    const exp = doc.sections.find((s) => s.id === 'experience')!;
    const e = entries(exp)[0]!;
    expect(SAMPLE_RESUME_MD.slice(e.src.start, e.src.end)).toBe('### Northwind Payments — Senior Software Engineer');
    expect(SAMPLE_RESUME_MD.slice(e.fullSrc.start, e.fullSrc.end)).toContain('Mentored five engineers');
    expect(SAMPLE_RESUME_MD.slice(e.fullSrc.start, e.fullSrc.end)).not.toContain('Brightside');
  });

  it('has no error diagnostics', () => {
    expect(doc.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });
});

describe('parseResume: academic CV', () => {
  const doc = parseResume(SAMPLE_CV_MD);
  it('keeps publications as bullets (no skill groups) and supports non-standard sections', () => {
    const pubs = doc.sections.find((s) => s.kind === 'publications')!;
    expect(pubs.items[0]!.type).toBe('bullets');
    expect(doc.sections.map((s) => s.kind)).toContain('awards');
    expect(doc.sections.find((s) => s.heading === 'Grants')!.kind).toBe('other');
  });
});

describe('parseResume: edge cases', () => {
  it('reports a missing name', () => {
    const doc = parseResume('## Experience\n\n- did things');
    expect(doc.diagnostics.map((d) => d.code)).toContain('missing-name');
  });

  it('falls back to an H1 for the name', () => {
    expect(parseResume('# Sam Lee\n\n## Skills\n\n- **A:** b').header.name).toBe('Sam Lee');
  });

  it('survives invalid YAML', () => {
    const doc = parseResume('---\nname: [oops\n---\n\n## Skills\n\n- x');
    expect(doc.diagnostics.map((d) => d.code)).toContain('frontmatter-invalid');
    expect(doc.sections).toHaveLength(1);
  });

  it('dedupes duplicate entry ids', () => {
    const doc = parseResume('---\nname: X\n---\n## Experience\n### Acme — Dev\n- a\n### Acme — Dev\n- b');
    const ids = entries(doc.sections[0]!).map((e) => e.id);
    expect(new Set(ids).size).toBe(2);
  });

  it('warns about images and tables', () => {
    const doc = parseResume('---\nname: X\n---\n## Summary\n\n![me](a.png)\n\n| a | b |\n|---|---|\n| 1 | 2 |');
    const codes = doc.diagnostics.map((d) => d.code);
    expect(codes).toContain('image-unsupported');
    expect(codes).toContain('table-unsupported');
  });

  it('does not treat a normal sentence as a meta line', () => {
    const doc = parseResume('---\nname: X\n---\n## Experience\n### Acme — Dev\nLed a team in 2020 and shipped a thing.\n- a');
    const e = entries(doc.sections[0]!)[0]!;
    expect(e.dates).toBeUndefined();
    expect(e.blocks[0]!.type).toBe('paragraph');
  });

  it('detects section kinds from common synonyms', () => {
    expect(detectKind('Work Experience')).toBe('experience');
    expect(detectKind('Professional Summary')).toBe('summary');
    expect(detectKind('Technical Skills')).toBe('skills');
    expect(detectKind('Honors & Awards')).toBe('awards');
    expect(detectKind('Hobbies')).toBe('other');
  });
});

import { describe, expect, it } from 'vitest';
import { dropEmptyBullets } from '../src/core/clean';
import { parseResume } from '../src/core/format/parse';
import { toPlainText } from '../src/core/export/text';
import { toJsonResume } from '../src/core/export/jsonresume';
import { expectedLines } from '../src/core/ats/expected';
import { buildAtoms } from '../src/core/render/atoms';
import { DEFAULT_DESIGN } from '../src/core/design/schema';

const MD = '---\nname: Ada\n---\n\n## Experience\n\n### Acme — Engineer\n*2020 – 2022*\n\n- Built the thing\n- \n- Shipped it\n-\n\n## Awards\n\n- \n';

describe('empty bullets (left behind by Enter in the typist view)', () => {
  const doc = parseResume(MD);

  it('stay in the model so the editor can focus them', () => {
    const entry = doc.sections[0]!.items[0]!;
    expect(entry.type === 'entry' && entry.blocks[0]!.type === 'bullets' && (entry.blocks[0] as any).items).toHaveLength(4);
  });

  it('are dropped before anything is rendered or exported', () => {
    const clean = dropEmptyBullets(doc);
    const entry = clean.sections[0]!.items[0]! as any;
    expect(entry.blocks[0].items).toHaveLength(2);
    expect(toPlainText(doc)).not.toMatch(/^\s*-\s*$/m);
    expect(toPlainText(doc)).toContain('- Built the thing');
    expect(buildAtoms(doc, DEFAULT_DESIGN).filter((a) => a.kind === 'bullet')).toHaveLength(2);
    expect(expectedLines(doc, DEFAULT_DESIGN).filter((l) => l.trim() === '')).toEqual([]);
    expect(JSON.stringify(toJsonResume(doc))).not.toContain('""');
  });

  it('a section holding only empty bullets renders as a heading alone, without a stray glyph', () => {
    const atoms = buildAtoms(doc, DEFAULT_DESIGN);
    expect(atoms.some((a) => a.kind === 'bullet' && a.inner.includes('<span class="rs-btext"></span>'))).toBe(false);
  });

  it('also drops a skill group that has a name but no skills', () => {
    const d = parseResume('---\nname: Ada\n---\n\n## Skills\n\n- **Languages:** Go, Rust\n- **New group:** \n');
    const clean = dropEmptyBullets(d).sections[0]!.items[0] as any;
    expect(clean.groups.map((g: any) => g.label)).toEqual(['Languages']);
    expect(toPlainText(d)).not.toContain('New group');
  });

  it('returns the same object when nothing was empty, and keeps a parent that has a nested child', () => {
    const full = parseResume('---\nname: Ada\n---\n\n## Skills\n\n- a\n- b\n');
    expect(dropEmptyBullets(full)).toBe(full);
    const nested = parseResume('---\nname: Ada\n---\n\n## Work\n\n-\n  - child\n');
    const kept = dropEmptyBullets(nested).sections[0]!.items[0] as any;
    expect(kept.items.map((i: any) => i.level)).toEqual([0, 1]);
  });
});

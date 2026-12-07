import type { Block, BulletItem, Entry, ResumeDoc, Section } from './model';
import { inlineToText } from './format/text';
import { visibleDoc } from './visibility';

/**
 * Pressing Enter in the typist view leaves an empty bullet (or a skill group with a name and no skills) to type into. It has to exist in the model so the
 * editor can focus it, but it must never reach a page, a Word file or an ATS: a bare bullet glyph is noise.
 * Every renderer and exporter calls this first, so preview, PDF and the expected-text check agree.
 * (An empty item that has a nested child is kept, so the child keeps its parent.)
 */
export function dropEmptyBullets(doc: ResumeDoc): ResumeDoc {
  let changed = false;
  const keep = (items: BulletItem[]): BulletItem[] => {
    const out = items.filter((it, i) => inlineToText(it.inline).trim() !== '' || (items[i + 1]?.level ?? 0) > it.level);
    if (out.length !== items.length) changed = true;
    return out;
  };
  const block = (b: Block): Block | null => {
    if (b.type === 'skills') {
      const groups = b.groups.filter((g) => inlineToText(g.items).trim() !== '');
      if (groups.length !== b.groups.length) changed = true;
      return groups.length ? (groups.length === b.groups.length ? b : { ...b, groups }) : null;
    }
    if (b.type !== 'bullets') return b;
    const items = keep(b.items);
    return items.length ? (items === b.items ? b : { ...b, items }) : null;
  };
  const blocks = (bs: Block[]) => bs.flatMap((b) => block(b) ?? []);
  const entry = (e: Entry): Entry => ({ ...e, blocks: blocks(e.blocks) });
  const item = (it: Section['items'][number]): Section['items'] => {
    if (it.type === 'entry') return [entry(it)];
    const b = block(it);
    return b ? [b] : [];
  };
  const section = (s: Section): Section => ({ ...s, items: s.items.flatMap(item) });
  const next = { ...doc, preamble: blocks(doc.preamble), sections: doc.sections.map(section) };
  return changed ? next : doc;
}

/**
 * The document as it prints: no hidden sections, no empty bullets. Every renderer and exporter starts from this, so a hidden section
 * can never reach a page, a Word file, a text file or an ATS check, and the expected-text check agrees with what was drawn.
 */
export const forOutput = (doc: ResumeDoc): ResumeDoc => dropEmptyBullets(visibleDoc(doc));

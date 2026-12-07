import type { ResumeDoc } from './model';

/**
 * Hiding a section keeps it in the file but takes it off the resume. The author's choice lives in the header, as a list of headings:
 *
 *   hidden:
 *     - Projects
 *
 * It is matched by name, so moving a section never changes it. Older versions ignore the key (unknown keys are kept), which only means they show the section.
 */

/** How a heading is compared with the names in the list: case and spacing never matter. */
export const headingKey = (s: string): string => s.trim().replace(/\s+/g, ' ').toLowerCase();

/** The names in the `hidden:` list, as written. Anything that is not a name (or a list of names) is ignored. */
export function hiddenNames(frontmatter: Record<string, unknown>): string[] {
  const v = frontmatter.hidden;
  const items: unknown[] = Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
  return items.filter((x): x is string => typeof x === 'string' && headingKey(x) !== '');
}

/** The document as a reader sees it: the sections the author hid are gone. Safe to call twice. */
export function visibleDoc(doc: ResumeDoc): ResumeDoc {
  return doc.sections.some((s) => s.hidden) ? { ...doc, sections: doc.sections.filter((s) => !s.hidden) } : doc;
}

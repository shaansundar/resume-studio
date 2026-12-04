/** What to ask the editor once a LinkedIn profile has been read. The profile text itself stays on the server. */

export const BLANK_STARTER = '---\nname: Your Name\n---\n\n## Summary\n\n';

const BUILD =
  'Build my resume from the LinkedIn profile text. Fill the header (name, headline, location, my LinkedIn link), the summary only if the profile has an About section, one entry per role with bullets from its description, education, skills and certifications. Use only what the profile says, and tell me what it did not contain.';
const COMPARE =
  'Compare my resume with the LinkedIn profile text. Add any roles, education, skills or certifications that are missing, and fix dates or titles that differ. Keep my wording where it already says the same thing, and change nothing else. Tell me what you found.';

/** A resume with no entries and no bullets is a blank starter: build it, do not compare. */
export const isBlankResume = (markdown: string) => !/^###\s/m.test(markdown) && !/^\s*[-*]\s+\S/m.test(markdown);

/** `typed` is what the user wrote besides the link. */
export function linkedinInstruction(typed: string, markdown: string): string {
  const t = typed.trim();
  if (t.length >= 4) return `${t}\n\nThe source material is the LinkedIn profile text.`;
  return isBlankResume(markdown) ? BUILD : COMPARE;
}

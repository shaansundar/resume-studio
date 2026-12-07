/**
 * The typed resume document model. Parsed from markdown (see format/parse.ts) and consumed by the
 * renderer, DOCX/TXT/JSON exporters, the ATS linter and the form view.
 * Everything that can be clicked in the preview carries a `src` range back into the markdown.
 */

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'strong'; c: Inline[] }
  | { t: 'em'; c: Inline[] }
  | { t: 'link'; url: string; c: Inline[] };

/** 1-based lines, 0-based character offsets into the markdown source. `end` is exclusive. */
export interface SrcRange {
  line: number;
  endLine: number;
  start: number;
  end: number;
}

export type SectionKind =
  | 'summary'
  | 'experience'
  | 'education'
  | 'skills'
  | 'projects'
  | 'certifications'
  | 'publications'
  | 'awards'
  | 'volunteer'
  | 'languages'
  | 'other';

export interface Paragraph {
  type: 'paragraph';
  inline: Inline[];
  src: SrcRange;
}

export interface BulletItem {
  inline: Inline[];
  /** 0 = top level, 1 = nested */
  level: number;
  src: SrcRange;
}

export interface BulletList {
  type: 'bullets';
  items: BulletItem[];
  src: SrcRange;
}

export interface SkillGroup {
  label?: string;
  items: Inline[];
  src: SrcRange;
}

export interface SkillGroups {
  type: 'skills';
  groups: SkillGroup[];
  src: SrcRange;
}

export type Block = Paragraph | BulletList | SkillGroups;

export interface Entry {
  type: 'entry';
  /** `<section-id>/<slug of title + subtitle>`; stable key for per-element design overrides. */
  id: string;
  title: Inline[];
  subtitle?: Inline[];
  dates?: string;
  location?: string;
  extra?: string[];
  blocks: Block[];
  /** The `###` heading line. */
  src: SrcRange;
  /** The dates/location line under the heading, when there is one. */
  metaSrc?: SrcRange;
  /** Heading + meta line + body. */
  fullSrc: SrcRange;
}

export type SectionItem = Entry | Block;

export interface Section {
  id: string;
  heading: string;
  kind: SectionKind;
  items: SectionItem[];
  src: SrcRange;
  fullSrc: SrcRange;
  /** Set (true) when the header's `hidden:` list names this section: it stays in the file and the editor but never reaches a page, a Word file or an ATS. */
  hidden?: boolean;
}

export type ContactKind = 'email' | 'phone' | 'location' | 'link' | 'text';

export interface ContactItem {
  kind: ContactKind;
  label?: string;
  /** What is displayed. */
  value: string;
  /** Link target if any. */
  url?: string;
}

export interface Header {
  name: string;
  headline?: string;
  contact: ContactItem[];
  src?: SrcRange;
}

export interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  line?: number;
}

export interface ResumeDoc {
  header: Header;
  /** Content between the frontmatter and the first `##`, rendered without a heading. */
  preamble: Block[];
  sections: Section[];
  /** Raw frontmatter object, preserved for tools that want custom fields. */
  frontmatter: Record<string, unknown>;
  diagnostics: Diagnostic[];
}

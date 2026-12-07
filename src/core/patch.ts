import YAML from 'yaml';
import type { BulletItem, Entry, Inline, Paragraph, ResumeDoc, Section, SkillGroup, SrcRange } from './model';
import { parseResume } from './format/parse';
import { inlineToText } from './format/text';
import { headingKey, hiddenNames } from './visibility';

/**
 * Field-level edits on the markdown source, as minimal text changes. This is what the form and typist views use,
 * so they never re-serialize a document: the markdown you wrote keeps its own markers, separators and spacing,
 * and a change to one field touches only that field's characters.
 *
 * Every function is pure (text in, changes out), returns [] when the value is already what you asked for, and
 * works from the `src` ranges the parser records.
 */

export interface Change {
  from: number;
  to: number;
  insert: string;
}

export function applyChanges(md: string, changes: Change[]): string {
  let out = '';
  let pos = 0;
  for (const c of [...changes].sort((a, b) => a.from - b.from || a.to - b.to)) {
    out += md.slice(pos, c.from) + c.insert;
    pos = c.to;
  }
  return out + md.slice(pos);
}

// ---------------------------------------------------------------------------------------------
// escaping: what you type is what you get
// ---------------------------------------------------------------------------------------------

/**
 * Escape plain text so it parses back as exactly that text. Only escapes what would otherwise be read as markup,
 * so `snake_case` and `C#` stay clean in the source.
 */
export function escapeInlineText(s: string, atBlockStart = false): string {
  let out = s
    .replace(/\\/g, '\\\\')
    .replace(/([*`[\]<])/g, '\\$1')
    // underscores only matter at word edges (`_x_`); inside a word they are literal
    .replace(/(^|[^\p{L}\p{N}])_/gu, '$1\\_')
    .replace(/_(?=[^\p{L}\p{N}]|$)/gu, '\\_');
  if (atBlockStart) {
    out = out
      .replace(/^(\s*)([#>+-])/, '$1\\$2')
      .replace(/^(\s*)(\d+)([.)])(?=\s|$)/, '$1$2\\$3');
  }
  return out;
}

/** Inline nodes to markdown, escaping literal text. (`inlineToMarkdown` in format/text.ts does not escape.) */
export function inlineToEscapedMarkdown(nodes: Inline[], atBlockStart = true): string {
  return nodes
    .map((n, i) => {
      const first = atBlockStart && i === 0;
      if (n.t === 'text') return escapeInlineText(n.v, first);
      const inner = inlineToEscapedMarkdown(n.c, false);
      // emphasis cannot open or close next to whitespace, so spaces at the edges go outside the marks
      const [, lead = '', core = '', trail = ''] = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner) ?? [];
      if (!core) return inner;
      if (n.t === 'strong') return `${lead}**${core}**${trail}`;
      if (n.t === 'em') return `${lead}*${core}*${trail}`;
      const url = /[()\s<>]/.test(n.url) ? `<${n.url.replace(/[<>\n]/g, encodeURIComponent)}>` : n.url;
      return `[${inner}](${url})`;
    })
    .join('');
}

// ---------------------------------------------------------------------------------------------
// comparing and re-reading fragments
// ---------------------------------------------------------------------------------------------

const normalizeInline = (nodes: Inline[]): unknown[] =>
  nodes.map((n) => (n.t === 'text' ? { t: 'text', v: n.v.replace(/\s+/g, ' ') } : n.t === 'link' ? { t: 'link', url: n.url, c: normalizeInline(n.c) } : { t: n.t, c: normalizeInline(n.c) }));

/** Parse a markdown fragment the way a bullet's text would be parsed. */
export function fragmentInline(md: string): Inline[] {
  const doc = parseResume(`## S\n\n- ${md.replace(/\n/g, ' ')}\n`);
  const block = doc.sections[0]?.items[0];
  if (block && block.type === 'bullets') return block.items[0]?.inline ?? [];
  if (block && block.type === 'skills') return block.groups[0]?.items ?? [];
  return [];
}

/** A key for comparing text as the reader sees it: marks kept, runs of spaces and edge spaces ignored. */
export function inlineKey(nodes: Inline[]): string {
  const s = JSON.stringify(normalizeInline(nodes));
  return s.replace(/"v":" /g, '"v":"').replace(/ "\}/g, '"}');
}

export const sameInline = (a: Inline[], b: Inline[]) => JSON.stringify(normalizeInline(a)) === JSON.stringify(normalizeInline(b));

// ---------------------------------------------------------------------------------------------
// line helpers
// ---------------------------------------------------------------------------------------------

const lineStart = (md: string, i: number) => md.lastIndexOf('\n', i - 1) + 1;
const lineEnd = (md: string, i: number) => {
  const j = md.indexOf('\n', i);
  return j === -1 ? md.length : j;
};

/** Delete whole lines covering [start, end), and a blank line with them so no double gap is left behind. */
export function removeLines(md: string, start: number, end: number): Change[] {
  let a = lineStart(md, start);
  let b = Math.min(md.length, lineEnd(md, Math.max(start, end - 1)) + 1);
  const prevBlank = a === 0 || md.slice(Math.max(0, a - 2), a) === '\n\n';
  const nextBlank = b >= md.length || md[b] === '\n';
  if (prevBlank && nextBlank) {
    if (b < md.length) b++;
    else if (a > 0) a--;
  }
  return [{ from: a, to: b, insert: '' }];
}

/** Swap two ranges (a before b), keeping whatever lies between them. */
export function swapRanges(md: string, a: SrcRange, b: SrcRange): Change[] {
  const [first, second] = a.start <= b.start ? [a, b] : [b, a];
  return [{ from: first.start, to: second.end, insert: md.slice(second.start, second.end) + md.slice(first.end, second.start) + md.slice(first.start, first.end) }];
}

// ---------------------------------------------------------------------------------------------
// header (frontmatter), edited through the YAML document so key order, comments and quoting survive
// ---------------------------------------------------------------------------------------------

interface Fm {
  /** Offsets of the YAML body inside the markdown (between the --- lines). */
  from: number;
  to: number;
  yaml: string;
  doc: YAML.Document.Parsed;
}

function frontmatter(md: string): Fm | null {
  const m = /^---[ \t]*\r?\n/.exec(md);
  if (!m) return null;
  const close = /\r?\n---[ \t]*(?:\r?\n|$)/.exec(md.slice(m[0].length - 1));
  if (!close) return null;
  const from = m[0].length;
  const to = m[0].length - 1 + close.index + 1;
  const yaml = md.slice(from, to);
  return { from, to, yaml, doc: YAML.parseDocument(yaml) };
}

const scalarText = (v: string) => YAML.stringify(v.replace(/\s*\n\s*/g, ' ').trim()).replace(/\n$/, '');

function pairOf(fm: Fm, key: string) {
  const map = fm.doc.contents;
  if (!YAML.isMap(map)) return undefined;
  return map.items.find((p) => YAML.isScalar(p.key) && String(p.key.value) === key);
}

/** Offsets of a whole `key: value` entry, as full lines. */
function pairLines(fm: Fm, pair: NonNullable<ReturnType<typeof pairOf>>) {
  const keyStart = (pair.key as YAML.Scalar).range![0];
  const valueNode = pair.value as YAML.Node | null;
  const end = valueNode?.range ? valueNode.range[2] : (pair.key as YAML.Scalar).range![2];
  const a = fm.yaml.lastIndexOf('\n', keyStart - 1) + 1;
  let b = fm.yaml.indexOf('\n', Math.max(a, end - 1));
  b = b === -1 ? fm.yaml.length : b + 1;
  return { a, b };
}

function createFrontmatter(md: string, body: string): Change[] {
  return [{ from: 0, to: 0, insert: `---\n${body}---\n${md.startsWith('\n') ? '' : '\n'}` }];
}

/** Set a one-line header value (name, headline, location, email, phone, or any custom key). `undefined` or empty removes it. */
export function setHeaderValue(md: string, key: string, value: string | undefined): Change[] {
  const next = (value ?? '').replace(/\s*\n\s*/g, ' ').trim();
  const fm = frontmatter(md);
  if (!fm) return next ? createFrontmatter(md, `${key}: ${scalarText(next)}\n`) : [];
  const pair = pairOf(fm, key);
  if (!pair) {
    if (!next) return [];
    // new keys go before `links`, so contact items keep printing in a natural order
    const links = pairOf(fm, 'links');
    const at = links ? pairLines(fm, links).a : fm.yaml.length;
    const lead = !links && fm.yaml.length && !fm.yaml.endsWith('\n') ? '\n' : '';
    return [{ from: fm.from + at, to: fm.from + at, insert: `${lead}${key}: ${scalarText(next)}\n` }];
  }
  if (!next) {
    const { a, b } = pairLines(fm, pair);
    return [{ from: fm.from + a, to: fm.from + b, insert: '' }];
  }
  const v = pair.value as YAML.Scalar | null;
  if (YAML.isScalar(v) && String(v.value ?? '') === next) return [];
  if (YAML.isScalar(v) && v.range) return [{ from: fm.from + v.range[0], to: fm.from + v.range[1], insert: scalarText(next) }];
  const { a, b } = pairLines(fm, pair);
  return [{ from: fm.from + a, to: fm.from + b, insert: `${key}: ${scalarText(next)}\n` }];
}

export interface LinkInput {
  label?: string;
  url: string;
}

/** Replace a header key that holds a list; an empty list removes the key. Every other key keeps its order, comments and quoting. */
function setHeaderList(md: string, key: string, items: unknown[]): Change[] {
  const fm = frontmatter(md);
  const text = items.length ? YAML.stringify({ [key]: items }) : '';
  if (!fm) return items.length ? createFrontmatter(md, text) : [];
  const pair = pairOf(fm, key);
  if (!pair) return items.length ? [{ from: fm.from + fm.yaml.length, to: fm.from + fm.yaml.length, insert: (fm.yaml && !fm.yaml.endsWith('\n') ? '\n' : '') + text }] : [];
  const { a, b } = pairLines(fm, pair);
  const old = fm.yaml.slice(a, b);
  if (YAML.stringify(YAML.parse(old)) === YAML.stringify(YAML.parse(text || `${key}: []`))) return [];
  return [{ from: fm.from + a, to: fm.from + b, insert: text }];
}

/** Replace the `links:` list. An empty list removes the key. */
export function setHeaderLinks(md: string, links: LinkInput[]): Change[] {
  const clean = links.filter((l) => l.url.trim()).map((l) => (l.label?.trim() ? { label: l.label.trim(), url: l.url.trim() } : { url: l.url.trim() }));
  return setHeaderList(md, 'links', clean);
}

// ---------------------------------------------------------------------------------------------
// hiding sections: the header's `hidden:` list (see visibility.ts)
// ---------------------------------------------------------------------------------------------

const tidy = (heading: string) => heading.trim().replace(/\s+/g, ' ');

/** Hide a section from the resume, or show it again. The section itself is not touched, only the header's list. */
export function setSectionHidden(md: string, doc: Pick<ResumeDoc, 'frontmatter'>, heading: string, hidden: boolean): Change[] {
  const key = headingKey(heading);
  if (!key) return [];
  const now = hiddenNames(doc.frontmatter);
  const already = now.some((n) => headingKey(n) === key);
  if (already === hidden) return [];
  return setHeaderList(md, 'hidden', hidden ? [...now, tidy(heading)] : now.filter((n) => headingKey(n) !== key));
}

/** A renamed section stays hidden: its name in the list changes with it. Combine with setSectionHeading in one edit. */
export function renameHiddenSection(md: string, doc: Pick<ResumeDoc, 'frontmatter'>, from: string, to: string): Change[] {
  const k = headingKey(from);
  const now = hiddenNames(doc.frontmatter);
  if (!now.some((n) => headingKey(n) === k) || headingKey(to) === k) return [];
  const rest = now.filter((n) => headingKey(n) !== k && headingKey(n) !== headingKey(to));
  return setHeaderList(md, 'hidden', headingKey(to) ? [...rest, tidy(to)] : rest);
}

/** Remove a section, and its name from the hidden list, so a new section with that name is not born hidden. */
export function removeSection(md: string, doc: Pick<ResumeDoc, 'frontmatter' | 'sections'>, section: Pick<Section, 'fullSrc' | 'heading'>): Change[] {
  const sameName = doc.sections.filter((s) => headingKey(s.heading ?? '') === headingKey(section.heading ?? '')).length;
  return [...removeRange(md, section.fullSrc), ...(sameName <= 1 ? setSectionHidden(md, doc, section.heading ?? '', false) : [])];
}

/** The markdown as a reader should get it: hidden sections cut out, and the list that hid them gone. */
export function withoutHiddenSections(md: string): string {
  const doc = parseResume(md);
  if (doc.frontmatter.hidden === undefined) return md;
  const hidden = doc.sections.filter((s) => s.hidden);
  return applyChanges(md, [...hidden.flatMap((s) => removeRange(md, s.fullSrc)), ...setHeaderList(md, 'hidden', [])]);
}

// ---------------------------------------------------------------------------------------------
// bullets, paragraphs, skill groups
// ---------------------------------------------------------------------------------------------

const MARKER = /^(\s*(?:[-*+]|\d+[.)])(?:[ \t]+|$))/;
const NESTED = /\n[ \t]+(?:[-*+]|\d+[.)])[ \t]+/;

/** Where a list item's own text starts and ends (nested items are not part of it). */
function itemText(md: string, src: SrcRange): { start: number; end: number; marker: string; needsSpace: boolean } | null {
  const raw = md.slice(src.start, src.end);
  const m = MARKER.exec(raw);
  if (!m) return null;
  const nested = NESTED.exec(raw.slice(m[1]!.length));
  // an empty item can end right after its marker ("-"), so text needs a space put in front of it
  return { start: src.start + m[1]!.length, end: nested ? src.start + m[1]!.length + nested.index : src.end, marker: m[1]!.trimEnd(), needsSpace: !/\s$/.test(m[1]!) };
}

/** Change a bullet's text. `inlineMd` is already-escaped inline markdown (see inlineToEscapedMarkdown). */
export function setBulletText(md: string, item: Pick<BulletItem, 'src' | 'inline'>, inlineMd: string): Change[] {
  const t = itemText(md, item.src);
  if (!t) return [];
  const oneLine = inlineMd.replace(/\s*\n\s*/g, ' ');
  if (md.slice(t.start, t.end) === oneLine || sameInline(fragmentInline(oneLine), item.inline)) return [];
  return [{ from: t.start, to: t.end, insert: (t.needsSpace && oneLine ? ' ' : '') + oneLine }];
}

/** A new bullet right after `item` (and after its nested items), using the same marker and indentation. */
export function addBulletAfter(md: string, item: Pick<BulletItem, 'src'>, inlineMd = ''): Change[] {
  const t = itemText(md, item.src);
  if (!t) return [];
  const indent = /^[ \t]*/.exec(md.slice(lineStart(md, item.src.start), item.src.start))?.[0] ?? '';
  const marker = /^\d+[.)]$/.test(t.marker) ? t.marker.replace(/\d+/, (n) => String(Number(n) + 1)) : t.marker;
  return [{ from: item.src.end, to: item.src.end, insert: `\n${indent}${marker} ${inlineMd}` }];
}

export function removeBullet(md: string, item: Pick<BulletItem, 'src'>): Change[] {
  return removeLines(md, item.src.start, item.src.end);
}

export function setParagraph(md: string, p: Pick<Paragraph, 'src' | 'inline'>, inlineMd: string): Change[] {
  const raw = md.slice(p.src.start, p.src.end);
  if (/^#{1,6}\s/.test(raw)) return []; // a deep heading shown as bold text: edit it in the markdown
  const oneLine = inlineMd.replace(/\s*\n\s*/g, ' ');
  if (raw === oneLine || sameInline(fragmentInline(oneLine), p.inline)) return [];
  return [{ from: p.src.start, to: p.src.end, insert: oneLine }];
}

/** `- **Label:** items` */
export function setSkillGroup(md: string, g: Pick<SkillGroup, 'src' | 'label' | 'items'>, next: { label: string; items: string }): Change[] {
  const t = itemText(md, g.src);
  if (!t) return [];
  const label = next.label.trim();
  const body = label ? `**${escapeInlineText(label).replace(/\*/g, '')}:** ${next.items.replace(/\n/g, ' ')}` : next.items.replace(/\n/g, ' ');
  const current = md.slice(t.start, t.end);
  if (current === body || (g.label === label && sameInline(fragmentInline(next.items), g.items))) return [];
  return [{ from: t.start, to: t.end, insert: body }];
}

// ---------------------------------------------------------------------------------------------
// entries
// ---------------------------------------------------------------------------------------------

const TITLE_SEP = /\s+[—–|]\s+/;

/** Change an entry's heading. Both parts are plain text (what you type is what appears). */
export function setEntryHeading(md: string, entry: Pick<Entry, 'src' | 'title' | 'subtitle'>, next: { title?: string; subtitle?: string }): Change[] {
  const raw = md.slice(entry.src.start, entry.src.end);
  const m = /^(#{3}[ \t]+)(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(raw);
  if (!m) return [];
  const body = m[2]!;
  const sep = TITLE_SEP.exec(body)?.[0] ?? ' — ';
  const title = (next.title ?? inlineToText(entry.title)).trim();
  const subtitle = (next.subtitle ?? inlineToText(entry.subtitle)).trim();
  if (title === inlineToText(entry.title).trim() && subtitle === inlineToText(entry.subtitle).trim()) return [];
  const text = `${m[1]}${escapeInlineText(title)}${subtitle ? sep + escapeInlineText(subtitle) : ''}`;
  return [{ from: entry.src.start, to: entry.src.end, insert: text }];
}

/** Change an entry's dates and location (the italic line under the heading). Empty values drop out; both empty removes the line. */
export function setEntryMeta(md: string, entry: Pick<Entry, 'src' | 'metaSrc' | 'dates' | 'location' | 'extra'>, next: { dates?: string; location?: string }): Change[] {
  const dates = (next.dates ?? entry.dates ?? '').trim();
  const location = (next.location ?? entry.location ?? '').trim();
  if (dates === (entry.dates ?? '').trim() && location === (entry.location ?? '').trim()) return [];
  const parts = [dates, location, ...(entry.extra ?? [])].filter(Boolean);
  if (!parts.length) return entry.metaSrc ? removeLines(md, entry.metaSrc.start, entry.metaSrc.end) : [];
  const raw = entry.metaSrc ? md.slice(entry.metaSrc.start, entry.metaSrc.end) : '';
  const sep = /\s*([|·•])\s*/.exec(raw);
  const joiner = sep ? ` ${sep[1]} ` : ' | ';
  const plain = entry.metaSrc && !/^[*_]/.test(raw);
  const line = parts.map((p) => escapeInlineText(p)).join(joiner);
  const text = plain ? line : `*${line}*`;
  if (entry.metaSrc) return [{ from: entry.metaSrc.start, to: entry.metaSrc.end, insert: text }];
  return [{ from: entry.src.end, to: entry.src.end, insert: `\n${text}` }];
}

export const NEW_ENTRY = (heading = 'Organization — Role', meta = '*Dates | Location*') => `### ${heading}\n${meta}\n\n- Describe what you did and the result.`;

/** Append an entry to the end of a section. */
export function addEntry(md: string, section: Pick<Section, 'fullSrc'>, text = NEW_ENTRY()): Change[] {
  return [{ from: section.fullSrc.end, to: section.fullSrc.end, insert: `\n\n${text}` }];
}

/** Add a bullet to an entry, after its last bullet, or as the first one. */
export function addBulletToEntry(md: string, entry: Pick<Entry, 'fullSrc' | 'blocks'>, inlineMd = ''): Change[] {
  const list = [...entry.blocks].reverse().find((b) => b.type === 'bullets');
  if (list && list.type === 'bullets') {
    const last = list.items.filter((i) => i.level === 0).at(-1);
    if (last) return addBulletAfter(md, last, inlineMd);
  }
  return [{ from: entry.fullSrc.end, to: entry.fullSrc.end, insert: `\n\n- ${inlineMd}` }];
}

/** Remove a range's lines (an entry's `fullSrc`, a section's `fullSrc`, a paragraph's `src`). */
export const removeRange = (md: string, r: SrcRange): Change[] => removeLines(md, r.start, r.end);

// ---------------------------------------------------------------------------------------------
// sections
// ---------------------------------------------------------------------------------------------

export function setSectionHeading(md: string, section: Pick<Section, 'src' | 'heading'>, heading: string): Change[] {
  const text = heading.replace(/\s+/g, ' ').trim();
  if (!text || text === section.heading) return [];
  const raw = md.slice(section.src.start, section.src.end);
  const m = /^(#{2}[ \t]+)/.exec(raw);
  if (!m) return [];
  return [{ from: section.src.start, to: section.src.end, insert: `${m[1]}${escapeInlineText(text)}` }];
}

/** Add an empty section after `after` (or at the end of the document). */
export function addSection(md: string, after: Pick<Section, 'fullSrc'> | null, heading: string, body = ''): Change[] {
  const at = after ? after.fullSrc.end : md.replace(/\s+$/, '').length;
  const text = `\n\n## ${escapeInlineText(heading.trim() || 'New section')}${body ? `\n\n${body}` : '\n'}`;
  return [{ from: at, to: at, insert: after ? text : text }];
}

/** Paragraph text for a section that has none yet (e.g. a Summary). */
export function addParagraphToSection(md: string, section: Pick<Section, 'src' | 'fullSrc'>, inlineMd = ''): Change[] {
  return [{ from: section.fullSrc.end, to: section.fullSrc.end, insert: `\n\n${inlineMd}` }];
}

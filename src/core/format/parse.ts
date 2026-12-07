import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import YAML from 'yaml';
import { toString } from 'mdast-util-to-string';
import type { Heading, List, ListItem, Paragraph as MdParagraph, PhrasingContent, Root, RootContent } from 'mdast';
import type {
  Block,
  BulletItem,
  ContactItem,
  Diagnostic,
  Entry,
  Header,
  Inline,
  ResumeDoc,
  Section,
  SectionKind,
  SkillGroup,
  SrcRange,
} from '../model';
import { inlineToText, looksLikeDate, slugify } from './text';
import { headingKey, hiddenNames } from '../visibility';

const processor = unified().use(remarkParse).use(remarkFrontmatter, ['yaml']).use(remarkGfm);

// ---------------------------------------------------------------------------------------------
// section kind detection
// ---------------------------------------------------------------------------------------------

const KIND_PATTERNS: Array<[SectionKind, RegExp]> = [
  ['summary', /^(professional |executive |career )?(summary|profile|about( me)?|objective|overview)$/],
  ['experience', /^((professional|relevant|work|industry|research|teaching) )?(experience|employment|work history|career history|positions?)( history)?$/],
  ['education', /^(education|academic (background|qualifications)|education (and|&) training|qualifications)$/],
  ['skills', /^((technical|core|key) )?(skills|competenc(y|ies)|technologies|tech stack|tools)( (and|&) (tools|technologies|interests))?$/],
  ['projects', /^((selected|personal|side|open[- ]source|key) )?projects?$/],
  ['certifications', /^(certifications?|certificates?|licen[sc]es?( (and|&) certifications?)?)$/],
  ['publications', /^((selected|peer[- ]reviewed) )?(publications?|papers|articles)$/],
  ['awards', /^(honou?rs( (and|&) awards)?|awards?( (and|&) honou?rs)?|achievements?|accomplishments?)$/],
  ['volunteer', /^(volunteer(ing)?( experience| work)?|community( involvement| service)?)$/],
  ['languages', /^languages?$/],
];

export function detectKind(heading: string): SectionKind {
  const h = heading.trim().toLowerCase().replace(/\s+/g, ' ');
  for (const [kind, re] of KIND_PATTERNS) if (re.test(h)) return kind;
  return 'other';
}

// ---------------------------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------------------------

interface Ctx {
  diagnostics: Diagnostic[];
}

function srcOf(node: { position?: { start: { line: number; offset?: number }; end: { line: number; offset?: number } } }): SrcRange {
  const p = node.position;
  if (!p) return { line: 1, endLine: 1, start: 0, end: 0 };
  return { line: p.start.line, endLine: p.end.line, start: p.start.offset ?? 0, end: p.end.offset ?? 0 };
}

function mergeText(nodes: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const n of nodes) {
    const last = out[out.length - 1];
    if (n.t === 'text' && last && last.t === 'text') last.v += n.v;
    else out.push(n);
  }
  return out;
}

function toInline(nodes: PhrasingContent[], ctx: Ctx): Inline[] {
  const out: Inline[] = [];
  for (const n of nodes) {
    switch (n.type) {
      case 'text':
        out.push({ t: 'text', v: n.value });
        break;
      case 'strong':
        out.push({ t: 'strong', c: toInline(n.children, ctx) });
        break;
      case 'emphasis':
        out.push({ t: 'em', c: toInline(n.children, ctx) });
        break;
      case 'delete':
        out.push(...toInline(n.children, ctx));
        break;
      case 'link':
        out.push({ t: 'link', url: n.url, c: toInline(n.children, ctx) });
        break;
      case 'inlineCode':
        out.push({ t: 'text', v: n.value });
        break;
      case 'break':
        out.push({ t: 'text', v: ' ' });
        break;
      case 'image':
        ctx.diagnostics.push({
          severity: 'warning',
          code: 'image-unsupported',
          message: 'Images are ignored: applicant tracking systems cannot read them.',
          line: n.position?.start.line,
        });
        break;
      case 'linkReference':
      case 'footnoteReference':
        out.push(...('children' in n ? toInline(n.children as PhrasingContent[], ctx) : []));
        break;
      default:
        break; // html etc.
    }
  }
  return mergeText(out);
}

/** Split `Left — Right` / `Left | Right` at the first spaced separator found in a top-level text node. */
function splitTitle(inline: Inline[]): { title: Inline[]; subtitle?: Inline[] } {
  const SEP = /\s+[—–|]\s+/;
  for (let i = 0; i < inline.length; i++) {
    const n = inline[i]!;
    if (n.t !== 'text') continue;
    const m = SEP.exec(n.v);
    if (!m) continue;
    const left = n.v.slice(0, m.index);
    const right = n.v.slice(m.index + m[0].length);
    const title = [...inline.slice(0, i), ...(left ? [{ t: 'text' as const, v: left }] : [])];
    const subtitle = [...(right ? [{ t: 'text' as const, v: right }] : []), ...inline.slice(i + 1)];
    return { title: mergeText(title), subtitle: subtitle.length ? mergeText(subtitle) : undefined };
  }
  return { title: inline };
}

const META_SPLIT = /\s*[|·•]\s*/;

/** Recognize an entry's meta line: an all-italic paragraph or a paragraph that is just a date range. */
function parseMetaLine(p: MdParagraph): { dates?: string; location?: string; extra?: string[] } | null {
  const only = p.children.length === 1 ? p.children[0]! : undefined;
  const text = toString(p).trim();
  const italic = only?.type === 'emphasis';
  if (!italic) {
    // plain paragraph is only a meta line if it is short and every part looks like a date
    const parts = text.split(META_SPLIT).filter(Boolean);
    if (!(parts.length >= 1 && parts.length <= 3 && text.length < 80 && looksLikeDate(parts[0]!) && !/[.!?]$/.test(text))) return null;
    if (p.children.some((c) => c.type === 'strong' || c.type === 'link')) return null;
  }
  const parts = text.split(META_SPLIT).map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  let dates: string | undefined;
  let location: string | undefined;
  const extra: string[] = [];
  for (const part of parts) {
    if (!dates && looksLikeDate(part)) dates = part;
    else if (!location) location = part;
    else extra.push(part);
  }
  return { dates, location, extra: extra.length ? extra : undefined };
}

/** `**Languages:** Go, TS` or `**Languages**: Go, TS` -> label + remaining inline. */
function splitSkillLabel(inline: Inline[]): { label: string; rest: Inline[] } | null {
  const first = inline[0];
  if (first?.t !== 'strong') return null;
  const labelText = inlineToText(first.c);
  const second = inline[1];
  let rest: Inline[];
  if (/:\s*$/.test(labelText)) rest = inline.slice(1);
  else if (second?.t === 'text' && second.v.trimStart().startsWith(':')) rest = [{ t: 'text', v: second.v.replace(/^\s*:/, '') }, ...inline.slice(2)];
  else return null;
  const head = rest[0];
  if (head?.t === 'text') {
    const v = head.v.replace(/^\s+/, '');
    rest = v ? [{ t: 'text', v }, ...rest.slice(1)] : rest.slice(1);
  }
  return { label: labelText.replace(/:\s*$/, '').trim(), rest };
}

function listToBlock(list: List, ctx: Ctx, allowSkills: boolean): Block {
  const items: BulletItem[] = [];
  const groups: SkillGroup[] = [];
  let topLevel = 0;
  let labeledTop = 0;

  const visit = (l: List, level: number) => {
    for (const li of l.children as ListItem[]) {
      const para = li.children.find((c): c is MdParagraph => c.type === 'paragraph');
      const inline = para ? toInline(para.children, ctx) : [];
      items.push({ inline, level, src: srcOf(li) });
      if (level === 0) {
        topLevel++;
        const g = splitSkillLabel(inline);
        if (g) {
          labeledTop++;
          groups.push({ label: g.label, items: g.rest, src: srcOf(li) });
        } else {
          groups.push({ items: inline, src: srcOf(li) });
        }
      }
      for (const child of li.children) if (child.type === 'list') visit(child, level + 1);
    }
  };
  visit(list, 0);

  // A list where every top-level item is `**Label:** values` is a set of skill groups.
  if (allowSkills && labeledTop > 0 && labeledTop === topLevel && items.every((i) => i.level === 0)) {
    return { type: 'skills', groups, src: srcOf(list) };
  }
  return { type: 'bullets', items, src: srcOf(list) };
}

// ---------------------------------------------------------------------------------------------
// frontmatter -> header
// ---------------------------------------------------------------------------------------------

const LINK_KEYS: Record<string, string> = {
  website: 'Website',
  portfolio: 'Portfolio',
  url: 'Website',
  github: 'GitHub',
  linkedin: 'LinkedIn',
  twitter: 'X',
  x: 'X',
  scholar: 'Google Scholar',
  orcid: 'ORCID',
};

function displayUrl(u: string): string {
  return u.replace(/^https?:\/\//i, '').replace(/^mailto:/i, '').replace(/\/$/, '');
}

function normalizeUrl(u: string): string {
  return /^[a-z][a-z0-9+.-]*:/i.test(u) ? u : `https://${u}`;
}

function frontmatterToHeader(fm: Record<string, unknown>, fallbackName: string | undefined, src?: SrcRange): Header {
  const contact: ContactItem[] = [];
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
  for (const key of Object.keys(fm)) {
    const v = fm[key];
    switch (key) {
      case 'email':
        if (str(v)) contact.push({ kind: 'email', value: str(v), url: `mailto:${str(v)}` });
        break;
      case 'phone':
        if (str(v)) contact.push({ kind: 'phone', value: str(v), url: `tel:${str(v).replace(/[^\d+]/g, '')}` });
        break;
      case 'location':
        if (str(v)) contact.push({ kind: 'location', value: str(v) });
        break;
      case 'links':
        if (Array.isArray(v)) {
          for (const l of v) {
            if (typeof l === 'string') contact.push({ kind: 'link', value: displayUrl(l), url: normalizeUrl(l) });
            else if (l && typeof l === 'object') {
              const o = l as Record<string, unknown>;
              const url = str(o.url);
              if (url) contact.push({ kind: 'link', label: str(o.label) || undefined, value: str(o.text) || displayUrl(url), url: normalizeUrl(url) });
            }
          }
        }
        break;
      case 'contact':
        if (Array.isArray(v)) for (const c of v) if (str(c)) contact.push({ kind: 'text', value: str(c) });
        break;
      default:
        if (key in LINK_KEYS && str(v)) {
          contact.push({ kind: 'link', label: LINK_KEYS[key], value: displayUrl(str(v)), url: normalizeUrl(str(v)) });
        }
    }
  }
  return {
    name: str(fm.name) || fallbackName || '',
    headline: str(fm.headline) || str(fm.title) || str(fm.tagline) || undefined,
    contact,
    src,
  };
}

// ---------------------------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------------------------

export function parseResume(markdown: string): ResumeDoc {
  const ctx: Ctx = { diagnostics: [] };
  const tree: Root = processor.parse(markdown);
  let frontmatter: Record<string, unknown> = {};
  let fmSrc: SrcRange | undefined;
  let h1Name: string | undefined;

  const preamble: Block[] = [];
  const sections: Section[] = [];
  let section: Section | undefined;
  let entry: Entry | undefined;
  const usedSectionIds = new Set<string>();
  const usedEntryIds = new Set<string>();

  const unique = (base: string, used: Set<string>) => {
    let id = base;
    for (let i = 2; used.has(id); i++) id = `${base}-${i}`;
    used.add(id);
    return id;
  };

  const startSection = (heading: string, src: SrcRange): Section => {
    const s: Section = {
      id: unique(slugify(heading || 'untitled'), usedSectionIds),
      heading,
      kind: detectKind(heading),
      items: [],
      src,
      fullSrc: { ...src },
    };
    sections.push(s);
    return s;
  };

  const extend = (r: SrcRange, to: SrcRange) => {
    r.endLine = Math.max(r.endLine, to.endLine);
    r.end = Math.max(r.end, to.end);
  };

  const pushBlock = (b: Block) => {
    if (entry) {
      entry.blocks.push(b);
      extend(entry.fullSrc, b.src);
      if (section) extend(section.fullSrc, b.src);
    } else if (section) {
      section.items.push(b);
      extend(section.fullSrc, b.src);
    } else {
      preamble.push(b);
    }
  };

  for (const node of tree.children as RootContent[]) {
    if (node.type === 'yaml') {
      try {
        const parsed = YAML.parse(node.value);
        if (parsed && typeof parsed === 'object') frontmatter = parsed as Record<string, unknown>;
      } catch (e) {
        ctx.diagnostics.push({
          severity: 'error',
          code: 'frontmatter-invalid',
          message: `Frontmatter is not valid YAML: ${(e as Error).message.split('\n')[0]}`,
          line: node.position?.start.line,
        });
      }
      fmSrc = srcOf(node);
      continue;
    }

    if (node.type === 'heading') {
      const h = node as Heading;
      if (h.depth === 1) {
        h1Name ??= toString(h).trim();
        continue;
      }
      if (h.depth === 2) {
        entry = undefined;
        section = startSection(toString(h).trim(), srcOf(h));
        continue;
      }
      if (h.depth === 3) {
        section ??= startSection('', { line: 1, endLine: 1, start: 0, end: 0 });
        const inline = toInline(h.children, ctx);
        const { title, subtitle } = splitTitle(inline);
        const id = unique(`${section.id}/${slugify(`${inlineToText(title)} ${inlineToText(subtitle)}`)}`, usedEntryIds);
        entry = {
          type: 'entry',
          id,
          title,
          subtitle,
          blocks: [],
          src: srcOf(h),
          fullSrc: srcOf(h),
        };
        section.items.push(entry);
        extend(section.fullSrc, entry.src);
        continue;
      }
      // h4+: treat as a bold paragraph
      pushBlock({ type: 'paragraph', inline: [{ t: 'strong', c: toInline(h.children, ctx) }], src: srcOf(h) });
      ctx.diagnostics.push({ severity: 'info', code: 'deep-heading', message: 'Headings deeper than ### are rendered as bold text.', line: h.position?.start.line });
      continue;
    }

    if (node.type === 'paragraph') {
      if (entry && entry.blocks.length === 0 && entry.dates === undefined && entry.location === undefined) {
        const meta = parseMetaLine(node);
        if (meta) {
          entry.dates = meta.dates;
          entry.location = meta.location;
          entry.extra = meta.extra;
          entry.metaSrc = srcOf(node);
          extend(entry.fullSrc, srcOf(node));
          if (section) extend(section.fullSrc, srcOf(node));
          continue;
        }
      }
      pushBlock({ type: 'paragraph', inline: toInline(node.children, ctx), src: srcOf(node) });
      continue;
    }

    if (node.type === 'list') {
      pushBlock(listToBlock(node, ctx, !entry));
      continue;
    }

    if (node.type === 'table' || node.type === 'code') {
      ctx.diagnostics.push({
        severity: 'warning',
        code: node.type === 'table' ? 'table-unsupported' : 'code-unsupported',
        message: node.type === 'table' ? 'Tables are ignored: they often break ATS parsing. Use bullets instead.' : 'Code blocks are ignored.',
        line: node.position?.start.line,
      });
      continue;
    }
    // thematicBreak, html, blockquote: ignored
  }

  const hidden = new Set(hiddenNames(frontmatter).map(headingKey));
  if (hidden.size) for (const s of sections) if (s.heading && hidden.has(headingKey(s.heading))) s.hidden = true;

  const header = frontmatterToHeader(frontmatter, h1Name, fmSrc);
  if (!header.name) {
    ctx.diagnostics.push({ severity: 'error', code: 'missing-name', message: 'Add `name:` to the frontmatter (or a `# Name` heading).', line: 1 });
  }
  for (const s of sections) {
    if (s.items.length === 0 && s.heading) {
      ctx.diagnostics.push({ severity: 'warning', code: 'empty-section', message: `Section “${s.heading}” is empty.`, line: s.src.line });
    }
  }

  return { header, preamble, sections, frontmatter, diagnostics: ctx.diagnostics };
}

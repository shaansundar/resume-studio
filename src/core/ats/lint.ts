import type { Block, Entry, ResumeDoc, SectionKind } from '../model';
import type { Design } from '../design/schema';
import { lintDesign, type Finding } from '../design/bounds';
import { inlineToText, looksLikeDate } from '../format/text';
import { forOutput } from '../clean';

export type { Finding } from '../design/bounds';

const REQUIRED_KINDS: SectionKind[] = ['experience', 'education', 'skills'];

/** Headings that are non-standard for ATS section detection but normal in academic CVs. */
const ACADEMIC_OK = /^(research interests|academic appointments?|grants?( and funding)?|teaching( experience)?|talks|presentations|invited talks|service|professional service|mentoring|references|fellowships?|patents?)$/i;

const WEAK_OPENERS = /^(responsible for|worked on|helped( to)?|assisted( with| in)?|participated in|involved in|duties included|tasked with)\b/i;
const PLACEHOLDER = /\[(?:[^\]]*\bX\b[^\]]*|\s*\.{2,}\s*|[^\]]*(?:TODO|TBD|metric|number|company|name)[^\]]*)\]|\bTODO\b|\bTBD\b|\bLorem ipsum\b/i;
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u;

function blockText(b: Block): string {
  if (b.type === 'paragraph') return inlineToText(b.inline);
  if (b.type === 'bullets') return b.items.map((i) => inlineToText(i.inline)).join('\n');
  return b.groups.map((g) => `${g.label ?? ''} ${inlineToText(g.items)}`).join('\n');
}

function allText(doc: ResumeDoc): string {
  const parts: string[] = [doc.header.name, doc.header.headline ?? ''];
  parts.push(...doc.preamble.map(blockText));
  for (const s of doc.sections) {
    parts.push(s.heading);
    for (const it of s.items) {
      if (it.type === 'entry') {
        parts.push(inlineToText(it.title), inlineToText(it.subtitle), it.dates ?? '', it.location ?? '', ...it.blocks.map(blockText));
      } else parts.push(blockText(it));
    }
  }
  return parts.join('\n');
}

export interface LintOptions {
  pageCount?: number;
  /** Academic CVs are allowed to be long. */
  isCv?: boolean;
}

/** Content-level ATS and quality checks (document + design). Export is blocked on `error` findings. */
export function lintResume(source: ResumeDoc, design: Design, opts: LintOptions = {}): Finding[] {
  const doc = forOutput(source); // hidden sections and bullets left empty mid-typing are not content
  const f: Finding[] = [];
  const add = (severity: Finding['severity'], code: string, message: string, path?: string) => f.push({ severity, code, message, path });

  // parser diagnostics surface as findings
  for (const d of doc.diagnostics) add(d.severity, d.code, d.line ? `${d.message} (line ${d.line})` : d.message);

  // contact
  const kinds = new Set(doc.header.contact.map((c) => c.kind));
  if (!kinds.has('email')) add('error', 'no-email', 'No email address. Add `email:` to the frontmatter: recruiters and ATS need it.');
  if (!kinds.has('phone')) add('warning', 'no-phone', 'No phone number. Most ATS forms ask for one.');
  if (!kinds.has('location')) add('info', 'no-location', 'No location. A city and region helps with location-based filtering.');
  for (const c of doc.header.contact) {
    if (c.kind === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.value)) add('error', 'bad-email', `"${c.value}" does not look like a valid email address.`);
  }

  // section structure
  const kindsPresent = new Set(doc.sections.map((s) => s.kind));
  for (const k of REQUIRED_KINDS) {
    if (!kindsPresent.has(k) && !(k === 'experience' && kindsPresent.has('projects'))) {
      add('warning', 'missing-section', `No ${k[0]!.toUpperCase()}${k.slice(1)} section. ATS usually looks for this heading.`);
    }
  }
  for (const s of doc.sections) {
    if (s.heading && s.kind === 'other' && !ACADEMIC_OK.test(s.heading.trim())) {
      add('warning', 'nonstandard-heading', `Section “${s.heading}” is not a standard heading. Parsers may skip it. Consider Experience, Education, Skills, Projects, Certifications or Awards.`);
    }
  }

  // entries: dates and consistency
  const entries: Array<{ e: Entry; kind: SectionKind }> = [];
  for (const s of doc.sections) for (const it of s.items) if (it.type === 'entry') entries.push({ e: it, kind: s.kind });
  const datedKinds: SectionKind[] = ['experience', 'education', 'volunteer'];
  for (const { e, kind } of entries) {
    if (datedKinds.includes(kind) && !e.dates) add('warning', 'entry-no-dates', `“${inlineToText(e.title)}” has no dates. Add an italic meta line like *Jan 2021 – Present | City*.`);
    if (e.dates && !looksLikeDate(e.dates)) add('info', 'odd-dates', `Dates “${e.dates}” may not be recognized.`);
  }
  const monthStyle = entries.filter(({ e }) => e.dates && /[A-Za-z]{3}/.test(e.dates)).length;
  const yearOnly = entries.filter(({ e }) => e.dates && !/[A-Za-z]{3}/.test(e.dates.replace(/present|current|now|ongoing/gi, ''))).length;
  if (monthStyle > 0 && yearOnly > 0) add('info', 'mixed-date-format', 'Dates mix "Mon YYYY" and year-only formats. Pick one style for consistent parsing.');

  // text hygiene
  const text = allText(doc);
  if (PLACEHOLDER.test(text)) {
    add('error', 'unresolved-placeholder', 'There are unresolved placeholders like [X%], TODO or TBD. Fill them in or remove them before exporting.');
  }
  if (EMOJI.test(text)) add('warning', 'emoji', 'Emoji and pictographic symbols are not read by many ATS and can render as boxes.');
  const bullets: string[] = [];
  for (const s of doc.sections) for (const it of s.items) {
    const bs = it.type === 'entry' ? it.blocks : [it];
    for (const b of bs) if (b.type === 'bullets') bullets.push(...b.items.map((i) => inlineToText(i.inline)));
  }
  const weak = bullets.filter((b) => WEAK_OPENERS.test(b.trim()));
  if (weak.length) add('info', 'weak-verbs', `${weak.length} bullet${weak.length > 1 ? 's start' : ' starts'} with a passive opener ("Responsible for", "Worked on", "Helped"). Lead with a strong action verb and a result.`);
  const noNumbers = bullets.length >= 4 && bullets.filter((b) => /\d/.test(b)).length / bullets.length < 0.25;
  if (noNumbers) add('info', 'few-metrics', 'Few bullets include numbers. Quantified results (%, $, time saved, scale) stand out.');

  // links whose label hides the destination
  const hidden: string[] = [];
  const scanInline = (nodes: ReturnType<typeof Array.prototype.slice>) => {
    for (const n of nodes as Array<{ t: string; url?: string; c?: unknown[] }>) {
      if (n.t === 'link' && n.url) {
        const label = inlineToText(n.c as never);
        if (label && !label.includes(n.url.replace(/^https?:\/\//, '').replace(/\/$/, '')) && !/^(https?:|www\.)/i.test(label)) hidden.push(label);
      } else if (n.c) scanInline(n.c as never);
    }
  };
  for (const s of doc.sections) for (const it of s.items) {
    const bs = it.type === 'entry' ? it.blocks : [it];
    for (const b of bs) {
      if (b.type === 'paragraph') scanInline(b.inline);
      else if (b.type === 'bullets') b.items.forEach((i) => scanInline(i.inline));
      else b.groups.forEach((g) => scanInline(g.items));
    }
  }
  if (hidden.length) add('info', 'hidden-link', `Link text like “${hidden[0]}” hides the URL on paper and in plain-text extraction. Show the URL itself where it matters.`);

  // length
  const words = text.split(/\s+/).filter(Boolean).length;
  const pages = opts.pageCount;
  if (!opts.isCv && pages && pages > 2) add('warning', 'too-long', `Resume runs ${pages} pages. Aim for one page (under ~10 years of experience) or two.`);
  else if (!opts.isCv && pages === 2 && words < 350) add('info', 'sparse-second-page', 'The resume spills onto a second page with little content. Try fit-to-one-page.');
  const summary = doc.sections.find((s) => s.kind === 'summary');
  const summaryWords = summary ? blockText(summary.items.find((i): i is Block => i.type !== 'entry') ?? { type: 'paragraph', inline: [], src: summary.src }).split(/\s+/).filter(Boolean).length : 0;
  if (summaryWords > 80) add('info', 'long-summary', `Summary is ${summaryWords} words. 2–3 sentences (about 50 words) is easier to skim.`);

  f.push(...lintDesign(design));
  return f;
}

export function summarizeFindings(findings: Finding[]) {
  return {
    errors: findings.filter((x) => x.severity === 'error').length,
    warnings: findings.filter((x) => x.severity === 'warning').length,
    infos: findings.filter((x) => x.severity === 'info').length,
  };
}

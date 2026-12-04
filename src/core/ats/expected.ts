import type { Block, Entry, ResumeDoc } from '../model';
import type { Design } from '../design/schema';
import { inlineToText } from '../format/text';
import { dropEmptyBullets } from '../clean';

/**
 * The text a parser *should* read from the exported file, in the order it should read it.
 * The ATS round-trip compares this against what is actually extracted from the PDF/DOCX.
 */

function blockLines(b: Block): string[] {
  if (b.type === 'paragraph') return [inlineToText(b.inline)];
  if (b.type === 'bullets') return b.items.map((i) => inlineToText(i.inline));
  return b.groups.map((g) => (g.label ? `${g.label}: ` : '') + inlineToText(g.items));
}

function entryLines(e: Entry, design: Design): string[] {
  const loc = [e.location, ...(e.extra ?? [])].filter(Boolean).join(' | ');
  const title = inlineToText(e.title);
  const sub = inlineToText(e.subtitle);
  const out: string[] = [];
  if (design.entry.layout === 'split') {
    out.push([title, e.dates].filter(Boolean).join(' '));
    if (sub || loc) out.push([sub, loc].filter(Boolean).join(' '));
  } else if (design.entry.layout === 'inline') {
    const left = sub ? `${title}${design.entry.separator}${sub}` : title;
    out.push([left, e.dates, loc].filter(Boolean).join(' '));
  } else {
    out.push(title);
    if (sub) out.push(sub);
    const meta = [e.dates, loc].filter(Boolean).join(' ');
    if (meta) out.push(meta);
  }
  for (const b of e.blocks) out.push(...blockLines(b));
  return out;
}

export function expectedLines(source: ResumeDoc, design: Design): string[] {
  const doc = dropEmptyBullets(source);
  const lines: string[] = [];
  const h = doc.header;
  if (h.name) lines.push(h.name);
  if (h.headline) lines.push(h.headline);
  if (h.contact.length) {
    lines.push(h.contact.map((c) => (design.header.showLinkLabels && c.label ? `${c.label}: ` : '') + c.value).join(' '));
  }
  for (const b of doc.preamble) lines.push(...blockLines(b));
  for (const s of doc.sections) {
    if (s.heading) lines.push(s.heading);
    for (const item of s.items) {
      if (item.type === 'entry') lines.push(...entryLines(item, design));
      else lines.push(...blockLines(item));
    }
  }
  return lines;
}

export function runningHeaderText(doc: ResumeDoc, design: Design): string {
  return design.runningHeader.text.replace('{name}', doc.header.name || '');
}

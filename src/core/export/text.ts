import type { Block, ResumeDoc } from '../model';
import { inlineToText } from '../format/text';
import { dropEmptyBullets } from '../clean';

/** Plain text for ATS paste boxes: no formatting, clear headings, one idea per line. */
export function toPlainText(source: ResumeDoc): string {
  const doc = dropEmptyBullets(source);
  const out: string[] = [];
  const h = doc.header;
  if (h.name) out.push(h.name.toUpperCase());
  if (h.headline) out.push(h.headline);
  if (h.contact.length) out.push(h.contact.map((c) => c.value).join(' | '));

  const block = (b: Block) => {
    if (b.type === 'paragraph') out.push(inlineToText(b.inline));
    else if (b.type === 'bullets') for (const i of b.items) out.push(`${i.level ? '    ' : ''}- ${inlineToText(i.inline)}`);
    else for (const g of b.groups) out.push((g.label ? `${g.label}: ` : '') + inlineToText(g.items));
  };

  for (const b of doc.preamble) block(b);
  for (const s of doc.sections) {
    out.push('');
    if (s.heading) out.push(s.heading.toUpperCase());
    for (const item of s.items) {
      if (item.type === 'entry') {
        const title = [inlineToText(item.title), inlineToText(item.subtitle)].filter(Boolean).join(' - ');
        out.push(title);
        const meta = [item.dates, item.location, ...(item.extra ?? [])].filter(Boolean).join(' | ');
        if (meta) out.push(meta);
        item.blocks.forEach(block);
        out.push('');
      } else block(item);
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

import type { Block, ContactItem, Entry, Inline, ResumeDoc, Section, SrcRange } from '../model';
import type { Design } from '../design/schema';
import { dropEmptyBullets } from '../clean';

/**
 * Turns a ResumeDoc into a flat list of layout "atoms". Each atom is one self-contained element with
 * an explicit gap above it. The paginator measures atoms and packs them into fixed-size pages.
 * Keeping the structure flat means a page break can fall between any two bullets.
 */

export interface Atom {
  id: string;
  kind: 'header' | 'section-title' | 'entry-head' | 'bullet' | 'paragraph' | 'skill-row';
  tag: string;
  /** Extra classes (the `rs-atom` base class is always added). */
  cls: string;
  /** Pre-escaped attribute string, e.g. ` data-el="x" data-line="3"`. */
  attrs: string;
  /** Pre-escaped inner HTML. */
  inner: string;
  /** Font-size multiplier from a per-element override. */
  scale?: number;
  /** pt of space above this atom (dropped at the top of a page). */
  gapBefore: number;
  /** What controls that gap: a design path (`spacing.entry`) or an element override (`el:<id>:before|after`). */
  gapToken?: string;
  /** Must stay on the same page as the next atom. */
  keepNext: boolean;
  /** Section id / entry id this atom belongs to, for overrides and direct manipulation. */
  sectionId?: string;
  entryId?: string;
}

export interface ElementOverride {
  /** Replaces the gap above the element (pt). */
  before?: number;
  /** Replaces the gap above whatever follows the element (pt). */
  after?: number;
  /** Multiplies every font size inside the element. */
  fontScale?: number;
}
export type ElementOverrides = Record<string, ElementOverride>;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function safeHref(url: string): string | null {
  return /^(https?:|mailto:|tel:)/i.test(url) ? url : null;
}

export function inlineHtml(nodes: Inline[] | undefined): string {
  if (!nodes) return '';
  let out = '';
  for (const n of nodes) {
    if (n.t === 'text') out += esc(n.v);
    else if (n.t === 'strong') out += `<strong>${inlineHtml(n.c)}</strong>`;
    else if (n.t === 'em') out += `<em>${inlineHtml(n.c)}</em>`;
    else {
      const href = safeHref(n.url);
      out += href ? `<a href="${esc(href)}">${inlineHtml(n.c)}</a>` : inlineHtml(n.c);
    }
  }
  return out;
}

function srcAttrs(src?: SrcRange): string {
  return src ? ` data-line="${src.line}" data-src="${src.start}:${src.end}"` : '';
}

/** The complete HTML for one atom. */
export function atomHtml(a: Atom, opts: { gap?: number } = {}): string {
  const gap = opts.gap ?? a.gapBefore;
  const style = `--gap:${gap}pt${a.scale && a.scale !== 1 ? `;--fs:${a.scale}` : ''}`;
  return `<${a.tag} class="rs-atom ${a.cls}" style="${style}"${a.attrs}>${a.inner}</${a.tag}>`;
}

function contactHtml(items: ContactItem[], showLabels: boolean): string {
  return items
    .map((c) => {
      const label = showLabels && c.label ? `${esc(c.label)}: ` : '';
      const text = esc(c.value);
      const href = c.url ? safeHref(c.url) : null;
      return `<span class="rs-ci">${label}${href ? `<a href="${esc(href)}">${text}</a>` : text}</span>`;
    })
    .join('');
}

function headerAtom(doc: ResumeDoc, design: Design): Atom {
  const h = doc.header;
  const split = design.header.layout === 'split';
  const cls = [
    'rs-header',
    split ? 'rs-split' : '',
    design.header.align === 'center' && !split ? 'rs-center' : '',
    design.header.rule ? 'rs-rule' : '',
    design.header.contactLayout === 'stacked' ? 'rs-contact-stacked' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const id = `<div class="rs-id"><h1 class="rs-name">${esc(h.name || 'Your Name')}</h1>${h.headline ? `<p class="rs-headline">${esc(h.headline)}</p>` : ''}</div>`;
  const contact = h.contact.length ? `<div class="rs-contact">${contactHtml(h.contact, design.header.showLinkLabels)}</div>` : '';
  return { id: 'header', kind: 'header', tag: 'header', cls, attrs: ` data-el="header"${srcAttrs(h.src)}`, inner: id + contact, gapBefore: 0, keepNext: false };
}

function entryHeadInner(e: Entry, design: Design): string {
  const loc = [e.location, ...(e.extra ?? [])].filter(Boolean).join(' | ');
  const title = inlineHtml(e.title);
  const sub = e.subtitle ? inlineHtml(e.subtitle) : '';
  const dates = e.dates ? esc(e.dates) : '';
  const msep = '<span class="rs-msep"> | </span>';
  const meta = [dates && `<span class="rs-dates">${dates}</span>`, loc && `<span class="rs-loc">${esc(loc)}</span>`].filter(Boolean).join(msep);
  switch (design.entry.layout) {
    case 'split': {
      let rows = `<div class="rs-row"><span class="rs-title">${title}</span>${dates ? `<span class="rs-dates">${dates}</span>` : ''}</div>`;
      if (sub || loc) rows += `<div class="rs-row"><span class="rs-subtitle">${sub}</span>${loc ? `<span class="rs-loc">${esc(loc)}</span>` : ''}</div>`;
      return rows;
    }
    case 'inline':
      return `<div class="rs-row"><span class="rs-title-line"><span class="rs-title">${title}</span>${sub ? `<span class="rs-tsep">${esc(design.entry.separator)}</span><span class="rs-subtitle">${sub}</span>` : ''}</span>${meta ? `<span class="rs-meta">${meta}</span>` : ''}</div>`;
    default: {
      let rows = `<div class="rs-row"><span class="rs-title">${title}</span></div>`;
      if (sub) rows += `<div class="rs-row"><span class="rs-subtitle">${sub}</span></div>`;
      if (meta) rows += `<div class="rs-row"><span class="rs-meta">${meta}</span></div>`;
      return rows;
    }
  }
}

interface BuildCtx {
  design: Design;
  overrides: ElementOverrides;
  atoms: Atom[];
  /** Gap forced onto the next atom (from an element's `after` override). */
  pendingAfter: number | null;
  pendingAfterToken?: string;
}

function push(ctx: BuildCtx, atom: Omit<Atom, 'id'>) {
  const a: Atom = { ...atom, id: `a${ctx.atoms.length}` };
  if (ctx.pendingAfter !== null) {
    a.gapBefore = ctx.pendingAfter;
    a.gapToken = ctx.pendingAfterToken;
    ctx.pendingAfter = null;
  }
  ctx.atoms.push(a);
}

interface BlockOpts {
  /** Is this the first block in its container (use `gapFirst` for its first atom)? */
  first: boolean;
  gapFirst: number;
  gapFirstToken?: string;
  sectionId?: string;
  entryId?: string;
  scale?: number;
}

function blockAtoms(ctx: BuildCtx, block: Block, o: BlockOpts) {
  const { design } = ctx;
  const common = { sectionId: o.sectionId, entryId: o.entryId, scale: o.scale, keepNext: false };
  if (block.type === 'paragraph') {
    push(ctx, { ...common, kind: 'paragraph', tag: 'p', cls: 'rs-p', attrs: srcAttrs(block.src), inner: inlineHtml(block.inline), gapBefore: o.first ? o.gapFirst : design.spacing.paragraph, gapToken: o.first ? o.gapFirstToken : 'spacing.paragraph' });
  } else if (block.type === 'bullets') {
    block.items.forEach((item, i) =>
      push(ctx, {
        ...common,
        kind: 'bullet',
        tag: 'ul',
        cls: 'rs-bullet',
        attrs: ` data-lvl="${item.level}"${srcAttrs(item.src)}`,
        inner: `<li><span class="rs-btext">${inlineHtml(item.inline)}</span></li>`,
        gapBefore: o.first && i === 0 ? o.gapFirst : design.spacing.bullet,
        gapToken: o.first && i === 0 ? o.gapFirstToken : 'spacing.bullet',
      }),
    );
  } else {
    block.groups.forEach((g, i) =>
      push(ctx, {
        ...common,
        kind: 'skill-row',
        tag: 'div',
        cls: 'rs-skill-row',
        attrs: srcAttrs(g.src),
        inner: `${g.label ? `<span class="rs-skill-label">${esc(g.label)}:</span> ` : ''}<span class="rs-skill-items">${inlineHtml(g.items)}</span>`,
        gapBefore: o.first && i === 0 ? o.gapFirst : design.spacing.bullet,
        gapToken: o.first && i === 0 ? o.gapFirstToken : 'spacing.bullet',
      }),
    );
  }
}

function sectionAtoms(ctx: BuildCtx, section: Section, index: number) {
  const { design, overrides } = ctx;
  const so = overrides[section.id];
  const scale = so?.fontScale;
  const lead = index === 0 ? design.spacing.headerBottom : design.spacing.section;
  const leadToken = so?.before !== undefined ? `el:${section.id}:before` : index === 0 ? 'spacing.headerBottom' : 'spacing.section';

  if (section.heading) {
    push(ctx, {
      kind: 'section-title',
      tag: 'h2',
      cls: 'rs-section-title',
      attrs: ` data-el="${esc(section.id)}"${srcAttrs(section.src)}`,
      inner: esc(section.heading),
      scale,
      gapBefore: so?.before ?? lead,
      gapToken: leadToken,
      keepNext: section.items.length > 0,
      sectionId: section.id,
    });
  }

  const firstGap = section.heading ? (so?.after ?? design.spacing.sectionTitle) : (so?.before ?? lead);
  const firstGapToken = section.heading ? (so?.after !== undefined ? `el:${section.id}:after` : 'spacing.sectionTitle') : leadToken;
  section.items.forEach((item, i) => {
    const isFirst = i === 0;
    if (item.type === 'entry') {
      const eo = overrides[item.id];
      const escale = eo?.fontScale ?? scale;
      push(ctx, {
        kind: 'entry-head',
        tag: 'div',
        cls: `rs-entry-head rs-layout-${design.entry.layout}`,
        attrs: ` data-el="${esc(item.id)}"${srcAttrs(item.src)}`,
        inner: entryHeadInner(item, design),
        scale: escale,
        gapBefore: eo?.before ?? (isFirst ? firstGap : design.spacing.entry),
        gapToken: eo?.before !== undefined ? `el:${item.id}:before` : isFirst ? firstGapToken : 'spacing.entry',
        keepNext: item.blocks.length > 0,
        sectionId: section.id,
        entryId: item.id,
      });
      item.blocks.forEach((b, bi) => blockAtoms(ctx, b, { first: bi === 0, gapFirst: design.spacing.entryHead, gapFirstToken: 'spacing.entryHead', sectionId: section.id, entryId: item.id, scale: escale }));
      if (eo?.after !== undefined) {
        ctx.pendingAfter = eo.after;
        ctx.pendingAfterToken = `el:${item.id}:after`;
      }
    } else {
      blockAtoms(ctx, item, { first: isFirst, gapFirst: firstGap, gapFirstToken: firstGapToken, sectionId: section.id, scale });
    }
  });
}

export function buildAtoms(source: ResumeDoc, design: Design, overrides: ElementOverrides = {}): Atom[] {
  const doc = dropEmptyBullets(source);
  const ctx: BuildCtx = { design, overrides, atoms: [], pendingAfter: null };
  push(ctx, headerAtom(doc, design));
  doc.preamble.forEach((b, i) => blockAtoms(ctx, b, { first: i === 0, gapFirst: design.spacing.headerBottom, gapFirstToken: 'spacing.headerBottom' }));
  const offset = doc.preamble.length ? 1 : 0;
  doc.sections.forEach((s, i) => sectionAtoms(ctx, s, i + offset));
  if (ctx.atoms[0]) ctx.atoms[0].gapBefore = 0;
  return ctx.atoms;
}

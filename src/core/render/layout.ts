import type { Block, Inline, ResumeDoc } from '../model';
import type { Design } from '../design/schema';
import { FONTS } from '../design/fonts';
import { atomHtml, buildAtoms, type Atom, type ElementOverrides } from './atoms';
import { PX_PER_PT, contentBoxPx, designCss, requiredFontFaces } from './css';
import { paginate, type Measured } from './paginate';

/**
 * Browser-side layout. Runs identically in the live preview and in headless Chrome for PDF export,
 * which is what makes "preview == PDF" true by construction.
 */

export interface LayoutInput {
  doc: ResumeDoc;
  design: Design;
  overrides?: ElementOverrides;
}

export interface LayoutResult {
  atoms: Atom[];
  /** Atom indices per page. */
  pages: number[][];
  pageCount: number;
  /** `<div class="rs-root">` containing all pages. */
  html: string;
  css: string;
  /** Per-atom heights in px (diagnostics, fit-to-pages). */
  heights: number[];
}

/**
 * Wait until every face the design uses is actually loaded, so measurements use real glyphs.
 * `text` matters: fonts are split into unicode-range subsets, and `fonts.load` only fetches the subsets that
 * cover the sample text. Without it, names like "Dvořák" would be measured in a fallback font.
 */
export async function loadFonts(doc: Document, design: Design, text = ''): Promise<void> {
  const sample = text ? `${text.slice(0, 4000)}${text.slice(0, 4000).toUpperCase()}` : undefined;
  await Promise.all(
    requiredFontFaces(design).map((f) => doc.fonts.load(`${f.italic ? 'italic ' : ''}${f.weight} 16px "${FONTS[f.key].css}"`, sample).catch(() => [])),
  );
  await doc.fonts.ready;
}

/** All visible text in a resume, for font subset loading. */
export function docText(doc: ResumeDoc): string {
  const parts: string[] = [doc.header.name, doc.header.headline ?? '', ...doc.header.contact.map((c) => c.value)];
  const inl = (n: Inline[] | undefined): string => (n ?? []).map((x) => (x.t === 'text' ? x.v : inl(x.c))).join('');
  const block = (b: Block) => {
    if (b.type === 'paragraph') parts.push(inl(b.inline));
    else if (b.type === 'bullets') b.items.forEach((i) => parts.push(inl(i.inline)));
    else b.groups.forEach((g) => parts.push(g.label ?? '', inl(g.items)));
  };
  doc.preamble.forEach(block);
  for (const s of doc.sections) {
    parts.push(s.heading ?? '');
    for (const it of s.items) {
      if (it.type === 'entry') {
        parts.push(inl(it.title), inl(it.subtitle), it.dates ?? '', it.location ?? '', ...(it.extra ?? []));
        it.blocks.forEach(block);
      } else block(it);
    }
  }
  return parts.join(' ');
}

const RUNNING_GAP_PT = 8;

function runningHeaderHtml(design: Design, doc: ResumeDoc, pageIndex: number, pageCount: number): string {
  const text = design.runningHeader.text.replace('{name}', doc.header.name || '');
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const num = design.runningHeader.pageNumbers ? `<span class="rs-pageno">Page ${pageIndex + 1} of ${pageCount}</span>` : '';
  return `<div class="rs-running" data-running="1"><span>${esc(text)}</span>${num}</div>`;
}

function measureAll(host: HTMLElement, atoms: Atom[], design: Design, doc: ResumeDoc): { heights: number[]; running: number } {
  const box = contentBoxPx(design);
  const wrap = host.ownerDocument.createElement('div');
  wrap.className = 'rs-root';
  wrap.style.cssText = `position:absolute;left:-100000px;top:0;visibility:hidden;pointer-events:none;width:${box.width}px;`;
  const content = host.ownerDocument.createElement('div');
  content.className = 'rs-content';
  content.style.cssText = `width:${box.width}px;height:auto;`;
  content.innerHTML = atoms.map((a) => atomHtml(a, { gap: 0 })).join('');
  wrap.appendChild(content);
  host.appendChild(wrap);
  const heights = Array.from(content.children).map((el) => (el as HTMLElement).getBoundingClientRect().height);

  let running = 0;
  if (design.runningHeader.enabled) {
    content.innerHTML = runningHeaderHtml(design, doc, 1, 9);
    running = (content.firstElementChild as HTMLElement).getBoundingClientRect().height + RUNNING_GAP_PT * PX_PER_PT;
  }
  wrap.remove();
  return { heights, running };
}

/**
 * Lay the resume out. `host` must be an element in the tree that carries the design CSS
 * (document body, or a shadow root's container), because measuring needs the real styles.
 */
export function layoutResume(host: HTMLElement, input: LayoutInput): LayoutResult {
  const { doc, design } = input;
  const atoms = buildAtoms(doc, design, input.overrides ?? {});
  const { heights, running } = measureAll(host, atoms, design, doc);
  const box = contentBoxPx(design);
  const items: Measured[] = atoms.map((a, i) => ({ h: heights[i]!, gap: a.gapBefore * PX_PER_PT, keepNext: a.keepNext }));
  const pages = paginate(items, (p) => box.height - (p > 0 ? running : 0));
  const pageCount = pages.length;

  const pagesHtml = pages
    .map((idxs, p) => {
      const head = p > 0 && design.runningHeader.enabled ? runningHeaderHtml(design, doc, p, pageCount) : '';
      const body = idxs.map((ai, pos) => atomHtml(atoms[ai]!, pos === 0 ? { gap: 0 } : {})).join('');
      return `<div class="rs-page" data-page="${p + 1}"><div class="rs-box"><div class="rs-content">${head}${body}</div></div></div>`;
    })
    .join('');

  return { atoms, pages, pageCount, html: `<div class="rs-root">${pagesHtml}</div>`, css: designCss(design), heights };
}

/** Convenience for the browser entry points: inject CSS + fonts, lay out, and write pages into `container`. */
export async function mountResume(container: HTMLElement, input: LayoutInput & { fontCss?: string }): Promise<LayoutResult> {
  const d = container.ownerDocument;
  let style = container.querySelector<HTMLStyleElement>('style[data-rs]');
  if (!style) {
    style = d.createElement('style');
    style.setAttribute('data-rs', '1');
    container.prepend(style);
  }
  style.textContent = designCss(input.design);
  if (input.fontCss !== undefined) {
    let fonts = d.head.querySelector<HTMLStyleElement>('style[data-rs-fonts]');
    if (!fonts) {
      fonts = d.createElement('style');
      fonts.setAttribute('data-rs-fonts', '1');
      d.head.appendChild(fonts);
    }
    fonts.textContent = input.fontCss;
  }
  await loadFonts(d, input.design, docText(input.doc));
  const result = layoutResume(container, input);
  let pagesEl = container.querySelector<HTMLElement>('[data-rs-pages]');
  if (!pagesEl) {
    pagesEl = d.createElement('div');
    pagesEl.setAttribute('data-rs-pages', '1');
    container.appendChild(pagesEl);
  }
  pagesEl.innerHTML = result.html;
  return result;
}

/**
 * Lay out a trial design and return only the page structure, without touching what is on screen.
 * Everything after the font wait is synchronous, so the browser never paints the trial CSS (used by fit-to-pages).
 */
export async function measureResume(container: HTMLElement, input: LayoutInput): Promise<{ pageCount: number; pages: number[][] }> {
  const d = container.ownerDocument;
  await loadFonts(d, input.design, docText(input.doc));
  let style = container.querySelector<HTMLStyleElement>('style[data-rs]');
  if (!style) {
    style = d.createElement('style');
    style.setAttribute('data-rs', '1');
    container.prepend(style);
  }
  const previous = style.textContent;
  style.textContent = designCss(input.design);
  try {
    const r = layoutResume(container, input);
    return { pageCount: r.pageCount, pages: r.pages };
  } finally {
    style.textContent = previous;
  }
}

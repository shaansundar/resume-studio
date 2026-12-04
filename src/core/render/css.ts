import { FONTS, fontStack, nearestWeight, type FontKey } from '../design/fonts';
import { PAGE_SIZES_IN } from '../design/page';
import type { Design } from '../design/schema';

export const PX_PER_IN = 96;
export const PX_PER_PT = 96 / 72;

export function pageSizePx(design: Design) {
  const s = PAGE_SIZES_IN[design.page.size];
  return { width: s.width * PX_PER_IN, height: s.height * PX_PER_IN };
}

/** The box atoms flow into: page minus margins, frame and padding. */
export function contentBoxPx(design: Design) {
  const p = pageSizePx(design);
  const m = design.page.margins;
  const pad = design.page.padding;
  const frame = design.page.frame.width * PX_PER_PT;
  return {
    width: p.width - (m.left + m.right + pad.left + pad.right) * PX_PER_IN - 2 * frame,
    height: p.height - (m.top + m.bottom + pad.top + pad.bottom) * PX_PER_IN - 2 * frame,
  };
}

export interface FontFaceNeed {
  key: FontKey;
  weight: number;
  italic: boolean;
}

/** Every (family, weight, style) the design can draw with, so only those files are loaded/embedded. */
export function requiredFontFaces(design: Design): FontFaceNeed[] {
  const need = new Map<string, FontFaceNeed>();
  const add = (key: FontKey, weight: number, italic: boolean) => {
    const w = nearestWeight(FONTS[key], weight);
    need.set(`${key}:${w}:${italic}`, { key, weight: w, italic });
  };
  const { fonts, weights } = design;
  add(fonts.body, 400, false);
  add(fonts.body, 400, true);
  add(fonts.body, weights.strong, false);
  add(fonts.body, weights.strong, true);
  add(fonts.body, weights.entry, false);
  add(fonts.heading, weights.section, false);
  add(fonts.name, weights.name, false);
  return [...need.values()];
}

const GLYPH: Record<Design['bullets']['glyph'], string> = { disc: '•', dash: '–', square: '▪', arrow: '›', none: '' };

const pt = (n: number) => `${+n.toFixed(3)}pt`;
/** Font size that honours the per-element --fs multiplier. */
const fs = (n: number) => `calc(${pt(n)} * var(--fs, 1))`;

export function designCss(d: Design): string {
  const c = d.colors;
  const w = (key: FontKey, want: number) => nearestWeight(FONTS[key], want);
  const strong = w(d.fonts.body, d.weights.strong);
  const frame = d.page.frame.width > 0 ? `${pt(d.page.frame.width)} solid ${d.page.frame.color}` : 'none';
  const m = d.page.margins;
  const pad = d.page.padding;
  const glyph = GLYPH[d.bullets.glyph];
  const indent = d.bullets.glyph === 'none' ? 0 : d.bullets.indent;
  const emphasis = d.emphasis.color === 'highlight' ? ` color: ${c.highlight};` : '';

  const titleStyle = {
    plain: '',
    rule: `border-bottom: ${pt(d.section.ruleWidth)} solid ${c.rule}; padding-bottom: 2pt;`,
    overline: `border-top: ${pt(d.section.ruleWidth)} solid ${c.rule}; padding-top: 3pt;`,
    bar: `border-left: ${pt(d.section.barWidth)} solid ${c.accent}; padding-left: 6pt;`,
  }[d.section.titleStyle];

  const subtitleStyle = { italic: 'font-style: italic;', regular: '', muted: `color: ${c.muted};` }[d.entry.subtitleStyle];
  const dateStyle = { regular: '', italic: 'font-style: italic;', muted: `color: ${c.muted};` }[d.entry.dateStyle];
  const sc = d.header.contactSeparator;
  // Trails the previous item with a no-break space before it, so a wrapped line never starts with a separator.
  const sepContent = JSON.stringify(sc === ' ' ? '\u00a0\u00a0\u00a0 ' : sc === ',' ? ', ' : `\u00a0${sc} `);

  return `
.rs-page {
  width: ${+(PAGE_SIZES_IN[d.page.size].width).toFixed(4)}in; height: ${+(PAGE_SIZES_IN[d.page.size].height).toFixed(4)}in;
  padding: ${m.top}in ${m.right}in ${m.bottom}in ${m.left}in;
  box-sizing: border-box; position: relative; overflow: hidden;
  background: ${d.page.background};
  break-after: page; page-break-after: always;
}
.rs-page:last-child { break-after: auto; page-break-after: auto; }
.rs-box { box-sizing: border-box; width: 100%; height: 100%; border: ${frame}; padding: ${pad.top}in ${pad.right}in ${pad.bottom}in ${pad.left}in; }
.rs-content { box-sizing: border-box; width: 100%; height: 100%; display: flex; flex-direction: column; }

.rs-root {
  font-family: ${fontStack(d.fonts.body)};
  font-size: ${pt(d.sizes.body)};
  line-height: ${d.lineHeight};
  color: ${c.text};
  font-variant-ligatures: none; font-kerning: normal; text-rendering: geometricPrecision;
  /* Without a non-zero word-spacing, Chrome's PDF backend emits no space characters for web fonts, so
     parsers that rely on explicit spaces read "SeniorSoftwareEngineer". Needs to be >= ~0.02em for every bundled font (0.01em fails for Crimson Pro);
     0.03em (~0.3pt) is invisible. Verified for all fonts at 9-14pt by tests/spaces.test.ts. */
  word-spacing: 0.03em;
  -webkit-text-size-adjust: 100%; hyphens: manual; overflow-wrap: break-word;
  --fs: 1;
}
.rs-root *, .rs-root *::before, .rs-root *::after { box-sizing: border-box; }
.rs-root strong { font-weight: ${strong};${emphasis} }
.rs-root a { color: ${d.links.color === 'accent' ? c.accent : c.link}; text-decoration: ${d.links.underline ? 'underline' : 'none'}; }
.rs-root :where(h1, h2, p, ul) { margin: 0; padding: 0; font-weight: inherit; font-size: inherit; }
.rs-atom { margin-top: var(--gap, 0pt); }
.rs-content > .rs-atom:first-child { margin-top: 0; }

/* header */
.rs-header { text-align: ${d.header.align}; ${d.header.rule ? `border-bottom: ${pt(d.header.ruleWidth)} solid ${c.rule}; padding-bottom: ${pt(d.spacing.headerGap + 3)};` : ''} }
.rs-header.rs-split { display: flex; justify-content: space-between; align-items: flex-end; text-align: left; gap: 18pt; }
.rs-header.rs-split .rs-contact { text-align: right; margin-top: 0; display: flex; flex-direction: column; align-items: flex-end; }
.rs-header.rs-split .rs-ci::after { content: none !important; }
.rs-name { font-family: ${fontStack(d.fonts.name)}; font-weight: ${w(d.fonts.name, d.weights.name)}; font-size: ${fs(d.sizes.name)}; line-height: 1.1;
  letter-spacing: ${d.letterSpacing.name}em; text-transform: ${d.transform.name}; color: ${c.name}; }
.rs-headline { margin-top: ${pt(d.spacing.headerGap)}; font-size: ${fs(d.sizes.headline)}; color: ${c.muted}; }
.rs-contact { margin-top: ${pt(d.spacing.headerGap)}; font-size: ${fs(d.sizes.meta)}; color: ${c.muted}; }
.rs-ci { display: inline; white-space: nowrap; }
.rs-ci:not(:last-child)::after { content: ${sepContent}; white-space: pre-wrap; }
.rs-contact-stacked .rs-contact { display: flex; flex-direction: column; }
.rs-header.rs-center.rs-contact-stacked .rs-contact { align-items: center; }
.rs-contact-stacked .rs-ci::after { content: none !important; }
.rs-center .rs-contact { text-align: center; }

/* sections */
.rs-section-title { font-family: ${fontStack(d.fonts.heading)}; font-weight: ${w(d.fonts.heading, d.weights.section)}; font-size: ${fs(d.sizes.section)};
  line-height: 1.2; letter-spacing: ${d.letterSpacing.section}em; text-transform: ${d.transform.section}; color: ${c.heading}; ${titleStyle} }

/* entries */
.rs-entry-head { font-size: ${fs(d.sizes.entry)}; }
.rs-row { display: flex; justify-content: space-between; align-items: baseline; gap: 14pt; }
.rs-row > :last-child:not(:first-child) { flex: none; text-align: right; white-space: nowrap; }
.rs-title { font-weight: ${w(d.fonts.body, d.weights.entry)}; }
.rs-subtitle { ${subtitleStyle} }
.rs-dates, .rs-loc, .rs-meta { font-size: ${fs(d.sizes.meta)}; ${dateStyle} }
.rs-loc { ${d.entry.layout === 'split' ? `font-style: ${d.entry.subtitleStyle === 'italic' ? 'italic' : 'normal'};` : ''} }
.rs-tsep { white-space: pre; }
.rs-title-line { min-width: 0; }

/* body blocks */
.rs-p, .rs-bullet, .rs-skill-row { font-size: ${fs(d.sizes.body)}; }
.rs-bullet { list-style: none; }
.rs-bullet li { display: flex; }
/* One flex child holding all inline runs: direct inline children of a flex container would lose their edge spaces. */
.rs-btext { flex: 1; min-width: 0; }
${glyph ? `.rs-bullet li::before { content: ${JSON.stringify(glyph)}; flex: none; width: ${pt(indent)}; color: ${d.bullets.glyphColor === 'accent' ? c.accent : 'inherit'}; }` : ''}
.rs-bullet[data-lvl="1"] { padding-left: ${pt(indent)}; }
.rs-bullet[data-lvl="2"] { padding-left: ${pt(indent * 2)}; }
.rs-skill-label { font-weight: ${strong};${emphasis} }
${d.skills.layout === 'hanging' ? `.rs-skill-row { display: flex; } .rs-skill-label { flex: none; width: ${d.skills.labelWidth}in; padding-right: 8pt; } .rs-skill-items { flex: 1; }` : ''}

/* running header (pages 2+) */
.rs-running { display: flex; justify-content: space-between; font-size: ${pt(d.sizes.meta)}; color: ${c.muted}; border-bottom: 0.5pt solid ${c.rule}; padding-bottom: 3pt; margin-bottom: 8pt; flex: none; }

${d.extraCss ? `.rs-root { ${d.extraCss.replace(/@import[^;]*;/gi, '')} }` : ''}
`;
}

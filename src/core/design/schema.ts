import { z } from 'zod';
import { FONT_KEYS } from './fonts';
import { PAGE_SIZES_IN } from './page';

export { PAGE_SIZES_IN };

/**
 * A Design is a complete, validated set of tokens. Parsing `{}` yields the full default (Classic).
 * Units: lengths are in the unit named in the description (in, pt); `em` values are unitless factors.
 * This schema is also exported as JSON Schema (design-json-schema.ts) so Claude Code can author designs.
 */

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a 6-digit hex color like #1a1a1a');
const pt = (def: number, min = 0, max = 200) => z.number().min(min).max(max).default(def);

const Margins = z
  .object({
    top: z.number().min(0.2).max(2).default(0.6).describe('inches'),
    right: z.number().min(0.2).max(2).default(0.7).describe('inches'),
    bottom: z.number().min(0.2).max(2).default(0.6).describe('inches'),
    left: z.number().min(0.2).max(2).default(0.7).describe('inches'),
  })
  .prefault({});

const Padding = z
  .object({
    top: z.number().min(0).max(1).default(0).describe('inches'),
    right: z.number().min(0).max(1).default(0).describe('inches'),
    bottom: z.number().min(0).max(1).default(0).describe('inches'),
    left: z.number().min(0).max(1).default(0).describe('inches'),
  })
  .prefault({});

const Align = z.enum(['left', 'center']);
const Font = z.enum(FONT_KEYS);

export const DesignSchema = z.object({
  name: z.string().min(1).max(60).default('Untitled design'),
  description: z.string().max(300).default(''),

  page: z
    .object({
      size: z.enum(['letter', 'a4']).default('letter'),
      margins: Margins.describe('Outer page margins in inches'),
      padding: Padding.describe('Extra inner padding in inches, inside a visible frame if frame.width > 0'),
      frame: z
        .object({
          width: pt(0, 0, 6).describe('Border width in pt around the content box. 0 = no frame.'),
          color: hex.default('#cccccc'),
        })
        .prefault({}),
      background: hex.default('#ffffff'),
    })
    .prefault({}),

  fonts: z
    .object({
      body: Font.default('source-sans-3'),
      heading: Font.default('source-sans-3'),
      name: Font.default('source-sans-3'),
    })
    .prefault({}),

  sizes: z
    .object({
      name: pt(26, 14, 44).describe('pt'),
      headline: pt(12, 8, 20).describe('pt'),
      section: pt(11, 8, 18).describe('pt'),
      entry: pt(10.5, 8, 16).describe('pt, entry title line'),
      meta: pt(10, 7, 14).describe('pt, dates and locations'),
      body: pt(10.5, 8, 14).describe('pt'),
    })
    .prefault({}),

  weights: z
    .object({
      name: z.number().min(300).max(900).default(700),
      section: z.number().min(300).max(900).default(700),
      entry: z.number().min(300).max(900).default(700),
      strong: z.number().min(500).max(900).default(700).describe('Weight of **bold** text'),
    })
    .prefault({}),

  lineHeight: z.number().min(1).max(2).default(1.3).describe('Unitless multiple of font size, body text'),

  letterSpacing: z
    .object({
      name: z.number().min(-0.05).max(0.3).default(0).describe('em'),
      section: z.number().min(-0.05).max(0.3).default(0).describe('em. Above ~0.04 many parsers read letters as separate words.'),
    })
    .prefault({}),

  transform: z
    .object({
      name: z.enum(['none', 'uppercase']).default('none'),
      section: z.enum(['none', 'uppercase']).default('uppercase'),
    })
    .prefault({}),

  colors: z
    .object({
      text: hex.default('#1a1a1a'),
      muted: hex.default('#555555').describe('Dates, locations, contact line'),
      heading: hex.default('#1a1a1a').describe('Section titles'),
      name: hex.default('#111111'),
      accent: hex.default('#1f4e79'),
      rule: hex.default('#1a1a1a').describe('Rules under section titles'),
      link: hex.default('#1a1a1a'),
      highlight: hex.default('#1f4e79').describe('Highlight: skill-group labels and **bold** text, when emphasis.color is "highlight"'),
    })
    .prefault({}),

  emphasis: z
    .object({
      color: z.enum(['text', 'highlight']).default('text').describe('Color of skill-group labels and **bold** text. "highlight" uses colors.highlight.'),
    })
    .prefault({}),

  spacing: z
    .object({
      headerGap: pt(3, 0, 24).describe('pt between name, headline and contact lines'),
      headerBottom: pt(10, 0, 40).describe('pt between the header block and the first section'),
      section: pt(11, 0, 40).describe('pt before each section'),
      sectionTitle: pt(5, 0, 24).describe('pt between a section title and its content'),
      entry: pt(7, 0, 30).describe('pt between entries in a section'),
      entryHead: pt(2, 0, 16).describe('pt between an entry heading and its bullets'),
      bullet: pt(1.5, 0, 12).describe('pt between bullets'),
      paragraph: pt(3, 0, 20).describe('pt between paragraphs'),
    })
    .prefault({}),

  header: z
    .object({
      align: Align.default('left'),
      layout: z.enum(['stacked', 'split']).default('stacked').describe('split = name on the left, contact lines on the right'),
      contactSeparator: z.enum(['|', '•', '·', '—', ',', ' ']).default('|'),
      contactLayout: z.enum(['inline', 'stacked']).default('inline'),
      showLinkLabels: z.boolean().default(false).describe('Show "GitHub:" before the URL'),
      rule: z.boolean().default(false).describe('Horizontal rule under the header'),
      ruleWidth: pt(0.75, 0.25, 4),
    })
    .prefault({}),

  section: z
    .object({
      titleStyle: z.enum(['plain', 'rule', 'overline', 'bar']).default('rule'),
      ruleWidth: pt(0.75, 0.25, 4),
      barWidth: pt(3, 1, 8).describe('Width of the accent bar for titleStyle=bar'),
    })
    .prefault({}),

  entry: z
    .object({
      layout: z
        .enum(['split', 'inline', 'stacked'])
        .default('split')
        .describe('split: title | dates, then subtitle | location. inline: "title — subtitle" | dates, location. stacked: every part on its own line.'),
      subtitleStyle: z.enum(['italic', 'regular', 'muted']).default('italic'),
      dateStyle: z.enum(['regular', 'italic', 'muted']).default('muted'),
      separator: z.enum([' — ', ' | ', ', ', ' · ']).default(' — ').describe('Between title and subtitle for layout=inline'),
    })
    .prefault({}),

  bullets: z
    .object({
      glyph: z.enum(['disc', 'dash', 'square', 'arrow', 'none']).default('disc'),
      indent: pt(12, 6, 32).describe('pt, hanging indent'),
      glyphColor: z.enum(['text', 'accent']).default('text'),
    })
    .prefault({}),

  skills: z
    .object({
      layout: z.enum(['inline', 'hanging']).default('inline').describe('hanging: labels in a fixed-width left column'),
      labelWidth: z.number().min(0.6).max(2.5).default(1.3).describe('inches, for layout=hanging'),
    })
    .prefault({}),

  links: z
    .object({
      underline: z.boolean().default(false),
      color: z.enum(['text', 'accent']).default('text'),
    })
    .prefault({}),

  runningHeader: z
    .object({
      enabled: z.boolean().default(false).describe('Repeat a small header on pages 2+ (academic CVs)'),
      text: z.string().max(80).default('{name} — Curriculum Vitae'),
      pageNumbers: z.boolean().default(true),
    })
    .prefault({}),

  extraCss: z
    .string()
    .max(6000)
    .refine((s) => !s.includes('<'), 'extraCss must not contain "<"')
    .default('')
    .describe('Optional extra CSS, scoped under the resume root. Linted against ATS rules (no columns, floats, absolute positioning, hidden text).'),
});

export type Design = z.infer<typeof DesignSchema>;
export type DesignInput = z.input<typeof DesignSchema>;

/** A design as stored on disk / exposed to tools, with an id. */
export interface DesignRecord {
  id: string;
  builtin: boolean;
  design: Design;
}

export function parseDesign(input: unknown): Design {
  return DesignSchema.parse(input ?? {});
}

export function safeParseDesign(input: unknown) {
  return DesignSchema.safeParse(input ?? {});
}

export const DEFAULT_DESIGN: Design = DesignSchema.parse({});

/** Deep merge for design patches (arrays are replaced). */
export function mergeDesign(base: Design, patch: unknown): Design {
  const merge = (a: any, b: any): any => {
    if (b === undefined) return a;
    if (b && typeof b === 'object' && !Array.isArray(b) && a && typeof a === 'object' && !Array.isArray(a)) {
      const out: any = { ...a };
      for (const k of Object.keys(b)) out[k] = merge(a[k], b[k]);
      return out;
    }
    return b;
  };
  return DesignSchema.parse(merge(base, patch));
}

/** Flatten a patch into [path, value] leaves. */
function leaves(obj: unknown, prefix: string[] = []): Array<[string[], unknown]> {
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) return Object.entries(obj).flatMap(([k, v]) => leaves(v, [...prefix, k]));
  return [[prefix, obj]];
}

/**
 * Like mergeDesign, but a bad leaf (out of range, wrong type, unknown font) is dropped and reported
 * instead of throwing. Used for override data that may have been hand-edited or written by a tool.
 */
export function mergeDesignLenient(base: Design, patch: unknown): { design: Design; dropped: string[] } {
  try {
    return { design: mergeDesign(base, patch), dropped: [] };
  } catch {
    let design = base;
    const dropped: string[] = [];
    for (const [path, value] of leaves(patch)) {
      if (path.length === 0) continue;
      const nested = path.reduceRight<unknown>((acc, key) => ({ [key]: acc }), value);
      try {
        design = mergeDesign(design, nested);
      } catch {
        dropped.push(path.join('.'));
      }
    }
    return { design, dropped };
  }
}

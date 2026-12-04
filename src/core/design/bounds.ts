import type { Design } from './schema';
import { cssSecurityFindings } from './css-safety';

/**
 * ATS-safe bounds. The settings panel uses these as slider limits, `clampDesign` enforces them,
 * and `lintDesign` reports anything outside them. The schema ranges are the hard validity limits;
 * these are the narrower "safe for parsers and humans" limits.
 */

export interface Bound {
  min: number;
  max: number;
  step: number;
  unit: 'pt' | 'in' | 'em' | '';
  label: string;
}

// Letter-spacing is bounded to 0..0.04em on both sides: wide spacing splits words into letters in
// extraction, and negative spacing made poppler fuse "Dr." and "Priya" (found by the round-trip test).
export const ATS_BOUNDS: Record<string, Bound> = {
  'page.margins.top': { min: 0.4, max: 1.5, step: 0.05, unit: 'in', label: 'Top margin' },
  'page.margins.right': { min: 0.4, max: 1.5, step: 0.05, unit: 'in', label: 'Right margin' },
  'page.margins.bottom': { min: 0.4, max: 1.5, step: 0.05, unit: 'in', label: 'Bottom margin' },
  'page.margins.left': { min: 0.4, max: 1.5, step: 0.05, unit: 'in', label: 'Left margin' },
  'page.padding.top': { min: 0, max: 0.75, step: 0.05, unit: 'in', label: 'Top padding' },
  'page.padding.right': { min: 0, max: 0.75, step: 0.05, unit: 'in', label: 'Right padding' },
  'page.padding.bottom': { min: 0, max: 0.75, step: 0.05, unit: 'in', label: 'Bottom padding' },
  'page.padding.left': { min: 0, max: 0.75, step: 0.05, unit: 'in', label: 'Left padding' },
  'sizes.name': { min: 18, max: 40, step: 0.5, unit: 'pt', label: 'Name size' },
  'sizes.headline': { min: 9.5, max: 16, step: 0.5, unit: 'pt', label: 'Headline size' },
  'sizes.section': { min: 9.5, max: 15, step: 0.5, unit: 'pt', label: 'Section title size' },
  'sizes.entry': { min: 9.5, max: 13, step: 0.25, unit: 'pt', label: 'Entry title size' },
  'sizes.meta': { min: 9, max: 12.5, step: 0.25, unit: 'pt', label: 'Dates and location size' },
  'sizes.body': { min: 9.5, max: 12.5, step: 0.25, unit: 'pt', label: 'Body size' },
  lineHeight: { min: 1.1, max: 1.7, step: 0.05, unit: '', label: 'Line height' },
  'letterSpacing.name': { min: 0, max: 0.04, step: 0.005, unit: 'em', label: 'Name letter spacing' },
  'letterSpacing.section': { min: 0, max: 0.04, step: 0.005, unit: 'em', label: 'Section letter spacing' },
  'spacing.headerGap': { min: 0, max: 14, step: 0.5, unit: 'pt', label: 'Header line gap' },
  'spacing.headerBottom': { min: 0, max: 30, step: 0.5, unit: 'pt', label: 'Header to first section' },
  'spacing.section': { min: 2, max: 32, step: 0.5, unit: 'pt', label: 'Space before sections' },
  'spacing.sectionTitle': { min: 0, max: 16, step: 0.5, unit: 'pt', label: 'Section title gap' },
  'spacing.entry': { min: 1, max: 22, step: 0.5, unit: 'pt', label: 'Space between entries' },
  'spacing.entryHead': { min: 0, max: 10, step: 0.5, unit: 'pt', label: 'Entry heading gap' },
  'spacing.bullet': { min: 0, max: 8, step: 0.25, unit: 'pt', label: 'Space between bullets' },
  'spacing.paragraph': { min: 0, max: 14, step: 0.5, unit: 'pt', label: 'Paragraph gap' },
  'bullets.indent': { min: 8, max: 26, step: 1, unit: 'pt', label: 'Bullet indent' },
};

export type FindingSeverity = 'error' | 'warning' | 'info';

export interface Finding {
  severity: FindingSeverity;
  code: string;
  message: string;
  /** Dot path into the design, or a rule id for CSS. */
  path?: string;
}

function getPath(obj: any, path: string): any {
  return path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
}

function setPath(obj: any, path: string, value: unknown) {
  const keys = path.split('.');
  let o = obj;
  for (let i = 0; i < keys.length - 1; i++) o = o[keys[i]!];
  o[keys[keys.length - 1]!] = value;
}

export interface ClampChange {
  path: string;
  from: number;
  to: number;
}

/** Returns a copy with every bounded numeric token clamped into its ATS-safe range. */
export function clampDesign(design: Design): { design: Design; changes: ClampChange[] } {
  const out: Design = structuredClone(design);
  const changes: ClampChange[] = [];
  for (const [path, b] of Object.entries(ATS_BOUNDS)) {
    const v = getPath(out, path);
    if (typeof v !== 'number') continue;
    const clamped = Math.min(b.max, Math.max(b.min, v));
    if (clamped !== v) {
      setPath(out, path, clamped);
      changes.push({ path, from: v, to: clamped });
    }
  }
  return { design: out, changes };
}

// ---------------------------------------------------------------------------------------------
// color contrast (WCAG)
// ---------------------------------------------------------------------------------------------

function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

// ---------------------------------------------------------------------------------------------
// CSS lint: extraCss must not break single-column, real-text, in-order reading
// ---------------------------------------------------------------------------------------------

const CSS_RULES: Array<{ code: string; re: RegExp; severity: FindingSeverity; message: string }> = [
  { code: 'css-columns', re: /(?:^|[;{\s])(?:column-count|columns|column-width)\s*:/i, severity: 'error', message: 'Multi-column CSS breaks reading order in ATS parsers.' },
  { code: 'css-float', re: /(?:^|[;{\s])float\s*:\s*(?!none)/i, severity: 'error', message: 'Floats can reorder content when text is extracted.' },
  { code: 'css-position', re: /(?:^|[;{\s])position\s*:\s*(?:absolute|fixed)/i, severity: 'error', message: 'Absolute/fixed positioning can reorder or hide text.' },
  { code: 'css-grid', re: /(?:^|[;{\s])display\s*:\s*(?:inline-)?(?:grid|table|table-cell|table-row)/i, severity: 'error', message: 'Grid and table layout create columns that parsers read out of order.' },
  { code: 'css-hidden', re: /(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?![\d.])|font-size\s*:\s*0(?![\d.]))/i, severity: 'error', message: 'Hidden text is flagged by ATS and can get a resume rejected.' },
  { code: 'css-transparent-text', re: /text-fill-color\s*:\s*transparent|color\s*:\s*transparent/i, severity: 'error', message: 'Transparent text is treated as hidden text.' },
  { code: 'css-rotate', re: /(?:writing-mode|text-orientation)\s*:|transform\s*:\s*[^;}]*rotate/i, severity: 'error', message: 'Rotated or vertical text is not extracted in reading order.' },
  { code: 'css-image', re: /url\s*\(|@import|image-set\s*\(|(?:linear|radial|conic)-gradient\s*\(/i, severity: 'error', message: 'Images, imports and gradients are not allowed (ATS ignores them and they add risk).' },
  { code: 'css-content', re: /content\s*:\s*["'][^"']+["']/i, severity: 'warning', message: 'Text generated with `content:` is not part of the document text and may be dropped by parsers.' },
  { code: 'css-letter-spacing', re: /letter-spacing\s*:\s*(?:0?\.(?:[1-9]|0[5-9])\d*|[1-9]\d*(?:\.\d+)?)(?:em|rem)/i, severity: 'warning', message: 'Wide letter-spacing makes parsers read letters as separate words ("E X P E R I E N C E").' },
];

/** ATS advisories plus the security rules in `css-safety.ts`. Only the ATS ones can be overridden with `force`. */
export function lintExtraCss(css: string): Finding[] {
  const findings: Finding[] = [];
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const r of CSS_RULES) {
    if (r.re.test(stripped)) findings.push({ severity: r.severity, code: r.code, message: r.message, path: 'extraCss' });
  }
  findings.push(...cssSecurityFindings(css));
  return findings;
}

/** True for findings that no `force` flag may bypass. */
export const isSecurityFinding = (f: Finding): boolean => f.code.startsWith('css-unsafe');

// ---------------------------------------------------------------------------------------------
// design lint
// ---------------------------------------------------------------------------------------------

export function lintDesign(design: Design): Finding[] {
  const findings: Finding[] = [];

  for (const [path, b] of Object.entries(ATS_BOUNDS)) {
    const v = getPath(design, path);
    if (typeof v !== 'number') continue;
    if (v < b.min || v > b.max) {
      findings.push({
        severity: 'warning',
        code: 'out-of-bounds',
        path,
        message: `${b.label} is ${v}${b.unit}; ATS-safe range is ${b.min}–${b.max}${b.unit}.`,
      });
    }
  }

  if (design.sizes.body < 9.5) {
    findings.push({ severity: 'error', code: 'body-too-small', path: 'sizes.body', message: 'Body text under 9.5pt is hard to read and often fails ATS legibility checks.' });
  }

  const bg = design.page.background;
  const checks: Array<[string, string]> = [
    ['text', design.colors.text],
    ['muted', design.colors.muted],
    ['heading', design.colors.heading],
    ['name', design.colors.name],
    ['link', design.colors.link],
    // Only text when emphasis uses it; an unused color cannot make a resume unreadable.
    ...(design.emphasis.color === 'highlight' ? ([['highlight', design.colors.highlight]] as Array<[string, string]>) : []),
  ];
  for (const [name, color] of checks) {
    const ratio = contrastRatio(color, bg);
    if (ratio < 4.5) {
      findings.push({
        severity: ratio < 3 ? 'error' : 'warning',
        code: 'low-contrast',
        path: `colors.${name}`,
        message: `colors.${name} has contrast ${ratio.toFixed(1)}:1 against the background (aim for at least 4.5:1).`,
      });
    }
  }

  if (design.header.layout === 'split') {
    findings.push({ severity: 'info', code: 'header-split', path: 'header.layout', message: 'Split header puts contact details in a right-hand block. It parses fine in the built-in test, but stacked is the safest.' });
  }

  findings.push(...lintExtraCss(design.extraCss));
  return findings;
}

export function isAtsSafe(findings: Finding[]): boolean {
  return !findings.some((f) => f.severity === 'error');
}

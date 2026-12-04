import type { Finding } from './bounds';
import type { Design } from './schema';

/**
 * Security rules for design CSS (`extraCss`). These are different from the ATS rules in `bounds.ts`:
 * an ATS finding can be overridden with `force`, a security finding never can. The server drops unsafe
 * CSS at render time (`resolveDesign`), and the render shell neutralises `<` as a second layer.
 *
 * The real network boundary is request interception in headless Chrome (`render.ts`); these rules keep
 * unsafe CSS from being saved or shown as if it worked.
 */

/** Resolve CSS escapes so `\75rl(` and `u\rl(` cannot hide a `url(`. */
export function decodeCssEscapes(css: string): string {
  return css
    .replace(/\\([0-9a-fA-F]{1,6})[ \t\r\n\f]?/g, (_m, hex: string) => {
      const cp = parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '�';
    })
    .replace(/\\([\s\S])/g, '$1');
}

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');

/** Functions and at-rules that make the engine fetch something. */
const FETCHERS = /(?<![\w-])(?:-webkit-)?(?:url|src|image-set|image|cross-fade|element|paint)\s*\(|@import/i;

export function cssSecurityFindings(css: string): Finding[] {
  const findings: Finding[] = [];
  if (css.includes('<')) {
    findings.push({
      severity: 'error',
      code: 'css-unsafe-html',
      path: 'extraCss',
      message: 'Design CSS must not contain "<": it could break out of the style element.',
    });
  }
  const decoded = decodeCssEscapes(stripComments(css));
  if (decoded.includes('<') && !findings.some((f) => f.code === 'css-unsafe-html')) {
    findings.push({ severity: 'error', code: 'css-unsafe-html', path: 'extraCss', message: 'Design CSS must not contain "<" (including as a CSS escape).' });
  }
  if (FETCHERS.test(decoded)) {
    findings.push({
      severity: 'error',
      code: 'css-unsafe-fetch',
      path: 'extraCss',
      message: 'Design CSS must not load anything (url(), @import, image functions): the renderer is offline by design.',
    });
  }
  return findings;
}

export const isCssSafe = (css: string): boolean => cssSecurityFindings(css).length === 0;

/** Make CSS safe to place inside an HTML `<style>` element, whatever it contains. */
export const escapeCssForStyleElement = (css: string): string => css.replace(/</g, '\\3c ');

/**
 * The last gate before a design reaches Chrome: unsafe `extraCss` is dropped, never rendered.
 * Returns the same object when nothing needs to change.
 */
export function sanitizeDesignCss(design: Design): { design: Design; dropped: boolean } {
  if (isCssSafe(design.extraCss)) return { design, dropped: false };
  return { design: { ...design, extraCss: '' }, dropped: true };
}

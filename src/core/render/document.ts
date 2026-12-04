import { PAGE_SIZES_IN } from '../design/page';
import type { Design } from '../design/schema';
import { escapeCssForStyleElement } from '../design/css-safety';

const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function pageCssSize(design: Design): string {
  return design.page.size === 'a4' ? '210mm 297mm' : `${PAGE_SIZES_IN.letter.width}in ${PAGE_SIZES_IN.letter.height}in`;
}

/**
 * The shell loaded by headless Chrome (PDF) and written out as standalone HTML.
 * `pagesHtml` is empty for the PDF path: the in-page script lays out and fills `[data-rs-pages]`.
 */
export function shellHtml(opts: { title: string; design: Design; fontCss: string; designCss: string; pagesHtml?: string; screen?: boolean; lang?: string }): string {
  const { design } = opts;
  const screen = opts.screen
    ? `@media screen { html { background: #e9e6e1; } body { padding: 24px 0; } [data-rs-pages] .rs-page { margin: 0 auto 24px; box-shadow: 0 1px 3px rgba(0,0,0,.18), 0 8px 24px rgba(0,0,0,.08); } }`
    : '';
  return `<!doctype html>
<html lang="${escHtml(opts.lang ?? 'en')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escHtml(opts.title)}</title>
<style data-rs-fonts>${escapeCssForStyleElement(opts.fontCss)}</style>
<style>
@page { size: ${pageCssSize(design)}; margin: 0; }
html, body { margin: 0; padding: 0; }
body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
${screen}
</style>
</head>
<body>
<div data-rs-host>
<style data-rs>${escapeCssForStyleElement(opts.designCss)}</style>
<div data-rs-pages>${opts.pagesHtml ?? ''}</div>
</div>
</body>
</html>`;
}

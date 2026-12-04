import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clampDesign } from '../src/core/design/bounds';
import { parseResume } from '../src/core/format/parse';
import { SAMPLE_CV_MD, SAMPLE_RESUME_MD } from '../src/core/samples';
import { closeBrowser, getBrowser } from '../src/node/chrome';
import { getDesign } from '../src/node/designs';
import { renderWithChrome } from '../src/node/render';
import { startServer, type RunningServer } from '../src/server';

let tmp: string;
let srv: RunningServer;
const PORT = 19_000 + Math.floor(Math.random() * 900);

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-parity-'));
  process.env.RESUME_HOME = tmp;
  srv = await startServer({ port: PORT });
});
afterAll(async () => {
  await srv.close();
  await closeBrowser();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const LONG = SAMPLE_RESUME_MD.replace(
  '- Mentored five engineers; two were promoted to senior within two years.',
  '- Mentored five engineers; two were promoted to senior within two years.\n' +
    Array.from({ length: 14 }, (_, i) => `- Delivered initiative ${i + 1}, a deliberately long achievement line that wraps onto a second line in the preview.`).join('\n'),
);

/** Mount in the same frame the app uses; optionally inside a CSS-scaled parent like the zoomed preview. */
async function mountInFrame(markdown: string, designId: string, opts: { scaled?: boolean } = {}) {
  const doc = parseResume(markdown);
  const design = clampDesign(getDesign(designId)!.design).design;
  const fontCss = await (await fetch(`${srv.url}/fonts.css?f=${await facesQuery(design)}`)).text();
  const page = await (await getBrowser()).newPage();
  try {
    await page.setViewport({ width: 1200, height: 900 });
    await page.goto(`${srv.url}/preview-frame`);
    // host the real frame exactly like the app does: an iframe inside a transformed wrapper
    await page.evaluate((scaled) => {
      document.body.innerHTML = `<div id="wrap" style="${scaled ? 'transform:scale(0.63);transform-origin:0 0;' : ''}width:900px"><iframe id="f" src="/preview-frame" style="width:900px;height:2400px;border:0"></iframe></div>`;
    }, !!opts.scaled);
    await page.waitForFunction(() => (document.getElementById('f') as HTMLIFrameElement | null)?.contentWindow && 'RS' in (document.getElementById('f') as HTMLIFrameElement).contentWindow!, { timeout: 8000 });
    const out = (await page.evaluate(
      async (payload) => {
        const w = (document.getElementById('f') as HTMLIFrameElement).contentWindow as any;
        const r = await w.RS.mount(payload);
        const fm = w.document;
        return {
          pages: r.pages as number[][],
          // are the glyph subsets for the sample text actually loaded?
          latinExtLoaded: fm.fonts.check('16px "Source Sans 3"', 'Łukasz Dvořák') && fm.fonts.check('bold 16px "Source Sans 3"', 'Łukasz Dvořák'),
        };
      },
      { doc, design, overrides: {}, fontCss },
    )) as { pages: number[][]; latinExtLoaded: boolean };
    return { ...out, doc, design };
  } finally {
    await page.close();
  }
}

async function facesQuery(design: ReturnType<typeof clampDesign>['design']) {
  const { requiredFontFaces } = await import('../src/core/render/css');
  return requiredFontFaces(design).map((f) => `${f.key}.${f.weight}.${f.italic ? 1 : 0}`).join(',');
}

describe('live preview frame == PDF renderer', () => {
  const cases: Array<[string, string, string]> = [
    ['classic', 'one page', SAMPLE_RESUME_MD],
    ['classic', 'two pages', LONG],
    ['compact', 'two pages', LONG],
    ['modern', 'cv (multi-page, running header)', SAMPLE_CV_MD],
    ['academic-cv', 'cv (multi-page, running header)', SAMPLE_CV_MD],
  ];
  for (const [designId, label, md] of cases) {
    for (const scaled of [false, true]) {
      it(`${designId} / ${label}${scaled ? ' / inside a scaled parent' : ''}`, async () => {
        const frame = await mountInFrame(md, designId, { scaled });
        const pdf = await renderWithChrome({ doc: frame.doc, design: frame.design }, { pdf: true });
        expect(frame.pages).toEqual(pdf.pages);
      });
    }
  }

  it('loads latin-ext glyph subsets before measuring (names like "Łukasz Dvořák")', async () => {
    const md = SAMPLE_RESUME_MD.replace('name: Alex Morgan', 'name: Łukasz Dvořák');
    const frame = await mountInFrame(md, 'classic');
    expect(frame.latinExtLoaded).toBe(true);
  });
});

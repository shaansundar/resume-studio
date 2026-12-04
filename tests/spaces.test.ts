import { afterAll, describe, expect, it } from 'vitest';
import { parseResume } from '../src/core/format/parse';
import { mergeDesign, DEFAULT_DESIGN } from '../src/core/design/schema';
import { FONT_KEYS } from '../src/core/design/fonts';
import { SAMPLE_RESUME_MD } from '../src/core/samples';
import { renderWithChrome } from '../src/node/render';
import { closeBrowser } from '../src/node/chrome';
import { atsCheckPdf, popplerRawText } from '../src/node/ats';

afterAll(closeBrowser);
const doc = parseResume(SAMPLE_RESUME_MD);
const hasPoppler = popplerRawText(Buffer.from('%PDF-1.4')) !== null || (await import('node:child_process')).spawnSync('pdftotext', ['-v']).error === undefined;

// Chrome emits no space characters for web fonts unless word-spacing is non-zero, and the needed
// amount differs per font. This guards every bundled font at the extremes of the body-size range.
describe.skipIf(!hasPoppler)('word spaces survive strict PDF extraction (poppler -raw)', () => {
  for (const key of FONT_KEYS) {
    for (const size of [9.5, 12.5]) {
      it(`${key} @ ${size}pt`, async () => {
        const design = mergeDesign(DEFAULT_DESIGN, { fonts: { body: key, heading: key, name: key }, sizes: { body: size, entry: size } });
        const out = await renderWithChrome({ doc, design }, { pdf: true });
        const report = await atsCheckPdf(out.pdf!, doc, design);
        expect(report.findings.map((f) => f.message)).toEqual([]);
      });
    }
  }
});

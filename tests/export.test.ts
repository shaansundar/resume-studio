import { afterAll, describe, expect, it } from 'vitest';
import { parseResume } from '../src/core/format/parse';
import { parseDesign } from '../src/core/design/schema';
import { SAMPLE_CV_MD, SAMPLE_RESUME_MD } from '../src/core/samples';
import { renderWithChrome } from '../src/node/render';
import { closeBrowser } from '../src/node/chrome';
import { extractPdfText } from '../src/node/extract';
import { atsCheckDocx, atsCheckPdf } from '../src/node/ats';
import { buildDocx } from '../src/node/docx';
import { listDesigns } from '../src/node/designs';

afterAll(closeBrowser);

const samples = { resume: parseResume(SAMPLE_RESUME_MD), cv: parseResume(SAMPLE_CV_MD) };
const builtins = listDesigns().filter((d) => d.builtin);

describe('built-in designs', () => {
  it('ships the seven designs', () => {
    expect(builtins.map((d) => d.id).sort()).toEqual(['academic-cv', 'classic', 'compact', 'consulting', 'executive', 'minimal-serif', 'modern']);
  });

  for (const { id, design } of builtins) {
    for (const [sampleName, doc] of Object.entries(samples)) {
      it(`${id} / ${sampleName}: PDF is selectable text that survives the ATS round-trip`, async () => {
        const out = await renderWithChrome({ doc, design }, { pdf: true });
        const text = await extractPdfText(out.pdf!);
        expect(text.pages.length).toBe(out.pageCount); // preview layout == printed pages
        const report = await atsCheckPdf(out.pdf!, doc, design);
        expect(report.findings, report.findings.map((f) => f.message).join('\n')).toEqual([]);
        expect(report.pass).toBe(true);
      });

      for (const mode of ['native', 'visual'] as const) {
        it(`${id} / ${sampleName}: DOCX (${mode}) text round-trips in order`, async () => {
          const docx = await buildDocx(doc, design, { mode });
          expect(docx.subarray(0, 2).toString()).toBe('PK'); // a zip
          const report = await atsCheckDocx(docx, doc, design);
          expect(report.findings, report.findings.map((f) => f.message).join('\n')).toEqual([]);
          expect(report.pass).toBe(true);
        });
      }
    }
  }
});

describe('layout accuracy', () => {
  it('keeps text inside the configured margins (PDF measured, not assumed)', async () => {
    const design = parseDesign({ page: { margins: { top: 0.9, right: 1.1, bottom: 0.9, left: 1.1 } } });
    const out = await renderWithChrome({ doc: samples.resume, design }, { pdf: true });
    const t = await extractPdfText(out.pdf!);
    const xs = t.pages[0]!.items.map((i) => i.x);
    const xe = t.pages[0]!.items.map((i) => i.x + i.width);
    const ys = t.pages[0]!.items.map((i) => i.y);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(1.1 * 72 - 1.5);
    expect(Math.max(...xe)).toBeLessThanOrEqual(612 - 1.1 * 72 + 1.5);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(0.9 * 72 - 1.5);
    expect(Math.max(...ys)).toBeLessThanOrEqual(792 - 0.9 * 72 + 1.5);
  });

  it('paginates long content: sections are never orphaned and the running header appears on page 2+', async () => {
    const design = listDesigns().find((d) => d.id === 'academic-cv')!.design;
    const pubs = Array.from({ length: 70 }, (_, i) => `- Author, A. (${2000 + (i % 24)}). Paper number ${i + 1} on graph learning and relational structure. *Journal ${i + 1}*.`).join('\n');
    const doc = parseResume(SAMPLE_CV_MD.replace('## Grants', `## More Publications\n\n${pubs}\n\n## Grants`));
    const out = await renderWithChrome({ doc, design }, { pdf: true });
    expect(out.pageCount).toBeGreaterThanOrEqual(3);
    const t = await extractPdfText(out.pdf!);
    expect(t.pages.length).toBe(out.pageCount);
    const headings = new Set(doc.sections.map((s) => s.heading.toUpperCase()));
    t.pages.forEach((p, i) => {
      expect(headings.has(p.lines.at(-1)!.toUpperCase()), `page ${i + 1} ends with a heading`).toBe(false);
      if (i > 0) expect(p.lines[0]).toContain('Priya Raman');
      if (i > 0) expect(p.lines.join(' ')).toMatch(new RegExp(`Page ${i + 1} of ${out.pageCount}`));
    });
    const report = await atsCheckPdf(out.pdf!, doc, design);
    expect(report.findings, report.findings.map((f) => f.message).join('\n')).toEqual([]);
  });
});

describe('ATS guard', () => {
  it('flags wide letter-spacing, the failure found in Spike B', async () => {
    const design = parseDesign({ letterSpacing: { section: 0.2 } });
    const out = await renderWithChrome({ doc: samples.resume, design }, { pdf: true });
    const report = await atsCheckPdf(out.pdf!, samples.resume, design);
    expect(report.pass).toBe(false);
    expect(report.findings.map((f) => f.code)).toContain('split-words');
  });
});

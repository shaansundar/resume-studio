import { spawnSync } from 'node:child_process';
import { helperEnv } from './env';
import mammoth from 'mammoth';
import type { ResumeDoc } from '../core/model';
import type { Design } from '../core/design/schema';
import { compareTokens, tokenize, type TokenDiff } from '../core/ats/compare';
import { expectedLines, runningHeaderText } from '../core/ats/expected';
import type { Finding } from '../core/design/bounds';
import { extractPdfText } from './extract';

/**
 * The ATS round-trip: re-read the exported file the way a parser would and diff it against the text
 * the document model says should be there.
 */

export interface AtsReport extends TokenDiff {
  format: 'pdf' | 'docx';
  pass: boolean;
  pages?: number;
  /** What a parser extracted, in the order it saw it. */
  extractedText: string;
  findings: Finding[];
}

function findingsFrom(diff: TokenDiff, expectedCount: number): Finding[] {
  const out: Finding[] = [];
  const sample = (xs: string[]) => xs.slice(0, 8).join(' ');
  if (diff.missing.length) {
    out.push({
      severity: 'error',
      code: diff.reordered ? 'reading-order' : 'text-missing',
      message: diff.reordered
        ? `Text is present but out of order (${diff.missing.length} words moved). Parsers may read sections in the wrong sequence. Example: ${sample(diff.missing)}`
        : `${diff.missing.length} of ${expectedCount} words were not extracted. Example: ${sample(diff.missing)}`,
    });
  }
  const singles = diff.extra.filter((t) => t.length === 1 && /[a-z0-9]/i.test(t));
  if (singles.length >= 3) {
    out.push({ severity: 'error', code: 'split-words', message: 'Words are being split into single letters (letter-spacing too wide). Reduce letter-spacing on headings.' });
  } else if (diff.extra.length) {
    out.push({ severity: 'warning', code: 'extra-text', message: `${diff.extra.length} unexpected tokens appeared in the extraction. Example: ${sample(diff.extra)}` });
  }
  return out;
}

function finish(format: 'pdf' | 'docx', diff: TokenDiff, expectedCount: number, extractedText: string, pages?: number): AtsReport {
  const findings = findingsFrom(diff, expectedCount);
  return { format, pass: diff.missing.length === 0 && diff.extra.length === 0, pages, extractedText, findings, ...diff };
}

let popplerAvailable: boolean | undefined;
/** poppler's `pdftotext -raw` is a strict, content-stream-order extractor. Used as a second opinion when installed. */
export function popplerRawText(pdf: Buffer): string | null {
  popplerAvailable ??= spawnSync('pdftotext', ['-v'], { timeout: 10_000, env: helperEnv() }).error === undefined;
  if (!popplerAvailable) return null;
  const r = spawnSync('pdftotext', ['-raw', '-', '-'], { input: pdf, maxBuffer: 64 * 1024 * 1024, timeout: 30_000, env: helperEnv() });
  return r.status === 0 ? r.stdout.toString('utf8') : null;
}

export async function atsCheckPdf(pdf: Buffer, doc: ResumeDoc, design: Design): Promise<AtsReport> {
  const text = await extractPdfText(pdf);
  const headerText = design.runningHeader.enabled ? runningHeaderText(doc, design) : '';
  const parts: string[] = [];
  text.pages.forEach((p, i) => {
    let t = p.lines.join('\n');
    if (i > 0 && headerText) {
      t = t.replace(headerText, ' ').replace(/Page\s+\d+\s+of\s+\d+/i, ' ');
    }
    parts.push(t);
  });
  const expected = tokenize(expectedLines(doc, design).join('\n'));
  const actual = tokenize(parts.join('\n'));
  const report = finish('pdf', compareTokens(expected, actual), expected.length, text.text, text.pages.length);

  // Second opinion: a strict extractor that does not guess word breaks from geometry.
  const raw = popplerRawText(pdf);
  if (raw !== null) {
    let t = raw;
    if (headerText) t = t.split(headerText).join(' ').replace(/Page\s*\d+\s*of\s*\d+/gi, ' ');
    const diff = compareTokens(expected, tokenize(t));
    if (diff.missing.length) {
      report.findings.push({
        severity: 'error',
        code: 'words-fused',
        message: `A strict parser (poppler raw) reads ${diff.missing.length} words differently, usually words fused together because the PDF has no space characters. Example: ${diff.missing.slice(0, 6).join(' ')}`,
      });
      report.pass = false;
    }
  }
  return report;
}

export async function atsCheckDocx(docx: Buffer, doc: ResumeDoc, design: Design): Promise<AtsReport> {
  const { value } = await mammoth.extractRawText({ buffer: docx });
  const headerText = design.runningHeader.enabled ? runningHeaderText(doc, design) : '';
  const cleaned = headerText ? value.replace(headerText, ' ') : value; // headers are not in the body, but be safe
  const expected = tokenize(expectedLines(doc, design).join('\n'));
  const actual = tokenize(cleaned);
  return finish('docx', compareTokens(expected, actual), expected.length, value);
}

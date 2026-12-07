import { parseResume } from '../core/format/parse';
import { withoutHiddenSections } from '../core/patch';
import { slugify } from '../core/format/text';
import { toPlainText } from '../core/export/text';
import { toJsonResume } from '../core/export/jsonresume';
import { lintResume } from '../core/ats/lint';
import type { Finding } from '../core/design/bounds';
import { designCss, requiredFontFaces } from '../core/render/css';
import { shellHtml } from '../core/render/document';
import { atsCheckDocx, atsCheckPdf, type AtsReport } from './ats';
import { buildDocx } from './docx';
import { fontFaceCss } from './fonts';
import { renderWithChrome } from './render';
import { NotFoundError, getResume, resolveDesign, type ResumeBundle } from './store';
import { getDesign, requireDesign } from './designs';
import { clampDesign, lintDesign } from '../core/design/bounds';
import { SAMPLE_RESUME_MD } from '../core/samples';

export const EXPORT_FORMATS = ['pdf', 'docx', 'docx-visual', 'txt', 'md', 'json', 'html'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export interface ExportResult {
  filename: string;
  mime: string;
  data: Buffer;
  pageCount?: number;
  ats?: AtsReport;
  findings: Finding[];
}

export class ExportBlockedError extends Error {
  constructor(public findings: Finding[]) {
    super(`Export blocked: ${findings.filter((f) => f.severity === 'error').map((f) => f.message).join(' ')}`);
    this.name = 'ExportBlockedError';
  }
}

const MIME: Record<ExportFormat, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'docx-visual': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  json: 'application/json',
  html: 'text/html; charset=utf-8',
};
const EXT: Record<ExportFormat, string> = { pdf: 'pdf', docx: 'docx', 'docx-visual': 'docx', txt: 'txt', md: 'md', json: 'json', html: 'html' };

export interface ExportOptions {
  /** Export even when the linter reports errors (e.g. unresolved placeholders). */
  force?: boolean;
  /** Skip the ATS round-trip (faster; used by tools that run it separately). */
  skipAts?: boolean;
}

function baseName(b: ResumeBundle, name: string, suffix: string): string {
  return `${slugify(b.meta.title || name || b.slug)}-${suffix}`;
}

export async function exportResume(slug: string, format: ExportFormat, opts: ExportOptions = {}): Promise<ExportResult> {
  const bundle = getResume(slug);
  const doc = parseResume(bundle.markdown);
  const { design } = resolveDesign(bundle);
  const overrides = bundle.meta.elementOverrides;
  const isCv = design.runningHeader.enabled;

  const preFindings = lintResume(doc, design, { isCv });
  const blocking = preFindings.filter((f) => f.severity === 'error');
  if (blocking.length && !opts.force) throw new ExportBlockedError(preFindings);

  const filename = `${baseName(bundle, doc.header.name, 'resume')}.${EXT[format]}`;
  const base = { filename, mime: MIME[format], findings: preFindings };

  switch (format) {
    case 'md':
      return { ...base, data: Buffer.from(withoutHiddenSections(bundle.markdown)) }; // the file, minus what the author hid
    case 'txt':
      return { ...base, data: Buffer.from(toPlainText(doc)) };
    case 'json':
      return { ...base, data: Buffer.from(JSON.stringify(toJsonResume(doc), null, 2)) };
    case 'docx':
    case 'docx-visual': {
      const data = await buildDocx(doc, design, { mode: format === 'docx' ? 'native' : 'visual', overrides, title: doc.header.name });
      const ats = opts.skipAts ? undefined : await atsCheckDocx(data, doc, design);
      return { ...base, data, ats, findings: [...preFindings, ...(ats?.findings ?? [])] };
    }
    case 'html': {
      const out = await renderWithChrome({ doc, design, overrides, title: doc.header.name }, { html: true });
      const html = shellHtml({ title: doc.header.name || 'Resume', design, fontCss: fontFaceCss(requiredFontFaces(design), { mode: 'inline' }), designCss: designCss(design), pagesHtml: out.html, screen: true });
      return { ...base, data: Buffer.from(html), pageCount: out.pageCount };
    }
    case 'pdf': {
      const out = await renderWithChrome({ doc, design, overrides, title: doc.header.name }, { pdf: true });
      const ats = opts.skipAts ? undefined : await atsCheckPdf(out.pdf!, doc, design);
      const findings = [...lintResume(doc, design, { isCv, pageCount: out.pageCount }), ...(ats?.findings ?? [])];
      return { ...base, data: out.pdf!, pageCount: out.pageCount, ats, findings };
    }
  }
}

function targetFor(slug: string | undefined, designId?: string) {
  const bundle = slug ? getResume(slug) : null;
  const doc = parseResume(bundle ? bundle.markdown : SAMPLE_RESUME_MD);
  const resolved = bundle ? resolveDesign(bundle) : null;
  let design = resolved?.design;
  if (designId) {
    const rec = getDesign(designId);
    if (!rec) throw new NotFoundError(`No design "${designId}".`);
    design = clampDesign(rec.design).design;
  }
  if (!design) design = clampDesign(requireDesign('classic')).design;
  return { doc, design, overrides: bundle?.meta.elementOverrides ?? {} };
}

/** ATS report without producing a download. */
export async function atsReport(slug: string, format: 'pdf' | 'docx' = 'pdf'): Promise<{ report: AtsReport; pageCount?: number; findings: Finding[] }> {
  const r = await exportResume(slug, format, { force: true });
  return { report: r.ats!, pageCount: r.pageCount, findings: r.findings };
}

/**
 * Round-trip a design on a resume (or the sample) without touching the resume's saved design.
 * This is the loop a designer (human or Claude) runs: tweak design.json, check, repeat.
 */
export async function atsCheckDesign(designId: string, slug?: string): Promise<{ report: AtsReport; pageCount: number; findings: Finding[] }> {
  const { doc, design, overrides } = targetFor(slug, designId);
  const out = await renderWithChrome({ doc, design, overrides, title: doc.header.name }, { pdf: true });
  const report = await atsCheckPdf(out.pdf!, doc, design);
  return { report, pageCount: out.pageCount, findings: [...lintDesign(design), ...report.findings] };
}

/** PNG pages so a tool (or Claude) can look at the result. `designId` previews a design without saving it. */
export async function previewPages(slug: string | undefined, scale = 1.5, opts: { designId?: string } = {}): Promise<{ png: Buffer[]; pageCount: number }> {
  const { doc, design, overrides } = targetFor(slug, opts.designId);
  const out = await renderWithChrome({ doc, design, overrides }, { png: { scale } });
  return { png: out.png ?? [], pageCount: out.pageCount };
}

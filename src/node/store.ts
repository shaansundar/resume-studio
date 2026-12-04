import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { parseResume } from '../core/format/parse';
import { slugify } from '../core/format/text';
import { SAMPLE_RESUME_MD } from '../core/samples';
import { mergeDesignLenient, type Design } from '../core/design/schema';
import { clampDesign } from '../core/design/bounds';
import { cssSecurityFindings, sanitizeDesignCss } from '../core/design/css-safety';
import type { ElementOverrides } from '../core/render/atoms';
import { applyEdits, type ApplyResult, type EditOp } from '../core/edits';
import { getDesign } from './designs';
import { resumeHome } from './paths';

/**
 * Files are the source of truth: ~/Resumes/resumes/<slug>/{resume.md, meta.json, job.md, cover-letter.md, .history/}.
 * Everything here works without the app running (the CLI and MCP server call it directly).
 */

export const MetaSchema = z.object({
  title: z.string().optional(),
  designId: z.string().default('classic'),
  /** Partial design patch applied on top of the chosen design (the user's tweaks). */
  designOverrides: z.record(z.string(), z.unknown()).default({}),
  elementOverrides: z.record(z.string(), z.object({ before: z.number().optional(), after: z.number().optional(), fontScale: z.number().min(0.7).max(1.3).optional() })).default({}),
  parentSlug: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type ResumeMeta = z.infer<typeof MetaSchema>;

export interface ResumeBundle {
  slug: string;
  markdown: string;
  meta: ResumeMeta;
  job: string;
  coverLetter: string;
  hash: string;
}

export interface ResumeSummary {
  slug: string;
  name: string;
  headline?: string;
  title: string;
  designId: string;
  parentSlug?: string;
  updatedAt: string;
}

export type SnapshotReason = 'auto' | 'ai' | 'external' | 'named' | 'restore';
export interface VersionInfo {
  id: string;
  reason: SnapshotReason;
  name?: string;
  at: string;
  chars: number;
}

export class ConflictError extends Error {
  constructor(public current: ResumeBundle) {
    super('The resume changed on disk since you last read it.');
    this.name = 'ConflictError';
  }
}
export class NotFoundError extends Error {}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;
export const isValidSlug = (s: string) => SLUG_RE.test(s);

const resumesDir = () => path.join(resumeHome(), 'resumes');
const dirOf = (slug: string) => {
  if (!isValidSlug(slug)) throw new NotFoundError(`Invalid resume id "${slug}".`);
  const d = path.join(resumesDir(), slug);
  if (path.dirname(d) !== resumesDir()) throw new NotFoundError(`Invalid resume id "${slug}".`);
  return d;
};

function atomicWrite(file: string, data: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');

export function hashOf(parts: { markdown: string; meta: unknown; job: string; coverLetter: string }): string {
  return crypto.createHash('sha1').update(parts.markdown).update('\0').update(JSON.stringify(parts.meta)).update('\0').update(parts.job).update('\0').update(parts.coverLetter).digest('hex').slice(0, 16);
}

export function ensureHome() {
  fs.mkdirSync(resumesDir(), { recursive: true });
  fs.mkdirSync(path.join(resumeHome(), 'designs'), { recursive: true });
}

// ---------------------------------------------------------------------------------------------
// read
// ---------------------------------------------------------------------------------------------

export function getResume(slug: string): ResumeBundle {
  const dir = dirOf(slug);
  if (!fs.existsSync(path.join(dir, 'resume.md'))) throw new NotFoundError(`No resume "${slug}".`);
  const markdown = read(path.join(dir, 'resume.md'));
  let rawMeta: unknown = {};
  try {
    rawMeta = JSON.parse(read(path.join(dir, 'meta.json')) || '{}');
  } catch {
    rawMeta = {};
  }
  const meta = MetaSchema.parse(rawMeta);
  const job = read(path.join(dir, 'job.md'));
  const coverLetter = read(path.join(dir, 'cover-letter.md'));
  return { slug, markdown, meta, job, coverLetter, hash: hashOf({ markdown, meta, job, coverLetter }) };
}

export function listResumes(): ResumeSummary[] {
  if (!fs.existsSync(resumesDir())) return [];
  const out: ResumeSummary[] = [];
  for (const slug of fs.readdirSync(resumesDir())) {
    if (!isValidSlug(slug) || !fs.existsSync(path.join(resumesDir(), slug, 'resume.md'))) continue;
    try {
      const b = getResume(slug);
      const doc = parseResume(b.markdown);
      const stat = fs.statSync(path.join(resumesDir(), slug, 'resume.md'));
      out.push({
        slug,
        name: doc.header.name,
        headline: doc.header.headline,
        title: b.meta.title || doc.header.name || slug,
        designId: b.meta.designId,
        parentSlug: b.meta.parentSlug,
        updatedAt: b.meta.updatedAt ?? stat.mtime.toISOString(),
      });
    } catch {
      /* skip unreadable */
    }
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** The design to render with: chosen design + user tweaks, clamped to ATS-safe bounds. Bad overrides are dropped, not fatal. */
export function resolveDesign(bundle: Pick<ResumeBundle, 'meta'>): { design: Design; designName: string; dropped: string[] } {
  const rec = getDesign(bundle.meta.designId) ?? getDesign('classic');
  if (!rec) throw new Error('No designs available.');
  const { design, dropped } = mergeDesignLenient(rec.design, bundle.meta.designOverrides);
  // Unsafe CSS is dropped here, so the preview, the PDF and every export see the same design.
  const safe = sanitizeDesignCss(clampDesign(design).design);
  if (safe.dropped) dropped.push('extraCss');
  return { design: safe.design, designName: rec.design.name, dropped };
}

// ---------------------------------------------------------------------------------------------
// history
// ---------------------------------------------------------------------------------------------

const histDir = (slug: string) => path.join(dirOf(slug), '.history');

export function listVersions(slug: string): VersionInfo[] {
  const d = histDir(slug);
  if (!fs.existsSync(d)) return [];
  const out: VersionInfo[] = [];
  for (const f of fs.readdirSync(d)) {
    if (!f.endsWith('.json')) continue;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
      out.push({ id: f.replace(/\.json$/, ''), reason: j.reason, name: j.name, at: j.at, chars: (j.markdown as string).length });
    } catch {
      /* ignore */
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

export function getVersion(slug: string, id: string) {
  if (!/^[0-9TZ.-]+-[a-z]+$/.test(id)) throw new NotFoundError('Invalid version id.');
  const f = path.join(histDir(slug), `${id}.json`);
  if (!fs.existsSync(f)) throw new NotFoundError(`No version ${id}.`);
  return JSON.parse(fs.readFileSync(f, 'utf8')) as { reason: SnapshotReason; name?: string; at: string; markdown: string; meta: ResumeMeta };
}

export function snapshot(slug: string, reason: SnapshotReason, name?: string): VersionInfo | null {
  const b = getResume(slug);
  const at = new Date().toISOString();
  const last = listVersions(slug)[0];
  if (reason === 'auto' && last) {
    const lastFull = getVersion(slug, last.id);
    if (lastFull.markdown === b.markdown && JSON.stringify(lastFull.meta) === JSON.stringify(b.meta)) return null; // nothing new
    if (Date.now() - Date.parse(last.at) < 2 * 60_000 && last.reason === 'auto') return null; // throttle
  }
  const id = `${at.replace(/[:]/g, '').replace(/\.\d+Z$/, 'Z')}-${reason}`;
  atomicWrite(path.join(histDir(slug), `${id}.json`), JSON.stringify({ reason, name, at, markdown: b.markdown, meta: b.meta }));
  // prune old auto snapshots
  const autos = listVersions(slug).filter((v) => v.reason === 'auto');
  for (const v of autos.slice(200)) fs.rmSync(path.join(histDir(slug), `${v.id}.json`), { force: true });
  return { id, reason, name, at, chars: b.markdown.length };
}

// ---------------------------------------------------------------------------------------------
// write
// ---------------------------------------------------------------------------------------------

export interface SavePatch {
  markdown?: string;
  meta?: Partial<ResumeMeta>;
  job?: string;
  coverLetter?: string;
}

/** Reject design CSS that could break out of the style element or load anything (a ZodError, so the API answers 400). */
function assertSafeOverrides(meta: Partial<ResumeMeta> | undefined) {
  const css = meta?.designOverrides?.extraCss;
  if (typeof css !== 'string') return;
  const findings = cssSecurityFindings(css);
  if (findings.length) {
    throw new z.ZodRealError([{ code: 'custom', path: ['meta', 'designOverrides', 'extraCss'], message: findings.map((f) => f.message).join(' '), input: css }]);
  }
}

/** Save with optimistic concurrency: pass the `hash` you read; a stale hash throws ConflictError. */
export function saveResume(slug: string, patch: SavePatch, opts: { baseHash?: string; snapshot?: SnapshotReason } = {}): ResumeBundle {
  assertSafeOverrides(patch.meta);
  const current = getResume(slug);
  if (opts.baseHash && opts.baseHash !== current.hash) throw new ConflictError(current);
  if (opts.snapshot) snapshot(slug, opts.snapshot);
  else snapshot(slug, 'auto');
  const dir = dirOf(slug);
  const meta = MetaSchema.parse({ ...current.meta, ...(patch.meta ?? {}), updatedAt: new Date().toISOString() });
  if (patch.markdown !== undefined) atomicWrite(path.join(dir, 'resume.md'), patch.markdown);
  atomicWrite(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
  if (patch.job !== undefined) atomicWrite(path.join(dir, 'job.md'), patch.job);
  if (patch.coverLetter !== undefined) atomicWrite(path.join(dir, 'cover-letter.md'), patch.coverLetter);
  return getResume(slug);
}

function uniqueSlug(base: string): string {
  let slug = slugify(base).slice(0, 60) || 'resume';
  for (let i = 2; fs.existsSync(path.join(resumesDir(), slug)); i++) slug = `${slugify(base).slice(0, 56)}-${i}`;
  return slug;
}

export function createResume(opts: { title?: string; markdown?: string; designId?: string; job?: string } = {}): ResumeBundle {
  ensureHome();
  const markdown = opts.markdown ?? SAMPLE_RESUME_MD;
  const name = parseResume(markdown).header.name;
  const slug = uniqueSlug(opts.title || name || 'resume');
  const now = new Date().toISOString();
  const dir = dirOf(slug);
  atomicWrite(path.join(dir, 'resume.md'), markdown);
  atomicWrite(path.join(dir, 'meta.json'), JSON.stringify(MetaSchema.parse({ title: opts.title, designId: opts.designId ?? 'classic', createdAt: now, updatedAt: now }), null, 2));
  if (opts.job) atomicWrite(path.join(dir, 'job.md'), opts.job);
  return getResume(slug);
}

export function forkVariant(slug: string, opts: { title: string; job?: string }): ResumeBundle {
  const src = getResume(slug);
  const slugNew = uniqueSlug(opts.title);
  const now = new Date().toISOString();
  const dir = dirOf(slugNew);
  atomicWrite(path.join(dir, 'resume.md'), src.markdown);
  atomicWrite(path.join(dir, 'meta.json'), JSON.stringify(MetaSchema.parse({ ...src.meta, title: opts.title, parentSlug: src.meta.parentSlug ?? slug, createdAt: now, updatedAt: now }), null, 2));
  atomicWrite(path.join(dir, 'job.md'), opts.job ?? '');
  return getResume(slugNew);
}

export function deleteResume(slug: string) {
  const dir = dirOf(slug);
  if (!fs.existsSync(dir)) throw new NotFoundError(`No resume "${slug}".`);
  const trash = path.join(resumeHome(), '.trash');
  fs.mkdirSync(trash, { recursive: true });
  fs.renameSync(dir, path.join(trash, `${slug}-${Date.now()}`));
}

export function restoreVersion(slug: string, id: string): ResumeBundle {
  const v = getVersion(slug, id);
  snapshot(slug, 'restore');
  return saveResume(slug, { markdown: v.markdown, meta: v.meta }, { snapshot: 'auto' });
}

/** Apply anchored edit ops to a resume's markdown (used by MCP and the AI "accept" path). */
export function editResume(slug: string, ops: EditOp[], opts: { baseHash?: string; reason?: SnapshotReason } = {}): { result: ApplyResult; bundle: ResumeBundle } {
  const current = getResume(slug);
  if (opts.baseHash && opts.baseHash !== current.hash) throw new ConflictError(current);
  const result = applyEdits(current.markdown, ops);
  if (!result.ok) return { result, bundle: current };
  return { result, bundle: saveResume(slug, { markdown: result.text }, { snapshot: opts.reason ?? 'ai' }) };
}

/** First run: make sure there is at least one resume to look at. */
export function seedIfEmpty(): ResumeBundle | null {
  ensureHome();
  if (listResumes().length > 0) return null;
  return createResume({ title: 'Alex Morgan (sample)', markdown: SAMPLE_RESUME_MD });
}

export type { ElementOverrides };

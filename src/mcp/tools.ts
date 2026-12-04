import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ATS_BOUNDS } from '../core/design/bounds';
import { ATS_RULES, CSS_HOOKS } from '../core/design/docs';
import { DesignSchema } from '../core/design/schema';
import { FONTS } from '../core/design/fonts';
import { EditOpSchema } from '../core/edits';
import { lintResume } from '../core/ats/lint';
import { parseResume } from '../core/format/parse';
import { DesignError, getDesign, listDesigns, saveUserDesign } from '../node/designs';
import { EXPORT_FORMATS, ExportBlockedError, atsCheckDesign, atsReport, exportResume, previewPages } from '../node/export';
import { resumeHome } from '../node/paths';
import {
  ConflictError, NotFoundError, createResume, editResume, ensureHome, forkVariant, getResume, listResumes, listVersions,
  resolveDesign, restoreVersion, saveResume,
} from '../node/store';

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
const text = (v: unknown): { content: Content[] } => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] });
const fail = (message: string) => ({ isError: true as const, content: [{ type: 'text' as const, text: message }] });

/** Run a tool body; turn the app's typed errors into messages Claude can act on. */
async function guard<T>(fn: () => Promise<T> | T): Promise<T | ReturnType<typeof fail>> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ConflictError) return fail(`The resume changed since you read it (current hash ${e.current.hash}). Call get_resume again and redo your edit against the new text.`);
    if (e instanceof NotFoundError) return fail(e.message);
    if (e instanceof DesignError) return fail(`${e.code}: ${e.message}`);
    if (e instanceof ExportBlockedError) return fail(`Export blocked until these are fixed (or pass force: true):\n${e.findings.filter((f) => f.severity === 'error').map((f) => `- ${f.message}`).join('\n')}`);
    return fail((e as Error).message);
  }
}

const deepMerge = (a: any, b: any): any => {
  if (b === null) return undefined;
  if (typeof b !== 'object' || Array.isArray(b) || typeof a !== 'object' || a === null || Array.isArray(a)) return b;
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const m = deepMerge(a[k], v);
    if (m === undefined) delete out[k];
    else out[k] = m;
  }
  return out;
};

export function createMcpServer(): McpServer {
  const server = new McpServer({ name: 'resume-studio', version: '0.1.0' }, {
    instructions: `Resume Studio keeps resumes as markdown files in ${resumeHome()}. Read docs/format.md (or call get_resume) for the format. ` +
      'Edit resumes with update_resume (anchored find/replace, safe against concurrent edits). Make designs with save_design, look at them with preview, and verify with ats_check.',
  });

  // ---------------------------------------------------------------- resumes
  server.registerTool('list_resumes', { description: 'List resumes (master resumes and per-job variants).' }, () => guard(() => text(listResumes())));

  server.registerTool(
    'get_resume',
    {
      description: 'Read a resume: markdown, design id and overrides, attached job description, a content hash (pass it back as baseHash when editing), and content lint findings.',
      inputSchema: { slug: z.string() },
    },
    ({ slug }) =>
      guard(() => {
        const b = getResume(slug);
        const { design } = resolveDesign(b);
        const findings = lintResume(parseResume(b.markdown), design, { isCv: design.runningHeader.enabled });
        return text({ slug, hash: b.hash, meta: b.meta, markdown: b.markdown, job: b.job || undefined, findings });
      }),
  );

  server.registerTool(
    'update_resume',
    {
      description:
        'Edit a resume with anchored operations. Each op names an exact, unique snippet (`find`) of the current markdown and what to do with it (replace / insert_after / insert_before / delete). ' +
        'All ops apply atomically or none do. Pass baseHash from get_resume to refuse the edit if someone else changed the file. Never invent employers, dates or metrics: use visible placeholders like [X%] (export is blocked while any remain).',
      inputSchema: { slug: z.string(), ops: z.array(EditOpSchema).min(1), baseHash: z.string().optional() },
    },
    ({ slug, ops, baseHash }) =>
      guard(() => {
        const { result, bundle } = editResume(slug, ops, { baseHash, reason: 'ai' });
        if (!result.ok) return fail(result.errors.map((e) => e.message).join('\n'));
        return text({ ok: true, applied: result.applied, hash: bundle.hash });
      }),
  );

  server.registerTool(
    'write_resume',
    {
      description: 'Replace a resume\'s whole markdown. Requires baseHash from get_resume so it cannot silently overwrite concurrent edits. Prefer update_resume for small changes.',
      inputSchema: { slug: z.string(), markdown: z.string().max(500_000), baseHash: z.string() },
    },
    ({ slug, markdown, baseHash }) => guard(() => text({ ok: true, hash: saveResume(slug, { markdown }, { baseHash, snapshot: 'ai' }).hash })),
  );

  server.registerTool(
    'create_resume',
    {
      description: 'Create a new resume. Without markdown it starts from the sample.',
      inputSchema: { title: z.string().max(100), markdown: z.string().optional(), designId: z.string().optional(), job: z.string().optional() },
    },
    (a) => guard(() => { ensureHome(); const b = createResume(a); return text({ slug: b.slug, hash: b.hash }); }),
  );

  server.registerTool(
    'fork_variant',
    {
      description: 'Copy a resume into a per-job variant (optionally with the job description attached). Variants remember their master.',
      inputSchema: { slug: z.string(), title: z.string().max(100), job: z.string().optional() },
    },
    ({ slug, title, job }) => guard(() => { const b = forkVariant(slug, { title, job }); return text({ slug: b.slug, hash: b.hash, parent: b.meta.parentSlug }); }),
  );

  server.registerTool(
    'set_resume_design',
    {
      description:
        'Choose a resume\'s design and/or tweak it. `designOverrides` is a partial design deep-merged onto the saved overrides (null removes a key); ' +
        '`elementOverrides` maps a section id or entry id to {before, after, fontScale}. Invalid values are dropped and reported.',
      inputSchema: {
        slug: z.string(),
        designId: z.string().optional(),
        designOverrides: z.record(z.string(), z.unknown()).optional(),
        elementOverrides: z.record(z.string(), z.object({ before: z.number().optional(), after: z.number().optional(), fontScale: z.number().min(0.7).max(1.3).optional() })).optional(),
      },
    },
    ({ slug, designId, designOverrides, elementOverrides }) =>
      guard(() => {
        const cur = getResume(slug);
        if (designId && !getDesign(designId)) return fail(`No design "${designId}". Available: ${listDesigns().map((d) => d.id).join(', ')}`);
        const merged = designOverrides ? deepMerge(cur.meta.designOverrides, designOverrides) : cur.meta.designOverrides;
        const next = saveResume(slug, { meta: { designId: designId ?? cur.meta.designId, designOverrides: merged, elementOverrides: elementOverrides ? { ...cur.meta.elementOverrides, ...elementOverrides } : cur.meta.elementOverrides } });
        const { dropped } = resolveDesign(next);
        if (dropped.length) {
          const cleaned = deepMerge({}, merged);
          for (const p of dropped) { const keys = p.split('.'); let o = cleaned; for (const k of keys.slice(0, -1)) o = o?.[k]; if (o) delete o[keys.at(-1)!]; }
          saveResume(slug, { meta: { designOverrides: cleaned } });
        }
        return text({ ok: true, droppedInvalid: dropped });
      }),
  );

  server.registerTool('list_versions', { description: 'History of a resume (auto, ai, external and named snapshots).', inputSchema: { slug: z.string() } }, ({ slug }) => guard(() => text(listVersions(slug))));
  server.registerTool('restore_version', { description: 'Restore a snapshot (the current state is snapshotted first, so this is undoable).', inputSchema: { slug: z.string(), versionId: z.string() } }, ({ slug, versionId }) => guard(() => text({ ok: true, hash: restoreVersion(slug, versionId).hash })));

  // ---------------------------------------------------------------- designs
  server.registerTool('list_designs', { description: 'List designs (built-in and yours).' }, () => guard(() => text(listDesigns().map((d) => ({ id: d.id, name: d.design.name, builtin: d.builtin })))));

  server.registerTool(
    'get_design',
    { description: 'Read a design.json by id (copy and modify it to make a new one).', inputSchema: { id: z.string() } },
    ({ id }) => guard(() => { const d = getDesign(id); return d ? text(d.design) : fail(`No design "${id}".`); }),
  );

  server.registerTool(
    'get_design_schema',
    { description: 'Everything needed to write a design: the JSON Schema, ATS-safe ranges, font list, CSS class hooks for extraCss, and the ATS rules.' },
    () =>
      guard(() =>
        text({
          schema: z.toJSONSchema(DesignSchema, { io: 'input' }),
          atsRanges: Object.fromEntries(Object.entries(ATS_BOUNDS).map(([k, b]) => [k, `${b.min}-${b.max}${b.unit}`])),
          fonts: Object.fromEntries(Object.entries(FONTS).map(([k, f]) => [k, { family: f.label, category: f.category, weights: f.weights }])),
          cssHooks: CSS_HOOKS,
          atsRules: ATS_RULES,
          note: 'Every key has a default, so a design may specify only what differs from the defaults.',
        }),
      ),
  );

  server.registerTool(
    'save_design',
    {
      description:
        'Create or update your design at ~/Resumes/designs/<id>/design.json. Values are clamped into ATS-safe ranges (reported in `clamped`); a design with ATS errors is refused with the reason. ' +
        'Then run preview and ats_check on it. The open app hot-reloads it.',
      inputSchema: { id: z.string().describe('lowercase letters, numbers, dashes'), design: z.record(z.string(), z.unknown()) },
    },
    ({ id, design }) => guard(() => { const r = saveUserDesign(id, design); return text({ id: r.id, clamped: r.clamped, findings: r.findings }); }),
  );

  server.registerTool(
    'preview',
    {
      description: 'Render the resume (or the sample, if no slug) as page PNGs so you can look at the result. Pass designId to preview a design without applying it.',
      inputSchema: { slug: z.string().optional(), designId: z.string().optional(), scale: z.number().min(0.5).max(3).optional() },
    },
    ({ slug, designId, scale }) =>
      guard(async () => {
        const { png, pageCount } = await previewPages(slug, scale ?? 1.25, { designId });
        return { content: [{ type: 'text' as const, text: `${pageCount} page${pageCount > 1 ? 's' : ''}` }, ...png.slice(0, 4).map((b) => ({ type: 'image' as const, data: b.toString('base64'), mimeType: 'image/png' }))] };
      }),
  );

  server.registerTool(
    'ats_check',
    {
      description:
        'Render, extract the text back out (like an ATS parser would) and compare with what the resume says. With designId, tests that design on the resume (or the sample). Reports pass/fail, score, missing/extra words and findings.',
      inputSchema: { slug: z.string().optional(), designId: z.string().optional(), format: z.enum(['pdf', 'docx']).optional() },
    },
    ({ slug, designId, format }) =>
      guard(async () => {
        if (designId || !slug) {
          const r = await atsCheckDesign(designId ?? 'classic', slug);
          return text({ pass: r.report.pass, score: r.report.score, pages: r.pageCount, missing: r.report.missing.slice(0, 15), extra: r.report.extra.slice(0, 15), findings: r.findings.map((f) => `${f.severity}: ${f.message}`) });
        }
        const r = await atsReport(slug, format ?? 'pdf');
        return text({ pass: r.report.pass, score: r.report.score, pages: r.pageCount, missing: r.report.missing.slice(0, 15), extra: r.report.extra.slice(0, 15), findings: r.findings.map((f) => `${f.severity}: ${f.message}`) });
      }),
  );

  server.registerTool(
    'export',
    {
      description: `Export a resume to a file (${EXPORT_FORMATS.join(', ')}). Writes into outDir (default ${path.join(resumeHome(), 'exports')}) and returns the path with the ATS report. Blocked while the linter reports errors unless force is true.`,
      inputSchema: { slug: z.string(), format: z.enum(EXPORT_FORMATS), outDir: z.string().optional(), force: z.boolean().optional() },
    },
    ({ slug, format, outDir, force }) =>
      guard(async () => {
        const r = await exportResume(slug, format, { force });
        const dir = path.resolve(outDir ?? path.join(resumeHome(), 'exports'));
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, r.filename);
        fs.writeFileSync(file, r.data);
        return text({ file, pages: r.pageCount, ats: r.ats ? { pass: r.ats.pass, score: r.ats.score } : undefined, findings: r.findings.filter((f) => f.severity !== 'info').map((f) => `${f.severity}: ${f.message}`) });
      }),
  );

  return server;
}

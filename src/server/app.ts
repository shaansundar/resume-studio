import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import fs from 'node:fs';
import path from 'node:path';
import { ZodError, z } from 'zod';
import { parseResume } from '../core/format/parse';
import type { Design } from '../core/design/schema';
import { lintResume } from '../core/ats/lint';
import { requiredFontFaces } from '../core/render/css';
import { FONTS, type FontKey } from '../core/design/fonts';
import { EditOpSchema } from '../core/edits';
import { BUILTIN_DESIGNS_DIR, resumeHome } from '../node/paths';
import { DesignError, getDesign, listDesigns, saveUserDesign, userDesignsDir } from '../node/designs';
import { fontFaceCss, resolveFontFile } from '../node/fonts';
import { getRenderBundle } from '../node/render';
import mammoth from 'mammoth';
import { agyModels } from '../node/ai/agy';
import { OPENCODE_MODELS, ModelChoiceSchema } from '../core/ai-models';
import { AiError, MODEL_ID, PROVIDERS, readSettings, writeSettings } from '../node/ai/claude';
import { opencodeConfigured } from '../node/ai/opencode';
import { aiStatus } from '../node/ai/provider';
import { analyzeJob, importResume, proposeEdits, writeCoverLetter } from '../node/ai/tasks';
import { LinkedInJobs } from '../node/ai/linkedin';
import { parseLinkedInProfile } from '../core/linkedin';
import { extractPdfText } from '../node/extract';
import { EXPORT_FORMATS, ExportBlockedError, atsReport, exportResume, type ExportFormat } from '../node/export';
import {
  ConflictError, NotFoundError, createResume, deleteResume, editResume, forkVariant, getResume, getVersion, listResumes,
  listVersions, resolveDesign, restoreVersion, saveResume, snapshot, MetaSchema,
} from '../node/store';
import type { FsEvent } from '../node/watch';
import { isHosted } from '../node/mode';
import { applyHosted, localOnly, type AppVariables, type HostedDeps } from './hosted';
import { LOCAL_KEY } from './events';
import type { Guard } from './security';

export interface AppDeps {
  guard: Guard;
  /** Rebuild the render bundle on every request (dev only). */
  dev?: boolean;
  /** Subscribe to live events: this user's in hosted mode, the one local user's otherwise (`LOCAL_KEY`). */
  subscribe(key: string, fn: (e: FsEvent) => void): () => void;
  /** Present in hosted mode only: accounts, sessions, quotas. */
  hosted?: HostedDeps;
}

const SaveBody = z.object({
  markdown: z.string().max(500_000).optional(),
  meta: MetaSchema.partial().optional(),
  job: z.string().max(100_000).optional(),
  coverLetter: z.string().max(100_000).optional(),
  baseHash: z.string().optional(),
  snapshot: z.enum(['auto', 'ai', 'external', 'named', 'restore']).optional(),
});

const PREVIEW_FRAME_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<style>
html,body{margin:0;padding:0;background:transparent}
body{padding:0}
[data-rs-pages] .rs-page{margin:0 auto 28px;box-shadow:0 0 0 1px rgba(0,0,0,.06),0 1px 3px rgba(0,0,0,.12),0 12px 32px -8px rgba(0,0,0,.14)}
[data-rs-pages] .rs-page:last-child{margin-bottom:0}
.rs-hl{outline:2px solid rgba(60,90,200,.55);outline-offset:2px;border-radius:2px}
[data-src]{cursor:text}
::selection{background:rgba(60,90,200,.25)}
</style></head>
<body><div data-rs-host><style data-rs></style><div data-rs-pages></div></div>
<script src="/render-bundle.js"></script></body></html>`;

/**
 * Local: AI runs on the user's own Claude plan, so cap parallel requests instead of letting a stuck UI fan out.
 * Hosted: a small cap per person, and a cap for the whole server (AI_MAX_IN_FLIGHT) so one busy hour cannot starve everyone.
 */
const MAX_AI_PER_USER = Number(process.env.AI_MAX_PER_USER ?? 2);
const MAX_AI_GLOBAL = isHosted() ? Number(process.env.AI_MAX_IN_FLIGHT ?? 8) : 3;
const MAX_AI_LOCAL = 3;

/** Export report header: proxies cap response headers (often 8 KB), so hosted mode keeps it small. */
function reportHeader(report: Record<string, any>, hosted: boolean): string {
  const encode = (r: unknown) => Buffer.from(JSON.stringify(r)).toString('base64');
  if (!hosted) return encode(report);
  const r: Record<string, any> = { ...report, extractedText: typeof report.extractedText === 'string' ? report.extractedText.slice(0, 1500) : undefined };
  let out = encode(r);
  for (const key of ['findings', 'missing', 'extra'] as const) {
    while (out.length > 6000 && Array.isArray(r[key]) && r[key].length > 0) {
      r[key] = r[key].slice(0, Math.floor(r[key].length / 2));
      out = encode(r);
    }
  }
  return out.length > 6000 ? encode({ pass: report.pass, score: report.score, pageCount: report.pageCount }) : out;
}

const ChatTurnSchema = z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(20_000) });

export function createApp(deps: AppDeps) {
  const app = new Hono<{ Variables: AppVariables }>();
  const hosted = deps.hosted;
  let aiInFlight = 0;
  const aiByUser = new Map<string, number>();
  const linkedin = new LinkedInJobs();
  const ai = async <T>(c: Context, run: (signal: AbortSignal) => Promise<T>) => {
    const userId: string = hosted ? c.get('user').id : LOCAL_KEY;
    const perUser = hosted ? MAX_AI_PER_USER : MAX_AI_LOCAL;
    if (aiInFlight >= MAX_AI_GLOBAL || (aiByUser.get(userId) ?? 0) >= perUser) {
      return c.json({ error: 'busy', message: 'Several AI requests are already running. Wait for one to finish.' }, 429);
    }
    if (hosted) {
      const allowance = await hosted.auth.reserveAi(userId);
      if (!allowance.ok) {
        return c.json({ error: 'ai-quota', message: `You have used all ${allowance.limit} AI requests for today. The count starts again at ${allowance.resetsAt.slice(11, 16)} UTC.`, resetsAt: allowance.resetsAt }, 429);
      }
    }
    aiInFlight++;
    aiByUser.set(userId, (aiByUser.get(userId) ?? 0) + 1);
    try {
      return c.json(await run(c.req.raw.signal));
    } catch (e) {
      if (!(e instanceof AiError)) throw e;
      const status = { 'not-found': 503, failed: 502, timeout: 504, aborted: 499, 'bad-output': 502, busy: 429 }[e.code] ?? 502;
      return c.json({ error: `ai-${e.code}`, message: e.message }, status as 502);
    } finally {
      aiInFlight--;
      const left = (aiByUser.get(userId) ?? 1) - 1;
      if (left <= 0) aiByUser.delete(userId);
      else aiByUser.set(userId, left);
    }
  };

  app.use('/api/*', bodyLimit({ maxSize: 6 * 1024 * 1024, onError: (c) => c.json({ error: 'too-large' }, 413) }));

  if (hosted) {
    // Sign-up, sign-in and the "who am I" probe answer without a session; everything after applyHosted needs one.
    app.route('/api/auth', hosted.auth.routes);
    app.get('/api/auth/me', async (c) => {
      const me = await hosted.auth.authenticate(c);
      if (me?.renewCookie) c.header('Set-Cookie', me.renewCookie);
      return c.json({ mode: 'hosted', user: me ? { id: me.id, email: me.email } : null });
    });
    applyHosted(app, hosted);
  } else {
    // token on every /api call (SSE passes it as ?t= because EventSource cannot set headers)
    app.use('/api/*', async (c, next) => {
      const t = c.req.header('x-rs-token') ?? c.req.query('t');
      if (!deps.guard.checkToken(t)) return c.json({ error: 'forbidden' }, 403);
      await next();
    });
    app.get('/api/auth/me', (c) => c.json({ mode: 'local', user: null }));
  }

  app.onError((err, c) => {
    if (err instanceof ConflictError) return c.json({ error: 'conflict', current: err.current }, 409);
    if (err instanceof NotFoundError) return c.json({ error: 'not-found', message: err.message }, 404);
    if (err instanceof ExportBlockedError) return c.json({ error: 'blocked', message: err.message, findings: err.findings }, 422);
    if (err instanceof ZodError) return c.json({ error: 'invalid', issues: err.issues }, 400);
    console.error(err);
    // Hosted: an internal error message can carry paths or upstream details, so people get a plain one.
    return c.json({ error: 'internal', message: hosted ? 'Something went wrong on our side. Try again.' : (err as Error).message }, 500);
  });

  // ---- library -------------------------------------------------------------------------
  app.get('/api/state', (c) =>
    c.json({
      home: hosted ? undefined : resumeHome(), // a server path means nothing to a hosted user
      resumes: listResumes(),
      designs: listDesigns(),
    }),
  );

  app.get('/api/resumes/:slug', (c) => {
    const bundle = getResume(c.req.param('slug'));
    const { design, dropped } = resolveDesign(bundle);
    return c.json({ bundle, design, dropped });
  });

  app.post('/api/resumes', async (c) => {
    const b = z.object({ title: z.string().max(100).optional(), markdown: z.string().max(500_000).optional(), designId: z.string().optional(), job: z.string().optional() }).parse(await c.req.json());
    return c.json({ bundle: createResume(b) }, 201);
  });

  app.put('/api/resumes/:slug', async (c) => {
    const { baseHash, snapshot: snap, ...patch } = SaveBody.parse(await c.req.json());
    const bundle = saveResume(c.req.param('slug'), patch, { baseHash, snapshot: snap });
    return c.json({ bundle });
  });

  app.delete('/api/resumes/:slug', (c) => {
    deleteResume(c.req.param('slug'));
    return c.json({ ok: true });
  });

  app.post('/api/resumes/:slug/fork', async (c) => {
    const b = z.object({ title: z.string().min(1).max(100), job: z.string().optional() }).parse(await c.req.json());
    return c.json({ bundle: forkVariant(c.req.param('slug'), b) }, 201);
  });

  app.post('/api/resumes/:slug/edit', async (c) => {
    const b = z.object({ ops: z.array(EditOpSchema).min(1), baseHash: z.string().optional(), reason: z.enum(['ai', 'external']).optional() }).parse(await c.req.json());
    const { result, bundle } = editResume(c.req.param('slug'), b.ops, { baseHash: b.baseHash, reason: b.reason });
    return c.json({ ok: result.ok, errors: result.errors, applied: result.applied, bundle }, result.ok ? 200 : 422);
  });

  // ---- history -------------------------------------------------------------------------
  app.get('/api/resumes/:slug/versions', (c) => c.json({ versions: listVersions(c.req.param('slug')) }));
  app.get('/api/resumes/:slug/versions/:id', (c) => c.json(getVersion(c.req.param('slug'), c.req.param('id'))));
  app.post('/api/resumes/:slug/versions', async (c) => {
    const b = z.object({ name: z.string().max(80).optional(), reason: z.enum(['named', 'ai']).optional() }).parse(await c.req.json().catch(() => ({})));
    return c.json({ version: snapshot(c.req.param('slug'), b.reason ?? 'named', b.name) });
  });
  app.post('/api/resumes/:slug/versions/:id/restore', (c) => c.json({ bundle: restoreVersion(c.req.param('slug'), c.req.param('id')) }));

  // ---- designs -------------------------------------------------------------------------
  app.get('/api/designs', (c) => c.json({ designs: listDesigns() }));

  app.put('/api/designs/:id', async (c) => {
    const body = await c.req.json();
    try {
      return c.json(saveUserDesign(c.req.param('id'), body.design ?? body));
    } catch (e) {
      if (!(e instanceof DesignError)) throw e;
      const status = { 'invalid-id': 400, builtin: 409, invalid: 400, 'ats-unsafe': 422 }[e.code] as 400 | 409 | 422;
      return c.json({ error: e.code, message: e.message, ...(e.code === 'ats-unsafe' ? { findings: e.details } : e.code === 'invalid' ? { issues: e.details } : {}) }, status);
    }
  });

  app.delete('/api/designs/:id', (c) => {
    const id = c.req.param('id');
    const rec = getDesign(id);
    if (!rec || rec.builtin) return c.json({ error: 'not-found' }, 404);
    fs.rmSync(path.join(userDesignsDir(), id), { recursive: true, force: true });
    return c.json({ ok: true });
  });

  // ---- lint + export -------------------------------------------------------------------
  app.post('/api/resumes/:slug/lint', async (c) => {
    const bundle = getResume(c.req.param('slug'));
    const body = (await c.req.json().catch(() => ({}))) as { pageCount?: number };
    const doc = parseResume(bundle.markdown);
    const { design } = resolveDesign(bundle);
    return c.json({ findings: lintResume(doc, design, { pageCount: body.pageCount, isCv: design.runningHeader.enabled }) });
  });

  app.post('/api/resumes/:slug/ats', async (c) => {
    const format = c.req.query('format') === 'docx' ? 'docx' : 'pdf';
    const { report, pageCount, findings } = await atsReport(c.req.param('slug'), format);
    return c.json({ pass: report.pass, score: report.score, pageCount, missing: report.missing.slice(0, 30), extra: report.extra.slice(0, 30), findings: findings.slice(0, 60), extractedText: report.extractedText.slice(0, 20_000) });
  });

  app.post('/api/export/:slug/:format', async (c) => {
    const format = c.req.param('format') as ExportFormat;
    if (!EXPORT_FORMATS.includes(format)) return c.json({ error: 'bad-format', formats: EXPORT_FORMATS }, 400);
    const r = await exportResume(c.req.param('slug'), format, { force: c.req.query('force') === '1' });
    const report = r.ats
      ? { pass: r.ats.pass, score: r.ats.score, pageCount: r.pageCount, missing: r.ats.missing.slice(0, 20), extra: r.ats.extra.slice(0, 20), findings: r.findings.slice(0, 40), extractedText: r.ats.extractedText.slice(0, 20_000) }
      : { pass: true, score: 1, pageCount: r.pageCount, findings: r.findings.slice(0, 40) };
    c.header('Content-Type', r.mime);
    c.header('Content-Disposition', `attachment; filename="${r.filename}"`);
    c.header('X-RS-Report', reportHeader(report, !!hosted));
    return c.body(new Uint8Array(r.data));
  });

  // ---- AI (runs the local Claude Code CLI; see src/node/ai) ------------------------------
  app.get('/api/ai/status', async (c) => {
    if (!hosted) return c.json(await aiStatus());
    // Hosted: one provider, nothing to spawn. The catalog is what the pickers offer; the allowance is today's remaining requests.
    const { ai } = readSettings();
    const usage = await hosted.auth.aiUsage(c.get('user').id);
    return c.json({
      hosted: true,
      provider: 'opencode',
      available: opencodeConfigured(),
      settings: { opencodeFast: ai.opencodeFast, opencodeDeep: ai.opencodeDeep },
      catalog: OPENCODE_MODELS,
      allowance: { used: usage.used, limit: usage.limit, remaining: Math.max(0, usage.limit - usage.used), resetsAt: usage.resetsAt },
    });
  });
  /** The models `agy models` offers. Slow (a few seconds), so the settings popover asks for it only when it opens. */
  if (hosted) app.all('/api/ai/models', localOnly);
  app.get('/api/ai/models', async (c) => c.json({ agy: await agyModels() }));

  app.put('/api/ai/settings', async (c) => {
    if (hosted) {
      // Hosted users choose a catalog model and an effort that model accepts, per lane; nothing else is settable.
      const b = z.object({ opencodeFast: ModelChoiceSchema.optional(), opencodeDeep: ModelChoiceSchema.optional() }).strict().parse(await c.req.json());
      const { ai } = writeSettings({ ai: b });
      return c.json({ opencodeFast: ai.opencodeFast, opencodeDeep: ai.opencodeDeep });
    }
    const model = z.string().regex(MODEL_ID).optional();
    const b = z
      .object({ provider: z.enum(PROVIDERS as [string, ...string[]]).optional(), fastModel: model, deepModel: model, agyFastModel: model, agyDeepModel: model, opencodeFast: ModelChoiceSchema.optional(), opencodeDeep: ModelChoiceSchema.optional() })
      .strict()
      .parse(await c.req.json());
    return c.json(writeSettings({ ai: b as Parameters<typeof writeSettings>[0]['ai'] }));
  });

  app.post('/api/ai/edit', async (c) => {
    const b = z
      .object({
        markdown: z.string().max(200_000),
        instruction: z.string().min(1).max(20_000), // Add all lists every missing point; same cap as one history turn
        job: z.string().max(100_000).optional(),
        selection: z.object({ from: z.number().int().min(0), to: z.number().int().min(0) }).refine((r) => r.to >= r.from).optional(),
        history: z.array(ChatTurnSchema).max(40).optional(),
        mode: z.enum(['chat', 'inline', 'tailor', 'interview', 'add']).optional(),
        lane: z.enum(['fast', 'deep']).optional(),
        /** Id of a finished LinkedIn read. The text itself never travels through the browser. */
        sourceId: z.string().min(6).max(40).optional(),
      })
      .refine((r) => !r.selection || r.selection.to <= r.markdown.length, { message: 'selection is outside the document' })
      .parse(await c.req.json());
    const { sourceId, ...req } = b;
    let source: { label: string; text: string } | undefined;
    if (sourceId) {
      const text = linkedin.text(sourceId);
      if (!text) return c.json({ error: 'source-expired', message: 'The LinkedIn text is no longer available. Read the profile again.' }, 410);
      source = { label: 'LinkedIn', text };
    }
    return ai(c, (signal) => proposeEdits({ ...req, source }, signal));
  });

  // ---- LinkedIn: read the user's own profile pages through Claude in Chrome (see node/ai/linkedin.ts) ----
  // Needs the person's own signed-in Chrome, so hosted mode has no such feature.
  if (hosted) app.all('/api/ai/linkedin/*', localOnly).all('/api/ai/linkedin', localOnly);
  app.post('/api/ai/linkedin', async (c) => {
    const b = z.object({ url: z.string().min(3).max(500) }).parse(await c.req.json());
    const profile = parseLinkedInProfile(b.url);
    if (!profile) return c.json({ error: 'invalid', message: 'That is not a LinkedIn profile link. It should look like linkedin.com/in/your-name.' }, 400);
    try {
      return c.json(linkedin.start(profile));
    } catch (e) {
      if (e instanceof AiError) return c.json({ error: 'busy', message: e.message }, 429);
      throw e;
    }
  });
  app.get('/api/ai/linkedin/:id', (c) => {
    const s = linkedin.status(c.req.param('id'));
    return s ? c.json(s) : c.json({ error: 'not-found', message: 'That LinkedIn read is no longer available.' }, 404);
  });
  app.delete('/api/ai/linkedin/:id', (c) => (linkedin.cancel(c.req.param('id')) ? c.json({ ok: true }) : c.json({ error: 'not-found' }, 404)));

  app.post('/api/ai/job', async (c) => {
    const b = z.object({ job: z.string().min(20).max(100_000) }).parse(await c.req.json());
    return ai(c, async (signal) => ({ analysis: await analyzeJob(b.job, signal) }));
  });

  app.post('/api/ai/import', async (c) => {
    const b = z
      .object({
        kind: z.enum(['text', 'pdf', 'docx']),
        text: z.string().max(200_000).optional(),
        dataBase64: z.string().max(5_500_000).optional(),
      })
      .parse(await c.req.json());
    let raw = b.text ?? '';
    if (b.kind !== 'text') {
      if (!b.dataBase64) return c.json({ error: 'invalid', message: 'No file data.' }, 400);
      const buf = Buffer.from(b.dataBase64, 'base64');
      try {
        raw = b.kind === 'pdf' ? (await extractPdfText(buf)).text : (await mammoth.extractRawText({ buffer: buf })).value;
      } catch {
        return c.json({ error: 'unreadable', message: `That ${b.kind.toUpperCase()} could not be read. Is it a real, unprotected file?` }, 422);
      }
    }
    if (raw.trim().length < 40) {
      return c.json({ error: 'empty', message: b.kind === 'pdf' ? 'No text found. A scanned PDF has no text layer; paste the text instead.' : 'That looks too short to be a resume.' }, 422);
    }
    return ai(c, async (signal) => ({ ...(await importResume(raw, signal)), chars: raw.length }));
  });

  app.post('/api/resumes/:slug/cover-letter/generate', async (c) => {
    const b = z.object({ notes: z.string().max(4_000).optional() }).parse(await c.req.json().catch(() => ({})));
    const bundle = getResume(c.req.param('slug'));
    if (!bundle.job.trim()) return c.json({ error: 'no-job', message: 'Add the job description first (Job tab).' }, 422);
    return ai(c, async (signal) => ({ letter: await writeCoverLetter({ markdown: bundle.markdown, job: bundle.job, notes: b.notes }, signal) }));
  });

  // ---- live updates --------------------------------------------------------------------
  app.get('/api/events', (c) =>
    streamSSE(c, async (stream) => {
      let open = true;
      const off = deps.subscribe(hosted ? c.get('user').id : LOCAL_KEY, (e) => {
        if (open) void stream.writeSSE({ event: e.kind, data: JSON.stringify(e) }).catch(() => (open = false));
      });
      stream.onAbort(() => { open = false; off(); });
      await stream.writeSSE({ event: 'hello', data: '{}' });
      while (open) {
        await stream.sleep(15_000);
        if (open) await stream.writeSSE({ event: 'ping', data: '{}' }).catch(() => (open = false));
      }
    }),
  );

  // ---- preview frame (public: static, contains no user data) ----------------------------
  // The live preview is an iframe that loads the SAME bundle headless Chrome gets for the PDF.
  app.get('/render-bundle.js', async (c) => {
    c.header('Content-Type', 'text/javascript; charset=utf-8');
    c.header('Cache-Control', 'no-cache');
    return c.body(await getRenderBundle({ fresh: deps.dev }));
  });

  app.get('/preview-frame', (c) => {
    c.header('Content-Type', 'text/html; charset=utf-8');
    c.header('Cache-Control', 'no-store');
    return c.body(PREVIEW_FRAME_HTML);
  });

  // ---- fonts (public, no token: not sensitive, and used by <style> in the page) -----------
  app.get('/fonts.css', (c) => {
    const faces = (c.req.query('f') ?? '')
      .split(',')
      .map((s) => s.split('.'))
      .filter((p) => p.length === 3 && p[0]! in FONTS)
      .map(([key, weight, italic]) => ({ key: key as FontKey, weight: Number(weight), italic: italic === '1' }));
    c.header('Content-Type', 'text/css; charset=utf-8');
    c.header('Cache-Control', 'public, max-age=86400');
    return c.body(fontFaceCss(faces, { mode: 'url', base: '/fonts' }));
  });

  app.get('/fonts/:pkg/:file', (c) => {
    const f = resolveFontFile(c.req.param('pkg'), c.req.param('file'));
    if (!f) return c.notFound();
    c.header('Content-Type', 'font/woff2');
    c.header('Cache-Control', 'public, max-age=31536000, immutable');
    return c.body(new Uint8Array(fs.readFileSync(f)));
  });

  return app;
}

/** Query string for /fonts.css for a design. */
export function fontsQuery(design: Design): string {
  return requiredFontFaces(design).map((f) => `${f.key}.${f.weight}.${f.italic ? 1 : 0}`).join(',');
}

export type { Context };

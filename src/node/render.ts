import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { ResumeDoc } from '../core/model';
import type { Design } from '../core/design/schema';
import type { ElementOverrides } from '../core/render/atoms';
import { sanitizeDesignCss } from '../core/design/css-safety';
import { designCss, pageSizePx, requiredFontFaces } from '../core/render/css';
import { shellHtml } from '../core/render/document';
import { fontFaceCss } from './fonts';
import type { Page } from 'puppeteer-core';
import { getBrowser } from './chrome';

const here = path.dirname(fileURLToPath(import.meta.url));

let bundlePromise: Promise<string> | null = null;
/** The in-page layout script, built once per process. */
export function getRenderBundle(opts: { fresh?: boolean } = {}): Promise<string> {
  if (opts.fresh) bundlePromise = null;
  bundlePromise ??= build({
    entryPoints: [path.resolve(here, '../core/render/browser-entry.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    target: 'chrome120',
    platform: 'browser',
    minify: true,
  }).then((r) => r.outputFiles[0]!.text);
  return bundlePromise;
}

export interface RenderInput {
  doc: ResumeDoc;
  design: Design;
  overrides?: ElementOverrides;
  title?: string;
}

export interface RenderOptions {
  pdf?: boolean;
  /** Page screenshots; `scale` is the device scale factor (2 = retina). */
  png?: { scale?: number };
  /** Return the laid-out pages HTML (for standalone HTML export). */
  html?: boolean;
}

export interface RenderOutput {
  pageCount: number;
  /** Atom indices per page (same data the preview uses). */
  pages: number[][];
  pdf?: Buffer;
  png?: Buffer[];
  html?: string;
}

/** Renders running at once. Each one is a Chrome context with its own layout work, so keep it small. */
const MAX_CONCURRENT_RENDERS = Math.max(1, Number(process.env.RESUME_RENDER_CONCURRENCY ?? 2));
const RENDER_TIMEOUT_MS = Math.max(1000, Number(process.env.RESUME_RENDER_TIMEOUT_MS ?? 45_000));

let activeRenders = 0;
const renderWaiters: Array<() => void> = [];
async function acquireRenderSlot(): Promise<void> {
  if (activeRenders < MAX_CONCURRENT_RENDERS) {
    activeRenders++;
    return;
  }
  await new Promise<void>((resolve) => renderWaiters.push(resolve)); // the slot is handed over, so the count stays
}
function releaseRenderSlot(): void {
  const next = renderWaiters.shift();
  if (next) next();
  else activeRenders--;
}

/**
 * The page loads nothing from anywhere: fonts and the layout script are inline, so only `data:` and
 * `about:` are allowed. This is the network boundary for design CSS, whatever the CSS lint missed.
 */
export async function lockDownPage(page: Page): Promise<void> {
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = req.url();
    if (url.startsWith('data:') || url.startsWith('about:')) void req.continue().catch(() => {});
    else void req.abort('blockedbyclient').catch(() => {});
  });
}

/** Lay the resume out in real Chrome and produce PDF and/or PNG pages. */
export async function renderWithChrome(input: RenderInput, opts: RenderOptions = { pdf: true }): Promise<RenderOutput> {
  await acquireRenderSlot();
  // Unsafe design CSS is dropped here too, so no caller can reach Chrome with it.
  const design = sanitizeDesignCss(input.design).design;
  let context: Awaited<ReturnType<Awaited<ReturnType<typeof getBrowser>>['createBrowserContext']>> | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    const browser = await getBrowser();
    // A context per render: no cache, cookies or storage shared between renders (or between users).
    context = await browser.createBrowserContext();
    const page = await context.newPage();
    page.setDefaultTimeout(RENDER_TIMEOUT_MS);
    await lockDownPage(page);

    const work = (async (): Promise<RenderOutput> => {
      const fontCss = fontFaceCss(requiredFontFaces(design), { mode: 'inline' });
      const html = shellHtml({ title: input.title || input.doc.header.name || 'Resume', design, fontCss, designCss: designCss(design) });
      const size = pageSizePx(design);
      await page.setViewport({ width: Math.ceil(size.width), height: Math.ceil(size.height), deviceScaleFactor: opts.png?.scale ?? 1 });
      await page.setContent(html, { waitUntil: 'load' });
      await page.addScriptTag({ content: await getRenderBundle() });
      const meta = (await page.evaluate(
        (payload) => (window as unknown as { RS: { mount(p: unknown): Promise<{ pageCount: number; pages: number[][] }> } }).RS.mount(payload),
        { doc: input.doc, design, overrides: input.overrides ?? {} },
      )) as { pageCount: number; pages: number[][] };

      const out: RenderOutput = { pageCount: meta.pageCount, pages: meta.pages };
      if (opts.pdf) {
        out.pdf = Buffer.from(await page.pdf({ preferCSSPageSize: true, printBackground: true, tagged: true }));
      }
      if (opts.png) {
        out.png = [];
        for (let i = 1; i <= meta.pageCount; i++) {
          const el = await page.$(`.rs-page[data-page="${i}"]`);
          if (el) out.png.push(Buffer.from(await el.screenshot({ type: 'png' })));
        }
      }
      if (opts.html) {
        out.html = await page.evaluate(() => document.querySelector('[data-rs-pages]')!.innerHTML);
      }
      return out;
    })();
    work.catch(() => {}); // if the timeout wins, the late failure from closing the page is not an unhandled rejection
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Rendering took longer than ${Math.round(RENDER_TIMEOUT_MS / 1000)}s and was stopped.`)), RENDER_TIMEOUT_MS);
    });
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
    await context?.close().catch(() => {});
    releaseRenderSlot();
  }
}

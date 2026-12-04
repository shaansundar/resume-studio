import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseResume } from '../src/core/format/parse';
import { parseDesign, safeParseDesign } from '../src/core/design/schema';
import { cssSecurityFindings, decodeCssEscapes, escapeCssForStyleElement, isCssSafe } from '../src/core/design/css-safety';
import { isSecurityFinding, lintExtraCss } from '../src/core/design/bounds';
import { shellHtml } from '../src/core/render/document';
import { SAMPLE_RESUME_MD } from '../src/core/samples';
import { chromeArgs, closeBrowser, getBrowser } from '../src/node/chrome';
import { lockDownPage, renderWithChrome } from '../src/node/render';
import { createResume, resolveDesign, saveResume } from '../src/node/store';
import { saveUserDesign, DesignError } from '../src/node/designs';
import { exportResume } from '../src/node/export';

// What a hostile design tries: leave the <style> element, fetch from the network, hide a fetch behind CSS escapes.
const BREAKOUT = '</style><script>window.__pwned = 1; fetch("http://127.0.0.1:9/x")</script><style>';
const ESCAPED_URL = '.rs-p { background: \\75 rl(http://127.0.0.1:9/x) }';

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-hardening-'));
  process.env.RESUME_HOME = tmp;
});
afterAll(async () => {
  await closeBrowser();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('design CSS safety rules', () => {
  it('flags "<", fetching functions and at-rules, including ones hidden behind CSS escapes', () => {
    expect(isCssSafe('.rs-p { color: #222 }')).toBe(true);
    expect(isCssSafe('.rs-p::before { content: "\\2022" }')).toBe(true); // an ordinary escape is fine
    for (const bad of [BREAKOUT, 'a{background:url(x)}', '@import "x";', 'a{background:image-set("x" 1x)}', ESCAPED_URL, 'a{background:u\\72l(x)}', 'a{content:"\\3c script"}']) {
      expect(isCssSafe(bad), bad).toBe(false);
    }
    expect(decodeCssEscapes('\\75 rl(')).toBe('url(');
  });

  it('are security findings that lintExtraCss reports and force cannot hide', () => {
    const findings = lintExtraCss(BREAKOUT);
    expect(findings.some(isSecurityFinding)).toBe(true);
    expect(cssSecurityFindings(BREAKOUT).every(isSecurityFinding)).toBe(true);
  });

  it('is rejected by the schema, so a design with "<" in extraCss cannot be parsed', () => {
    expect(safeParseDesign({ extraCss: BREAKOUT }).success).toBe(false);
  });

  it('neutralises "<" in the shell even if a caller skips every other check', () => {
    const design = parseDesign({});
    const html = shellHtml({ title: 't', design, fontCss: '', designCss: `.x{}${BREAKOUT}` });
    expect(html).not.toContain('</style><script>');
    expect(escapeCssForStyleElement('<')).toBe('\\3c ');
  });
});

describe('saving and resolving unsafe design CSS', () => {
  it('refuses to save unsafe design overrides (the API answers 400)', () => {
    const r = createResume({ title: 'Hardening', markdown: SAMPLE_RESUME_MD });
    expect(() => saveResume(r.slug, { meta: { designOverrides: { extraCss: BREAKOUT } } })).toThrow(/extraCss|style element/);
    expect(() => saveResume(r.slug, { meta: { designOverrides: { extraCss: ESCAPED_URL } } })).toThrow();
  });

  it('drops unsafe CSS that is already on disk when the design is resolved, and says so', () => {
    const r = createResume({ title: 'On disk', markdown: SAMPLE_RESUME_MD });
    const metaFile = path.join(tmp, 'resumes', r.slug, 'meta.json');
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    meta.designOverrides = { extraCss: ESCAPED_URL };
    fs.writeFileSync(metaFile, JSON.stringify(meta));
    const { design, dropped } = resolveDesign({ meta: JSON.parse(fs.readFileSync(metaFile, 'utf8')) });
    expect(design.extraCss).toBe('');
    expect(dropped).toContain('extraCss');
  });

  it('refuses to save a design whose CSS is unsafe, with or without ATS findings', () => {
    expect(() => saveUserDesign('sneaky-html', { extraCss: '.rs-p{color:#222}/* ok */' })).not.toThrow();
    expect(() => saveUserDesign('sneaky-escape', { extraCss: ESCAPED_URL })).toThrow(DesignError);
  });

  it('cannot be exported with force: the unsafe CSS never reaches the page', async () => {
    const r = createResume({ title: 'Force', markdown: SAMPLE_RESUME_MD });
    const metaFile = path.join(tmp, 'resumes', r.slug, 'meta.json');
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    meta.designOverrides = { extraCss: BREAKOUT };
    fs.writeFileSync(metaFile, JSON.stringify(meta));
    const out = await exportResume(r.slug, 'html', { force: true });
    expect(out.data.toString()).not.toContain('window.__pwned');
  });
});

describe('headless Chrome', () => {
  let server: http.Server;
  let hits: string[];
  let base: string;
  beforeAll(async () => {
    hits = [];
    server = http.createServer((req, res) => {
      hits.push(req.url ?? '');
      res.end('x');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('locked-down pages make no network request at all (img, script, fetch, css)', async () => {
    const browser = await getBrowser();
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await lockDownPage(page);
    await page.setContent(
      `<img src="${base}/img"><link rel="stylesheet" href="${base}/css"><style>body{background:url(${base}/bg)}</style><script src="${base}/js"></script>`,
      { waitUntil: 'load' },
    );
    const fetched = await page.evaluate(async (u) => fetch(u).then(() => 'reached', () => 'blocked'), `${base}/fetch`);
    await context.close();
    expect(fetched).toBe('blocked');
    expect(hits).toEqual([]);
  });

  it('still renders a full PDF with interception on (fonts and layout are inline)', async () => {
    const out = await renderWithChrome({ doc: parseResume(SAMPLE_RESUME_MD), design: parseDesign({}) }, { pdf: true });
    expect(out.pdf!.subarray(0, 4).toString()).toBe('%PDF');
    expect(out.pageCount).toBeGreaterThan(0);
  });

  it('renders a design that carries unsafe CSS without that CSS, and without any request', async () => {
    const design = { ...parseDesign({}), extraCss: `${BREAKOUT} .rs-p{background:url(${base}/bg)}` };
    const out = await renderWithChrome({ doc: parseResume(SAMPLE_RESUME_MD), design }, { html: true });
    expect(out.html).toBeTruthy();
    expect(hits).toEqual([]);
  });

  it('runs several renders at once without mixing their pages', async () => {
    const doc = parseResume(SAMPLE_RESUME_MD);
    const outs = await Promise.all(Array.from({ length: 5 }, () => renderWithChrome({ doc, design: parseDesign({}) }, { pdf: true })));
    expect(new Set(outs.map((o) => o.pageCount)).size).toBe(1);
  });

  it('only drops the sandbox when asked to', () => {
    expect(chromeArgs({})).not.toContain('--no-sandbox');
    expect(chromeArgs({ CHROME_NO_SANDBOX: '1' })).toContain('--no-sandbox');
    expect(chromeArgs({})).toContain('--disable-dev-shm-usage');
  });
});

describe('helper processes in hosted mode', () => {
  it('gives Chrome and poppler no secrets', async () => {
    const { helperEnv } = await import('../src/node/env');
    const saved = { ...process.env };
    try {
      process.env.RESUME_MODE = 'hosted';
      process.env.DATABASE_URL = 'postgres://user:pw@db/x';
      process.env.OPENCODE_API_KEY = 'sk-secret';
      process.env.SIGNUP_INVITE_CODE = 'invite-secret';
      process.env.PATH = '/usr/bin';
      const env = helperEnv()!;
      expect(env.PATH).toBe('/usr/bin');
      expect(Object.keys(env).join(' ')).not.toMatch(/DATABASE|OPENCODE|INVITE|SECRET|TOKEN|KEY/);
      expect(JSON.stringify(env)).not.toMatch(/sk-secret|invite-secret|postgres:/);
      delete process.env.RESUME_MODE;
      expect(helperEnv()).toBeUndefined(); // local mode: inherit, as before
    } finally {
      process.env = saved;
    }
  });
});

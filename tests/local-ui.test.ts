import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserContext, Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getBrowser } from '../src/node/chrome';
import { startServer, type RunningServer } from '../src/server';

/**
 * Local mode must be what it was before hosted mode existed: the built app in a real Chrome, no sign-in, the token
 * injected into the page, Claude Code and Antigravity as the providers, OpenCode only once a key is set, and the
 * LinkedIn entry present. Needs `pnpm build:web` (skipped when dist/web is missing).
 */
const built = fs.existsSync(path.resolve('dist/web/index.html'));

let tmp: string;
let srv: RunningServer;
let ctx: BrowserContext;
let page: Page;
const consoleErrors: string[] = [];

beforeAll(async () => {
  if (!built) return;
  delete process.env.RESUME_MODE;
  delete process.env.OPENCODE_API_KEY;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-local-ui-'));
  process.env.RESUME_HOME = tmp;
  srv = await startServer({ port: 19_000 + Math.floor(Math.random() * 900) });
  ctx = await (await getBrowser()).createBrowserContext();
  page = await ctx.newPage();
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  page.on('response', (r) => r.status() >= 400 && consoleErrors.push(`HTTP ${r.status()} ${r.request().method()} ${r.url()}`));
}, 60_000);
afterAll(async () => {
  await ctx?.close().catch(() => {});
  await srv?.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

describe.skipIf(!built)('the local app in a browser', () => {
  it('opens straight into the editor: no sign-in, the token is in the page, and the preview renders', async () => {
    await page.goto(srv.url, { waitUntil: 'load' });
    await page.waitForSelector('.cm-editor', { timeout: 20_000 });
    expect(await page.$('input[name=email]')).toBeNull(); // no sign-in screen
    expect(await page.$('button[aria-label=Account]')).toBeNull(); // and no account menu
    expect(await page.evaluate(() => (window as any).__RS__?.token)).toBe(srv.token);
    expect(await page.$eval('.cm-content', (e) => e.textContent)).toContain('Alex Morgan');
    const frame = await (await page.waitForSelector('iframe'))!.contentFrame();
    await frame!.waitForFunction(() => document.body.textContent?.includes('Alex Morgan'), { timeout: 20_000 });
  }, 60_000);

  it('saves an edit through the token, as before', async () => {
    await page.click('.cm-content');
    await page.keyboard.type('\n\nLocal UI test line.');
    await page.waitForFunction(() => /Saved/.test(document.querySelector('header')?.textContent ?? ''), { timeout: 10_000 });
    const files = fs.readdirSync(tmp, { recursive: true }).map(String);
    const saved = files.filter((f) => f.endsWith('.md')).map((f) => fs.readFileSync(path.join(tmp, f), 'utf8'));
    expect(saved.some((t) => t.includes('Local UI test line.'))).toBe(true);
  }, 30_000);

  it('offers Claude Code and Antigravity, and no OpenCode without a key', async () => {
    await page.click('button[aria-label="AI provider and models"]');
    const group = '[role=radiogroup][aria-label="AI provider"] [role=radio]';
    await page.waitForSelector(group);
    const options = await page.$$eval(group, (o) => o.map((x) => x.textContent?.trim()));
    expect(options).toEqual(['Claude Code', 'Antigravity']);
    expect(await page.$('select[aria-label$=": effort"]')).toBeNull(); // the model/effort pickers are hosted-only
    await page.keyboard.press('Escape');
  }, 30_000);

  it('still has the LinkedIn entry and the local wording', async () => {
    const text = await page.evaluate(() => document.body.innerText);
    expect(text).toMatch(/LinkedIn/);
    expect(await page.$('textarea[aria-label="Message the AI editor"]')).not.toBeNull();
    expect(await page.$eval('textarea[aria-label="Message the AI editor"]', (e) => (e as HTMLTextAreaElement).placeholder)).toMatch(/LinkedIn/);
  }, 30_000);

  it('logged no console errors', async () => {
    expect(consoleErrors.filter((e) => !/^Failed to load resource|favicon/.test(e))).toEqual([]);
  });
});

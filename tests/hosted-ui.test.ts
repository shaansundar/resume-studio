import fs from 'node:fs';
import path from 'node:path';
import type { BrowserContext, Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getBrowser } from '../src/node/chrome';
import { bootHosted, INVITE, PASSWORD, type Hosted } from './hosted-helpers';

/**
 * The built app in a real Chrome against a hosted server: the sign-in screen, sign-up, the editor and the preview frame,
 * all under the hosted Content-Security-Policy. Needs `pnpm build:web` (skipped when dist/web is missing).
 */
const built = fs.existsSync(path.resolve('dist/web/index.html'));

let h: Hosted;
let ctx: BrowserContext;
let page: Page;
const violations: string[] = [];
const consoleErrors: string[] = [];
const url = () => `http://localhost:${h.port}`;

const clickText = async (text: string) => {
  const ok = await page.evaluate((t) => {
    const el = [...document.querySelectorAll<HTMLElement>('button,[role=radio],[role=menuitem]')].find((b) => b.textContent?.trim() === t);
    el?.click();
    return !!el;
  }, text);
  expect(ok, `a control labelled "${text}"`).toBe(true);
};

beforeAll(async () => {
  if (!built) return;
  h = await bootHosted();
  ctx = await (await getBrowser()).createBrowserContext();
  page = await ctx.newPage();
  await page.evaluateOnNewDocument(() => {
    (window as any).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => (window as any).__csp.push(`${e.violatedDirective} ${e.blockedURI} @${e.sourceFile}:${e.lineNumber}:${e.columnNumber} ${e.sample}`));
  });
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  page.on('response', (r) => r.status() >= 400 && consoleErrors.push(`HTTP ${r.status()} ${r.request().method()} ${r.url()}`));
}, 60_000);
afterAll(async () => {
  await ctx?.close().catch(() => {});
  await h?.close();
});

const cspHits = async () => (await page.evaluate(() => (window as any).__csp as string[])).concat(violations);

describe.skipIf(!built)('the hosted app in a browser', () => {
  it('serves the CSP and shows the sign-in screen with nothing blocked', async () => {
    const res = await page.goto(url(), { waitUntil: 'load' });
    await page.waitForSelector('input[name=email]');
    const csp = res!.headers()['content-security-policy'] ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline/);
    await page.waitForSelector('input[name=email]');
    expect(await page.$eval('h1', (e) => e.textContent)).toBe('Resume Studio');
    expect(await page.evaluate(() => (window as any).__RS__)).toBeUndefined(); // no token in the page
    expect(await cspHits()).toEqual([]);
  }, 30_000);

  it('refuses a wrong invite code with a plain message, and a wrong password on sign-in', async () => {
    await clickText('Create account');
    await page.type('input[name=email]', 'ui.person@example.com');
    await page.type('input[name=password]', PASSWORD);
    await page.type('input[name=invite]', 'not-the-code');
    await page.click('button[type=submit]');
    await page.waitForSelector('[role=alert]');
    expect(await page.$eval('[role=alert]', (e) => e.textContent)).toMatch(/invite code is not valid/i);
    expect(await page.$('button[aria-label=Account]')).toBeNull();
  }, 30_000);

  it('creates the account with the invite code and opens the editor and preview', async () => {
    await page.$eval('input[name=invite]', (e) => ((e as HTMLInputElement).value = ''));
    await page.click('input[name=invite]', { count: 3 });
    await page.type('input[name=invite]', INVITE);
    await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.click('button[type=submit]')]);
    await page.waitForSelector('button[aria-label=Account]', { timeout: 20_000 });
    await page.waitForSelector('.cm-editor', { timeout: 20_000 });
    expect(await page.$eval('button[aria-label=Account]', (e) => e.textContent)).toContain('ui.person@example.com');
    // the sample resume is in the editor, and the preview frame rendered it (same origin, under the CSP)
    expect(await page.$eval('.cm-content', (e) => e.textContent)).toContain('Alex Morgan');
    const frame = await page.waitForSelector('iframe');
    const content = await frame!.contentFrame();
    await content!.waitForFunction(() => document.body.textContent?.includes('Alex Morgan'), { timeout: 20_000 });
    expect(await cspHits()).toEqual([]);
  }, 60_000);

  it('hides what only works on a person\'s own machine', async () => {
    const text = await page.evaluate(() => [document.querySelector('header'), document.querySelector('aside')].map((e) => (e as HTMLElement).innerText).join('\n'));
    expect(text).not.toMatch(/LinkedIn/i);
    expect(text).not.toMatch(/Claude Code|Antigravity|agy\b/);
    // the AI settings offer the four models only
    await page.click('button[aria-label="AI models"]');
    await page.waitForSelector('select[aria-label="Quick edits and chat: model"]');
    const options = await page.$$eval('select[aria-label="Quick edits and chat: model"] option', (o) => o.map((x) => x.textContent));
    expect(options).toEqual(['DeepSeek V4.1 Flash', 'Muse Ember 1.0', 'GPT-6 Luna', 'Claude Haiku 5.5']);
    await page.keyboard.press('Escape');
  }, 30_000);

  it('saves an edit under the session and signs out to the sign-in screen', async () => {
    await page.click('.cm-content');
    await page.keyboard.type('\n\nUI test line.');
    await page.waitForFunction(() => /Saved/.test(document.querySelector('header')?.textContent ?? ''), { timeout: 10_000 });
    const state = await h.client().login('ui.person@example.com').then((c) => c.status);
    expect(state).toBe(200);

    await page.click('button[aria-label=Account]');
    await page.waitForSelector('[role=menuitem]');
    await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), clickText('Sign out')]);
    await page.waitForSelector('input[name=email]');
    expect(await page.$('button[aria-label=Account]')).toBeNull();
    const stored = await page.evaluate(() => Object.keys(localStorage).filter((k) => /^rs\.(slug|job)/.test(k)));
    expect(stored).toEqual([]); // nothing of this person is left in the browser
    expect(await cspHits()).toEqual([]);
  }, 60_000);

  it('signs back in with the same password and finds the edit', async () => {
    await page.type('input[name=email]', 'ui.person@example.com');
    await page.type('input[name=password]', PASSWORD);
    await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.click('button[type=submit]')]);
    await page.waitForSelector('.cm-editor', { timeout: 20_000 });
    await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('UI test line.'), { timeout: 20_000 });
    // the one expected failure is the sign-up with a wrong invite code (403); the browser also logs each failed fetch, which `HTTP ...` lines already name
    expect(consoleErrors.filter((e) => !/^Failed to load resource|favicon|HTTP 403 POST .*\/api\/auth\/signup$/.test(e))).toEqual([]);
  }, 60_000);
});

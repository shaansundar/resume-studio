import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserContext, Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getBrowser } from '../src/node/chrome';
import { startServer, type RunningServer } from '../src/server';

/**
 * Reordering and hiding sections from the outline (and the Typist), in a real Chrome, including what the page preview shows.
 * Needs `pnpm build:web` (skipped when dist/web is missing). It writes only into a temporary folder.
 */
const built = fs.existsSync(path.resolve('dist/web/index.html'));

const MD = `---
name: Pat Lee
headline: Platform engineer
---

## Summary

Builds reliable platforms.

## Experience

### Acme — Engineer
*2020 – 2024 | Remote*

- Cut costs by 30%.

## Projects

### Zebra Tracker — Maintainer

- Wrote the ZEBRAPROJECT notes.

## Education

### State University — B.S. Computer Science
`;

let tmp: string;
let srv: RunningServer;
let ctx: BrowserContext;
let page: Page;
const consoleErrors: string[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const file = () => path.join(tmp, 'resumes', 'outline-test', 'resume.md');
const saved = () => fs.readFileSync(file(), 'utf8');
async function savedWhen(pred: (md: string) => boolean) {
  for (let i = 0; i < 120; i++) {
    if (pred(saved())) return true;
    await sleep(100);
  }
  return false;
}
/** The order of the sections in the file. */
const fileOrder = (md = saved()) => [...md.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
/** The sections in the outline, top to bottom: each has a "Move … up" button. */
const outlineOrder = () => page.$$eval('nav[aria-label=Outline] button[aria-label^="Move "][aria-label$=" up"]', (els) => els.map((e) => e.getAttribute('aria-label')!.replace(/^Move | up$/g, '')));
/** What the page preview shows. */
const previewText = () => page.evaluate(() => (document.querySelector('iframe[title="Resume preview"]') as HTMLIFrameElement | null)?.contentDocument?.body?.innerText ?? '');
async function previewWhen(pred: (t: string) => boolean) {
  for (let i = 0; i < 100; i++) {
    if (pred(await previewText())) return true;
    await sleep(100);
  }
  return false;
}
const out = (label: string) => page.$(`nav[aria-label=Outline] button[aria-label="${label}"]`);
const clickOutline = async (label: string) => {
  const b = await out(label);
  if (!b) throw new Error(`no outline button "${label}"`);
  await b.click();
};
const isDisabled = async (label: string) => (await out(label))!.evaluate((b) => (b as HTMLButtonElement).disabled);

beforeAll(async () => {
  if (!built) return;
  delete process.env.RESUME_MODE;
  delete process.env.OPENCODE_API_KEY;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-outline-ui-'));
  process.env.RESUME_HOME = tmp;
  srv = await startServer({ port: 19_000 + Math.floor(Math.random() * 900) });
  const made = await fetch(`${srv.url}/api/resumes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-rs-token': srv.token },
    body: JSON.stringify({ title: 'Outline test', markdown: MD }),
  });
  if (!made.ok) throw new Error(`could not create the test resume: ${made.status}`);
  ctx = await (await getBrowser()).createBrowserContext();
  page = await ctx.newPage();
  // a wide window: the editor pane is a fraction of the width, and with the outline open it needs room for the Typist cards (else they run under the preview)
  await page.setViewport({ width: 2600, height: 950 });
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  await page.goto(srv.url, { waitUntil: 'load' });
  await page.waitForSelector('.cm-editor', { timeout: 20_000 });
  if ((await page.$eval('button[aria-label="Toggle outline"]', (b) => b.getAttribute('aria-pressed'))) !== 'true') await page.click('button[aria-label="Toggle outline"]'); // the outline is a side panel the person can switch on
  await page.waitForSelector('nav[aria-label=Outline] button[aria-label="Move Projects up"]', { timeout: 20_000 });
  await previewWhen((t) => t.includes('ZEBRAPROJECT'));
}, 90_000);
afterAll(async () => {
  await ctx?.close().catch(() => {});
  await srv?.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

describe.skipIf(!built)('ordering sections from the outline', () => {
  it('lists the sections, and the first cannot move up nor the last move down', async () => {
    expect(await outlineOrder()).toEqual(['Summary', 'Experience', 'Projects', 'Education']);
    expect(await isDisabled('Move Summary up')).toBe(true);
    expect(await isDisabled('Move Summary down')).toBe(false);
    expect(await isDisabled('Move Education down')).toBe(true);
    expect(await isDisabled('Move Education up')).toBe(false);
  }, 30_000);

  it('moves a section up and down, the file and the outline follow, and the section goes with its content', async () => {
    await clickOutline('Move Projects up');
    expect(await savedWhen((md) => fileOrder(md).join() === 'Summary,Projects,Experience,Education')).toBe(true);
    expect(await outlineOrder()).toEqual(['Summary', 'Projects', 'Experience', 'Education']);
    expect(saved()).toMatch(/## Projects\n\n### Zebra Tracker — Maintainer\n\n- Wrote the ZEBRAPROJECT notes\.\n\n## Experience/); // content moved with it
    await clickOutline('Move Projects down');
    expect(await savedWhen((md) => fileOrder(md).join() === 'Summary,Experience,Projects,Education')).toBe(true);
    expect(saved()).toBe(MD); // moving there and back leaves the file exactly as it was
  }, 30_000);
});

describe.skipIf(!built)('hiding sections', () => {
  it('hides a section: the file keeps it and lists its name, the outline dims it, and the preview drops it', async () => {
    expect(await previewWhen((t) => t.includes('ZEBRAPROJECT'))).toBe(true);
    await clickOutline('Hide Projects from the resume');
    expect(await savedWhen((md) => md.includes('hidden:\n  - Projects\n'))).toBe(true);
    expect(saved()).toContain('- Wrote the ZEBRAPROJECT notes.'); // never deleted
    expect(await out('Show Projects on the resume')).not.toBeNull();
    expect(await out('Hide Projects from the resume')).toBeNull();
    expect(await previewWhen((t) => !t.includes('ZEBRAPROJECT') && t.includes('State University'))).toBe(true);
    expect(await previewText()).not.toContain('Zebra Tracker');
  }, 30_000);

  it('a hidden section can still be moved, and stays hidden', async () => {
    await clickOutline('Move Projects up');
    expect(await savedWhen((md) => fileOrder(md).join() === 'Summary,Projects,Experience,Education')).toBe(true);
    expect(saved()).toContain('hidden:\n  - Projects\n');
    expect(await out('Show Projects on the resume')).not.toBeNull();
    expect(await previewText()).not.toContain('ZEBRAPROJECT');
    await clickOutline('Move Projects down');
    expect(await savedWhen((md) => fileOrder(md).join() === 'Summary,Experience,Projects,Education')).toBe(true);
  }, 30_000);

  it('the Typist shows it as hidden and offers the same switch', async () => {
    await page.click('button[role=radio][title^="Fields"]'); // the Typist view
    await page.waitForSelector('section[aria-label="Section: Projects"]');
    expect(await page.$eval('section[aria-label="Section: Projects"]', (e) => e.textContent)).toContain('Hidden');
    expect(await page.$('section[aria-label="Section: Summary"] button[aria-label="Hide section from the resume"]')).not.toBeNull();
    await page.click('section[aria-label="Section: Projects"] button[aria-label="Show section on the resume"]');
    expect(await savedWhen((md) => !md.includes('hidden:'))).toBe(true);
    expect(await previewWhen((t) => t.includes('ZEBRAPROJECT'))).toBe(true);
    await page.click('section[aria-label="Section: Education"] button[aria-label="Hide section from the resume"]');
    expect(await savedWhen((md) => md.includes('hidden:\n  - Education\n'))).toBe(true);
    expect(await previewWhen((t) => !t.includes('State University'))).toBe(true);
  }, 30_000);

  it('renaming a hidden section in the Typist keeps it hidden', async () => {
    const heading = 'section[aria-label="Section: Education"] input[aria-label="Section heading"]';
    await page.click(heading, { count: 3 });
    await page.keyboard.type('Schooling');
    await page.keyboard.press('Tab');
    expect(await savedWhen((md) => md.includes('## Schooling'))).toBe(true);
    expect(saved()).toContain('hidden:\n  - Schooling\n');
    expect(saved()).not.toContain('- Education');
    expect(await previewText()).not.toContain('State University');
  }, 30_000);

  it('removing a hidden section leaves no stale name behind', async () => {
    await page.click('section[aria-label="Section: Schooling"] button[aria-label="Remove section"]');
    expect(await savedWhen((md) => !md.includes('## Schooling'))).toBe(true);
    expect(saved()).not.toContain('hidden:');
  }, 30_000);

  it('undo brings it back, as one step', async () => {
    await page.keyboard.down('Meta');
    await page.keyboard.press('KeyZ');
    await page.keyboard.up('Meta');
    expect(await savedWhen((md) => md.includes('## Schooling') && md.includes('hidden:\n  - Schooling\n'))).toBe(true);
  }, 30_000);

  it('logged no console errors', () => {
    expect(consoleErrors.filter((e) => !/^Failed to load resource|favicon/.test(e))).toEqual([]);
  });
});

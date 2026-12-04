import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserContext, Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getBrowser } from '../src/node/chrome';
import { startServer, type RunningServer } from '../src/server';

/**
 * Skill groups in the Typist view, in a real Chrome: click a tag to edit it, and put the groups in the order you want.
 * Needs `pnpm build:web` (skipped when dist/web is missing). It writes only into a temporary folder.
 */
const built = fs.existsSync(path.resolve('dist/web/index.html'));

const MD = `---
name: Alex Morgan
headline: Consultant
---

## Skills

- **Tools:** **Git**, Docker (Compose, Swarm), SQL
- **Data:** Python, R
- **Soft:** Writing, Public speaking
`;

let tmp: string;
let srv: RunningServer;
let ctx: BrowserContext;
let page: Page;
const consoleErrors: string[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The test resume's own file (the app also makes a sample resume of its own on first run, so never "the first one"). */
const resumeFile = () => path.join(tmp, 'resumes', 'typist-test', 'resume.md');
const saved = () => fs.readFileSync(resumeFile(), 'utf8');
/** The file on disk reaches this state (saves are debounced). */
async function savedWhen(pred: (md: string) => boolean) {
  for (let i = 0; i < 120; i++) {
    if (pred(saved())) return true;
    await sleep(100);
  }
  return false;
}
/** The tags shown in group k (1-based), in order. */
const tags = (k: number) =>
  page.evaluate(
    (n) => [...document.querySelector(`input[aria-label="Skill group ${n} skills"]`)!.parentElement!.querySelectorAll('button[aria-label^="Edit "]')].map((b) => b.textContent),
    k,
  );
const groupNames = () => page.$$eval('input[aria-label^="Skill group"][aria-label$=" name"]', (els) => els.map((e) => (e as HTMLInputElement).value));
const editBox = (name: string) => `input[aria-label="Edit ${name}"]`;
const chip = (name: string) => `button[aria-label="Edit ${name}"]`;
const active = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'));

beforeAll(async () => {
  if (!built) return;
  delete process.env.RESUME_MODE;
  delete process.env.OPENCODE_API_KEY;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-typist-ui-'));
  process.env.RESUME_HOME = tmp;
  srv = await startServer({ port: 19_000 + Math.floor(Math.random() * 900) });
  const made = await fetch(`${srv.url}/api/resumes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-rs-token': srv.token },
    body: JSON.stringify({ title: 'Typist test', markdown: MD }),
  });
  if (!made.ok) throw new Error(`could not create the test resume: ${made.status}`);
  ctx = await (await getBrowser()).createBrowserContext();
  page = await ctx.newPage();
  await page.setViewport({ width: 1500, height: 950 }); // a desktop window: at the default size the preview pane overlaps the editor
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  await page.goto(srv.url, { waitUntil: 'load' });
  await page.waitForSelector('.cm-editor', { timeout: 20_000 });
  await page.click('button[role=radio][title^="Fields"]'); // the Typist view
  await page.waitForSelector('[aria-label="Skill groups"]', { timeout: 20_000 });
}, 90_000);
afterAll(async () => {
  await ctx?.close().catch(() => {});
  await srv?.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

describe.skipIf(!built)('editing a skill tag by clicking it', () => {
  it('opens the tag as a box with its text selected, and Enter saves the new text', async () => {
    expect(await tags(1)).toEqual(['Git', 'Docker (Compose, Swarm)', 'SQL']);
    await page.click(chip('SQL'));
    await page.waitForSelector(editBox('SQL'));
    expect(await active()).toBe('Edit SQL');
    expect(await page.$eval(editBox('SQL'), (e) => (e as HTMLInputElement).value.slice((e as HTMLInputElement).selectionStart!, (e as HTMLInputElement).selectionEnd!))).toBe('SQL');
    await page.keyboard.type('PostgreSQL');
    await page.keyboard.press('Enter');
    expect(await savedWhen((md) => md.includes('- **Tools:** **Git**, Docker (Compose, Swarm), PostgreSQL'))).toBe(true);
    expect(await tags(1)).toEqual(['Git', 'Docker (Compose, Swarm)', 'PostgreSQL']);
    expect(await page.$(editBox('PostgreSQL'))).toBeNull(); // the box closed
    expect(await active()).toBe('Skill group 1 skills'); // and the caret went back to the add box
    expect(saved()).toContain('- **Data:** Python, R'); // nothing else moved
  }, 30_000);

  it('Escape puts the tag back and writes nothing', async () => {
    const before = saved();
    await page.click(chip('Python'));
    await page.waitForSelector(editBox('Python'));
    await page.keyboard.type('junk');
    await page.keyboard.press('Escape');
    expect(await page.$(editBox('Python'))).toBeNull();
    expect(await tags(2)).toEqual(['Python', 'R']);
    await sleep(1_200); // longer than the save delay
    expect(saved()).toBe(before);
  }, 30_000);

  it('a tag with formatting is edited as markdown, so the bold survives', async () => {
    await page.click(chip('Git'));
    await page.waitForSelector(editBox('Git'));
    expect(await page.$eval(editBox('Git'), (e) => (e as HTMLInputElement).value)).toBe('**Git**');
    await page.keyboard.press('End');
    await page.keyboard.type(' and GitHub');
    await page.keyboard.press('Enter');
    expect(await savedWhen((md) => md.includes('- **Tools:** **Git** and GitHub, Docker (Compose, Swarm), PostgreSQL'))).toBe(true);
  }, 30_000);

  it('a comma while editing makes two tags', async () => {
    await page.click(chip('R'));
    await page.waitForSelector(editBox('R'));
    await page.keyboard.type('R, Julia');
    await page.keyboard.press('Enter');
    expect(await savedWhen((md) => md.includes('- **Data:** Python, R, Julia'))).toBe(true);
    expect(await tags(2)).toEqual(['Python', 'R', 'Julia']);
  }, 30_000);

  it('clearing a tag and pressing Enter removes it', async () => {
    await page.click(chip('Python'));
    await page.waitForSelector(editBox('Python'));
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Enter');
    expect(await savedWhen((md) => md.includes('- **Data:** R, Julia'))).toBe(true);
    expect(await tags(2)).toEqual(['R', 'Julia']);
  }, 30_000);

  it('clicking away saves the edit', async () => {
    await page.click(chip('Writing'));
    await page.waitForSelector(editBox('Writing'));
    await page.keyboard.type('Writing well');
    await page.click('input[aria-label="Skill group 3 skills"]');
    expect(await savedWhen((md) => md.includes('- **Soft:** Writing well, Public speaking'))).toBe(true);
    expect(await page.$(editBox('Writing well'))).toBeNull();
  }, 30_000);

  it('opening a tag and leaving it as it was writes nothing', async () => {
    const before = saved();
    await page.click(chip('Public speaking'));
    await page.waitForSelector(editBox('Public speaking'));
    await page.click('input[aria-label="Skill group 1 skills"]');
    await sleep(1_200);
    expect(saved()).toBe(before);
  }, 30_000);
});

describe.skipIf(!built)('ordering skill groups', () => {
  const arrows = (label: string) => page.$$(`button[aria-label="${label}"]`);

  it('moves a group down and up, and the file follows', async () => {
    expect(await groupNames()).toEqual(['Tools', 'Data', 'Soft']);
    await (await arrows('Move group down'))[0]!.click();
    expect(await savedWhen((md) => md.indexOf('**Data:**') < md.indexOf('**Tools:**'))).toBe(true);
    expect(await groupNames()).toEqual(['Data', 'Tools', 'Soft']);
    expect(await tags(2)).toEqual(['Git and GitHub', 'Docker (Compose, Swarm)', 'PostgreSQL']); // the tags went with their group

    await (await arrows('Move group up'))[1]!.click();
    expect(await savedWhen((md) => md.indexOf('**Tools:**') < md.indexOf('**Data:**'))).toBe(true);
    expect(await groupNames()).toEqual(['Tools', 'Data', 'Soft']);
  }, 30_000);

  it('cannot move the first group up or the last group down', async () => {
    const ups = await arrows('Move group up');
    const downs = await arrows('Move group down');
    expect(await ups[0]!.evaluate((b) => (b as HTMLButtonElement).disabled)).toBe(true);
    expect(await ups[1]!.evaluate((b) => (b as HTMLButtonElement).disabled)).toBe(false);
    expect(await downs.at(-1)!.evaluate((b) => (b as HTMLButtonElement).disabled)).toBe(true);
  }, 30_000);

  it('a move is one undo step', async () => {
    await (await arrows('Move group down'))[1]!.click(); // Tools, Soft, Data
    expect(await groupNames()).toEqual(['Tools', 'Soft', 'Data']);
    await page.click('input[aria-label="Skill group 1 skills"]');
    await page.keyboard.down('Meta');
    await page.keyboard.press('KeyZ');
    await page.keyboard.up('Meta');
    await page.waitForFunction(() => [...document.querySelectorAll('input[aria-label$=" name"]')].map((e) => (e as HTMLInputElement).value).join() === 'Tools,Data,Soft', { timeout: 10_000 });
    expect(await groupNames()).toEqual(['Tools', 'Data', 'Soft']);
  }, 30_000);

  it('logged no console errors', async () => {
    expect(consoleErrors.filter((e) => !/^Failed to load resource|favicon/.test(e))).toEqual([]);
  });
});

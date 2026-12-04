import fs from 'node:fs';
import puppeteer, { type Browser } from 'puppeteer-core';
import { helperEnv } from './env';

const CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

export function findChrome(): string {
  const fromEnv = process.env.CHROME_PATH;
  if (fromEnv) {
    if (!fs.existsSync(fromEnv)) throw new Error(`CHROME_PATH points to ${fromEnv}, which does not exist.`);
    return fromEnv;
  }
  const found = CANDIDATES.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error('Could not find Chrome or Chromium. Install Google Chrome, or set CHROME_PATH to a Chromium-based browser executable.');
  }
  return found;
}

/**
 * Chrome's own sandbox needs kernel features a container usually lacks, so the hosted image sets
 * CHROME_NO_SANDBOX=1. The page is then locked down instead (see `lockDownPage`): no network, no
 * unsafe design CSS, a fresh context per render.
 */
export function chromeArgs(env: NodeJS.ProcessEnv = process.env): string[] {
  const args = [
    '--font-render-hinting=none',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-dev-shm-usage',
    '--disable-extensions',
    '--disable-background-networking',
  ];
  if (env.CHROME_NO_SANDBOX === '1') args.push('--no-sandbox', '--disable-setuid-sandbox');
  return args;
}

let browserPromise: Promise<Browser> | null = null;

/** One warm headless Chrome shared by every export (launch ~0.5s, render ~0.1s). */
export function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = puppeteer
      .launch({
        executablePath: findChrome(),
        headless: true,
        args: chromeArgs(),
        env: helperEnv() ?? process.env, // hosted: no secrets in the browser's environment
      })
      .then((b) => {
        b.on('disconnected', () => {
          browserPromise = null;
        });
        return b;
      })
      .catch((e) => {
        browserPromise = null;
        throw e;
      });
  }
  return browserPromise;
}

export async function closeBrowser(): Promise<void> {
  const p = browserPromise;
  browserPromise = null;
  if (p) await (await p).close().catch(() => {});
}

process.once('exit', () => {
  void closeBrowser();
});

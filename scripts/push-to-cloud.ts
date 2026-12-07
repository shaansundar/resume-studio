/**
 * Copy the resumes on this machine into your account on a hosted Resume Studio.
 *
 *   pnpm tsx scripts/push-to-cloud.ts --email you@example.com [--url https://your-app.up.railway.app] [--home ~/Resumes] [--dry-run]
 *
 * It signs in the way the web page does (it asks for your password, hidden, and sends it only to that site), then creates each resume
 * with its design choice and tweaks, job description, cover letter and link to its master. It never overwrites or deletes anything:
 * a resume whose title already exists in the cloud is skipped, so running it twice is safe. It does not create the account (do that on
 * the site, with your invite code), and it leaves settings.json, saved versions and exports behind.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export interface PushOptions {
  /** The site, e.g. https://resume-copilot.up.railway.app */
  base: string;
  email: string;
  password: string;
  /** The Resume Studio folder to read (default ~/Resumes). */
  home?: string;
  /** Read and report; contact nothing. */
  dryRun?: boolean;
  log?: (line: string) => void;
}

export interface PushResult {
  created: string[];
  skipped: string[];
  failed: Array<{ title: string; why: string }>;
  designs: string[];
}

interface LocalResume {
  slug: string;
  title: string;
  markdown: string;
  meta: { designId?: string; designOverrides?: Record<string, unknown>; elementOverrides?: Record<string, unknown>; parentSlug?: string };
  job?: string;
  coverLetter?: string;
}

const text = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : undefined);
const json = (f: string) => {
  const t = text(f);
  return t ? (JSON.parse(t) as Record<string, any>) : undefined;
};

export function readLocal(home: string): { resumes: LocalResume[]; designs: Array<{ id: string; design: unknown }> } {
  const resumes: LocalResume[] = [];
  const dir = path.join(home, 'resumes');
  for (const slug of fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []) {
    const markdown = text(path.join(dir, slug, 'resume.md'));
    if (markdown === undefined) continue;
    const meta = json(path.join(dir, slug, 'meta.json')) ?? {};
    resumes.push({
      slug,
      title: String(meta.title || slug).slice(0, 100),
      markdown,
      meta,
      job: text(path.join(dir, slug, 'job.md')),
      coverLetter: text(path.join(dir, slug, 'cover-letter.md')),
    });
  }
  // masters before the variants made from them, so a variant can point at its master's new address
  resumes.sort((a, b) => Number(!!a.meta.parentSlug) - Number(!!b.meta.parentSlug));
  const designs: Array<{ id: string; design: unknown }> = [];
  const dd = path.join(home, 'designs');
  for (const id of fs.existsSync(dd) ? fs.readdirSync(dd).sort() : []) {
    const design = json(path.join(dd, id, 'design.json'));
    if (design) designs.push({ id, design });
  }
  return { resumes, designs };
}

class PushError extends Error {}

export async function pushToCloud(o: PushOptions): Promise<PushResult> {
  const log = o.log ?? (() => {});
  const base = o.base.replace(/\/+$/, '');
  const local = readLocal(o.home ?? path.join(os.homedir(), 'Resumes'));
  const result: PushResult = { created: [], skipped: [], failed: [], designs: [] };
  log(`Found ${local.resumes.length} resume${local.resumes.length === 1 ? '' : 's'}${local.designs.length ? ` and ${local.designs.length} custom design${local.designs.length === 1 ? '' : 's'}` : ''} to copy.`);
  if (o.dryRun) {
    for (const r of local.resumes) log(`  would copy: ${r.title}${r.job ? ' (with its job description)' : ''}${r.meta.parentSlug ? ` (a variant of ${r.meta.parentSlug})` : ''}`);
    for (const d of local.designs) log(`  would copy design: ${d.id}`);
    return result;
  }

  let cookie = '';
  const api = async (method: string, p: string, body?: unknown) => {
    // the site only accepts changes that say they come from itself
    const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', origin: base, ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const raw = await res.text();
    let data: any;
    try {
      data = JSON.parse(raw);
    } catch {
      data = { message: raw.slice(0, 200) };
    }
    return { status: res.status, ok: res.ok, data, res };
  };

  const login = await api('POST', '/api/auth/login', { email: o.email, password: o.password });
  if (login.status === 401) throw new PushError(`${base} does not know that email and password. If you have not made the account yet, sign up on the site first (it needs your invite code), then run this again.`);
  if (login.status === 429) throw new PushError(`${base} says too many sign-in attempts. ${login.data.message ?? 'Wait a while and try again.'}`);
  if (!login.ok) throw new PushError(`Sign-in failed (${login.status}): ${login.data.message ?? login.data.error ?? 'unknown error'}`);
  cookie = login.res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  if (!cookie) throw new PushError('Signed in, but the site sent no session. Nothing was copied.');
  log(`Signed in as ${o.email}.`);

  const state = await api('GET', '/api/state');
  if (!state.ok) throw new PushError(`Could not read your cloud library (${state.status}).`);
  const existingByTitle = new Map<string, string>((state.data.resumes as Array<{ slug: string; title: string }>).map((r) => [r.title, r.slug]));
  const existingDesigns = new Set<string>((state.data.designs as Array<{ id: string }>).map((d) => d.id));

  for (const d of local.designs) {
    if (existingDesigns.has(d.id)) continue;
    const put = await api('PUT', `/api/designs/${encodeURIComponent(d.id)}`, { design: d.design });
    if (put.ok) {
      result.designs.push(d.id);
      log(`  design copied: ${d.id}`);
    } else {
      result.failed.push({ title: `design ${d.id}`, why: put.data.message ?? put.data.error ?? String(put.status) });
      log(`  design NOT copied: ${d.id} (${put.data.message ?? put.status})`);
    }
  }

  const newSlug = new Map<string, string>(); // local slug -> slug in the cloud
  for (const r of local.resumes) {
    const there = existingByTitle.get(r.title);
    if (there) {
      newSlug.set(r.slug, there);
      result.skipped.push(r.title);
      log(`  skipped (already there): ${r.title}`);
      continue;
    }
    const made = await api('POST', '/api/resumes', { title: r.title, markdown: r.markdown, designId: r.meta.designId, ...(r.job ? { job: r.job } : {}) });
    if (!made.ok) {
      result.failed.push({ title: r.title, why: made.data.message ?? made.data.error ?? String(made.status) });
      log(`  FAILED: ${r.title} (${made.data.message ?? made.data.error ?? made.status})`);
      continue;
    }
    const bundle = made.data.bundle as { slug: string; hash: string };
    newSlug.set(r.slug, bundle.slug);
    const parent = r.meta.parentSlug ? newSlug.get(r.meta.parentSlug) : undefined;
    // The whole meta, never a part of it: the save route fills any key it is not sent with its default (designId becomes "classic").
    const meta = {
      designId: r.meta.designId ?? 'classic',
      designOverrides: r.meta.designOverrides ?? {},
      elementOverrides: r.meta.elementOverrides ?? {},
      ...(parent ? { parentSlug: parent } : {}),
    };
    const tweaked = Object.keys(meta.designOverrides).length > 0 || Object.keys(meta.elementOverrides).length > 0 || !!parent;
    if (tweaked || r.coverLetter) {
      const saved = await api('PUT', `/api/resumes/${encodeURIComponent(bundle.slug)}`, { baseHash: bundle.hash, ...(tweaked ? { meta } : {}), ...(r.coverLetter ? { coverLetter: r.coverLetter } : {}) });
      if (!saved.ok) {
        result.failed.push({ title: r.title, why: `created, but its design tweaks and cover letter were not saved: ${saved.data.message ?? saved.data.error ?? saved.status}` });
        log(`  PARTLY copied: ${r.title} (${saved.data.message ?? saved.data.error ?? saved.status})`);
        continue;
      }
    }
    result.created.push(r.title);
    log(`  copied: ${r.title}`);
  }
  log(`Done: ${result.created.length} copied, ${result.skipped.length} skipped, ${result.failed.length} failed. Open ${base}`);
  return result;
}

// ---- command line ------------------------------------------------------------------------------------------------------------

/**
 * What was really typed. Some terminals wrap pasted text in escape markers (ESC [ 200 ~ ... ESC [ 201 ~), and arrow keys send escape sequences too;
 * none of that is part of a password, and left in it would make a correct password fail.
 */
export const stripEscapes = (s: string): string => s.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');

/** Read a line from the keyboard without showing it. */
function askHidden(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) throw new PushError('Run this in a terminal window, so it can ask for your password without showing it.');
  process.stdout.write(prompt);
  return new Promise((resolve) => {
    let typed = '';
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    const onData = (chunk: string) => {
      for (const ch of stripEscapes(chunk)) {
        if (ch === '\r' || ch === '\n') {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off('data', onData);
          process.stdout.write('\n');
          return resolve(typed);
        }
        if (ch === '\u0003') (process.stdout.write('\n'), process.exit(130)); // ctrl-c
        else if (ch === '\u007f' || ch === '\b') typed = typed.slice(0, -1);
        else typed += ch;
      }
    };
    process.stdin.on('data', onData);
  });
}

function parseArgs(argv: string[]) {
  const get = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    email: get('email'),
    url: get('url') ?? 'https://resume-copilot.up.railway.app',
    home: get('home')?.replace(/^~(?=$|\/)/, os.homedir()),
    dryRun: argv.includes('--dry-run'),
  };
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  if (!a.email) throw new PushError('Say which account: --email you@example.com');
  const password = a.dryRun ? '' : await askHidden(`Password for ${a.email} on ${a.url}: `);
  if (!a.dryRun) console.log(`(read ${[...password].length} characters)`); // so you can tell a mistyped or truncated paste; never the password itself
  const r = await pushToCloud({ base: a.url, email: a.email, password, home: a.home, dryRun: a.dryRun, log: (l) => console.log(l) });
  if (r.failed.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e instanceof PushError ? e.message : e);
    process.exit(1);
  });
}

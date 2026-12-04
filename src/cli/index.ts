import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Command } from 'commander';
import { z } from 'zod';
import { DesignSchema } from '../core/design/schema';
import { clampDesign, lintDesign } from '../core/design/bounds';
import { parseResume } from '../core/format/parse';
import { lintResume, summarizeFindings } from '../core/ats/lint';
import { REPO_ROOT, resumeHome } from '../node/paths';
import { isHosted } from '../node/mode';
import { getDesign, isValidId, listDesigns, userDesignsDir } from '../node/designs';
import { EXPORT_FORMATS, ExportBlockedError, exportResume, previewPages, type ExportFormat } from '../node/export';
import { closeBrowser } from '../node/chrome';
import { createResume, ensureHome, getResume, listResumes, resolveDesign, seedIfEmpty } from '../node/store';

const program = new Command('resume').description('Resume Studio: files in ~/Resumes, an app on 127.0.0.1:8891, and tools for Claude Code.');

const die = (msg: string): never => {
  console.error(msg);
  process.exit(1);
};

program
  .command('serve')
  .description('Start the app (http://127.0.0.1:8891)')
  .option('--dev', 'Vite dev mode with hot reload')
  .option('-p, --port <n>', 'port', (v) => Number(v))
  .option('--host <address>', 'address to listen on (local default 127.0.0.1; hosted default 0.0.0.0)')
  .action(async (o: { dev?: boolean; port?: number; host?: string }) => {
    const { startServer } = await import('../server');
    const s = await startServer({ dev: o.dev, port: o.port, host: o.host });
    console.log(isHosted() ? `Resume Studio (hosted)  listening on port ${s.port}` : `Resume Studio  ${s.url}\nFiles          ${resumeHome()}`);
    const stop = async () => { await s.close(); process.exit(0); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });

program
  .command('list')
  .description('List resumes')
  .option('--json', 'machine-readable')
  .action((o: { json?: boolean }) => {
    seedIfEmpty();
    const rows = listResumes();
    if (o.json) return console.log(JSON.stringify(rows, null, 2));
    for (const r of rows) console.log(`${r.slug.padEnd(32)} ${r.designId.padEnd(14)} ${r.title}`);
  });

program
  .command('new <title>')
  .description('Create a resume (sample content, or --from a markdown file)')
  .option('--from <file>', 'markdown file to start from')
  .option('--design <id>', 'design id', 'classic')
  .action((title: string, o: { from?: string; design: string }) => {
    ensureHome();
    if (!getDesign(o.design)) die(`Unknown design "${o.design}". Try: ${listDesigns().map((d) => d.id).join(', ')}`);
    const markdown = o.from ? fs.readFileSync(path.resolve(o.from), 'utf8') : undefined;
    const b = createResume({ title, markdown, designId: o.design });
    console.log(`${b.slug}  ->  ${path.join(resumeHome(), 'resumes', b.slug, 'resume.md')}`);
  });

program
  .command('export <slug> <format>')
  .description(`Export (${EXPORT_FORMATS.join(', ')}); prints the ATS report`)
  .option('-o, --out <path>', 'output file or directory (default: current directory)')
  .option('--force', 'export even if the linter reports errors')
  .action(async (slug: string, format: string, o: { out?: string; force?: boolean }) => {
    if (!EXPORT_FORMATS.includes(format as ExportFormat)) die(`Format must be one of: ${EXPORT_FORMATS.join(', ')}`);
    try {
      const r = await exportResume(slug, format as ExportFormat, { force: o.force });
      let target = path.resolve(o.out ?? '.');
      if (fs.existsSync(target) && fs.statSync(target).isDirectory()) target = path.join(target, r.filename);
      else if (!path.extname(target)) { fs.mkdirSync(target, { recursive: true }); target = path.join(target, r.filename); }
      fs.writeFileSync(target, r.data);
      console.log(`wrote ${target}${r.pageCount ? `  (${r.pageCount} page${r.pageCount > 1 ? 's' : ''})` : ''}`);
      if (r.ats) console.log(`ATS round-trip: ${r.ats.pass ? 'PASS' : 'FAIL'}  score ${(r.ats.score * 100).toFixed(1)}%`);
      for (const f of r.findings.filter((x) => x.severity !== 'info')) console.log(`  ${f.severity.toUpperCase().padEnd(7)} ${f.message}`);
    } catch (e) {
      if (e instanceof ExportBlockedError) {
        console.error('Export blocked:');
        for (const f of e.findings.filter((x) => x.severity === 'error')) console.error(`  ${f.message}`);
        console.error('Fix these, or pass --force.');
        process.exitCode = 1;
      } else throw e;
    } finally {
      await closeBrowser();
    }
  });

program
  .command('lint <slug>')
  .description('Content + ATS lint for a resume')
  .option('--json', 'machine-readable')
  .action((slug: string, o: { json?: boolean }) => {
    const b = getResume(slug);
    const { design } = resolveDesign(b);
    const findings = lintResume(parseResume(b.markdown), design, { isCv: design.runningHeader.enabled });
    if (o.json) return console.log(JSON.stringify(findings, null, 2));
    { const t = summarizeFindings(findings); console.log(typeof t === 'string' ? t : `${t.errors} errors, ${t.warnings} warnings, ${t.infos} info`); }
    for (const f of findings) console.log(`  ${f.severity.toUpperCase().padEnd(7)} ${f.message}`);
    if (findings.some((f) => f.severity === 'error')) process.exitCode = 1;
  });

program
  .command('preview <slug>')
  .description('Render page PNGs of the resume (so you or Claude can look at them)')
  .option('-o, --out <dir>', 'output directory', 'preview')
  .option('--scale <n>', 'pixel density', (v) => Number(v), 1.5)
  .action(async (slug: string, o: { out: string; scale: number }) => {
    try {
      const { png, pageCount } = await previewPages(slug, o.scale);
      fs.mkdirSync(o.out, { recursive: true });
      png.forEach((buf, i) => {
        const f = path.resolve(o.out, `${slug}-p${i + 1}.png`);
        fs.writeFileSync(f, buf);
        console.log(f);
      });
      console.log(`${pageCount} page(s)`);
    } finally {
      await closeBrowser();
    }
  });

const design = program.command('design').description('Designs: list, scaffold, validate, schema');

design.command('list').action(() => {
  for (const d of listDesigns()) console.log(`${d.id.padEnd(16)} ${d.builtin ? 'built-in' : 'yours   '}  ${d.design.name}`);
});

design
  .command('new <id>')
  .description('Scaffold <your designs folder>/<id>/design.json from an existing design')
  .option('--from <id>', 'design to copy', 'classic')
  .action((id: string, o: { from: string }) => {
    if (!isValidId(id)) die('Design ids use lowercase letters, numbers and dashes.');
    const src = getDesign(o.from) ?? die(`Unknown design "${o.from}".`);
    const dir = path.join(userDesignsDir(), id);
    if (fs.existsSync(dir)) die(`${dir} already exists.`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'design.json'), JSON.stringify({ ...src.design, name: id }, null, 2));
    console.log(path.join(dir, 'design.json'));
  });

design
  .command('validate <idOrFile>')
  .description('Schema + ATS lint for a design')
  .action((idOrFile: string) => {
    let raw: unknown;
    if (fs.existsSync(idOrFile)) raw = JSON.parse(fs.readFileSync(idOrFile, 'utf8'));
    else raw = (getDesign(idOrFile) ?? die(`No design or file "${idOrFile}".`)).design;
    const parsed = DesignSchema.safeParse(raw);
    if (!parsed.success) {
      for (const i of parsed.error.issues) console.log(`  ERROR   ${i.path.join('.')}: ${i.message}`);
      process.exit(1);
    }
    const { design: d, changes } = clampDesign(parsed.data);
    for (const c of changes) console.log(`  CLAMP   ${c.path}: ${c.from} -> ${c.to}`);
    const findings = lintDesign(d);
    for (const f of findings) console.log(`  ${f.severity.toUpperCase().padEnd(7)} ${f.message}`);
    const bad = findings.some((f) => f.severity === 'error');
    console.log(bad ? 'NOT ATS-safe' : 'OK');
    if (bad) process.exitCode = 1;
  });

design
  .command('schema')
  .description('JSON Schema for design.json')
  .action(() => console.log(JSON.stringify(z.toJSONSchema(DesignSchema, { io: 'input' }), null, 2)));

program
  .command('mcp')
  .description('Run the MCP server on stdio (for Claude Code)')
  .action(async () => {
    await import('../mcp/server');
  });

program
  .command('mcp-config')
  .description('Print the command that registers the MCP server with Claude Code (nothing is changed)')
  .action(() => {
    const bin = path.join(REPO_ROOT, 'bin', 'resume-mcp.mjs');
    console.log(`claude mcp add --scope user resume-studio -- ${process.execPath} ${bin}`);
    console.error('This repo already has a project-scoped .mcp.json; the command above makes it available from every folder.');
  });

program
  .command('service')
  .description('Always-on service helpers')
  .command('print-plist')
  .description('Print a LaunchAgent plist (nothing is installed; the install steps are printed to stderr)')
  .action(() => {
    const label = 'local.resume-studio';
    const bin = path.join(REPO_ROOT, 'bin', 'resume.mjs');
    const logs = path.join(os.homedir(), 'Library', 'Logs', 'resume-studio.log');
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key>
  <array><string>${process.execPath}</string><string>${bin}</string><string>serve</string></array>
  <key>WorkingDirectory</key><string>${REPO_ROOT}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${logs}</string>
  <key>StandardErrorPath</key><string>${logs}</string>
</dict>
</plist>
`;
    console.log(plist);
    console.error(`To install (your call, nothing was changed):
  resume service print-plist > ~/Library/LaunchAgents/${label}.plist
  launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/${label}.plist
To remove:
  launchctl bootout gui/$(id -u)/${label} && rm ~/Library/LaunchAgents/${label}.plist`);
  });

// ---- hosted mode: accounts and the AI provider ---------------------------------------------------------------------
// Run these inside the deployed service (for example `railway ssh`), where DATABASE_URL and the data folder are set.

async function withAccounts<T>(fn: (db: import('../server/auth/db').Db, admin: typeof import('../server/auth/admin')) => Promise<T>): Promise<T> {
  if (!isHosted()) die('These commands manage a hosted deployment. Set RESUME_MODE=hosted (the Docker image does) and DATABASE_URL.');
  if (!process.env.DATABASE_URL) die('DATABASE_URL is not set.');
  const { connectPg } = await import('../server/auth/db');
  const admin = await import('../server/auth/admin');
  const db = await connectPg(process.env.DATABASE_URL!);
  try {
    return await fn(db, admin);
  } catch (e) {
    if (e instanceof admin.AdminError) die(e.message);
    throw e;
  } finally {
    await db.close();
  }
}

const user = program.command('user').description('Hosted accounts: list, create, reset-password, disable, enable');

user
  .command('list')
  .description('List accounts')
  .action(() =>
    withAccounts(async (db, a) => {
      for (const u of await a.adminList(db)) console.log(`${u.disabled ? 'disabled' : 'active  '}  ${u.email}  ${u.id}  last sign-in ${u.last_login_at ? new Date(u.last_login_at).toISOString().slice(0, 16) : 'never'}`);
    }),
  );

user
  .command('create <email>')
  .description('Create an account with a random password (printed once)')
  .action((email: string) =>
    withAccounts(async (db, a) => {
      const r = await a.adminCreate(db, email);
      console.log(`Created ${r.email}\nTemporary password: ${r.password}\nThey can change it under Account after signing in.`);
    }),
  );

user
  .command('reset-password <email>')
  .description('Set a new random password (printed once) and sign that person out everywhere')
  .action((email: string) =>
    withAccounts(async (db, a) => {
      const r = await a.adminResetPassword(db, email);
      console.log(`Reset ${r.email}. Every session ended.\nTemporary password: ${r.password}`);
    }),
  );

for (const [name, disabled] of [['disable', true], ['enable', false]] as const) {
  user
    .command(`${name} <email>`)
    .description(disabled ? 'Block sign-in and end every session (nothing is deleted)' : 'Allow sign-in again')
    .action((email: string) =>
      withAccounts(async (db, a) => {
        const r = await a.adminSetDisabled(db, email, disabled);
        console.log(`${disabled ? 'Disabled' : 'Enabled'} ${r.email}.`);
      }),
    );
}

program
  .command('opencode')
  .description('Check the OpenCode provider with the real key (no database or hosted mode needed)')
  .command('check')
  .description('One tiny request per model and effort, plus a probe that shows whether the gateway reads the effort field at all')
  .option('--model <id>', 'only this model')
  .option('--all-efforts', 'every effort level, not just each model\'s default (prints each reply\'s usage so you can see effort change the work)')
  .action(async (o: { model?: string; allEfforts?: boolean }) => {
    const { OPENCODE_MODELS } = await import('../core/ai-models');
    const { runOpencodeWith, probeEffortField, opencodeConfigured } = await import('../node/ai/opencode');
    if (!opencodeConfigured()) die('OPENCODE_API_KEY is not set.');
    const schema = { type: 'object', properties: { word: { type: 'string' }, note: { type: 'string' } }, required: ['word'], additionalProperties: false };
    const short = (v: unknown) => (v === undefined ? '' : JSON.stringify(v).slice(0, 200));
    let failed = 0;
    for (const m of OPENCODE_MODELS) {
      if (o.model && m.id !== o.model) continue;
      try {
        const p = await probeEffortField(m.id);
        if (!p.read) failed++;
        console.log(`${p.read ? 'ok  ' : 'WARN'} ${m.id.padEnd(22)} ${m.wire.padEnd(17)} invalid effort -> HTTP ${p.status} ${p.read ? '(the field is read)' : '(effort is likely IGNORED: the picker would do nothing)'} ${p.detail}`);
      } catch (e) {
        failed++;
        console.log(`FAIL ${m.id.padEnd(22)} ${m.wire.padEnd(17)} effort probe: ${(e as Error).message}`);
      }
      for (const effort of o.allEfforts ? m.efforts : [m.defaultEffort]) {
        try {
          const r = await runOpencodeWith<{ word?: string }>({ model: m.id, effort }, { system: 'Answer with JSON only.', prompt: 'Return the word "pong" in the field "word".', lane: 'fast', schema, timeoutMs: 90_000 });
          const good = r.data.word?.toLowerCase().includes('pong');
          if (!good) failed++;
          console.log(`${good ? 'ok  ' : 'ODD '} ${m.id.padEnd(22)} ${m.wire.padEnd(17)} effort ${effort.padEnd(8)} json ${r.jsonMode.padEnd(7)} ${String(r.ms).padStart(6)} ms  usage ${short(r.usage)}`);
        } catch (e) {
          failed++;
          console.log(`FAIL ${m.id.padEnd(22)} ${m.wire.padEnd(17)} effort ${effort.padEnd(8)} ${(e as Error).message}`);
        }
      }
    }
    process.exit(failed ? 1 : 0);
  });

await program.parseAsync(process.argv);

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeBrowser } from '../src/node/chrome';
import { createMcpServer } from '../src/mcp/tools';

let tmp: string;
let client: Client;

async function call(name: string, args: Record<string, unknown> = {}) {
  const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ type: string; text?: string; data?: string }> };
  const first = r.content[0]!;
  const body = first.type === 'text' ? first.text! : '';
  let json: any;
  try { json = JSON.parse(body); } catch { /* plain text */ }
  return { isError: !!r.isError, body, json, content: r.content };
}

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-mcp-'));
  process.env.RESUME_HOME = tmp;
  const server = createMcpServer();
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
});
afterAll(async () => {
  await client.close();
  await closeBrowser();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('MCP server', () => {
  it('exposes the expected tools with schemas', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    for (const n of ['list_resumes', 'get_resume', 'update_resume', 'write_resume', 'create_resume', 'fork_variant', 'set_resume_design', 'list_designs', 'get_design', 'get_design_schema', 'save_design', 'preview', 'ats_check', 'export', 'list_versions', 'restore_version']) {
      expect(names).toContain(n);
    }
    const update = tools.find((t) => t.name === 'update_resume')!;
    expect(JSON.stringify(update.inputSchema)).toContain('insert_after');
  });

  it('create -> read -> edit with a hash -> stale edit refused with an actionable message', async () => {
    const created = await call('create_resume', { title: 'MCP Test' });
    const slug = created.json.slug as string;
    const got = await call('get_resume', { slug });
    expect(got.json.markdown).toContain('Alex Morgan');
    const edit = await call('update_resume', { slug, baseHash: got.json.hash, ops: [{ op: 'replace', find: 'Mentored five engineers', replace: 'Mentored six engineers' }] });
    expect(edit.isError).toBe(false);
    const stale = await call('update_resume', { slug, baseHash: got.json.hash, ops: [{ op: 'replace', find: 'Mentored six engineers', replace: 'x' }] });
    expect(stale.isError).toBe(true);
    expect(stale.body).toMatch(/changed since you read it.*get_resume/);
    const bad = await call('update_resume', { slug, ops: [{ op: 'replace', find: 'not in the doc', replace: 'x' }] });
    expect(bad.isError).toBe(true);
    expect(bad.body).toMatch(/could not find/);
  });

  it('designing loop: schema -> save_design -> preview image -> ats_check', async () => {
    const schema = await call('get_design_schema');
    expect(schema.json.schema.properties.page).toBeTruthy();
    expect(schema.json.cssHooks).toContain('.rs-bullet');
    expect(Object.keys(schema.json.fonts).length).toBeGreaterThanOrEqual(10);

    const base = (await call('get_design', { id: 'classic' })).json;
    const saved = await call('save_design', { id: 'mcp-design', design: { ...base, name: 'MCP Design', colors: { ...base.colors, heading: '#7a1f3d' }, sizes: { ...base.sizes, body: 9 } } });
    expect(saved.isError).toBe(false);
    expect(saved.json.clamped.map((c: any) => c.path)).toContain('sizes.body');
    expect(fs.existsSync(path.join(tmp, 'designs', 'mcp-design', 'design.json'))).toBe(true);

    const preview = await call('preview', { designId: 'mcp-design', scale: 0.6 });
    expect(preview.content.some((c) => c.type === 'image' && c.data!.length > 1000)).toBe(true);

    const ats = await call('ats_check', { designId: 'mcp-design' });
    expect(ats.json.pass).toBe(true);
  });

  it('refuses ATS-unsafe designs with the reason, and built-in overwrites', async () => {
    const unsafe = await call('save_design', { id: 'bad-design', design: { extraCss: '.rs-contact{position:absolute;left:-9999px}' } });
    expect(unsafe.isError).toBe(true);
    expect(unsafe.body).toMatch(/ats-unsafe/);
    expect(fs.existsSync(path.join(tmp, 'designs', 'bad-design'))).toBe(false);
    const builtin = await call('save_design', { id: 'classic', design: {} });
    expect(builtin.isError).toBe(true);
    expect(builtin.body).toMatch(/builtin/);
  });

  it('set_resume_design merges overrides and drops invalid ones', async () => {
    const slug = (await call('create_resume', { title: 'Design Set' })).json.slug as string;
    const r = await call('set_resume_design', { slug, designId: 'compact', designOverrides: { page: { margins: { left: 0.9 } }, fonts: { body: 'comic-sans' } } });
    expect(r.json.droppedInvalid).toEqual(['fonts.body']);
    const meta = (await call('get_resume', { slug })).json.meta;
    expect(meta.designId).toBe('compact');
    expect(meta.designOverrides.page.margins.left).toBe(0.9);
    expect(meta.designOverrides.fonts?.body).toBeUndefined();
    const unknown = await call('set_resume_design', { slug, designId: 'nope' });
    expect(unknown.isError).toBe(true);
  });

  it('exports to a file with an ATS report, and blocks on placeholders', async () => {
    const slug = (await call('create_resume', { title: 'Export Test' })).json.slug as string;
    const out = path.join(tmp, 'out');
    const r = await call('export', { slug, format: 'docx', outDir: out });
    expect(r.isError).toBe(false);
    expect(fs.existsSync(r.json.file)).toBe(true);
    expect(r.json.ats.pass).toBe(true);

    const got = await call('get_resume', { slug });
    await call('update_resume', { slug, ops: [{ op: 'replace', find: 'Mentored five engineers', replace: 'Cut latency by [X%]' }] });
    const blocked = await call('export', { slug, format: 'txt', outDir: out });
    expect(blocked.isError).toBe(true);
    expect(blocked.body).toMatch(/blocked/i);
    void got;
  });

  it('history: edits are snapshotted and restorable', async () => {
    const slug = (await call('create_resume', { title: 'History MCP' })).json.slug as string;
    await call('update_resume', { slug, ops: [{ op: 'replace', find: 'Mentored five engineers', replace: 'Mentored nine engineers' }] });
    const versions = (await call('list_versions', { slug })).json as Array<{ id: string; reason: string }>;
    expect(versions.some((v) => v.reason === 'ai')).toBe(true);
    const ai = versions.find((v) => v.reason === 'ai')!;
    await call('restore_version', { slug, versionId: ai.id });
    expect((await call('get_resume', { slug })).json.markdown).toContain('Mentored five engineers');
  });
});

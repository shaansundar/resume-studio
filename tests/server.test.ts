import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type RunningServer } from '../src/server';

let tmp: string;
let srv: RunningServer;
const PORT = 18_000 + Math.floor(Math.random() * 1_000);

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-server-'));
  process.env.RESUME_HOME = tmp;
  srv = await startServer({ port: PORT });
});
afterAll(async () => {
  await srv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** fetch cannot set Host, so use http.request for the header-level tests. */
function raw(pathname: string, headers: Record<string, string>, method = 'GET'): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

const api = (p: string, init: RequestInit = {}) =>
  fetch(`${srv.url}${p}`, { ...init, headers: { 'x-rs-token': srv.token, 'content-type': 'application/json', ...(init.headers ?? {}) } });

describe('server security', () => {
  it('rejects /api without the token', async () => {
    expect((await fetch(`${srv.url}/api/state`)).status).toBe(403);
    expect((await fetch(`${srv.url}/api/state`, { headers: { 'x-rs-token': 'nope' } })).status).toBe(403);
  });

  it('accepts the token', async () => {
    const r = await api('/api/state');
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.resumes.length).toBeGreaterThan(0); // seeded sample
    expect(j.designs.length).toBeGreaterThanOrEqual(6);
  });

  it('rejects a foreign Host header (DNS rebinding), even with a valid token', async () => {
    const r = await raw('/api/state', { Host: 'evil.example.com', 'x-rs-token': srv.token });
    expect(r.status).toBe(403);
    const r2 = await raw('/api/state', { Host: `127.0.0.1:${PORT + 1}`, 'x-rs-token': srv.token });
    expect(r2.status).toBe(403);
  });

  it('rejects a foreign Origin, even with a valid token', async () => {
    const r = await raw('/api/state', { Host: `127.0.0.1:${PORT}`, Origin: 'https://evil.example.com', 'x-rs-token': srv.token });
    expect(r.status).toBe(403);
    const ok = await raw('/api/state', { Host: `localhost:${PORT}`, Origin: `http://localhost:${PORT}`, 'x-rs-token': srv.token });
    expect(ok.status).toBe(200);
  });

  it('guards the page itself against a foreign Host', async () => {
    expect((await raw('/', { Host: 'evil.example.com' })).status).toBe(403);
  });

  it('does not serve files outside the font packages', async () => {
    for (const p of ['/fonts/..%2F..%2Fpackage.json', '/fonts/%40fontsource%2Finter/..%2F..%2F..%2Fpackage.json', '/fonts/nope/x.woff2']) {
      const r = await fetch(`${srv.url}${p}`);
      expect(r.status).toBe(404);
    }
  });
});

describe('API contract', () => {
  it('serves a resume with its resolved design', async () => {
    const { resumes } = await (await api('/api/state')).json();
    const j = await (await api(`/api/resumes/${resumes[0].slug}`)).json();
    expect(j.bundle.markdown).toContain('Alex Morgan');
    expect(j.design.page.size).toBe('letter');
  });

  it('refuses path-like slugs', async () => {
    expect((await api('/api/resumes/..%2F..%2Fetc')).status).toBe(404);
  });

  it('returns 409 with the current bundle on a stale save', async () => {
    const created = await (await api('/api/resumes', { method: 'POST', body: JSON.stringify({ title: 'Conflict', markdown: '---\nname: A\n---\n' }) })).json();
    const { slug, hash } = created.bundle;
    const first = await api(`/api/resumes/${slug}`, { method: 'PUT', body: JSON.stringify({ markdown: '---\nname: B\n---\n', baseHash: hash }) });
    expect(first.status).toBe(200);
    const stale = await api(`/api/resumes/${slug}`, { method: 'PUT', body: JSON.stringify({ markdown: '---\nname: C\n---\n', baseHash: hash }) });
    expect(stale.status).toBe(409);
    expect((await stale.json()).current.markdown).toContain('name: B');
  });

  it('applies edit ops and reports failures as 422 with messages', async () => {
    const created = await (await api('/api/resumes', { method: 'POST', body: JSON.stringify({ title: 'Edits' }) })).json();
    const slug = created.bundle.slug;
    const bad = await api(`/api/resumes/${slug}/edit`, { method: 'POST', body: JSON.stringify({ ops: [{ op: 'replace', find: 'zzz not here', replace: 'x' }] }) });
    expect(bad.status).toBe(422);
    expect((await bad.json()).errors[0].message).toMatch(/could not find/);
  });

  it('exports text formats, with the ATS report header on binary ones', async () => {
    const { resumes } = await (await api('/api/state')).json();
    const slug = resumes[0].slug;
    const txt = await api(`/api/export/${slug}/txt`, { method: 'POST' });
    expect(txt.status).toBe(200);
    expect(await txt.text()).toMatch(/alex morgan/i);
    const docx = await api(`/api/export/${slug}/docx`, { method: 'POST' });
    expect(docx.status).toBe(200);
    const report = JSON.parse(Buffer.from(docx.headers.get('x-rs-report')!, 'base64').toString());
    expect(report.pass).toBe(true);
    expect((await api(`/api/export/${slug}/exe`, { method: 'POST' })).status).toBe(400);
  });

  it('blocks export while placeholders are unresolved, unless forced', async () => {
    const md = '---\nname: Pat Lee\nemail: pat@example.com\n---\n\n## Experience\n\n### Acme — Engineer\n*2020 – 2024*\n\n- Cut costs by [X%] across the platform.\n';
    const { bundle } = await (await api('/api/resumes', { method: 'POST', body: JSON.stringify({ title: 'Placeholder', markdown: md }) })).json();
    const blocked = await api(`/api/export/${bundle.slug}/txt`, { method: 'POST' });
    expect(blocked.status).toBe(422);
    expect((await blocked.json()).error).toBe('blocked');
    expect((await api(`/api/export/${bundle.slug}/txt?force=1`, { method: 'POST' })).status).toBe(200);
  });

  it('design endpoints: built-ins read-only, bad ids and unsafe CSS rejected, safe designs saved', async () => {
    expect((await api('/api/designs/classic', { method: 'PUT', body: JSON.stringify({ design: {} }) })).status).toBe(409);
    expect((await api('/api/designs/Bad%20Id', { method: 'PUT', body: JSON.stringify({ design: {} }) })).status).toBe(400);
    const unsafe = await api('/api/designs/sneaky', { method: 'PUT', body: JSON.stringify({ design: { extraCss: '.rs-p{display:none}' } }) });
    expect(unsafe.status).toBe(422);
    const ok = await api('/api/designs/my-design', { method: 'PUT', body: JSON.stringify({ design: { name: 'Mine', sizes: { body: 9 } } }) });
    expect(ok.status).toBe(200);
    const saved = await ok.json();
    expect(saved.design.sizes.body).toBe(9.5); // clamped
    expect(fs.existsSync(path.join(tmp, 'designs', 'my-design', 'design.json'))).toBe(true);
  });

  it('streams a filesystem event when a resume changes on disk', async () => {
    const { bundle } = await (await api('/api/resumes', { method: 'POST', body: JSON.stringify({ title: 'Live', markdown: '---\nname: L\n---\n' }) })).json();
    const res = await fetch(`${srv.url}/api/events?t=${srv.token}`);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const wait = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no resume event; got: ${buf}`)), 8000);
      (async () => {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          buf += dec.decode(value);
          if (buf.includes('event: hello') && !buf.includes('__written')) {
            buf += '__written';
            setTimeout(() => fs.writeFileSync(path.join(tmp, 'resumes', bundle.slug, 'resume.md'), '---\nname: Edited externally\n---\n'), 200);
          }
          if (/event: resume[\s\S]*"slug":"live"/.test(buf)) {
            clearTimeout(timer);
            resolve();
            return;
          }
        }
      })().catch(reject);
    });
    await wait;
    await reader.cancel();
  });
});

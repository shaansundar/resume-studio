import { describe, expect, it } from 'vitest';
import { DEFAULT_DESIGN } from '../src/core/design/schema';
import { ApiError } from '../web/src/api';
import type { MetaState } from '../web/src/editor/state';
import { createResumeStore, type Deps, type Notice } from '../web/src/store';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const META: MetaState = { designId: 'classic', designOverrides: {}, elementOverrides: {} };
const FULL_META = (m: MetaState) => ({ title: 'T', ...m });

/** An in-memory stand-in for the server: hash changes on every write, stale hashes get 409. */
function fakeServer(initial = '---\nname: Ada\n---\n') {
  let n = 1;
  const state = { markdown: initial, meta: { ...META }, job: '', coverLetter: '', rev: 1 };
  const log: string[] = [];
  const bundle = () => ({ slug: 'ada', markdown: state.markdown, meta: FULL_META(state.meta), job: state.job, coverLetter: state.coverLetter, hash: `h${state.rev}` });
  let saveGate: Promise<void> | null = null;
  const api = {
    state: async () => ({ home: '/h', resumes: [{ slug: 'ada', name: 'Ada', title: 'Ada', designId: 'classic', updatedAt: '' }], designs: [{ id: 'classic', builtin: true, design: DEFAULT_DESIGN }] }),
    getResume: async () => (log.push('get'), { bundle: bundle(), design: DEFAULT_DESIGN }),
    save: async (_slug: string, patch: any, baseHash: string) => {
      log.push('put');
      if (saveGate) await saveGate;
      if (baseHash !== `h${state.rev}`) throw new ApiError(409, { error: 'conflict', current: bundle() });
      if (patch.markdown !== undefined) state.markdown = patch.markdown;
      if (patch.meta) state.meta = { ...state.meta, ...patch.meta };
      if (patch.job !== undefined) state.job = patch.job;
      if (patch.coverLetter !== undefined) state.coverLetter = patch.coverLetter;
      state.rev = ++n;
      return { bundle: bundle() };
    },
  } as unknown as Deps['api'];
  return {
    api, state, log,
    /** Someone else (Claude Code, the CLI) edits the file. */
    external(markdown: string) { state.markdown = markdown; state.rev = ++n; return `h${state.rev}`; },
    externalJob(job: string) { state.job = job; state.rev = ++n; return `h${state.rev}`; },
    gateSaves() { let open!: () => void; saveGate = new Promise((r) => (open = r)); return () => { saveGate = null; open(); }; },
  };
}

/** A fake editor that behaves like the real one: mutations fire the change listener. */
function fakeEditor() {
  let md = '';
  let meta = META;
  let onChange: (c: any) => void = () => {};
  const applied: Array<{ markdown: string; origin?: string }> = [];
  return {
    applied,
    load(m: string, mt: MetaState) { md = m; meta = mt; },
    get markdown() { return md; },
    get meta() { return meta; },
    applyExternal(m: string, mt: MetaState | null, origin: 'external' | 'ai' = 'external') {
      applied.push({ markdown: m, origin });
      const metaChanged = !!mt && JSON.stringify(mt) !== JSON.stringify(meta);
      const docChanged = m !== md;
      md = m;
      if (mt) meta = mt;
      onChange({ markdown: md, meta, docChanged, metaChanged, origin });
    },
    dispatchMeta(mt: MetaState) { meta = mt; onChange({ markdown: md, meta, docChanged: false, metaChanged: true }); },
    subscribe(fns: any) { if (fns.change) onChange = fns.change; },
    type(text: string) { md = text; onChange({ markdown: md, meta, docChanged: true, metaChanged: false }); },
    undo: () => true, redo: () => true, jumpTo: () => {},
  };
}

async function setup(initial?: string) {
  const server = fakeServer(initial);
  const editor = fakeEditor();
  const notices: Notice[] = [];
  const store = createResumeStore({ api: server.api, editor: editor as any, notify: (n) => notices.push(n), saveDelayMs: 5 });
  await store.getState().init();
  server.log.length = 0;
  return { server, editor, notices, store };
}

describe('autosave', () => {
  it('debounces typing into one save based on the server hash, then reports saved', async () => {
    const { server, editor, store } = await setup();
    editor.type('---\nname: Ada L\n---\n');
    editor.type('---\nname: Ada Lo\n---\n');
    expect(store.getState().saveStatus).toBe('dirty');
    await sleep(40);
    expect(server.log.filter((l) => l === 'put')).toHaveLength(1);
    expect(server.state.markdown).toBe('---\nname: Ada Lo\n---\n');
    expect(store.getState().saveStatus).toBe('saved');
    expect(store.getState().serverBundle?.hash).toBe(`h${server.state.rev}`);
  });

  it('does not treat its own save as an external change (no refetch, no editor write)', async () => {
    const { server, editor, store } = await setup();
    editor.type('---\nname: Echo\n---\n');
    await sleep(40);
    const ownHash = store.getState().serverBundle!.hash;
    server.log.length = 0;
    await store.getState().onServerEvent({ kind: 'resume', slug: 'ada', hash: ownHash });
    expect(server.log).toEqual([]);
    expect(editor.applied).toEqual([]);
  });

  it('holds an echo that arrives BEFORE the save response, then ignores it', async () => {
    const { server, editor, store } = await setup();
    const release = server.gateSaves();
    editor.type('---\nname: Racy\n---\n');
    await sleep(20); // save is in flight, blocked on the gate
    expect(store.getState().saveStatus).toBe('saving');
    // the watcher fires with the post-write hash while the PUT response is still pending
    const echo = store.getState().onServerEvent({ kind: 'resume', slug: 'ada', hash: `h${server.state.rev + 1}` });
    release();
    await echo;
    await sleep(20);
    expect(editor.applied).toEqual([]);
    expect(server.log.filter((l) => l === 'get')).toEqual([]);
    expect(store.getState().saveStatus).toBe('saved');
  });
});

describe('external changes', () => {
  it('applies a change to a clean buffer as an undoable external edit, without saving it back', async () => {
    const { server, editor, notices, store } = await setup();
    const hash = server.external('---\nname: Ada\n---\n\n## Skills\n');
    await store.getState().onServerEvent({ kind: 'resume', slug: 'ada', hash });
    expect(editor.applied).toEqual([{ markdown: '---\nname: Ada\n---\n\n## Skills\n', origin: 'external' }]);
    expect(store.getState().markdown).toContain('## Skills');
    expect(notices.some((n) => n.action?.label === 'Undo')).toBe(true);
    server.log.length = 0;
    await sleep(40);
    expect(server.log).toEqual([]); // no write echo
    expect(store.getState().saveStatus).toBe('saved');
  });

  it('shows a merge banner instead of clobbering when the buffer has unsaved edits', async () => {
    const { server, editor, store } = await setup();
    const release = server.gateSaves(); // keep my edit unsaved
    editor.type('---\nname: Mine\n---\n');
    const hash = server.external('---\nname: Theirs\n---\n');
    await store.getState().onServerEvent({ kind: 'resume', slug: 'ada', hash });
    expect(store.getState().external?.markdown).toContain('Theirs');
    expect(editor.markdown).toContain('Mine'); // untouched
    release();
  });

  it('a stale save gets a 409 and a banner; "take theirs" applies it, "keep mine" rebases and saves', async () => {
    const a = await setup();
    a.server.external('---\nname: Theirs\n---\n'); // changes behind our back; no event delivered
    a.editor.type('---\nname: Mine\n---\n');
    await sleep(40);
    expect(a.store.getState().saveStatus).toBe('conflict');
    expect(a.server.state.markdown).toContain('Theirs'); // nothing overwritten
    a.store.getState().takeTheirs();
    expect(a.editor.markdown).toContain('Theirs');
    expect(a.store.getState().saveStatus).toBe('saved');

    const b = await setup();
    b.server.external('---\nname: Theirs\n---\n');
    b.editor.type('---\nname: Mine\n---\n');
    await sleep(40);
    expect(b.store.getState().saveStatus).toBe('conflict');
    await b.store.getState().keepMine();
    expect(b.server.state.markdown).toContain('Mine');
    expect(b.store.getState().saveStatus).toBe('saved');
  });
});

describe('design changes', () => {
  it('commits one undoable meta change and autosaves only the meta', async () => {
    const { server, store } = await setup();
    store.getState().setDesignValue('sizes.body', 11, { commit: true });
    await sleep(40);
    expect(server.state.meta.designOverrides).toEqual({ sizes: { body: 11 } });
    expect(server.state.markdown).toBe('---\nname: Ada\n---\n'); // text untouched
  });

  it('keeps live drag values out of history/saves until committed', async () => {
    const { server, store } = await setup();
    for (const v of [10.75, 11, 11.25]) store.getState().setDesignValue('sizes.body', v);
    expect(store.getState().design!.sizes.body).toBe(11.25); // preview follows
    await sleep(30);
    expect(server.log.filter((l) => l === 'put')).toHaveLength(0);
    store.getState().commitDraft();
    await sleep(40);
    expect(server.log.filter((l) => l === 'put')).toHaveLength(1);
    expect(server.state.meta.designOverrides).toEqual({ sizes: { body: 11.25 } });
  });

  it('stores only values that differ from the base design', async () => {
    const { store } = await setup();
    store.getState().setDesignValue('sizes.body', DEFAULT_DESIGN.sizes.body, { commit: true });
    expect(store.getState().meta.designOverrides).toEqual({});
    store.getState().setDesignValue('page.margins.left', 0.9, { commit: true });
    expect(store.getState().meta.designOverrides).toEqual({ page: { margins: { left: 0.9 } } });
    store.getState().setDesignValue('page.margins.left', DEFAULT_DESIGN.page.margins.left, { commit: true });
    expect(store.getState().meta.designOverrides).toEqual({}); // empty parents are pruned
  });

  it('clamps rendered values to ATS-safe bounds', async () => {
    const { store } = await setup();
    store.getState().setDesignValue('sizes.body', 8.5, { commit: true });
    expect(store.getState().design!.sizes.body).toBe(9.5);
  });
});

describe('job description and cover letter', () => {
  it('autosave with the resume, in the same debounced save', async () => {
    const { server, editor, store } = await setup();
    store.getState().setJob('We need a Go engineer.');
    editor.type('---\nname: Ada J\n---\n');
    store.getState().setCoverLetter('Dear team,');
    expect(store.getState().saveStatus).toBe('dirty');
    await sleep(40);
    expect(server.log.filter((l) => l === 'put')).toHaveLength(1);
    expect(server.state.job).toBe('We need a Go engineer.');
    expect(server.state.coverLetter).toBe('Dear team,');
    expect(server.state.markdown).toContain('Ada J');
    expect(store.getState().saveStatus).toBe('saved');
  });

  it('saves a job description alone, and clearing it saves too (empty string is a value)', async () => {
    const { server, store } = await setup();
    store.getState().setJob('x');
    await sleep(40);
    expect(server.state.job).toBe('x');
    store.getState().setJob('');
    await sleep(40);
    expect(server.state.job).toBe('');
    expect(store.getState().saveStatus).toBe('saved');
  });

  it('a clean buffer takes an outside change to job.md without a banner or echo write-back', async () => {
    const { server, store } = await setup();
    const hash = server.externalJob('Pasted by Claude Code');
    await store.getState().onServerEvent({ kind: 'resume', slug: 'ada', hash });
    expect(store.getState().job).toBe('Pasted by Claude Code');
    expect(store.getState().external).toBeNull();
    server.log.length = 0;
    await sleep(40);
    expect(server.log).toEqual([]);
  });

  it('typing in the job box counts as unsaved work: an outside change raises the merge banner instead of overwriting it', async () => {
    const { server, store } = await setup();
    const gate = server.gateSaves();
    store.getState().setJob('my half-typed job');
    await sleep(15); // save started, held by the gate
    const hash = server.externalJob('their job text');
    const pending = store.getState().onServerEvent({ kind: 'resume', slug: 'ada', hash });
    gate();
    await pending;
    await sleep(40);
    expect(store.getState().saveStatus).toBe('conflict');
    expect(store.getState().job).toBe('my half-typed job');
    expect(store.getState().external?.job).toBe('their job text');
  });
});

import { create } from 'zustand';
import { parseResume } from '@core/format/parse';
import type { ResumeDoc } from '@core/model';
import type { Design, DesignRecord } from '@core/design/schema';
import type { ResumeBundle, ResumeSummary, VersionInfo } from '../../src/node/store';
import { ApiError, api as realApi, type AtsReportView, type ServerEvent } from './api';
import { isHostedMode } from './auth/store';
import { editor as realEditor } from './editor/controller';
import type { MetaState } from './editor/state';
import { metaEquals, resolveDesign, withDesignValue, withElementOverride } from './lib/design';

export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';

export interface EditorLike {
  load(markdown: string, meta: MetaState): void;
  readonly markdown: string;
  readonly meta: MetaState;
  applyExternal(markdown: string, meta: MetaState | null, origin?: 'external' | 'ai'): void;
  dispatchMeta(meta: MetaState, userEvent?: string): void;
  subscribe(fns: { change?: (c: any) => void; select?: (head: number) => void; history?: (d: { undo: number; redo: number }) => void }): void;
  undo(): boolean;
  redo(): boolean;
  jumpTo(pos: number, opts?: { focus?: boolean; end?: number }): void;
}

export interface Notice {
  kind: 'info' | 'success' | 'error';
  message: string;
  action?: { label: string; run: () => void };
}

export interface Deps {
  api: typeof realApi;
  editor: EditorLike;
  notify: (n: Notice) => void;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  saveDelayMs?: number;
}

export interface Store {
  ready: boolean;
  online: boolean;
  home: string;
  resumes: ResumeSummary[];
  designs: DesignRecord[];

  slug: string | null;
  /** What the server last told us (the base for the next save). */
  serverBundle: ResumeBundle | null;
  markdown: string;
  meta: MetaState;
  /** Live, uncommitted design change while a slider or handle is being dragged. */
  draft: MetaState | null;
  saved: { markdown: string; meta: MetaState; job: string; coverLetter: string } | null;
  /** The job description and cover letter live beside the resume (job.md, cover-letter.md) and autosave with it. */
  job: string;
  coverLetter: string;
  saveStatus: SaveStatus;
  saveError: string | null;
  /** An outside change that arrived while there were unsaved edits (merge banner). */
  external: ResumeBundle | null;

  doc: ResumeDoc | null;
  design: Design | null;
  baseDesign: Design | null;
  droppedOverrides: string[];
  history: { undo: number; redo: number };
  cursor: number;
  pageCount: number;

  lastReport: AtsReportView | null;
  busy: string | null;
  versions: VersionInfo[];

  init(): Promise<void>;
  onServerEvent(e: ServerEvent): Promise<void>;
  refreshLibrary(): Promise<void>;
  open(slug: string): Promise<void>;
  createResume(opts?: { title?: string; markdown?: string; designId?: string; job?: string }): Promise<void>;
  forkVariant(title: string, job?: string): Promise<void>;
  deleteResume(slug: string): Promise<void>;
  renameResume(title: string): Promise<void>;
  saveNow(): Promise<void>;
  setJob(text: string): void;
  setCoverLetter(text: string): void;

  takeTheirs(): void;
  keepMine(): Promise<void>;

  previewMeta(meta: MetaState): void;
  commitMeta(meta: MetaState): void;
  commitDraft(): void;
  cancelDraft(): void;
  setDesignValue(path: string, value: unknown, opts?: { commit?: boolean }): void;
  setElementOverride(id: string, key: 'before' | 'after' | 'fontScale', value: number | undefined): void;
  selectDesign(id: string): void;
  resetDesign(): void;
  saveAsDesign(name: string): Promise<void>;
  setPageCount(n: number): void;

  exportAs(format: string, force?: boolean): Promise<void>;
  runAtsCheck(format?: 'pdf' | 'docx'): Promise<void>;
  loadVersions(): Promise<void>;
  restoreVersion(id: string): Promise<void>;
  snapshotNamed(name?: string): Promise<void>;
  undo(): void;
  redo(): void;
  jumpToSource(pos: number, end?: number): void;
}

const metaOf = (b: ResumeBundle): MetaState => ({ designId: b.meta.designId, designOverrides: b.meta.designOverrides ?? {}, elementOverrides: (b.meta.elementOverrides ?? {}) as MetaState['elementOverrides'] });
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'design';

export function createResumeStore(deps: Deps) {
  const { api, editor, notify } = deps;
  const delay = deps.saveDelayMs ?? 700;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | null = null;
  let docSource: string | null = null;

  return create<Store>()((set, get) => {
    const recompute = () => {
      const s = get();
      const eff = s.draft ?? s.meta;
      const { design, base, dropped } = resolveDesign(s.designs, eff);
      let doc = s.doc;
      if (docSource !== s.markdown) {
        doc = parseResume(s.markdown);
        docSource = s.markdown;
      }
      set({ doc, design, baseDesign: base, droppedOverrides: dropped });
    };

    const isDirty = () => {
      const s = get();
      return !!s.saved && (s.markdown !== s.saved.markdown || s.job !== s.saved.job || s.coverLetter !== s.saved.coverLetter || !metaEquals(s.meta, s.saved.meta));
    };

    const scheduleSave = () => {
      clearTimeout(saveTimer);
      if (get().saveStatus !== 'conflict') set({ saveStatus: 'dirty' });
      saveTimer = setTimeout(() => void flushSave(), delay);
    };

    async function flushSave(): Promise<void> {
      clearTimeout(saveTimer);
      if (inFlight) await inFlight;
      const s = get();
      if (!s.slug || !s.serverBundle || !s.saved || s.saveStatus === 'conflict') return;
      const patch: { markdown?: string; meta?: Partial<ResumeBundle['meta']>; job?: string; coverLetter?: string } = {};
      if (s.markdown !== s.saved.markdown) patch.markdown = s.markdown;
      if (s.job !== s.saved.job) patch.job = s.job;
      if (s.coverLetter !== s.saved.coverLetter) patch.coverLetter = s.coverLetter;
      if (!metaEquals(s.meta, s.saved.meta)) patch.meta = { designId: s.meta.designId, designOverrides: s.meta.designOverrides, elementOverrides: s.meta.elementOverrides };
      if (patch.markdown === undefined && !patch.meta && patch.job === undefined && patch.coverLetter === undefined) {
        set({ saveStatus: 'saved' });
        return;
      }
      set({ saveStatus: 'saving', saveError: null });
      const sentSlug = s.slug;
      inFlight = (async () => {
        try {
          const { bundle } = await api.save(sentSlug, patch, s.serverBundle!.hash);
          if (get().slug !== sentSlug) return; // user switched resumes mid-save
          // `saved` records what we SENT (the live editor may have moved on); the hash comes from the server
          set({
            serverBundle: bundle,
            saved: { markdown: patch.markdown ?? s.saved!.markdown, meta: patch.meta ? { ...s.meta } : s.saved!.meta, job: patch.job ?? s.saved!.job, coverLetter: patch.coverLetter ?? s.saved!.coverLetter },
          });
        } catch (e) {
          if (e instanceof ApiError && e.status === 409) set({ external: e.body.current as ResumeBundle, saveStatus: 'conflict' });
          else set({ saveStatus: 'error', saveError: (e as Error).message });
          throw e;
        }
      })();
      try {
        await inFlight;
      } catch {
        return;
      } finally {
        inFlight = null;
      }
      if (get().slug !== sentSlug) return;
      if (isDirty()) scheduleSave();
      else set({ saveStatus: 'saved' });
      void get().refreshLibrary();
    }

    function applyBundle(b: ResumeBundle, origin: 'external' | 'ai' = 'external') {
      const meta = metaOf(b);
      // `saved` first: the editor's change event then sees "nothing to save"
      set({ serverBundle: b, job: b.job, coverLetter: b.coverLetter, saved: { markdown: b.markdown, meta, job: b.job, coverLetter: b.coverLetter }, external: null, saveStatus: 'saved', saveError: null });
      editor.applyExternal(b.markdown, meta, origin);
    }

    editor.subscribe({
      change: (c) => {
        set({ markdown: c.markdown, meta: c.meta, ...(c.metaChanged ? { draft: null } : {}) });
        recompute();
        if (isDirty()) scheduleSave();
        else if (get().saveStatus !== 'saving' && get().saveStatus !== 'conflict') set({ saveStatus: 'saved' });
      },
      select: (head) => set({ cursor: head }),
      history: (h) => set({ history: h }),
    });

    return {
      ready: false,
      online: true,
      home: '',
      resumes: [],
      designs: [],
      slug: null,
      serverBundle: null,
      markdown: '',
      meta: { designId: 'classic', designOverrides: {}, elementOverrides: {} },
      draft: null,
      saved: null,
      job: '',
      coverLetter: '',
      saveStatus: 'saved',
      saveError: null,
      external: null,
      doc: null,
      design: null,
      baseDesign: null,
      droppedOverrides: [],
      history: { undo: 0, redo: 0 },
      cursor: 0,
      pageCount: 0,
      lastReport: null,
      busy: null,
      versions: [],

      async init() {
        const st = await api.state();
        set({ home: st.home ?? '', resumes: st.resumes, designs: st.designs });
        const want = deps.storage?.getItem('rs.slug');
        const slug = st.resumes.find((r) => r.slug === want)?.slug ?? st.resumes[0]?.slug;
        if (slug) await get().open(slug);
        set({ ready: true });
      },

      async refreshLibrary() {
        const st = await api.state();
        set({ resumes: st.resumes, designs: st.designs });
        recompute();
      },

      async onServerEvent(e) {
        if (e.kind === 'design' || e.kind === 'library') {
          await get().refreshLibrary();
          return;
        }
        const s = get();
        if (e.slug !== s.slug) {
          void get().refreshLibrary();
          return;
        }
        // Our own save also fires a watcher event. Wait for the save to resolve so we know its hash.
        if (inFlight) await inFlight.catch(() => {});
        if (e.hash === null) {
          notify({ kind: 'error', message: isHostedMode() ? 'This resume was deleted from another window.' : 'This resume was deleted on disk.' });
          const next = get().resumes.find((r) => r.slug !== e.slug);
          await get().refreshLibrary();
          if (next) await get().open(next.slug);
          return;
        }
        if (e.hash === get().serverBundle?.hash) return; // echo of our own write
        const { bundle } = await api.getResume(e.slug);
        if (get().slug !== e.slug || bundle.hash === get().serverBundle?.hash) return;
        if (isDirty() || get().saveStatus === 'saving') {
          set({ external: bundle });
          return;
        }
        applyBundle(bundle);
        notify({ kind: 'info', message: 'Updated from disk.', action: { label: 'Undo', run: () => get().undo() } });
      },

      async open(slug) {
        if (get().slug && (isDirty() || inFlight)) await flushSave();
        const { bundle } = await api.getResume(slug);
        const meta = metaOf(bundle);
        clearTimeout(saveTimer);
        docSource = null;
        set({ slug, serverBundle: bundle, markdown: bundle.markdown, meta, job: bundle.job, coverLetter: bundle.coverLetter, draft: null, saved: { markdown: bundle.markdown, meta, job: bundle.job, coverLetter: bundle.coverLetter }, saveStatus: 'saved', saveError: null, external: null, lastReport: null, versions: [], pageCount: 0 });
        editor.load(bundle.markdown, meta);
        recompute();
        deps.storage?.setItem('rs.slug', slug);
      },

      async createResume(opts = {}) {
        const { bundle } = await api.createResume(opts);
        await get().refreshLibrary();
        await get().open(bundle.slug);
      },

      async forkVariant(title, job) {
        const slug = get().slug;
        if (!slug) return;
        await flushSave();
        const { bundle } = await api.fork(slug, { title, job });
        await get().refreshLibrary();
        await get().open(bundle.slug);
        notify({ kind: 'success', message: `Created “${title}”.` });
      },

      async deleteResume(slug) {
        await api.remove(slug);
        await get().refreshLibrary();
        if (get().slug === slug) {
          const next = get().resumes[0];
          if (next) await get().open(next.slug);
          else await get().createResume({ title: 'My resume' });
        }
      },

      async renameResume(title) {
        const s = get();
        if (!s.slug || !s.serverBundle) return;
        await flushSave();
        const { bundle } = await api.save(s.slug, { meta: { title } }, get().serverBundle!.hash);
        set({ serverBundle: bundle });
        await get().refreshLibrary();
      },

      async saveNow() {
        await flushSave();
      },

      setJob(text) {
        if (text === get().job) return;
        set({ job: text });
        scheduleSave();
      },
      setCoverLetter(text) {
        if (text === get().coverLetter) return;
        set({ coverLetter: text });
        scheduleSave();
      },

      takeTheirs() {
        const b = get().external;
        if (!b) return;
        applyBundle(b);
        notify({ kind: 'info', message: 'Took the version from disk.', action: { label: 'Undo', run: () => get().undo() } });
      },

      async keepMine() {
        const b = get().external;
        if (!b) return;
        // rebase onto what is on disk, then save our text over it
        set({ serverBundle: b, external: null, saveStatus: 'dirty' });
        await flushSave();
      },

      previewMeta(meta) {
        set({ draft: meta });
        recompute();
      },
      commitMeta(meta) {
        set({ draft: null });
        if (metaEquals(meta, get().meta)) {
          recompute();
          return;
        }
        editor.dispatchMeta(meta);
      },
      commitDraft() {
        const d = get().draft;
        if (d) get().commitMeta(d);
      },
      cancelDraft() {
        set({ draft: null });
        recompute();
      },
      setDesignValue(path, value, opts) {
        const s = get();
        if (!s.baseDesign) return;
        const next = withDesignValue(s.draft ?? s.meta, s.baseDesign, path, value);
        if (opts?.commit) get().commitMeta(next);
        else get().previewMeta(next);
      },
      setElementOverride(id, key, value) {
        const s = get();
        const next = withElementOverride(s.draft ?? s.meta, id, key, value);
        get().previewMeta(next);
      },
      selectDesign(id) {
        const s = get();
        get().commitMeta({ ...s.meta, designId: id, designOverrides: {} });
      },
      resetDesign() {
        const s = get();
        get().commitMeta({ ...s.meta, designOverrides: {}, elementOverrides: {} });
      },
      async saveAsDesign(name) {
        const s = get();
        if (!s.design) return;
        const id = slugify(name);
        await api.saveDesign(id, { ...s.design, name });
        await get().refreshLibrary();
        get().commitMeta({ ...s.meta, designId: id, designOverrides: {} });
        notify({ kind: 'success', message: isHostedMode() ? `Saved design “${name}”.` : `Saved design “${name}”. Claude Code can edit it at designs/${id}.` });
      },
      setPageCount(n) {
        if (get().pageCount !== n) set({ pageCount: n });
      },

      async exportAs(format, force = false) {
        const s = get();
        if (!s.slug) return;
        set({ busy: `export:${format}` });
        try {
          await flushSave();
          const { blob, filename, report } = await api.export(s.slug, format, force);
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = filename;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
          if (report) set({ lastReport: report });
          notify({
            kind: report && !report.pass ? 'error' : 'success',
            message: report ? `${filename}: ATS check ${report.pass ? 'passed' : 'FAILED'} (${Math.round(report.score * 100)}%)` : `Exported ${filename}`,
          });
        } catch (e) {
          if (e instanceof ApiError && e.status === 422 && e.body?.error === 'blocked') {
            const errs = (e.body.findings as Array<{ severity: string; message: string }>).filter((f) => f.severity === 'error');
            notify({ kind: 'error', message: `Export blocked: ${errs.map((f) => f.message).join(' ')}`, action: { label: 'Export anyway', run: () => void get().exportAs(format, true) } });
          } else notify({ kind: 'error', message: `Export failed: ${(e as Error).message}` });
        } finally {
          set({ busy: null });
        }
      },

      async runAtsCheck(format = 'pdf') {
        const s = get();
        if (!s.slug) return;
        set({ busy: 'ats' });
        try {
          await flushSave();
          set({ lastReport: await api.ats(s.slug, format) });
        } catch (e) {
          notify({ kind: 'error', message: `ATS check failed: ${(e as Error).message}` });
        } finally {
          set({ busy: null });
        }
      },

      async loadVersions() {
        const s = get();
        if (s.slug) set({ versions: (await api.versions(s.slug)).versions });
      },
      async restoreVersion(id) {
        const s = get();
        if (!s.slug) return;
        await flushSave();
        const { bundle } = await api.restore(s.slug, id);
        applyBundle(bundle);
        await get().loadVersions();
        notify({ kind: 'success', message: 'Restored. Undo brings back what you had.', action: { label: 'Undo', run: () => get().undo() } });
      },
      async snapshotNamed(name) {
        const s = get();
        if (!s.slug) return;
        await flushSave();
        await api.snapshot(s.slug, name);
        await get().loadVersions();
      },

      undo() {
        editor.undo();
      },
      redo() {
        editor.redo();
      },
      jumpToSource(pos, end) {
        editor.jumpTo(pos, { end });
        // the typist view has no caret at `pos`; it scrolls the matching block into view instead
        if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('rs:reveal', { detail: { pos } }));
      },
    };
  });
}

export const useStore = createResumeStore({
  api: realApi,
  editor: realEditor,
  notify: (n) => notifyBus.emit(n),
  storage: typeof localStorage !== 'undefined' ? localStorage : undefined,
});

/** Decouples the store from the toast library (and from React). */
export const notifyBus = {
  handlers: new Set<(n: Notice) => void>(),
  on(fn: (n: Notice) => void) {
    this.handlers.add(fn);
    return () => void this.handlers.delete(fn);
  },
  emit(n: Notice) {
    this.handlers.forEach((h) => h(n));
  },
};

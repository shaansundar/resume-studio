import { Layers, ListTree } from 'lucide-react';
import { useCallback, useEffect, useRef } from 'react';
import { Toaster, toast } from 'sonner';
import { subscribeEvents } from './api';
import { isHostedMode } from './auth/store';
import { AddPointDialog } from './ai/AddPointDialog';
import { ImportDialog } from './ai/ImportDialog';
import { editor } from './editor/controller';
import { Editor } from './editor/Editor';
import { Visual } from './visual/Visual';
import { WelcomeStrip } from './WelcomeStrip';
import { Palette } from './Palette';
import { AtsPanel } from './panels/AtsPanel';
import { Copilot } from './panels/Copilot';
import { JobPanel } from './panels/JobPanel';
import { DesignPanel } from './panels/DesignPanel';
import { HistoryPanel } from './panels/HistoryPanel';
import { Outline } from './panels/Outline';
import { Preview } from './preview/Preview';
import { notifyBus, useStore } from './store';
import { TopBar } from './TopBar';
import { Button, Segmented, Tip, cx } from './ui';
import { applyTheme, useUi, type InspectorTab } from './ui-state';

const TABS: Array<{ id: InspectorTab; label: string }> = [
  { id: 'copilot', label: 'Copilot' },
  { id: 'design', label: 'Design' },
  { id: 'job', label: 'Job' },
  { id: 'ats', label: 'ATS' },
  { id: 'history', label: 'History' },
];

function ConflictBanner() {
  const external = useStore((s) => s.external);
  const take = useStore((s) => s.takeTheirs);
  const keep = useStore((s) => s.keepMine);
  if (!external) return null;
  return (
    <div role="alert" className="flex shrink-0 items-center justify-between gap-3 border-b border-warn/40 bg-warn/10 px-4 py-2 text-[12.5px]">
      <span>{isHostedMode() ? 'This resume was changed from another window while you had unsaved edits.' : 'This resume changed on disk while you had unsaved edits.'}</span>
      <span className="flex shrink-0 gap-1.5">
        <Button size="sm" variant="outline" onClick={take}>
          {isHostedMode() ? 'Use the saved version' : 'Use the version on disk'}
        </Button>
        <Button size="sm" variant="primary" onClick={() => void keep()}>
          Keep mine
        </Button>
      </span>
    </div>
  );
}

function Inspector() {
  const tab = useUi((s) => s.inspectorTab);
  return (
    <aside className="flex w-[340px] shrink-0 flex-col border-l border-line bg-panel" aria-label="Side panel">
      <div className="flex h-10 shrink-0 items-center gap-0.5 border-b border-line px-2" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => useUi.getState().set({ inspectorTab: t.id })} className={cx('press h-7 rounded-ctl px-3 text-[12.5px] font-medium', tab === t.id ? 'bg-panel2 text-ink' : 'text-ink3 hover:text-ink')}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'copilot' && <Copilot />}
      {tab === 'design' && <DesignPanel />}
      {tab === 'job' && <JobPanel />}
      {tab === 'ats' && <AtsPanel />}
      {tab === 'history' && <HistoryPanel />}
    </aside>
  );
}

export function App() {
  const ready = useStore((s) => s.ready);
  const theme = useUi((s) => s.theme);
  const inspectorOpen = useUi((s) => s.inspectorOpen);
  const outlineOpen = useUi((s) => s.outlineOpen);
  const editorFrac = useUi((s) => s.editorFrac);
  const editorMode = useUi((s) => s.editorMode);
  const rowRef = useRef<HTMLDivElement>(null);

  useEffect(() => applyTheme(theme), [theme]);
  // the markdown pane is hidden (not unmounted) while the typist view is open, so it must be re-measured when it returns
  useEffect(() => {
    if (editorMode === 'markdown') requestAnimationFrame(() => editor.requestMeasure());
  }, [editorMode]);

  useEffect(() => {
    void useStore.getState().init().catch((e) => toast.error(`Could not start: ${e.message}`));
    const off = subscribeEvents((e) => void useStore.getState().onServerEvent(e), (open) => useStore.setState({ online: open }));
    const offToast = notifyBus.on((n) => {
      const opts = { action: n.action ? { label: n.action.label, onClick: n.action.run } : undefined, duration: n.action ? 8000 : 4000 };
      if (n.kind === 'error') toast.error(n.message, opts);
      else if (n.kind === 'success') toast.success(n.message, opts);
      else toast(n.message, opts);
    });
    return () => (off(), offToast());
  }, []);

  // global shortcuts (the editor handles ⌘Z itself while focused)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      // a field that already handled the key (typist blocks do their own undo) must not be handled twice
      if (!mod || e.defaultPrevented) return;
      const st = useStore.getState();
      const ui = useUi.getState();
      const inEditor = (e.target as HTMLElement | null)?.closest('.cm-editor');
      const k = e.key.toLowerCase();
      if (k === 'k') (e.preventDefault(), ui.set({ paletteOpen: !ui.paletteOpen }));
      else if (k === 's') (e.preventDefault(), void st.saveNow().then(() => toast.success('Saved')));
      else if (k === '\\') (e.preventDefault(), ui.set({ inspectorOpen: !ui.inspectorOpen }));
      else if (k === 'z' && !inEditor && !(e.target as HTMLElement)?.matches('input,textarea')) (e.preventDefault(), e.shiftKey ? st.redo() : st.undo());
      else if (k === 'e' && e.shiftKey) (e.preventDefault(), void st.exportAs('pdf'));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // warn before leaving with unsaved edits (autosave is 700 ms, so this is rare)
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      const s = useStore.getState().saveStatus;
      if (s === 'dirty' || s === 'saving' || s === 'error' || s === 'conflict') e.preventDefault();
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []);

  const startSplit = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    const row = rowRef.current!;
    const move = (ev: PointerEvent) => {
      const r = row.getBoundingClientRect();
      useUi.getState().set({ editorFrac: Math.min(0.7, Math.max(0.22, (ev.clientX - r.left) / r.width)) });
    };
    const up = () => (window.removeEventListener('pointermove', move), window.removeEventListener('pointerup', up), (document.body.style.cursor = ''));
    document.body.style.cursor = 'col-resize';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }, []);

  return (
    <div className="flex h-full flex-col">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <div ref={rowRef} className="flex min-w-0 flex-1">
          <section className="flex min-w-[300px] flex-col bg-panel" style={{ width: `${editorFrac * 100}%` }} aria-label="Markdown editor">
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-line px-3">
              <div className="flex items-center gap-1">
                <Tip label={outlineOpen ? 'Hide outline' : 'Show outline'}>
                  <Button size="icon" variant={outlineOpen ? 'soft' : 'ghost'} className="size-7" aria-label="Toggle outline" aria-pressed={outlineOpen} onClick={() => useUi.getState().set({ outlineOpen: !outlineOpen })}>
                    <ListTree size={15} />
                  </Button>
                </Tip>
                <Segmented
                  label="Editor view"
                  value={editorMode}
                  onChange={(v) => useUi.getState().set({ editorMode: v })}
                  options={[
                    { value: 'markdown', label: 'Markdown', title: 'The raw text' },
                    { value: 'typist', label: 'Typist', title: 'Fields and formatted text, same document' },
                  ]}
                />
              </div>
              <span className="flex items-center gap-1 text-[11.5px] text-ink3">
                <Layers size={12} />
                Edits and design share one undo
              </span>
            </div>
            <WelcomeStrip />
            <ConflictBanner />
            <div className="flex min-h-0 flex-1">
              {outlineOpen && <Outline />}
              <div className={cx('min-w-0 flex-1', editorMode !== 'markdown' && 'hidden')} aria-hidden={editorMode !== 'markdown'}>
                <Editor />
              </div>
              {editorMode === 'typist' && <Visual />}
            </div>
          </section>
          <div role="separator" aria-orientation="vertical" aria-label="Resize editor" onPointerDown={startSplit} className="group relative z-10 w-px shrink-0 cursor-col-resize bg-line">
            <div className="absolute inset-y-0 -inset-x-1.5 transition-colors group-hover:bg-accent/15" />
          </div>
          <section className="min-w-0 flex-1" aria-label="Preview">
            {ready ? <Preview /> : <div className="flex h-full items-center justify-center text-ink3">Opening your resumes…</div>}
          </section>
        </div>
        {inspectorOpen && <Inspector />}
      </div>
      <Palette />
      <ImportDialog />
      <AddPointDialog />
      <Toaster position="bottom-center" theme={theme} toastOptions={{ style: { fontFamily: 'var(--font-sans)', fontSize: '13px' } }} />
    </div>
  );
}

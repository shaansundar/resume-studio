import { pageSizePx } from '@core/render/css';
import { Minus, Plus, Ruler, ScanLine } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { editor } from '../editor/controller';
import { useStore } from '../store';
import { Button, Tip, cx } from '../ui';
import { useUi } from '../ui-state';
import { FrameClient, readGeometry, type RenderPayload } from './frame';
import { Overlays } from './Overlays';
import { usePreview } from './state';

const PAD = 28;
const ZOOM_STEPS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 2];

export function Preview() {
  const doc = useStore((s) => s.doc);
  const design = useStore((s) => s.design);
  const overrides = useStore((s) => (s.draft ?? s.meta).elementOverrides);
  const cursor = useStore((s) => s.cursor);
  const zoomPref = useUi((s) => s.zoom);
  const guides = useUi((s) => s.guides);
  const { layout, frame, error, hint, set: setPreview } = usePreview();

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [boxW, setBoxW] = useState(800);
  const job = useRef<{ busy: boolean; next: RenderPayload | null }>({ busy: false, next: null });

  // one FrameClient for the lifetime of the iframe
  useEffect(() => {
    const f = new FrameClient(iframeRef.current!);
    setPreview({ frame: f });
    return () => setPreview({ frame: null });
  }, [setPreview]);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setBoxW(e!.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // latest-wins render queue: typing never piles up layouts
  const pump = useCallback(async (f: FrameClient) => {
    if (job.current.busy) return;
    job.current.busy = true;
    try {
      while (job.current.next) {
        const payload = job.current.next;
        job.current.next = null;
        try {
          const res = await f.mount(payload);
          const geo = readGeometry(f, res);
          usePreview.getState().set({ layout: geo, error: null });
          useStore.getState().setPageCount(res.pageCount);
          attachFrameHandlers(f);
        } catch (e) {
          usePreview.getState().set({ error: (e as Error).message });
        }
      }
    } finally {
      job.current.busy = false;
    }
  }, []);

  useEffect(() => {
    if (!frame || !doc || !design) return;
    job.current.next = { doc, design, overrides };
    void pump(frame);
  }, [frame, doc, design, overrides, pump]);

  const pageW = design ? pageSizePx(design).width : 816;
  const pageH = design ? pageSizePx(design).height : 1056;
  const scale = zoomPref === 'fit-width' ? Math.min(1.6, Math.max(0.25, (boxW - PAD * 2) / pageW)) : zoomPref;
  useEffect(() => setPreview({ scale }), [scale, setPreview]);
  const contentH = layout?.contentHeight ?? pageH;

  // keep the frame element's own click handling in sync after each mount
  const handlersFor = useRef<Document | null>(null);
  const attachFrameHandlers = (f: FrameClient) => {
    const d = f.doc;
    if (!d || handlersFor.current === d) return;
    handlersFor.current = d;
    d.addEventListener('click', (ev) => {
      const target = ev.target as HTMLElement;
      if (target.closest('a')) ev.preventDefault();
      const src = target.closest<HTMLElement>('[data-src]')?.dataset.src;
      if (!src) return;
      const [start, end] = src.split(':').map(Number);
      useStore.getState().jumpToSource(start!, end);
    });
  };

  // highlight the element under the editor cursor, scroll it into view only if it is off screen
  const lastHl = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const d = frame?.doc;
    if (!d || !layout) return;
    const id = requestAnimationFrame(() => {
      if (!document.querySelector('.cm-editor.cm-focused') && !lastHl.current && cursor === 0) return; // nothing selected yet
      let best: HTMLElement | null = null;
      let bestSize = Infinity;
      d.querySelectorAll<HTMLElement>('[data-src]').forEach((el) => {
        const [a, b] = el.dataset.src!.split(':').map(Number);
        if (cursor >= a! && cursor <= b! && b! - a! < bestSize) {
          best = el;
          bestSize = b! - a!;
        }
      });
      lastHl.current?.classList.remove('rs-hl');
      (best as HTMLElement | null)?.classList.add('rs-hl');
      lastHl.current = best;
      const box = boxRef.current;
      if (best && box && !box.matches(':hover')) {
        const r = (best as HTMLElement).getBoundingClientRect();
        const top = PAD + r.top * scale;
        if (top < box.scrollTop + 8 || top + r.height * scale > box.scrollTop + box.clientHeight - 8) box.scrollTo({ top: top - box.clientHeight / 3, behavior: 'smooth' });
      }
    });
    return () => cancelAnimationFrame(id);
  }, [cursor, layout, frame, scale]);

  // ctrl/cmd + wheel (and pinch) zooms the page
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const cur = useUi.getState().zoom === 'fit-width' ? usePreview.getState().scale : (useUi.getState().zoom as number);
      useUi.getState().set({ zoom: Math.min(2, Math.max(0.3, +(cur * (e.deltaY < 0 ? 1.06 : 0.94)).toFixed(3))) });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const stepZoom = (dir: 1 | -1) => {
    const cur = scale;
    const next = dir > 0 ? ZOOM_STEPS.find((z) => z > cur + 0.01) : [...ZOOM_STEPS].reverse().find((z) => z < cur - 0.01);
    if (next) useUi.getState().set({ zoom: next });
  };

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-line px-3">
        <div className="num flex items-center gap-2 text-[12px] text-ink2">
          <span>{layout ? `${layout.pageCount} page${layout.pageCount > 1 ? 's' : ''}` : '…'}</span>
          {design && <span className="text-ink3">· {design.page.size === 'a4' ? 'A4' : 'Letter'}</span>}
        </div>
        <div className="flex items-center gap-0.5">
          <Tip label={guides ? 'Hide margin guides' : 'Show margin guides'}>
            <Button size="icon" variant={guides ? 'soft' : 'ghost'} className="size-7" aria-pressed={guides} aria-label="Margin guides" onClick={() => useUi.getState().set({ guides: !guides })}>
              <Ruler size={15} />
            </Button>
          </Tip>
          <Tip label="Fit width">
            <Button size="icon" variant={zoomPref === 'fit-width' ? 'soft' : 'ghost'} className="size-7" aria-label="Fit width" onClick={() => useUi.getState().set({ zoom: 'fit-width' })}>
              <ScanLine size={15} />
            </Button>
          </Tip>
          <Button size="icon" className="size-7" aria-label="Zoom out" onClick={() => stepZoom(-1)}>
            <Minus size={14} />
          </Button>
          <button className="num press w-11 text-center text-[12px] text-ink2 hover:text-ink" onClick={() => useUi.getState().set({ zoom: 1 })} title="Reset to 100%">
            {Math.round(scale * 100)}%
          </button>
          <Button size="icon" className="size-7" aria-label="Zoom in" onClick={() => stepZoom(1)}>
            <Plus size={14} />
          </Button>
        </div>
      </div>

      <div className="relative min-h-0 flex-1">
      {hint && <div role="status" className="num pointer-events-none absolute top-3 left-1/2 z-20 -translate-x-1/2 rounded-full bg-ink px-3 py-1 text-[12px] whitespace-nowrap text-bg shadow-lg">{hint}</div>}
      <div ref={boxRef} className="scroll-thin absolute inset-0 overflow-auto bg-canvas" onDoubleClick={() => editor.focus()}>
        <div style={{ width: pageW * scale + PAD * 2, minWidth: '100%', padding: PAD, boxSizing: 'border-box' }} className="mx-auto">
          <div style={{ width: pageW * scale, height: contentH * scale, margin: '0 auto', position: 'relative' }}>
            <div style={{ width: pageW, height: contentH, transform: `scale(${scale})`, transformOrigin: '0 0', position: 'absolute', left: 0, top: 0 }}>
              <iframe ref={iframeRef} src="/preview-frame" title="Resume preview" scrolling="no" style={{ width: pageW, height: contentH, border: 0, display: 'block', background: 'transparent' }} className={cx('transition-opacity duration-200', layout ? 'opacity-100' : 'opacity-0')} />
              {layout && <Overlays layout={layout} scale={scale} />}
            </div>
          </div>
        </div>
        {error && <div className="absolute inset-x-4 top-3 rounded-ctl border border-err/40 bg-panel p-2 text-[12px] text-err">{error}</div>}
      </div>
      </div>
    </div>
  );
}

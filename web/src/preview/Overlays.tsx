import { ATS_BOUNDS } from '@core/design/bounds';
import { PX_PER_IN, PX_PER_PT } from '@core/render/css';
import { useEffect, useState } from 'react';
import { getPath } from '../lib/design';
import { useStore } from '../store';
import { useUi } from '../ui-state';
import { cx } from '../ui';
import type { LayoutInfo } from './frame';
import { usePreview } from './state';

const snapTo = (v: number, step: number) => Math.round(v / step) * step;
const clampTo = (path: string, v: number) => Math.min(ATS_BOUNDS[path]!.max, Math.max(ATS_BOUNDS[path]!.min, v));

/** Run a drag: calls `move` with screen-space deltas divided by the zoom scale, `end` on release. */
function drag(e: React.PointerEvent, scale: number, move: (dx: number, dy: number, ev: PointerEvent) => void, end: (moved: boolean, ev: PointerEvent) => void) {
  e.preventDefault();
  e.stopPropagation();
  const x0 = e.clientX;
  const y0 = e.clientY;
  let moved = false;
  const onMove = (ev: PointerEvent) => {
    // a press that barely moves is a click, not a drag
    if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
    moved = true;
    move((ev.clientX - x0) / scale, (ev.clientY - y0) / scale, ev);
  };
  const onUp = (ev: PointerEvent) => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    document.body.style.cursor = '';
    end(moved, ev);
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

/** A click on a handle that did not drag: pass it to whatever resume text is underneath (click-to-source). */
function clickThrough(clientX: number, clientY: number) {
  const { frame, scale } = usePreview.getState();
  const r = frame?.iframe.getBoundingClientRect();
  if (!frame?.doc || !r) return;
  const el = frame.doc.elementFromPoint((clientX - r.left) / scale, (clientY - r.top) / scale);
  const src = el?.closest<HTMLElement>('[data-src]')?.dataset.src;
  if (!src) return;
  const [start, end] = src.split(':').map(Number);
  useStore.getState().jumpToSource(start!, end);
}

type Side = 'left' | 'right' | 'top' | 'bottom';
const OPPOSITE: Record<Side, Side> = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };

export function Overlays({ layout, scale }: { layout: LayoutInfo; scale: number }) {
  const guides = useUi((s) => s.guides);
  return (
    <div className="pointer-events-none absolute inset-0">
      {guides && <MarginGuides layout={layout} scale={scale} />}
      <SpacingHandles layout={layout} scale={scale} />
    </div>
  );
}

function MarginGuides({ layout, scale }: { layout: LayoutInfo; scale: number }) {
  const design = useStore((s) => s.design)!;
  const [active, setActive] = useState<{ side: Side; value: number } | null>(null);
  const m = design.page.margins;
  useEffect(() => {
    usePreview.getState().set({ hint: active ? `${active.side[0]!.toUpperCase()}${active.side.slice(1)} margin · ${active.value.toFixed(2)} in   (hold ⌥ to move both sides)` : null });
    return () => usePreview.getState().set({ hint: null });
  }, [active]);

  const start = (e: React.PointerEvent, side: Side) => {
    const path = `page.margins.${side}`;
    const from = m[side];
    const horizontal = side === 'left' || side === 'right';
    const sign = side === 'left' || side === 'top' ? 1 : -1;
    document.body.style.cursor = horizontal ? 'ew-resize' : 'ns-resize';
    drag(
      e,
      scale,
      (dx, dy, ev) => {
        const raw = from + (sign * (horizontal ? dx : dy)) / PX_PER_IN;
        const v = +clampTo(path, snapTo(raw, 0.05)).toFixed(2);
        setActive({ side, value: v });
        useStore.getState().setDesignValue(path, v);
        // hold Alt to move the opposite margin with it
        if (ev.altKey) useStore.getState().setDesignValue(`page.margins.${OPPOSITE[side]}`, v);
      },
      (moved) => {
        setActive(null);
        if (moved) useStore.getState().commitDraft();
      },
    );
  };

  return (
    <>
      {layout.pageRects.map((p, i) => {
        const lines: Array<{ side: Side; style: React.CSSProperties; cls: string }> = [
          { side: 'left', style: { left: p.left + m.left * PX_PER_IN - 6, top: p.top, width: 12, height: p.height }, cls: 'cursor-ew-resize' },
          { side: 'right', style: { left: p.left + p.width - m.right * PX_PER_IN - 6, top: p.top, width: 12, height: p.height }, cls: 'cursor-ew-resize' },
          { side: 'top', style: { left: p.left, top: p.top + m.top * PX_PER_IN - 6, width: p.width, height: 12 }, cls: 'cursor-ns-resize' },
          { side: 'bottom', style: { left: p.left, top: p.top + p.height - m.bottom * PX_PER_IN - 6, width: p.width, height: 12 }, cls: 'cursor-ns-resize' },
        ];
        return lines.map((l) => {
          const horizontal = l.side === 'left' || l.side === 'right';
          const isActive = active?.side === l.side;
          return (
            <div key={`${i}-${l.side}`} className={cx('group pointer-events-auto absolute', l.cls)} style={l.style} onPointerDown={(e) => start(e, l.side)} role="separator" aria-label={`${l.side} margin, ${m[l.side]} inches`}>
              <div
                className={cx('absolute transition-opacity duration-150', horizontal ? 'top-0 bottom-0 left-1/2 w-px -translate-x-1/2 border-l' : 'right-0 left-0 top-1/2 h-px -translate-y-1/2 border-t', 'border-dashed border-accent', isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-90')}
                style={{ borderWidth: undefined }}
              />
            </div>
          );
        });
      })}
    </>
  );
}

const LABEL: Record<string, string> = {
  'spacing.headerBottom': 'Space after header',
  'spacing.section': 'Space before sections',
  'spacing.sectionTitle': 'Space under section titles',
  'spacing.entry': 'Space between entries',
  'spacing.entryHead': 'Space under entry headings',
  'spacing.bullet': 'Space between bullets',
  'spacing.paragraph': 'Space between paragraphs',
};

function SpacingHandles({ layout, scale }: { layout: LayoutInfo; scale: number }) {
  const design = useStore((s) => s.design)!;
  const [hover, setHover] = useState<number | null>(null);
  const [live, setLive] = useState<{ i: number; value: number; local: boolean } | null>(null);
  const firstOnPage = new Set(layout.pages.map((p) => p[0]));
  const shownIdx = live?.i ?? hover;
  const shownValue = live ? live.value : shownIdx !== null ? layout.atoms[shownIdx]?.gapBefore : undefined;
  useEffect(() => {
    const a = shownIdx !== null ? layout.atoms[shownIdx] : undefined;
    if (!a?.gapToken || shownValue === undefined) return void usePreview.getState().set({ hint: null });
    const name = a.gapToken.startsWith('el:') ? 'This spot only' : (LABEL[a.gapToken] ?? a.gapToken);
    const tip = !live && shownIdx !== null && elementTarget(shownIdx) ? '   (drag to change all, ⌥ drag for this one only)' : '';
    usePreview.getState().set({ hint: `${name} · ${+Number(shownValue).toFixed(2)} pt${tip}` });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownIdx, shownValue, live !== null]);
  useEffect(() => () => usePreview.getState().set({ hint: null }), []);

  /** The per-element override this gap could be, for Alt-drag. */
  const elementTarget = (i: number): { id: string; key: 'before' | 'after' } | null => {
    const a = layout.atoms[i]!;
    if (a.kind === 'section-title' && a.sectionId) return { id: a.sectionId, key: 'before' };
    if (a.kind === 'entry-head' && a.entryId) return { id: a.entryId, key: 'before' };
    if (a.gapToken === 'spacing.sectionTitle' && a.sectionId) return { id: a.sectionId, key: 'after' };
    return null;
  };

  const start = (e: React.PointerEvent, i: number) => {
    const a = layout.atoms[i]!;
    const token = a.gapToken!;
    const startPt = token.startsWith('spacing.') ? (getPath(design, token) as number) : a.gapBefore;
    const b = ATS_BOUNDS[token] ?? { min: 0, max: 60, step: 0.5 };
    document.body.style.cursor = 'ns-resize';
    drag(
      e,
      scale,
      (_dx, dy, ev) => {
        const v = +Math.min(b.max, Math.max(b.min, snapTo(startPt + dy / PX_PER_PT, b.step))).toFixed(2);
        const target = ev.altKey ? elementTarget(i) : null;
        const st = useStore.getState();
        if (token.startsWith('el:')) {
          const [, id, key] = token.split(':');
          st.setElementOverride(id!, key as 'before' | 'after', v);
        } else if (target) st.setElementOverride(target.id, target.key, v);
        else st.setDesignValue(token, v);
        setLive({ i, value: v, local: !!target || token.startsWith('el:') });
      },
      (moved, ev) => {
        setLive(null);
        if (moved) useStore.getState().commitDraft();
        else clickThrough(ev.clientX, ev.clientY);
      },
    );
  };

  return (
    <>
      {layout.atoms.map((a, i) => {
        if (i === 0 || !a.gapToken || firstOnPage.has(i)) return null;
        const prev = layout.atomRects[i - 1];
        const cur = layout.atomRects[i];
        if (!prev || !cur) return null;
        const gapTop = prev.top + prev.height;
        const gap = Math.max(0, cur.top - gapTop);
        const hit = Math.max(gap, 7);
        const top = gapTop + gap / 2 - hit / 2;
        const shown = live?.i === i || hover === i;
        const token = a.gapToken;
        const name = token.startsWith('el:') ? 'This spot only' : (LABEL[token] ?? token);
        const value = live?.i === i ? live.value : a.gapBefore;
        void token;
        return (
          <div key={i} className="group pointer-events-auto absolute cursor-ns-resize" style={{ left: cur.left - 4, top, width: cur.width + 8, height: hit }} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover((h) => (h === i ? null : h))} onPointerDown={(e) => start(e, i)} role="slider" aria-label={`${name}, ${value} points`} aria-valuenow={value}>
            <div className={cx('absolute right-0 left-0 top-1/2 -translate-y-1/2 transition-opacity duration-100', shown ? 'opacity-100' : 'opacity-0')} style={{ height: gap, minHeight: 1, background: 'color-mix(in oklab, var(--accent) 16%, transparent)', borderTop: '1px solid color-mix(in oklab, var(--accent) 70%, transparent)', borderBottom: '1px solid color-mix(in oklab, var(--accent) 70%, transparent)' }} />
          </div>
        );
      })}
    </>
  );
}

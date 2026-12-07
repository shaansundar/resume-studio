import { create } from 'zustand';
import type { ResumeDoc } from '@core/model';
import { setSectionHidden, swapRanges, type Change } from '@core/patch';
import { editor } from '../editor/controller';
import { notifyBus, useStore } from '../store';

/** Typing joins into one undo step; everything else (add, remove, move) is its own step. */
export const TYPING = 'input.type.form';

/** Build changes from the CURRENT text and document (never from props captured earlier) and apply them as one transaction. */
export function apply(build: (md: string, doc: ResumeDoc) => Change[], event = 'input.form'): boolean {
  const { markdown, doc } = useStore.getState();
  if (!doc) return false;
  const changes = build(markdown, doc);
  if (!changes.length) return false;
  editor.applyChanges(changes, event);
  return true;
}

/** Remove something and say how to get it back. */
export function applyWithUndo(build: (md: string, doc: ResumeDoc) => Change[], message: string) {
  if (apply(build, 'delete.form')) notifyBus.emit({ kind: 'info', message, action: { label: 'Undo', run: () => useStore.getState().undo() } });
}

/** Swap two sections (neighbours, when used by the arrows). One undo step; works from the document as it is right now. */
export function moveSection(from: number, to: number): boolean {
  return apply((md, doc) => {
    const a = doc.sections[from];
    const b = doc.sections[to];
    return a && b ? swapRanges(md, a.fullSrc, b.fullSrc) : [];
  }, 'move.form');
}

/** Hide a section from the resume, or show it again. The section stays in the file; only the header's `hidden:` list changes. One undo step. */
export function setHiddenAt(index: number, hidden: boolean): boolean {
  return apply((md, doc) => {
    const s = doc.sections[index];
    return s?.heading ? setSectionHidden(md, doc, s.heading, hidden) : [];
  }, 'input.form.hide');
}

/** Which block should take the caret after the next render. */
export const useFocus = create<{ path: string | null; at: 'start' | 'end'; request(path: string, at?: 'start' | 'end'): void; clear(): void }>((set) => ({
  path: null,
  at: 'end',
  request: (path, at = 'end') => set({ path, at }),
  clear: () => set({ path: null }),
}));

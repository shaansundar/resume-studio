import { create } from 'zustand';
import type { ResumeDoc } from '@core/model';
import type { Change } from '@core/patch';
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

/** Which block should take the caret after the next render. */
export const useFocus = create<{ path: string | null; at: 'start' | 'end'; request(path: string, at?: 'start' | 'end'): void; clear(): void }>((set) => ({
  path: null,
  at: 'end',
  request: (path, at = 'end') => set({ path, at }),
  clear: () => set({ path: null }),
}));

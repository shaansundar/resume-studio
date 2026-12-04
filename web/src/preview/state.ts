import { create } from 'zustand';
import type { FrameClient, LayoutInfo } from './frame';

interface PreviewState {
  frame: FrameClient | null;
  layout: LayoutInfo | null;
  error: string | null;
  /** Live description of the handle being hovered or dragged (shown as a pill over the preview). */
  hint: string | null;
  /** Effective on-screen scale of the page (zoom). */
  scale: number;
  set(p: Partial<Omit<PreviewState, 'set'>>): void;
}

export const usePreview = create<PreviewState>((set) => ({ frame: null, layout: null, error: null, hint: null, scale: 1, set: (p) => set(p) }));

import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type InspectorTab = 'copilot' | 'design' | 'job' | 'ats' | 'history';

interface UiState {
  theme: 'light' | 'dark';
  inspectorOpen: boolean;
  inspectorTab: InspectorTab;
  outlineOpen: boolean;
  /** Left pane: raw markdown, or the typist view (fields and formatted text). Same document either way. */
  editorMode: 'markdown' | 'typist';
  guides: boolean;
  /** 'fit-width' follows the pane; a number is a fixed scale. */
  zoom: 'fit-width' | number;
  editorFrac: number;
  paletteOpen: boolean;
  importOpen: boolean;
  /** The first-run strip on the sample resume. */
  welcomeDismissed: boolean;
  set(p: Partial<UiState>): void;
  toggleTheme(): void;
}

const prefersDark = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches;

export const useUi = create<UiState>()(
  persist(
    (set, get) => ({
      theme: prefersDark() ? 'dark' : 'light',
      inspectorOpen: true,
      inspectorTab: 'copilot',
      outlineOpen: false,
      editorMode: 'markdown',
      guides: true,
      zoom: 'fit-width',
      editorFrac: 0.42,
      paletteOpen: false,
      importOpen: false,
      welcomeDismissed: false,
      set: (p) => set(p),
      toggleTheme: () => set({ theme: get().theme === 'dark' ? 'light' : 'dark' }),
    }),
    { name: 'rs.ui', partialize: (s) => ({ theme: s.theme, inspectorOpen: s.inspectorOpen, inspectorTab: s.inspectorTab, outlineOpen: s.outlineOpen, editorMode: s.editorMode, welcomeDismissed: s.welcomeDismissed, guides: s.guides, zoom: s.zoom, editorFrac: s.editorFrac }) },
  ),
);

/** Keep <html class="dark"> and the persisted pre-paint key in sync. */
export function applyTheme(theme: 'light' | 'dark') {
  document.documentElement.classList.toggle('dark', theme === 'dark');
  try {
    localStorage.setItem('rs.theme', theme);
  } catch {
    /* private mode */
  }
}

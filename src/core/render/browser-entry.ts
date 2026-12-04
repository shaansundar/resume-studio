/**
 * Bundled to a script (esbuild IIFE). Injected into headless Chrome for PDF/PNG export AND loaded by the
 * live preview iframe, so both run the exact same layout code ("preview == PDF" by construction).
 */
import { measureResume, mountResume, type LayoutInput } from './layout';

export interface LightAtom {
  kind: string;
  gapBefore: number;
  gapToken?: string;
  sectionId?: string;
  entryId?: string;
}

export interface MountResult {
  pageCount: number;
  pages: number[][];
  atoms: LightAtom[];
}

declare global {
  interface Window {
    RS: {
      mount(payload: LayoutInput & { fontCss?: string }): Promise<MountResult>;
      measure(payload: LayoutInput): Promise<{ pageCount: number; pages: number[][] }>;
      /** Result of the last mount, for tests and tools. */
      last?: MountResult;
    };
  }
}

const host = () => document.querySelector<HTMLElement>('[data-rs-host]')!;

window.RS = {
  async mount(payload) {
    const r = await mountResume(host(), payload);
    const out: MountResult = {
      pageCount: r.pageCount,
      pages: r.pages,
      atoms: r.atoms.map((a) => ({ kind: a.kind, gapBefore: a.gapBefore, gapToken: a.gapToken, sectionId: a.sectionId, entryId: a.entryId })),
    };
    window.RS.last = out;
    return out;
  },
  measure: (payload) => measureResume(host(), payload),
};

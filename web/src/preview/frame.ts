import type { Design } from '@core/design/schema';
import type { ResumeDoc } from '@core/model';
import type { ElementOverrides } from '@core/render/atoms';
import { requiredFontFaces } from '@core/render/css';
import type { MountResult } from '@core/render/browser-entry';

export interface RenderPayload {
  doc: ResumeDoc;
  design: Design;
  overrides: ElementOverrides;
}

type FrameWindow = Window & {
  RS?: {
    mount(p: unknown): Promise<MountResult>;
    measure(p: unknown): Promise<{ pageCount: number; pages: number[][] }>;
  };
};

const fontCssCache = new Map<string, Promise<string>>();

/** @font-face rules (url mode) for exactly the faces a design draws with. Cached per face set. */
export function fontCssFor(design: Design): Promise<string> {
  const q = requiredFontFaces(design)
    .map((f) => `${f.key}.${f.weight}.${f.italic ? 1 : 0}`)
    .join(',');
  let p = fontCssCache.get(q);
  if (!p) {
    p = fetch(`/fonts.css?f=${q}`).then((r) => r.text());
    fontCssCache.set(q, p);
  }
  return p;
}

// Plain-JSON copy: the frame is another realm, so we hand it data rather than live parent objects.
const plain = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

/**
 * The preview is an iframe that loads the same bundle headless Chrome gets for the PDF. Layout inside it is
 * unscaled and isolated from the app's styles; zoom is a transform on the iframe element itself.
 */
export class FrameClient {
  constructor(public readonly iframe: HTMLIFrameElement) {}

  get win(): FrameWindow | null {
    return this.iframe.contentWindow as FrameWindow | null;
  }
  get doc(): Document | null {
    return this.iframe.contentDocument;
  }

  ready(): Promise<void> {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const poll = () => {
        if (this.win?.RS) return resolve();
        if (Date.now() - started > 8000) return reject(new Error('The preview frame did not load.'));
        setTimeout(poll, 25);
      };
      poll();
    });
  }

  async mount(payload: RenderPayload): Promise<MountResult> {
    await this.ready();
    const fontCss = await fontCssFor(payload.design);
    return this.win!.RS!.mount({ ...plain(payload), fontCss });
  }

  /** Page count for a trial design, without changing what is on screen. */
  async measure(payload: RenderPayload): Promise<{ pageCount: number; pages: number[][] }> {
    await this.ready();
    await fontCssFor(payload.design); // fonts for the base design are already in the frame
    return this.win!.RS!.measure(plain(payload));
  }
}

export interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}
export interface LayoutInfo extends MountResult {
  pageRects: Rect[];
  atomRects: Rect[];
  contentHeight: number;
}

/** Read geometry out of the frame after a mount (all in unscaled frame pixels). */
export function readGeometry(frame: FrameClient, result: MountResult): LayoutInfo {
  const d = frame.doc!;
  const pageRects = Array.from(d.querySelectorAll<HTMLElement>('.rs-page')).map((el) => ({ top: el.offsetTop, left: el.offsetLeft, width: el.offsetWidth, height: el.offsetHeight }));
  const atomRects = Array.from(d.querySelectorAll<HTMLElement>('.rs-atom')).map((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top + (frame.win?.scrollY ?? 0), left: r.left, width: r.width, height: r.height };
  });
  return { ...result, pageRects, atomRects, contentHeight: Math.ceil(d.documentElement.scrollHeight) };
}

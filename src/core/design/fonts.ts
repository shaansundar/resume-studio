/**
 * Font registry. All fonts are OFL and bundled via @fontsource, so the preview, the PDF and the
 * standalone HTML all use exactly the same glyphs. Isomorphic (no fs); node/fonts.ts loads the files.
 */

export interface FontDef {
  key: string;
  label: string;
  /** CSS family name used in @font-face. */
  css: string;
  category: 'sans' | 'serif';
  /** Weights this family ships (normal and italic share them). */
  weights: readonly number[];
  /** Directory name under @fontsource/. */
  pkg: string;
  /** Closest font that is available in stock Word, for the "native" DOCX export. */
  docx: string;
  fallback: string;
}

const SANS = 'Helvetica, Arial, sans-serif';
const SERIF = 'Georgia, "Times New Roman", serif';

export const FONTS = {
  inter: { key: 'inter', label: 'Inter', css: 'Inter', category: 'sans', weights: [400, 500, 600, 700], pkg: 'inter', docx: 'Arial', fallback: SANS },
  'source-sans-3': { key: 'source-sans-3', label: 'Source Sans 3', css: 'Source Sans 3', category: 'sans', weights: [400, 500, 600, 700], pkg: 'source-sans-3', docx: 'Calibri', fallback: SANS },
  lato: { key: 'lato', label: 'Lato', css: 'Lato', category: 'sans', weights: [400, 700], pkg: 'lato', docx: 'Calibri', fallback: SANS },
  'ibm-plex-sans': { key: 'ibm-plex-sans', label: 'IBM Plex Sans', css: 'IBM Plex Sans', category: 'sans', weights: [400, 500, 600, 700], pkg: 'ibm-plex-sans', docx: 'Arial', fallback: SANS },
  carlito: { key: 'carlito', label: 'Carlito (Calibri-compatible)', css: 'Carlito', category: 'sans', weights: [400, 700], pkg: 'carlito', docx: 'Calibri', fallback: SANS },
  'source-serif-4': { key: 'source-serif-4', label: 'Source Serif 4', css: 'Source Serif 4', category: 'serif', weights: [400, 500, 600, 700], pkg: 'source-serif-4', docx: 'Cambria', fallback: SERIF },
  merriweather: { key: 'merriweather', label: 'Merriweather', css: 'Merriweather', category: 'serif', weights: [400, 500, 600, 700], pkg: 'merriweather', docx: 'Georgia', fallback: SERIF },
  'eb-garamond': { key: 'eb-garamond', label: 'EB Garamond', css: 'EB Garamond', category: 'serif', weights: [400, 500, 600, 700], pkg: 'eb-garamond', docx: 'Garamond', fallback: SERIF },
  'libre-baskerville': { key: 'libre-baskerville', label: 'Libre Baskerville', css: 'Libre Baskerville', category: 'serif', weights: [400, 700], pkg: 'libre-baskerville', docx: 'Georgia', fallback: SERIF },
  'crimson-pro': { key: 'crimson-pro', label: 'Crimson Pro', css: 'Crimson Pro', category: 'serif', weights: [400, 500, 600, 700], pkg: 'crimson-pro', docx: 'Times New Roman', fallback: SERIF },
} as const satisfies Record<string, FontDef>;

export type FontKey = keyof typeof FONTS;
export const FONT_KEYS = Object.keys(FONTS) as [FontKey, ...FontKey[]];

// libre-baskerville ships 500/600 files too, but we expose only the weights that look distinct.
export function nearestWeight(font: FontDef, want: number): number {
  let best = font.weights[0]!;
  for (const w of font.weights) if (Math.abs(w - want) < Math.abs(best - want)) best = w;
  return best;
}

export function fontStack(key: FontKey): string {
  const f = FONTS[key];
  return `"${f.css}", ${f.fallback}`;
}

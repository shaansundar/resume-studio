import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { FONTS } from '../core/design/fonts';
import type { FontFaceNeed } from '../core/render/css';

const require = createRequire(import.meta.url);
const dirCache = new Map<string, string>();

export function fontsourceDir(pkg: string): string {
  let dir = dirCache.get(pkg);
  if (!dir) {
    dir = path.dirname(require.resolve(`@fontsource/${pkg}/package.json`));
    dirCache.set(pkg, dir);
  }
  return dir;
}

export type FontMode = { mode: 'inline' } | { mode: 'url'; base: string };

const b64Cache = new Map<string, string>();
function dataUri(file: string): string {
  let v = b64Cache.get(file);
  if (!v) {
    v = `data:font/woff2;base64,${fs.readFileSync(file).toString('base64')}`;
    b64Cache.set(file, v);
  }
  return v;
}

/**
 * @font-face rules for the latin and latin-ext subsets of each needed face, reusing fontsource's own
 * CSS (so unicode-ranges are exact). `inline` embeds base64 (for headless Chrome / standalone HTML),
 * `url` points at the app server's /fonts route.
 */
export function fontFaceCss(faces: FontFaceNeed[], mode: FontMode): string {
  const out: string[] = [];
  for (const face of faces) {
    const def = FONTS[face.key];
    const dir = fontsourceDir(def.pkg);
    const cssFile = path.join(dir, `${face.weight}${face.italic ? '-italic' : ''}.css`);
    if (!fs.existsSync(cssFile)) continue;
    const css = fs.readFileSync(cssFile, 'utf8');
    for (const block of css.split(/(?=\/\*\s)/)) {
      if (!/-latin(?:-ext)?-\d+-(?:normal|italic)\s*\*\//.test(block)) continue;
      const rewritten = block
        .replace(/font-display:\s*\w+;/, 'font-display: block;')
        .replace(/src:\s*url\(\.\/files\/([^)]+\.woff2)\)\s*format\('woff2'\)[^;]*;/, (_m, file: string) => {
          const url = mode.mode === 'inline' ? dataUri(path.join(dir, 'files', file)) : `${mode.base}/${def.pkg}/${file}`;
          return `src: url(${url}) format('woff2');`;
        });
      out.push(rewritten.replace(/\/\*[^*]*\*\//, '').trim());
    }
  }
  return out.join('\n');
}

/** Resolve `/fonts/<pkg>/<file>` to an absolute path, or null if it escapes the font directory. */
export function resolveFontFile(pkg: string, file: string): string | null {
  if (!/^[a-z0-9-]+$/.test(pkg) || !/^[a-z0-9-]+\.woff2$/.test(file)) return null;
  if (!Object.values(FONTS).some((f) => f.pkg === pkg)) return null;
  const full = path.join(fontsourceDir(pkg), 'files', file);
  return fs.existsSync(full) ? full : null;
}

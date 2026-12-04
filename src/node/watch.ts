import path from 'node:path';
import chokidar from 'chokidar';
import { BUILTIN_DESIGNS_DIR, resumeHome } from './paths';
import { getResume, isValidSlug } from './store';

export type FsEvent =
  | { kind: 'resume'; slug: string; hash: string | null }
  | { kind: 'design'; id: string }
  | { kind: 'library' };

/**
 * Watches resumes and designs on disk so edits made by Claude Code, the CLI or another editor show up
 * live. Events are debounced per resume/design and carry the new content hash.
 */
export function watchFiles(onEvent: (e: FsEvent) => void): () => void {
  const home = resumeHome();
  const resumesDir = path.join(home, 'resumes');
  const designDirs = [path.join(home, 'designs'), BUILTIN_DESIGNS_DIR];
  const timers = new Map<string, NodeJS.Timeout>();
  const debounce = (key: string, fn: () => void) => {
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => { timers.delete(key); fn(); }, 120));
  };

  const watcher = chokidar.watch([resumesDir, ...designDirs], {
    ignoreInitial: true,
    ignored: (p) => /(^|[/\\])\.(history|trash)([/\\]|$)/.test(p) || /\.tmp$/.test(p),
    awaitWriteFinish: { stabilityThreshold: 60, pollInterval: 20 },
  });

  watcher.on('all', (_ev, file) => {
    const rel = path.relative(resumesDir, file);
    if (!rel.startsWith('..')) {
      const slug = rel.split(path.sep)[0]!;
      if (!slug || !isValidSlug(slug)) return;
      debounce(`r:${slug}`, () => {
        let hash: string | null = null;
        try { hash = getResume(slug).hash; } catch { /* deleted */ }
        onEvent({ kind: 'resume', slug, hash });
        if (rel.split(path.sep).length === 1 || hash === null) onEvent({ kind: 'library' });
      });
      return;
    }
    for (const d of designDirs) {
      const r = path.relative(d, file);
      if (!r.startsWith('..')) {
        const id = r.split(path.sep)[0]!;
        if (id) debounce(`d:${id}`, () => onEvent({ kind: 'design', id }));
        return;
      }
    }
  });
  return () => void watcher.close();
}

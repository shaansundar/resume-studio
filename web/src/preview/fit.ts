import { ATS_BOUNDS } from '@core/design/bounds';
import type { Design } from '@core/design/schema';
import type { ResumeDoc } from '@core/model';
import type { MetaState } from '../editor/state';
import { getPath, withDesignValue } from '../lib/design';
import type { FrameClient } from './frame';

const SPACING = ['spacing.headerGap', 'spacing.headerBottom', 'spacing.section', 'spacing.sectionTitle', 'spacing.entry', 'spacing.entryHead', 'spacing.bullet', 'spacing.paragraph'];
const MARGINS = ['page.margins.top', 'page.margins.bottom', 'page.margins.left', 'page.margins.right'];
const SIZES = ['sizes.body', 'sizes.entry', 'sizes.meta'];

type Target = { path: string; to: number };

/**
 * Fit-to-pages floors. The ATS bounds say what is safe for parsers, not what looks good: spacing at its ATS
 * minimum makes sections touch. Fit never goes below these.
 */
const FLOORS: Record<string, number> = {
  'spacing.headerGap': 2,
  'spacing.headerBottom': 6,
  'spacing.section': 7,
  'spacing.sectionTitle': 3,
  'spacing.entry': 4,
  'spacing.entryHead': 1,
  'spacing.bullet': 0.75,
  'spacing.paragraph': 2,
};

function targetsFor(d: Design): Target[][] {
  const min = (p: string) => Math.max(ATS_BOUNDS[p]!.min, FLOORS[p] ?? 0);
  return [
    SPACING.map((p) => ({ path: p, to: min(p) })),
    [{ path: 'lineHeight', to: Math.max(1.15, min('lineHeight')) }],
    MARGINS.map((p) => ({ path: p, to: Math.max(min(p), p.endsWith('top') || p.endsWith('bottom') ? 0.5 : 0.55) })),
    // type shrinks last, and never by more than 7%
    SIZES.map((p) => ({ path: p, to: Math.max(min(p), +(getPath(d, p) * 0.93).toFixed(2)) })),
  ];
}

const snap = (path: string, v: number) => {
  const b = ATS_BOUNDS[path]!;
  return +Math.min(b.max, Math.max(b.min, Math.round(v / b.step) * b.step)).toFixed(3);
};

export interface FitResult {
  meta: MetaState;
  pageCount: number;
  fits: boolean;
  /** What had to give, for the toast. */
  summary: string;
}

/**
 * Tighten the design, in the least visible order (spacing, line height, margins, then type), until the resume
 * fits `target` pages. Works by trial layouts in the real renderer, never by estimating. Only ATS-safe values are used.
 */
export async function fitToPages(frame: FrameClient, doc: ResumeDoc, current: Design, base: Design, meta: MetaState, target: number): Promise<FitResult> {
  const stages = targetsFor(current);
  const probe = async (design: Design) => (await frame.measure({ doc, design, overrides: meta.elementOverrides })).pageCount;
  const build = (stage: number, t: number): { design: Design; changes: Array<[string, number]> } => {
    const design = structuredClone(current);
    const changes: Array<[string, number]> = [];
    for (let s = 0; s <= stage; s++) {
      for (const { path, to } of stages[s]!) {
        const from = getPath(current, path) as number;
        const v = snap(path, from + (Math.min(from, to) - from) * (s < stage ? 1 : t));
        const keys = path.split('.');
        let o: any = design;
        for (const k of keys.slice(0, -1)) o = o[k];
        o[keys.at(-1)!] = v;
        if (v !== from) changes.push([path, v]);
      }
    }
    return { design, changes };
  };
  const commit = (changes: Array<[string, number]>) => changes.reduce((m, [p, v]) => withDesignValue(m, base, p, v), meta);

  const already = await probe(current);
  if (already <= target) return { meta, pageCount: already, fits: true, summary: `Already fits on ${already} page${already > 1 ? 's' : ''}.` };

  const names = ['spacing', 'line height', 'margins', 'type size'];
  for (let stage = 0; stage < stages.length; stage++) {
    const full = build(stage, 1);
    if ((await probe(full.design)) > target) continue;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 7; i++) {
      const mid = (lo + hi) / 2;
      if ((await probe(build(stage, mid).design)) <= target) hi = mid;
      else lo = mid;
    }
    const best = build(stage, hi);
    return { meta: commit(best.changes), pageCount: await probe(best.design), fits: true, summary: `Fits on ${target} page${target > 1 ? 's' : ''} by tightening ${names.slice(0, stage + 1).join(', ')}.` };
  }
  const all = build(stages.length - 1, 1);
  return { meta: commit(all.changes), pageCount: await probe(all.design), fits: false, summary: `Tightest ATS-safe settings still run to ${await probe(all.design)} pages. Trim some content.` };
}
